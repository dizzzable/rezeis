import 'reflect-metadata';

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { AddOnType, Prisma, SubscriptionStatus, Transaction } from '@prisma/client';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { resolveAddOnRolloutFlags } from '../src/modules/add-on-entitlements/add-on-rollout.config';
import { AddOnEntitlementService } from '../src/modules/add-on-entitlements/services/add-on-entitlement.service';
import { EffectiveProjectionService } from '../src/modules/add-on-entitlements/services/effective-projection.service';
import { EntitlementCutoverService } from '../src/modules/add-on-entitlements/services/entitlement-cutover.service';
import { SubscriptionTermService } from '../src/modules/add-on-entitlements/services/subscription-term.service';
import { AddOnPurchaseService } from '../src/modules/payments/services/addon-purchase.service';
import { PartnerBalancePaymentService } from '../src/modules/payments/services/partner-balance-payment.service';
import {
  type ApplyCompletedTransactionOptions,
  PaymentSubscriptionMutationService,
} from '../src/modules/payments/services/payment-subscription-mutation.service';
import { PricingService } from '../src/modules/plans/services/pricing.service';
import type { CabinetView } from '../src/modules/reiwa-peers/cabinet-capabilities';
import { ReiwaPeerRegistry } from '../src/modules/reiwa-peers/reiwa-peer-registry.service';
import { removeDurableFixtures } from './helpers/durable-rows-cleanup';
import { memoryRawCache } from './helpers/memory-raw-cache';

/**
 * AN ADD-ON PAID FROM THE PARTNER BALANCE, ON POSTGRESQL (D2, wave 3)
 *
 * The real add-on guards (`AddOnPurchaseService.composePartnerBalanceSale`),
 * the real draft under its unique (user, key) index, and the real add-on
 * capture with the debit inside its transaction
 * (`PartnerBalancePaymentService.payAddOn`). What only a database can say:
 *
 *  - the debit and the entitlement commit together — a capture that throws
 *    after the debit, or records the add-on as not applied, leaves the balance
 *    whole and no entitlement behind;
 *  - two presses of one button (one key, two concurrent requests) debit once;
 *  - two purchases racing for a balance that covers one: one debit, never a
 *    negative balance.
 *
 * Skipped without TEST_DATABASE_URL; listed in the PostgreSQL job of ci.yml.
 */

const testUrl = process.env.TEST_DATABASE_URL;
const run = testUrl === undefined ? describe.skip : describe;
const prefix = `pbaddon-${process.pid}-${Date.now()}`;
const DAY_MS = 86_400_000;
/** 99 RUB, the add-on's price, in kopecks. */
const PRICE_MINOR = 9_900;

let prisma: PrismaService;
let cutover: EntitlementCutoverService;
let realFulfilment: PaymentSubscriptionMutationService;
let audience: CabinetView;
/** The stage switches the capture reads: the ledger on (an entitlement row) unless a test turns it off. */
let durableAccounting = true;
/** Run between the draft and the capture: how a test changes the world under a purchase in flight. */
let beforeCapture: ((transaction: Transaction) => Promise<void>) | null = null;
const createdUsers: string[] = [];
const createdAddOns: string[] = [];
let counter = 0;
const next = (): number => ++counter;
const inDays = (days: number): Date => new Date(Date.now() + days * DAY_MS);

interface Owner {
  readonly userId: string;
  readonly subscriptionId: string;
  readonly partnerId: string;
}

/** A partner with `balanceMinor` kopecks, on a 100 GB / 3-device plan in the term model. */
async function partnerSubscriber(balanceMinor: number): Promise<Owner> {
  const userId = `${prefix}-user-${next()}`;
  await prisma.user.create({ data: { id: userId, referralCode: `${userId}-ref`, name: userId } });
  createdUsers.push(userId);
  const partner = await prisma.partner.create({ data: { userId, balance: balanceMinor }, select: { id: true } });
  const panelId = 890_000 + next();
  const row = await prisma.subscription.create({
    data: {
      userId,
      status: SubscriptionStatus.ACTIVE,
      planSnapshot: {
        id: `${prefix}-plan`,
        name: 'Pro',
        trafficLimit: 100,
        deviceLimit: 3,
        trafficLimitStrategy: 'NO_RESET',
        internalSquads: [],
        externalSquad: null,
        selectedDurationDays: 30,
      } as Prisma.InputJsonValue,
      trafficLimit: 100,
      deviceLimit: 3,
      internalSquads: [],
      externalSquad: null,
      remnawaveId: String(panelId),
      remnawavePanelId: panelId,
      createdAt: inDays(-10),
      startedAt: inDays(-10),
      expiresAt: inDays(20),
    },
    select: { id: true },
  });
  const entered = await prisma.$transaction((tx) => cutover.ensureTermInTransaction(tx, row.id));
  assert.equal(entered.outcome, 'CREATED', 'fixture: in the term model');
  return { userId, subscriptionId: row.id, partnerId: partner.id };
}

/** +1 device «до конца подписки», 99 RUB. */
async function deviceAddOn(): Promise<string> {
  const id = `${prefix}-addon-${next()}`;
  await prisma.addOn.create({
    data: { id, name: id, type: AddOnType.EXTRA_DEVICES, value: 1, prices: { create: [{ currency: 'RUB', price: '99' }] } },
  });
  createdAddOns.push(id);
  return id;
}

function service(): PartnerBalancePaymentService {
  const switches = {
    flags: async () => resolveAddOnRolloutFlags({ durableAccounting, trafficResetExpiry: false }, {}),
  };
  const events = { info: () => undefined, warn: () => undefined, error: () => undefined, emit: () => undefined };
  const settings = {
    getInternalPlatformPolicy: async () => ({ accessMode: 'PUBLIC', defaultCurrency: 'RUB' }),
    getPartnerSettings: async () => ({ allowBalancePayment: true }),
  };
  const terms = new SubscriptionTermService();
  const projections = new EffectiveProjectionService();
  realFulfilment = new PaymentSubscriptionMutationService(
    prisma,
    events as never,
    new AddOnEntitlementService(),
    projections,
    terms,
    {} as never,
    cutover,
    switches as never,
  );
  // The real capture, with a hook between the draft and it.
  const fulfilment = {
    applyCompletedTransaction: async (transaction: Transaction, options?: ApplyCompletedTransactionOptions) => {
      if (beforeCapture !== null) await beforeCapture(transaction);
      return realFulfilment.applyCompletedTransaction(transaction, options);
    },
  };
  const checkout = new AddOnPurchaseService(
    prisma,
    new PricingService(),
    {} as never,
    fulfilment as never,
    { enqueue: async () => undefined } as never,
    settings as never,
    { evaluate: () => null } as never,
    events as never,
    terms,
    switches as never,
  );
  return new PartnerBalancePaymentService(
    prisma,
    settings as never,
    { evaluate: () => null } as never,
    {} as never,
    fulfilment as never,
    { enqueue: async () => undefined } as never,
    events as never,
    checkout,
  );
}

function purchase(owner: Owner, addOnId: string, idempotencyKey: string) {
  return { userId: owner.userId, addOnId, subscriptionId: owner.subscriptionId, idempotencyKey, contractVersion: 2, audience };
}

function codeOf(error: unknown): string | null {
  const body = (error as { getResponse?: () => unknown }).getResponse?.();
  return typeof body === 'object' && body !== null && 'code' in body ? String((body as Record<string, unknown>)['code']) : null;
}

async function balanceOf(owner: Owner): Promise<number> {
  return (await prisma.partner.findUniqueOrThrow({ where: { id: owner.partnerId } })).balance;
}

async function entitlementsOf(owner: Owner): Promise<number> {
  return prisma.addOnEntitlement.count({ where: { subscriptionId: owner.subscriptionId } });
}

run('an add-on paid from the partner balance (PostgreSQL)', () => {
  before(async () => {
    process.env.DATABASE_URL = testUrl;
    process.env.DATABASE_POOL_SIZE = '6';
    prisma = new PrismaService();
    await prisma.$connect();
    cutover = new EntitlementCutoverService(prisma, new SubscriptionTermService(), new EffectiveProjectionService());
    audience = await new ReiwaPeerRegistry(memoryRawCache().store).viewOfRequest({}, 'api');
  });

  after(async () => {
    if (prisma === undefined) return;
    await prisma.partner.deleteMany({ where: { userId: { in: createdUsers } } }).catch(() => undefined);
    await removeDurableFixtures(prisma, createdUsers).catch((error: unknown) => {
      console.error('partner-balance add-on cleanup failed', error);
    });
    await prisma.addOn.deleteMany({ where: { id: { in: createdAddOns } } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  it('debits the balance and delivers the add-on in one go', async () => {
    durableAccounting = true;
    beforeCapture = null;
    const owner = await partnerSubscriber(50_000);
    const addOnId = await deviceAddOn();

    const answer = await service().payAddOn(purchase(owner, addOnId, `${prefix}-k-${next()}`));

    assert.equal(answer.transactionStatus, 'COMPLETED');
    assert.equal(answer.checkoutUrl, null);
    assert.equal(await balanceOf(owner), 50_000 - PRICE_MINOR);
    const row = await prisma.transaction.findUniqueOrThrow({ where: { paymentId: answer.paymentId } });
    assert.equal(row.gatewayType, 'PARTNER_BALANCE');
    assert.equal(row.purchaseType, 'ADDITIONAL');
    assert.equal(row.currency, 'RUB');
    assert.notEqual(row.fulfilledAt, null);
    assert.equal(row.subscriptionId, owner.subscriptionId);
    const entitlement = await prisma.addOnEntitlement.findFirstOrThrow({ where: { sourceTransactionId: row.id } });
    assert.equal(entitlement.subscriptionId, owner.subscriptionId);
  });

  it('two presses of one button (one key, concurrently) debit once and deliver once', async () => {
    durableAccounting = true;
    beforeCapture = null;
    const owner = await partnerSubscriber(50_000);
    const addOnId = await deviceAddOn();
    const key = `${prefix}-k-${next()}`;
    const pay = service();

    const outcomes = await Promise.allSettled([
      pay.payAddOn(purchase(owner, addOnId, key)),
      pay.payAddOn(purchase(owner, addOnId, key)),
    ]);

    assert.equal(await balanceOf(owner), 50_000 - PRICE_MINOR, 'one debit');
    assert.equal(await prisma.transaction.count({ where: { userId: owner.userId } }), 1, 'one draft');
    assert.equal(await entitlementsOf(owner), 1, 'one entitlement');
    const fulfilled = outcomes.filter((o) => o.status === 'fulfilled');
    assert.ok(fulfilled.length >= 1, 'the press that drafted it was paid');
    for (const outcome of outcomes) {
      if (outcome.status === 'fulfilled') assert.equal(outcome.value.transactionStatus, 'COMPLETED');
      else assert.equal(codeOf(outcome.reason), 'PARTNER_BALANCE_PAYMENT_IN_PROGRESS');
    }
    // And a press after both: the same payment again, no second debit.
    const replay = await pay.payAddOn(purchase(owner, addOnId, key));
    assert.equal(replay.transactionStatus, 'COMPLETED');
    assert.equal(await balanceOf(owner), 50_000 - PRICE_MINOR);
  });

  it('two purchases racing for a balance that covers one: one debit, the other refused, never below zero', async () => {
    durableAccounting = true;
    beforeCapture = null;
    const owner = await partnerSubscriber(15_000);
    const addOnId = await deviceAddOn();
    const pay = service();

    const outcomes = await Promise.allSettled([
      pay.payAddOn(purchase(owner, addOnId, `${prefix}-k-${next()}`)),
      pay.payAddOn(purchase(owner, addOnId, `${prefix}-k-${next()}`)),
    ]);

    assert.equal(outcomes.filter((o) => o.status === 'fulfilled').length, 1);
    const refused = outcomes.find((o) => o.status === 'rejected');
    assert.equal(codeOf((refused as PromiseRejectedResult).reason), 'INSUFFICIENT_PARTNER_BALANCE');
    assert.equal(await balanceOf(owner), 15_000 - PRICE_MINOR);
    assert.equal(await entitlementsOf(owner), 1);
    const rows = await prisma.transaction.findMany({ where: { userId: owner.userId }, select: { status: true } });
    assert.deepEqual(rows.map((r) => r.status).sort(), ['CANCELED', 'COMPLETED']);
  });

  it('a capture that throws after the debit leaves the balance whole and nothing delivered', async () => {
    durableAccounting = true;
    const owner = await partnerSubscriber(50_000);
    const addOnId = await deviceAddOn();
    // The subscription is deleted between the draft and the capture: the
    // capture throws inside its transaction, after the settlement debited.
    beforeCapture = async () => {
      await prisma.subscription.update({ where: { id: owner.subscriptionId }, data: { status: SubscriptionStatus.DELETED } });
    };
    try {
      await assert.rejects(() => service().payAddOn(purchase(owner, addOnId, `${prefix}-k-${next()}`)));
    } finally {
      beforeCapture = null;
    }

    assert.equal(await balanceOf(owner), 50_000, 'the debit rolled back with the capture');
    assert.equal(await entitlementsOf(owner), 0);
    const row = await prisma.transaction.findFirstOrThrow({ where: { userId: owner.userId } });
    assert.equal(row.status, 'CANCELED');
    assert.equal(row.fulfilledAt, null);
  });

  it('a capture that would record the add-on as not applied takes no money (ADDON_NOT_DELIVERABLE)', async () => {
    // The legacy path, where an unlimited device baseline adds nothing and the
    // payment is stamped not applied — for a gateway payment an operator then
    // refunds it; here the stamp rolls the debit back instead.
    durableAccounting = false;
    const owner = await partnerSubscriber(50_000);
    const addOnId = await deviceAddOn();
    beforeCapture = async () => {
      await prisma.subscription.update({ where: { id: owner.subscriptionId }, data: { deviceLimit: 0 } });
    };
    try {
      await assert.rejects(
        () => service().payAddOn(purchase(owner, addOnId, `${prefix}-k-${next()}`)),
        (error: unknown) => codeOf(error) === 'ADDON_NOT_DELIVERABLE',
      );
    } finally {
      beforeCapture = null;
      durableAccounting = true;
    }

    assert.equal(await balanceOf(owner), 50_000);
    const row = await prisma.transaction.findFirstOrThrow({ where: { userId: owner.userId } });
    assert.equal(row.status, 'CANCELED');
    assert.equal(row.fulfilledAt, null);
    assert.equal(await prisma.profileSyncJob.count({ where: { subscriptionId: owner.subscriptionId } }), 0);
  });

  it('a balance short of the price is refused before any money moves', async () => {
    durableAccounting = true;
    beforeCapture = null;
    const owner = await partnerSubscriber(5_000);
    const addOnId = await deviceAddOn();
    await assert.rejects(
      () => service().payAddOn(purchase(owner, addOnId, `${prefix}-k-${next()}`)),
      (error: unknown) => codeOf(error) === 'INSUFFICIENT_PARTNER_BALANCE',
    );
    assert.equal(await balanceOf(owner), 5_000);
    assert.equal(await entitlementsOf(owner), 0);
  });
});

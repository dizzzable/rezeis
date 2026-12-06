import 'reflect-metadata';

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { AddOnType, Prisma, SubscriptionStatus } from '@prisma/client';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { resolveAddOnRolloutFlags } from '../src/modules/add-on-entitlements/add-on-rollout.config';
import { AddOnEntitlementService } from '../src/modules/add-on-entitlements/services/add-on-entitlement.service';
import { EffectiveProjectionService } from '../src/modules/add-on-entitlements/services/effective-projection.service';
import { EntitlementCutoverService } from '../src/modules/add-on-entitlements/services/entitlement-cutover.service';
import { SubscriptionTermService } from '../src/modules/add-on-entitlements/services/subscription-term.service';
import { AddOnPurchaseService } from '../src/modules/payments/services/addon-purchase.service';
import { PaymentSubscriptionMutationService } from '../src/modules/payments/services/payment-subscription-mutation.service';
import { PricingService } from '../src/modules/plans/services/pricing.service';
import { CabinetView } from '../src/modules/reiwa-peers/cabinet-capabilities';
import { removeDurableFixtures } from './helpers/durable-rows-cleanup';

/**
 * THE OPERATOR'S GRANT, THROUGH THE REAL FULFILMENT — PostgreSQL
 * ══════════════════════════════════════════════════════════════
 * «Выдать доп. услугу» (`AddOnPurchaseService.grantByOperator`) on a real
 * database, with the real fulfilment: the grant becomes an ACTIVE entitlement
 * whose source is an OPERATOR_GRANT row at amount 0, the limit columns are
 * raised exactly as for a purchase, and the activation is the operator's.
 *
 * And the race that the fakes cannot show: two clicks with the same key, at
 * once, give ONE row, ONE entitlement and ONE raise — the unique
 * `(user_id, idempotency_key)` index decides the row, the conditional claim on
 * `fulfilled_at` decides who fulfils it.
 *
 * Skipped without TEST_DATABASE_URL; listed in the PostgreSQL job of ci.yml.
 */

const testUrl = process.env.TEST_DATABASE_URL;
const run = testUrl === undefined ? describe.skip : describe;
const prefix = `opgrant-${process.pid}-${Date.now()}`;
const DAY_MS = 86_400_000;

let prisma: PrismaService;
const created = { users: [] as string[], addOns: [] as string[] };

const switchReader = {
  flags: async () => resolveAddOnRolloutFlags({ durableAccounting: true }, {}),
};

run('the operator grant of an add-on — PostgreSQL', () => {
  let service: AddOnPurchaseService;
  let cutover: EntitlementCutoverService;
  const enqueued: string[] = [];

  before(async () => {
    process.env.DATABASE_URL = testUrl;
    process.env.DATABASE_POOL_SIZE = '6';
    prisma = new PrismaService();
    await prisma.$connect();
    const events = { info: () => undefined, warn: () => undefined, error: () => undefined, emit: () => undefined };
    const terms = new SubscriptionTermService();
    const projection = new EffectiveProjectionService();
    const entitlements = new AddOnEntitlementService();
    cutover = new EntitlementCutoverService(prisma, terms, projection);
    const fulfilment = new PaymentSubscriptionMutationService(
      prisma,
      events as never,
      entitlements,
      projection,
      terms,
      {} as never,
      cutover,
      switchReader as never,
    );
    service = new AddOnPurchaseService(
      prisma,
      new PricingService(),
      {
        createCheckout: async () => {
          throw new Error('a grant never reaches a provider');
        },
      } as never,
      fulfilment,
      { enqueue: async (id: string) => void enqueued.push(id) } as never,
      { getInternalPlatformPolicy: async () => ({ accessMode: 'PURCHASE_BLOCKED', defaultCurrency: 'RUB' }) } as never,
      {
        evaluate: () => {
          throw new Error('the access mode is not asked for a grant');
        },
      } as never,
      events as never,
      terms,
      switchReader as never,
    );
  });

  after(async () => {
    if (prisma === undefined) return;
    await removeDurableFixtures(prisma, created.users).catch((error: unknown) => {
      console.error('operator grant cleanup failed', error);
    });
    await prisma.addOn.deleteMany({ where: { id: { in: created.addOns } } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  async function fixture(tag: string): Promise<{ subscriptionId: string; addOnId: string }> {
    const userId = `${prefix}-${tag}-user`;
    await prisma.user.create({ data: { id: userId, referralCode: `${userId}-ref`, name: userId } });
    created.users.push(userId);
    const subscription = await prisma.subscription.create({
      data: {
        userId,
        status: SubscriptionStatus.ACTIVE,
        planSnapshot: {
          id: `${prefix}-plan`,
          name: 'Monthly',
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
        createdAt: new Date(Date.now() - 10 * DAY_MS),
        startedAt: new Date(Date.now() - 10 * DAY_MS),
        expiresAt: new Date(Date.now() + 20 * DAY_MS),
      },
      select: { id: true },
    });
    const entered = await prisma.$transaction((tx) => cutover.ensureTermInTransaction(tx, subscription.id));
    assert.equal(entered.outcome, 'CREATED', 'fixture: in the term model');
    const addOnId = `${prefix}-${tag}-addon`;
    // No price at all: a grant needs none.
    await prisma.addOn.create({ data: { id: addOnId, name: '+50 GB', type: AddOnType.EXTRA_TRAFFIC, value: 50 } });
    created.addOns.push(addOnId);
    return { subscriptionId: subscription.id, addOnId };
  }

  it('becomes an ACTIVE entitlement sourced by an OPERATOR_GRANT row at 0, activated by the operator', async () => {
    const { subscriptionId, addOnId } = await fixture('one');
    const result = await service.grantByOperator({
      subscriptionId,
      addOnId,
      idempotencyKey: `${prefix}-key-one`,
      adminId: 'admin-7',
      audience: CabinetView.all(),
    });
    assert.equal(result.fulfilled, true);
    assert.equal(result.replayed, false);

    const source = await prisma.transaction.findUniqueOrThrow({ where: { paymentId: result.paymentId } });
    assert.equal(source.gatewayType, 'OPERATOR_GRANT');
    assert.equal(source.status, 'COMPLETED');
    assert.equal(source.amount.toString(), '0');
    assert.equal(source.subscriptionId, subscriptionId, 'stamped by the fulfilment, as for a purchase');
    assert.notEqual(source.fulfilledAt, null);

    const entitlement = await prisma.addOnEntitlement.findFirstOrThrow({
      where: { sourceTransactionId: source.id },
      include: { events: true },
    });
    assert.equal(entitlement.state, 'ACTIVE');
    assert.equal(entitlement.totalAmount.toString(), '0');
    const activation = entitlement.events.find((event) => event.toState === 'ACTIVE');
    assert.equal(activation?.actorType, 'ADMIN');
    assert.equal(activation?.actorId, 'admin-7');
    assert.equal(activation?.reason, 'OPERATOR_GRANT_ACTIVATION');

    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscriptionId } });
    assert.equal(row.trafficLimit, 150, 'raised exactly as a purchase raises it');
    assert.ok(enqueued.length > 0, 'a Remnawave sync was queued');
  });

  it('two clicks with the same key at once grant once', async () => {
    const { subscriptionId, addOnId } = await fixture('race');
    const ask = () =>
      service.grantByOperator({
        subscriptionId,
        addOnId,
        idempotencyKey: `${prefix}-key-race`,
        adminId: 'admin-7',
        audience: CabinetView.all(),
      });
    const answers = await Promise.allSettled([ask(), ask(), ask()]);
    const fulfilled = answers.filter((answer) => answer.status === 'fulfilled');
    assert.ok(fulfilled.length >= 1, JSON.stringify(answers.map((answer) => answer.status)));

    const rows = await prisma.transaction.findMany({
      where: { subscriptionId, gatewayType: 'OPERATOR_GRANT' },
    });
    assert.equal(rows.length, 1, 'one row');
    const entitlements = await prisma.addOnEntitlement.count({ where: { subscriptionId } });
    assert.equal(entitlements, 1, 'one entitlement');
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: subscriptionId } });
    assert.equal(row.trafficLimit, 150, 'raised once');
  });
});

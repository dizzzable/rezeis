import 'reflect-metadata';

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import {
  Currency,
  PaymentGatewayType,
  PlanAvailability,
  Prisma,
  ProviderSubscriptionStatus,
  PurchaseType,
  SyncAction,
  SyncJobStatus,
  TransactionStatus,
} from '@prisma/client';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { EVENT_TYPES } from '../src/common/services/system-events.service';
import { AddOnEntitlementService } from '../src/modules/add-on-entitlements/services/add-on-entitlement.service';
import { EffectiveProjectionService } from '../src/modules/add-on-entitlements/services/effective-projection.service';
import { SubscriptionTermService } from '../src/modules/add-on-entitlements/services/subscription-term.service';
import { PaymentSubscriptionMutationService } from '../src/modules/payments/services/payment-subscription-mutation.service';
import { PROVIDER_SUBSCRIPTION_SNAPSHOT_KEY } from '../src/modules/payments/utils/provider-subscription-terms.util';
import { isTrialConversionSnapshot } from '../src/modules/payments/utils/trial-conversion.util';
import { removeDurableFixtures } from './helpers/durable-rows-cleanup';

/**
 * A NEW invoice drafted BEFORE the customer was given a trial, paid after it.
 *
 * The checkout refuses NEW/ADDITIONAL while the buyer holds a convertible
 * trial (`TRIAL_UPGRADE_REQUIRED`, `payments-transactions.service.ts`): the
 * purchase converts that trial instead of creating a second subscription. An
 * invoice created before the trial existed never met the guard. Paid later, it
 * used to be fulfilled as a plain NEW purchase — a second subscription and a
 * second Remnawave profile beside the trial. The customer paid for a plan, the
 * cabinet kept showing the trial, and when the trial's hours ran out the paid
 * plan sat unused on a row the customer never saw.
 *
 * What is held here: the payment is fulfilled as the conversion it would have
 * been drafted as. One subscription (the trial, `isTrial` cleared, on the paid
 * plan, its term counted from the payment), one sync job — an UPDATE of the
 * profile the customer already uses, never a CREATE of a second one — and the
 * payment itself recorded as an UPGRADE naming that subscription. A payment
 * with no trial to convert still creates a subscription, as before.
 *
 * Skipped without TEST_DATABASE_URL, like every live spec.
 */

const testUrl = process.env.TEST_DATABASE_URL;
const run = testUrl === undefined ? describe.skip : describe;
const prefix = `tnd-${process.pid}-${Date.now()}`;
const DAY_MS = 24 * 60 * 60 * 1000;

interface Emitted {
  readonly severity: 'INFO' | 'WARNING' | 'ERROR';
  readonly type: string;
  readonly message: string;
  readonly metadata: Record<string, unknown>;
}

let prisma: PrismaService;
let fulfilment: PaymentSubscriptionMutationService;
const events: Emitted[] = [];
const created = { plans: [] as string[], users: [] as string[] };
let counter = 0;
const next = (): number => ++counter;

async function createPlan(): Promise<string> {
  const id = `${prefix}-plan-${next()}`;
  await prisma.plan.create({
    data: {
      id,
      name: id,
      orderIndex: 200_000 + next(),
      trafficLimit: 100,
      deviceLimit: 3,
      internalSquads: [],
      externalSquad: null,
      trafficLimitStrategy: 'NO_RESET',
      durations: { create: [{ days: 30, prices: { create: [{ currency: 'RUB', price: '199' }] } }] },
    },
  });
  created.plans.push(id);
  return id;
}

async function createUser(): Promise<string> {
  const id = `${prefix}-user-${next()}`;
  await prisma.user.create({ data: { id, referralCode: `${id}-ref`, name: id } });
  created.users.push(id);
  return id;
}

/** The trial the customer was given while the invoice was waiting to be paid. */
async function createTrialSubscription(userId: string, planId: string): Promise<string> {
  const trial = await prisma.subscription.create({
    data: {
      userId,
      status: 'ACTIVE',
      isTrial: true,
      planSnapshot: {
        id: planId,
        name: planId,
        availability: PlanAvailability.ALL,
        selectedDurationDays: 3,
      } as Prisma.InputJsonValue,
      trafficLimit: 100,
      deviceLimit: 3,
      internalSquads: [],
      externalSquad: null,
      remnawaveId: `rz_${prefix}_sub_${next()}`,
      startedAt: new Date(Date.now() - 30 * 60 * 1000),
      expiresAt: new Date(Date.now() + 3 * DAY_MS),
    },
    select: { id: true },
  });
  return trial.id;
}

/**
 * A NEW invoice as the checkout wrote it while the buyer had no trial: no
 * `convertsTrial` in the snapshot, no subscription named (that row does not
 * exist yet), PENDING until the provider reports the money.
 */
async function createNewDraft(
  userId: string,
  planId: string,
  options: { readonly providerSubscription?: boolean } = {},
): Promise<{ readonly id: string; readonly paymentId: string }> {
  const paymentId = `${prefix}-pay-${next()}`;
  const draft = await prisma.transaction.create({
    data: {
      paymentId,
      userId,
      subscriptionId: null,
      status: TransactionStatus.PENDING,
      purchaseType: PurchaseType.NEW,
      channel: 'WEB',
      gatewayType: PaymentGatewayType.PLATEGA,
      currency: Currency.RUB,
      amount: new Prisma.Decimal('199'),
      planSnapshot: {
        ...(options.providerSubscription === true
          ? {
              [PROVIDER_SUBSCRIPTION_SNAPSHOT_KEY]: {
                unit: 'month',
                count: 1,
                amount: 199,
                durationDays: 30,
                planId,
                subscriptionId: null,
              },
            }
          : {}),
        id: planId,
        name: planId,
        availability: PlanAvailability.ALL,
        tag: null,
        type: 'BOTH',
        trafficLimit: 100,
        deviceLimit: 3,
        trafficLimitStrategy: 'NO_RESET',
        selectedDurationDays: 30,
        purchaseType: PurchaseType.NEW,
        snapshotSource: 'ADMIN_TRANSACTION_DRAFT',
      } as Prisma.InputJsonValue,
    },
    select: { id: true, paymentId: true },
  });
  return draft;
}

/** The provider reports the money: the reconciler hands the stored row to fulfilment. */
async function pay(draft: { readonly id: string }): Promise<void> {
  await fulfilment.applyCompletedTransaction(
    await prisma.transaction.findUniqueOrThrow({ where: { id: draft.id } }),
  );
}

function completionsFor(paymentId: string): Emitted[] {
  return events.filter(
    (event) => event.type === EVENT_TYPES.PAYMENT_COMPLETED && event.metadata['paymentId'] === paymentId,
  );
}

run('a NEW invoice paid after a trial was issued converts the trial on PostgreSQL', () => {
  before(async () => {
    process.env.DATABASE_URL = testUrl;
    process.env.DATABASE_POOL_SIZE = '4';
    prisma = new PrismaService();
    await prisma.$connect();

    const record =
      (severity: Emitted['severity']) =>
      (type: string, _category: string, message: string, metadata: Record<string, unknown> = {}) => {
        events.push({ severity, type, message, metadata });
      };
    const systemEvents = { info: record('INFO'), warn: record('WARNING'), error: record('ERROR'), emit: () => undefined };
    fulfilment = new PaymentSubscriptionMutationService(
      prisma,
      systemEvents as never,
      new AddOnEntitlementService(),
      new EffectiveProjectionService(),
      new SubscriptionTermService(),
      {} as never,
    );
  });

  after(async () => {
    if (prisma === undefined) return;
    await prisma.providerSubscription.deleteMany({
      where: { providerSubscriptionId: { startsWith: prefix } },
    });
    // Terms, projections and the rest of the term model's rows go in the order
    // their foreign keys allow; sync jobs go with their subscriptions (cascade).
    await removeDurableFixtures(prisma, created.users);
    await prisma.plan.deleteMany({ where: { id: { in: created.plans } } });
    await prisma.$disconnect();
  });

  it('one subscription: the trial itself, on the paid plan, its term from the payment, one UPDATE job', async () => {
    const planId = await createPlan();
    const userId = await createUser();
    const trialId = await createTrialSubscription(userId, planId);
    const draft = await createNewDraft(userId, planId);
    const paidAt = Date.now();

    await pay(draft);

    // 1. The trial was converted, not joined by a second subscription.
    const subscriptions = await prisma.subscription.findMany({
      where: { userId },
      select: { id: true, isTrial: true, status: true, planSnapshot: true, expiresAt: true, remnawaveId: true },
    });
    assert.equal(subscriptions.length, 1, 'the paid plan converts the trial instead of creating a second subscription');
    const converted = subscriptions[0]!;
    assert.equal(converted.id, trialId);
    assert.equal(converted.isTrial, false, 'the trial flag is cleared — the customer is on a paid plan');
    assert.equal(converted.status, 'ACTIVE');
    assert.equal((converted.planSnapshot as Record<string, unknown>)['id'], planId, 'the purchased plan is the subscription plan');
    assert.ok(
      converted.remnawaveId?.startsWith('rz_'),
      'the subscription keeps the profile the customer already uses',
    );
    assert.equal(
      Math.round(((converted.expiresAt?.getTime() ?? 0) - paidAt) / DAY_MS),
      30,
      'the paid term starts at the payment',
    );

    // 2. The existing profile is updated, never replaced by a second one.
    const jobs = await prisma.profileSyncJob.findMany({ where: { subscriptionId: trialId } });
    assert.equal(jobs.length, 1, 'one sync job for the one subscription');
    assert.equal(jobs[0]!.action, SyncAction.UPDATE, 'the trial profile is updated, not a second profile created');
    assert.equal(jobs[0]!.status, SyncJobStatus.PENDING);

    // 3. The payment is recorded as the conversion it became.
    const applied = await prisma.transaction.findUniqueOrThrow({ where: { id: draft.id } });
    assert.equal(applied.status, TransactionStatus.COMPLETED);
    assert.equal(applied.fulfilledAt !== null, true);
    assert.equal(applied.purchaseType, PurchaseType.UPGRADE, 'the payment says what it did');
    assert.equal(applied.subscriptionId, trialId, 'the payment names the converted trial');
    assert.equal(isTrialConversionSnapshot(applied.planSnapshot), true, 'the row carries the conversion mark');

    // 4. What the operator reads is a conversion, not a second sale.
    const completions = completionsFor(draft.paymentId);
    assert.equal(completions.length, 1);
    assert.equal(completions[0]!.metadata['purchaseType'], PurchaseType.UPGRADE);
    assert.equal(completions[0]!.metadata['subscriptionId'], trialId);
  });

  it('a provider subscription this payment signed up renews the converted trial, not a phantom second one', async () => {
    const planId = await createPlan();
    const userId = await createUser();
    const trialId = await createTrialSubscription(userId, planId);
    const draft = await createNewDraft(userId, planId, { providerSubscription: true });
    const providerSubscription = await prisma.providerSubscription.create({
      data: {
        userId,
        gatewayType: PaymentGatewayType.PLATEGA,
        providerSubscriptionId: `${prefix}-psub-${next()}`,
        status: ProviderSubscriptionStatus.ACTIVE,
        subscriptionId: null,
        planId,
        durationDays: 30,
        amount: new Prisma.Decimal('199'),
        currency: Currency.RUB,
        intervalUnit: 'month',
        intervalCount: 1,
        firstTransactionId: draft.id,
        consentVersion: 'provider-subscription-v1',
      },
      select: { id: true },
    });

    await pay(draft);

    const bound = await prisma.providerSubscription.findUniqueOrThrow({ where: { id: providerSubscription.id } });
    assert.equal(bound.subscriptionId, trialId, 'the autopay was bound to the subscription that was converted');
    assert.equal(
      await prisma.subscription.count({ where: { userId } }),
      1,
      'and no second subscription was created to bind it to',
    );
  });

  it('without a trial the NEW purchase still creates its subscription, as before', async () => {
    const planId = await createPlan();
    const userId = await createUser();
    const draft = await createNewDraft(userId, planId);
    const paidAt = Date.now();

    await pay(draft);

    const subscriptions = await prisma.subscription.findMany({
      where: { userId },
      select: { id: true, isTrial: true, expiresAt: true, remnawaveId: true },
    });
    assert.equal(subscriptions.length, 1);
    const createdSubscription = subscriptions[0]!;
    assert.equal(createdSubscription.isTrial, false, 'a regular plan is not a trial');
    assert.equal(createdSubscription.remnawaveId, null, 'the profile does not exist yet');
    assert.equal(
      Math.round(((createdSubscription.expiresAt?.getTime() ?? 0) - paidAt) / DAY_MS),
      30,
      'the term starts at the payment',
    );

    const applied = await prisma.transaction.findUniqueOrThrow({ where: { id: draft.id } });
    assert.equal(applied.status, TransactionStatus.COMPLETED);
    assert.equal(applied.purchaseType, PurchaseType.NEW, 'nothing was converted');
    assert.equal(applied.subscriptionId, createdSubscription.id, 'the payment names the subscription it created');
    assert.equal(isTrialConversionSnapshot(applied.planSnapshot), false);

    const jobs = await prisma.profileSyncJob.findMany({ where: { subscriptionId: createdSubscription.id } });
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0]!.action, SyncAction.CREATE, 'a new subscription still needs its profile created');
  });
});

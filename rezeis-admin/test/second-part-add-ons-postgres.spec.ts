import 'reflect-metadata';

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { Prisma, SubscriptionStatus, SubscriptionTermStatus } from '@prisma/client';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { AddOnEntitlementService } from '../src/modules/add-on-entitlements/services/add-on-entitlement.service';
import { EffectiveProjectionService } from '../src/modules/add-on-entitlements/services/effective-projection.service';
import { EntitlementBoundaryService } from '../src/modules/add-on-entitlements/services/entitlement-boundary.service';
import { EntitlementCutoverService } from '../src/modules/add-on-entitlements/services/entitlement-cutover.service';
import { SubscriptionTermService } from '../src/modules/add-on-entitlements/services/subscription-term.service';
import { TrafficResetService } from '../src/modules/add-ons/services/traffic-reset.service';
import { AddOnRefundService } from '../src/modules/payments/services/addon-refund.service';
import { PaymentSubscriptionMutationService } from '../src/modules/payments/services/payment-subscription-mutation.service';
import { AdminUserSubscriptionsController } from '../src/modules/users/controllers/admin-user-subscriptions.controller';
import { removeDurableFixtures } from './helpers/durable-rows-cleanup';
import { realTermHooks } from './helpers/term-model-hooks';
import { at, createPlan, GIB, newUser, termModelFixtures, type TermModelFixtures } from './helpers/term-model-fixtures';

/**
 * ADD-ONS FOR THE SECOND PART OF A SUBSCRIPTION — on PostgreSQL, through the
 * real fulfilment, the real projection, the real boundary sweep, the real
 * refund, the real renewal and the real Users-page route (23.11.2026).
 *
 * A subscription of two parts holds two traffic limits: `trafficLimit` and
 * `secondTrafficLimit`. Traffic bought for the second part raises the second
 * and only the second — as an entitlement the ledger sums apart, or as the raw
 * increment when the ledger is off — and its end, its refund and a renewal each
 * leave the two limits what they should be. The doubles of the unit specs
 * cannot say whether the columns, the migration's backfill and the projection's
 * own mirror agree with one another; this can.
 *
 * Skipped without TEST_DATABASE_URL; listed in the PostgreSQL job of ci.yml.
 */

const testUrl = process.env.TEST_DATABASE_URL;
const run = testUrl === undefined ? describe.skip : describe;
const FLAGS = ['ADDON_ENTITLEMENT_SHADOW', 'ADDON_ENTITLEMENT_DIRECT_PURCHASE', 'ADDON_DEVICE_CLEANUP_AUTO'] as const;
const LEDGER = ['ADDON_ENTITLEMENT_SHADOW', 'ADDON_ENTITLEMENT_DIRECT_PURCHASE'] as const;
const REQUEST = { headers: {}, ip: '10.0.0.10', socket: { remoteAddress: null } } as never;

const part = (trafficLimit: number | null, squad = 'squad-bypass') => ({
  internalSquads: [squad],
  trafficLimit,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary',
});

let prisma: PrismaService;
let fx: TermModelFixtures;
let fulfilment: PaymentSubscriptionMutationService;
let boundary: EntitlementBoundaryService;
let refunds: AddOnRefundService;
let editor: AdminUserSubscriptionsController;
let adminId = '';
const terms = new SubscriptionTermService();
const projections = new EffectiveProjectionService();
const addOnCatalog: string[] = [];

type Owner = { readonly userId: string; readonly subscriptionId: string };

async function withFlags<T>(flags: readonly string[], body: () => Promise<T>): Promise<T> {
  const previous = FLAGS.map((flag) => [flag, process.env[flag]] as const);
  for (const flag of FLAGS) process.env[flag] = 'false';
  for (const flag of flags) process.env[flag] = 'true';
  try {
    return await body();
  } finally {
    for (const [flag, value] of previous) {
      if (value === undefined) delete process.env[flag];
      else process.env[flag] = value;
    }
  }
}

/** A plan of two parts: 100 GB on its own servers, `secondLimit` on the second part's. */
async function twoPartPlan(secondLimit: number | null = 50): Promise<string> {
  const planId = await createPlan(fx, { trafficLimit: 100, deviceLimit: 3 });
  await prisma.plan.update({ where: { id: planId }, data: { secondPart: part(secondLimit) as Prisma.InputJsonValue } });
  return planId;
}

/** A subscription of that plan as a purchase leaves it, both profiles linked; in the term model when asked. */
async function subscriptionOfTwoParts(planId: string, options: { readonly inModel: boolean; readonly expiresAt?: Date }): Promise<Owner> {
  const userId = await newUser(fx);
  const panelId = 870_000 + fx.next();
  const subscription = await prisma.subscription.create({
    data: {
      userId,
      status: SubscriptionStatus.ACTIVE,
      planSnapshot: {
        id: planId,
        name: planId,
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
      secondPart: part(50) as Prisma.InputJsonValue,
      secondTrafficLimit: 50,
      remnawaveId: String(panelId),
      remnawavePanelId: panelId,
      secondRemnawaveId: String(panelId + 500_000),
      createdAt: at(-10),
      startedAt: at(-10),
      expiresAt: options.expiresAt ?? at(20),
    },
    select: { id: true },
  });
  if (options.inModel) {
    const cutover = new EntitlementCutoverService(prisma, terms, projections);
    const entered = await prisma.$transaction((tx) => cutover.ensureTermInTransaction(tx, subscription.id));
    assert.equal(entered.outcome, 'CREATED');
  }
  return { userId, subscriptionId: subscription.id };
}

/** Extra traffic paid for, for a part, through the real fulfilment. Returns the payment as it stands after it. */
async function buyTraffic(owner: Owner, gb: number, targetPart: 'primary' | 'secondary') {
  const addOnId = `${fx.prefix}-addon-${fx.next()}`;
  await prisma.addOn.create({
    data: { id: addOnId, name: addOnId, type: 'EXTRA_TRAFFIC', value: gb, lifetime: 'UNTIL_SUBSCRIPTION_END' },
  });
  addOnCatalog.push(addOnId);
  const transaction = await prisma.transaction.create({
    data: {
      paymentId: `${fx.prefix}-pay-${fx.next()}`,
      userId: owner.userId,
      subscriptionId: null,
      status: 'COMPLETED',
      purchaseType: 'ADDITIONAL',
      channel: 'WEB',
      gatewayType: 'PLATEGA',
      currency: 'RUB',
      amount: new Prisma.Decimal('99'),
      planSnapshot: {
        snapshotSource: 'ADDON_PURCHASE',
        addOnId,
        addOnType: 'EXTRA_TRAFFIC',
        addOnValue: gb,
        name: addOnId,
        targetSubscriptionId: owner.subscriptionId,
        purchaseType: 'ADDITIONAL',
        gatewayType: 'PLATEGA',
        amount: '99',
        currency: 'RUB',
        contractVersion: 2,
        addOnRevision: 1,
        lifetime: 'UNTIL_SUBSCRIPTION_END',
        sourceLineKey: targetPart === 'secondary' ? `${addOnId}:secondary` : addOnId,
        targetPart,
      } as Prisma.InputJsonValue,
    },
  });
  await fulfilment.applyCompletedTransaction(transaction);
  return prisma.transaction.findUniqueOrThrow({ where: { id: transaction.id } });
}

async function limits(owner: Owner): Promise<{ first: number | null; second: number | null }> {
  const row = await prisma.subscription.findUniqueOrThrow({
    where: { id: owner.subscriptionId },
    select: { trafficLimit: true, secondTrafficLimit: true },
  });
  return { first: row.trafficLimit, second: row.secondTrafficLimit };
}

async function projected(owner: Owner) {
  const row = await prisma.subscriptionEffectiveProjection.findUniqueOrThrow({ where: { subscriptionId: owner.subscriptionId } });
  return {
    first: row.desiredTrafficLimitBytes === null ? null : Number(row.desiredTrafficLimitBytes / GIB),
    firstAddOns: Number(row.activeTrafficContributionBytes / GIB),
    second: row.desiredSecondTrafficLimitBytes === null ? null : Number(row.desiredSecondTrafficLimitBytes / GIB),
    secondAddOns: Number(row.activeSecondTrafficContributionBytes / GIB),
  };
}

/** The add-on bought last ends a moment from now; the sweep a moment later expires it. */
async function expireLatestAddOn(owner: Owner): Promise<void> {
  const latest = await prisma.addOnEntitlement.findFirstOrThrow({
    where: { subscriptionId: owner.subscriptionId, state: 'ACTIVE' },
    orderBy: { createdAt: 'desc' },
  });
  const endsAt = new Date(Math.max(Date.now(), latest.scheduledActivationAt.getTime()) + 1_000);
  await prisma.addOnEntitlement.update({ where: { id: latest.id }, data: { expiresAt: endsAt } });
  await boundary.expireDueForSubscription(owner.subscriptionId, new Date(endsAt.getTime() + 1_000));
}

run('add-ons for the second part of a subscription — PostgreSQL', () => {
  before(async () => {
    process.env.DATABASE_URL = testUrl;
    process.env.DATABASE_POOL_SIZE = '4';
    for (const flag of FLAGS) process.env[flag] = 'false';
    prisma = new PrismaService();
    await prisma.$connect();
    fx = termModelFixtures(prisma, `sp2-${process.pid}-${Date.now()}`);
    const events = { info: () => undefined, warn: () => undefined, error: () => undefined, emit: () => undefined };
    fulfilment = new PaymentSubscriptionMutationService(prisma, events as never, new AddOnEntitlementService(), projections, terms, {} as never);
    boundary = new EntitlementBoundaryService(prisma, new AddOnEntitlementService(), terms, projections);
    refunds = new AddOnRefundService(prisma, new AddOnEntitlementService(), projections, { enqueue: async () => undefined } as never);
    editor = new AdminUserSubscriptionsController(
      prisma,
      {} as never,
      { enqueue: async () => undefined } as never,
      events as never,
      {} as never,
      {} as never,
      realTermHooks(prisma),
    );
    const admin = await prisma.adminUser.create({
      data: { login: `${fx.prefix}-admin`, loginNormalized: `${fx.prefix}-admin`, passwordHash: 'not-a-hash' },
      select: { id: true },
    });
    adminId = admin.id;
  });

  after(async () => {
    if (prisma === undefined) return;
    await prisma.adminAuditLog.deleteMany({ where: { adminUserId: adminId } }).catch(() => undefined);
    await prisma.subscriptionTrafficReset
      .deleteMany({ where: { subscription: { userId: { in: fx.users } } } })
      .catch(() => undefined);
    await removeDurableFixtures(prisma, fx.users).catch(() => undefined);
    await prisma.addOn.deleteMany({ where: { id: { in: addOnCatalog } } }).catch(() => undefined);
    await prisma.plan.deleteMany({ where: { id: { in: fx.plans } } }).catch(() => undefined);
    await prisma.adminUser.deleteMany({ where: { id: adminId } }).catch(() => undefined);
    await prisma.$disconnect();
  });

  it('the migration gives a second part already issued the limit its plan issued, and leaves an unlimited one unlimited', async () => {
    const sql = readFileSync(
      join(process.cwd(), 'prisma', 'migrations', '20261123130000_second_part_add_ons', 'migration.sql'),
      'utf8',
    );
    const backfill = /UPDATE "subscriptions"[\s\S]*?;/.exec(sql)?.[0];
    assert.ok(backfill !== undefined, 'the migration backfills the column');
    const plan = await twoPartPlan();
    const issued = await subscriptionOfTwoParts(plan, { inModel: false });
    const unlimited = await subscriptionOfTwoParts(plan, { inModel: false });
    // As the previous version left them: the snapshot, and no column.
    await prisma.subscription.update({ where: { id: issued.subscriptionId }, data: { secondTrafficLimit: null } });
    await prisma.subscription.update({
      where: { id: unlimited.subscriptionId },
      data: { secondPart: part(null) as Prisma.InputJsonValue, secondTrafficLimit: null },
    });

    // The migration's own statement, over these two rows only.
    const scoped = backfill.replace(
      'WHERE "second_part" IS NOT NULL',
      `WHERE "id" IN ('${issued.subscriptionId}', '${unlimited.subscriptionId}') AND "second_part" IS NOT NULL`,
    );
    assert.notEqual(scoped, backfill);
    await prisma.$executeRawUnsafe(scoped);

    assert.equal((await limits(issued)).second, 50);
    assert.equal((await limits(unlimited)).second, null);
  });

  it('ledger: traffic for the second part raises the second limit only, and its end takes exactly that off', async () => {
    const owner = await subscriptionOfTwoParts(await twoPartPlan(), { inModel: true });

    await withFlags(LEDGER, async () => {
      await buyTraffic(owner, 20, 'secondary');
      assert.deepEqual(await limits(owner), { first: 100, second: 70 });
      assert.deepEqual(await projected(owner), { first: 100, firstAddOns: 0, second: 70, secondAddOns: 20 });
      const entitlement = await prisma.addOnEntitlement.findFirstOrThrow({ where: { subscriptionId: owner.subscriptionId } });
      assert.deepEqual(entitlement.applicabilitySnapshot, { targetPart: 'secondary' });
      assert.equal(entitlement.state, 'ACTIVE');

      // One for the first part beside it: each limit holds its own.
      await buyTraffic(owner, 30, 'primary');
      assert.deepEqual(await limits(owner), { first: 130, second: 70 });
      assert.deepEqual(await projected(owner), { first: 130, firstAddOns: 30, second: 70, secondAddOns: 20 });

      // The first part's add-on ends: the second part is not touched.
      await expireLatestAddOn(owner);
      assert.deepEqual(await limits(owner), { first: 100, second: 70 });
      // The second part's ends.
      await expireLatestAddOn(owner);
    });

    assert.deepEqual(await limits(owner), { first: 100, second: 50 });
    assert.deepEqual(await projected(owner), { first: 100, firstAddOns: 0, second: 50, secondAddOns: 0 });
    // Each change was a push: the job the second profile's step rides on.
    const pushes = await prisma.profileSyncJob.count({ where: { subscriptionId: owner.subscriptionId, action: 'UPDATE' } });
    assert.ok(pushes >= 4, `expected a push per change, got ${pushes}`);
  });

  it('ledger: an operator\'s limit for the second part survives the add-on\'s end, less what the add-on added', async () => {
    const owner = await subscriptionOfTwoParts(await twoPartPlan(), { inModel: true });

    await withFlags(LEDGER, async () => {
      await buyTraffic(owner, 20, 'secondary');
      await editor.updateSubscription(owner.subscriptionId, { secondTrafficLimit: 120 }, { id: adminId } as never, REQUEST);
      assert.deepEqual(await limits(owner), { first: 100, second: 120 });
      await expireLatestAddOn(owner);
    });

    assert.deepEqual(await limits(owner), { first: 100, second: 100 }, 'the operator typed a total that held the add-on');
  });

  it('ledger: a refund of traffic bought for the second part reverses it and lowers the second limit', async () => {
    const owner = await subscriptionOfTwoParts(await twoPartPlan(), { inModel: true });

    await withFlags(LEDGER, async () => {
      const payment = await buyTraffic(owner, 20, 'secondary');
      assert.deepEqual(await limits(owner), { first: 100, second: 70 });

      const outcome = await refunds.endForRefund(payment, 'REFUND');

      assert.equal(outcome?.ended, true);
      const entitlement = await prisma.addOnEntitlement.findFirstOrThrow({ where: { sourceTransactionId: payment.id } });
      assert.equal(entitlement.state, 'REVERSED');
    });

    assert.deepEqual(await limits(owner), { first: 100, second: 50 });
    assert.deepEqual(await projected(owner), { first: 100, firstAddOns: 0, second: 50, secondAddOns: 0 });
  });

  it('columns: with the ledger off the second limit takes the raw increment, and its refund takes it back — once', async () => {
    const owner = await subscriptionOfTwoParts(await twoPartPlan(), { inModel: false });

    const payment = await withFlags([], () => buyTraffic(owner, 20, 'secondary'));
    assert.deepEqual(await limits(owner), { first: 100, second: 70 });
    assert.equal(await prisma.addOnEntitlement.count({ where: { subscriptionId: owner.subscriptionId } }), 0);

    const outcome = await withFlags([], () => refunds.endForRefund(payment, 'REFUND'));
    assert.equal(outcome?.ended, true);
    assert.deepEqual(outcome?.audit['addOnRefundLimit'], { column: 'secondTrafficLimit', from: 70, to: 50 });
    assert.deepEqual(await limits(owner), { first: 100, second: 50 });

    // The same refund again finds its stamp and lowers nothing more.
    const again = await withFlags([], async () =>
      refunds.endForRefund(await prisma.transaction.findUniqueOrThrow({ where: { id: payment.id } }), 'REFUND'),
    );
    assert.equal(again?.ended, true);
    assert.deepEqual(await limits(owner), { first: 100, second: 50 });
  });

  it('a renewal\'s term gives the subscription the second part its plan has now, with the live add-on of the second part kept', async () => {
    const plan = await twoPartPlan();
    const owner = await subscriptionOfTwoParts(plan, { inModel: true, expiresAt: at(1) });

    await withFlags(LEDGER, async () => {
      await buyTraffic(owner, 20, 'secondary');
      // The operator edits the plan: the second part is 80 GB on another squad.
      await prisma.plan.update({ where: { id: plan }, data: { secondPart: part(80, 'squad-new') as Prisma.InputJsonValue } });
      const renewal = await prisma.transaction.create({
        data: {
          paymentId: `${fx.prefix}-pay-${fx.next()}`,
          userId: owner.userId,
          subscriptionId: owner.subscriptionId,
          status: 'COMPLETED',
          purchaseType: 'RENEW',
          channel: 'WEB',
          gatewayType: 'PLATEGA',
          currency: 'RUB',
          amount: new Prisma.Decimal('299'),
          planSnapshot: { id: plan, selectedDurationDays: 30 } as Prisma.InputJsonValue,
        },
      });
      await fulfilment.applyCompletedTransaction(renewal);

      // At the payment: the part is the plan's, the limit the plan's plus the add-on.
      const paid = await prisma.subscription.findUniqueOrThrow({ where: { id: owner.subscriptionId } });
      assert.deepEqual(paid.secondPart, part(80, 'squad-new'));
      assert.equal(paid.secondTrafficLimit, 100);

      // The queued term records what it gives, and gives it when it starts.
      const queued = await prisma.subscriptionTerm.findFirstOrThrow({
        where: { subscriptionId: owner.subscriptionId, status: SubscriptionTermStatus.SCHEDULED },
      });
      assert.deepEqual((queued.planSnapshot as Record<string, unknown>)['secondPart'], part(80, 'squad-new'));
      await boundary.activateDueScheduledTerm(owner.subscriptionId, new Date(queued.startsAt.getTime() + 1_000));
    });

    const started = await prisma.subscription.findUniqueOrThrow({ where: { id: owner.subscriptionId } });
    assert.deepEqual(started.secondPart, part(80, 'squad-new'));
    assert.equal('secondPart' in (started.planSnapshot as Record<string, unknown>), false, 'never in the subscription\'s snapshot');
    // The add-on was sold until the end of the period it was bought in, which
    // is this term's start: it still counts until the sweep takes it off.
    assert.equal(started.secondTrafficLimit, 100, 'the plan\'s 80 and the add-on\'s 20');
    assert.deepEqual(await projected(owner), { first: 100, firstAddOns: 0, second: 100, secondAddOns: 20 });
    assert.equal(started.trafficLimit, 100);

    const addOn = await prisma.addOnEntitlement.findFirstOrThrow({ where: { subscriptionId: owner.subscriptionId } });
    assert.ok(addOn.expiresAt !== null);
    await withFlags(LEDGER, () =>
      boundary.expireDueForSubscription(owner.subscriptionId, new Date(addOn.expiresAt!.getTime() + 1_000)),
    );
    assert.deepEqual(await limits(owner), { first: 100, second: 80 }, 'its end leaves the plan\'s new limit');
  });

  it('a free reset records the part it zeroed, and the allowance is one for the term over both parts', async () => {
    const owner = await subscriptionOfTwoParts(await twoPartPlan(), { inModel: true });
    const addOnId = `${fx.prefix}-reset-${fx.next()}`;
    await prisma.addOn.create({ data: { id: addOnId, name: addOnId, type: 'RESET_TRAFFIC', value: 1, freeUsesPerTerm: 1 } });
    addOnCatalog.push(addOnId);
    const zeroed: number[] = [];
    const resets = new TrafficResetService(prisma, {
      resetTraffic: async (userId: number) => {
        zeroed.push(userId);
        return { kind: 'ok', data: {} };
      },
    } as never);
    const row = await prisma.subscription.findUniqueOrThrow({ where: { id: owner.subscriptionId } });

    const first = await resets.claimFree({ subscriptionId: owner.subscriptionId, addOnId, owner: { userId: owner.userId }, part: 'secondary' });
    const second = await resets.claimFree({ subscriptionId: owner.subscriptionId, addOnId, owner: { userId: owner.userId }, part: 'primary' });

    assert.deepEqual(first, { ok: true, reason: null });
    assert.equal(second.ok, false, 'one free reset a term, of either part');
    assert.deepEqual(zeroed, [Number(row.secondRemnawaveId)], 'the second profile, and never the first');
    const history = await prisma.subscriptionTrafficReset.findMany({ where: { subscriptionId: owner.subscriptionId } });
    assert.deepEqual(history.map((entry) => entry.part), ['secondary']);
  });
});

import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Prisma } from '@prisma/client';

import { resolveAddOnRolloutFlags } from '../src/modules/add-on-entitlements/add-on-rollout.config';
import {
  ADD_ON_GRANT_AUDIT_ACTION,
  AdminAddOnGrantsController,
} from '../src/modules/payments/controllers/admin-add-on-grants.controller';
import {
  AddOnPurchaseService,
  OPERATOR_GRANT_KEY_PREFIX,
} from '../src/modules/payments/services/addon-purchase.service';
import { providerRefundRecordRefusal } from '../src/modules/payments/services/payment-refund.service';
import { REQUIRE_PERMISSION_KEY } from '../src/modules/rbac/decorators/require-permission.decorator';
import { CabinetView } from '../src/modules/reiwa-peers/cabinet-capabilities';

/**
 * «ВЫДАТЬ ДОП. УСЛУГУ» — THE OPERATOR GRANTS AN ADD-ON (completeness C3).
 *
 * The user card could only QUOTE an add-on; giving one away meant editing the
 * raw limit, which leaves no entitlement, no end and nothing the ledger can
 * take back. The grant goes through the purchase's own path at price 0: the
 * checkout's guards (`resolveSale`), the purchase's marker, and the same
 * fulfilment (`applyCompletedTransaction`). These specs hold what differs —
 * no gateway, amount 0, the operator on the marker, idempotency on the
 * operator's key — and what must not: the cabinet's refusal codes for the
 * part of two.
 *
 * Prisma and the fulfilment are fakes here; the ledger path the fulfilment
 * takes is the purchase's and is covered by its own specs.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const GIB = 1024n * 1024n * 1024n;
const ENDS_AT = new Date(Date.now() + 20 * DAY_MS);
const STARTED_AT = new Date(Date.now() - 10 * DAY_MS);
const KEY = 'c0ffee00-1111-4222-8333-444455556666';

const PART = {
  internalSquads: ['squad-bypass'],
  trafficLimit: 50,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary',
};

interface World {
  readonly secondPart?: typeof PART;
  readonly blocked?: boolean;
  readonly status?: string;
  readonly addOnActive?: boolean;
  /** The fulfilment throws: nothing is committed. */
  readonly fulfilmentFails?: boolean;
}

interface StoredRow {
  id: string;
  paymentId: string;
  userId: string;
  status: string;
  fulfilledAt: Date | null;
  createdAt: Date;
  idempotencyKey: string | null;
  checkoutFingerprint: string | null;
  gatewayType: string;
  purchaseType: string;
  amount: Prisma.Decimal;
  currency: string;
  planSnapshot: Record<string, unknown>;
  channel: string;
}

function harness(world: World = {}) {
  const rows: StoredRow[] = [];
  const applied: string[] = [];
  const enqueued: string[] = [];
  const subscription = {
    id: 'sub-1',
    userId: 'user-1',
    status: world.status ?? 'ACTIVE',
    trafficLimit: 100,
    deviceLimit: 3,
    planSnapshot: { id: 'plan-a', trafficLimitStrategy: 'MONTH', trafficLimit: 100, deviceLimit: 3 },
    createdAt: STARTED_AT,
    expiresAt: ENDS_AT,
    remnawaveProfileCreatedAt: null,
    secondPart: world.secondPart ?? null,
    secondTrafficLimit: world.secondPart === undefined ? null : 50,
    secondRemnawaveId: world.secondPart === undefined ? null : '77',
    secondRemnawaveProfileCreatedAt: null,
  };
  const byId = (id: string): StoredRow | undefined => rows.find((row) => row.id === id);
  const prisma = {
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run({}),
    user: { findFirst: async () => ({ isBlocked: world.blocked === true }) },
    subscription: {
      findUnique: async (args: { where: { id: string } }) => (args.where.id === 'sub-1' ? subscription : null),
    },
    subscriptionTerm: {
      findFirst: async () => ({
        id: 'term-1',
        planId: 'plan-a',
        startsAt: STARTED_AT,
        endsAt: ENDS_AT,
        baseTrafficLimitBytes: 100n * GIB,
        baseDeviceLimit: 3,
        trafficResetStrategy: 'MONTH',
        resetAnchorAt: STARTED_AT,
      }),
    },
    subscriptionEffectiveProjection: { findUnique: async () => null },
    addOn: {
      findUnique: async (args: { where: { id: string } }) =>
        args.where.id === 'addon-1'
          ? {
              id: 'addon-1',
              revision: 3,
              name: '+50 ГБ',
              type: 'EXTRA_TRAFFIC',
              value: 50,
              lifetime: 'UNTIL_SUBSCRIPTION_END',
              isActive: world.addOnActive !== false,
              applicablePlanIds: [] as string[],
              // No price in the default currency on purpose: a grant needs none.
              prices: [] as unknown[],
            }
          : null,
    },
    transaction: {
      findFirst: async (args: { where: { userId: string; idempotencyKey: string } }) =>
        rows.find((row) => row.userId === args.where.userId && row.idempotencyKey === args.where.idempotencyKey) ??
        null,
      create: async (args: { data: Record<string, unknown> }) => {
        const data = args.data;
        if (rows.some((row) => row.userId === data['userId'] && row.idempotencyKey === data['idempotencyKey'])) {
          throw new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' });
        }
        const row: StoredRow = {
          id: `tx-${rows.length + 1}`,
          paymentId: `pay-${rows.length + 1}`,
          createdAt: new Date(),
          fulfilledAt: null,
          userId: data['userId'] as string,
          status: data['status'] as string,
          idempotencyKey: data['idempotencyKey'] as string,
          checkoutFingerprint: data['checkoutFingerprint'] as string,
          gatewayType: data['gatewayType'] as string,
          purchaseType: data['purchaseType'] as string,
          amount: new Prisma.Decimal(data['amount'] as string),
          currency: data['currency'] as string,
          planSnapshot: data['planSnapshot'] as Record<string, unknown>,
          channel: data['channel'] as string,
        };
        rows.push(row);
        return { id: row.id, checkoutFingerprint: row.checkoutFingerprint };
      },
      updateMany: async (args: {
        where: { id: string; status?: string; fulfilledAt?: null };
        data: { fulfilledAt?: Date | null; status?: string };
      }) => {
        const row = byId(args.where.id);
        if (row === undefined) return { count: 0 };
        if (args.where.status !== undefined && row.status !== args.where.status) return { count: 0 };
        if ('fulfilledAt' in args.where && row.fulfilledAt !== null) return { count: 0 };
        if ('fulfilledAt' in args.data) row.fulfilledAt = args.data.fulfilledAt ?? null;
        if (args.data.status !== undefined) row.status = args.data.status;
        return { count: 1 };
      },
      findUniqueOrThrow: async (args: { where: { id: string } }) => {
        const row = byId(args.where.id);
        if (row === undefined) throw new Error('not found');
        return { ...row };
      },
    },
  };
  const service = new AddOnPurchaseService(
    prisma as never,
    { buildSnapshot: (input: { amount: string }) => ({ price: input.amount === '0' ? '0.00' : input.amount }) } as never,
    {
      createCheckout: async () => {
        throw new Error('a grant never reaches a provider');
      },
    } as never,
    {
      applyCompletedTransaction: async (transaction: { id: string }) => {
        if (world.fulfilmentFails === true) throw new Error('fulfilment failed before commit');
        applied.push(transaction.id);
        return { syncJobs: [{ id: `sync-${transaction.id}` }] };
      },
    } as never,
    { enqueue: async (id: string) => void enqueued.push(id) } as never,
    {
      getInternalPlatformPolicy: async () => ({ accessMode: 'PURCHASE_BLOCKED', defaultCurrency: 'RUB' }),
    } as never,
    // A sale under «Покупки закрыты» would be refused here; a grant never asks.
    {
      evaluate: () => {
        throw new Error('the access mode is not asked for a grant');
      },
    } as never,
    { info: () => undefined, warn: () => undefined, error: () => undefined, emit: () => undefined } as never,
    { alignTailToExpiryInTransaction: async () => ({ outcome: 'NOT_IN_MODEL' }) } as never,
    { flags: async () => resolveAddOnRolloutFlags({}, {}) } as never,
  );
  const grant = (input: { targetPart?: 'primary' | 'secondary'; key?: string; addOnId?: string } = {}) =>
    service.grantByOperator({
      subscriptionId: 'sub-1',
      addOnId: input.addOnId ?? 'addon-1',
      idempotencyKey: input.key ?? KEY,
      adminId: 'admin-7',
      audience: CabinetView.all(),
      ...(input.targetPart === undefined ? {} : { targetPart: input.targetPart }),
    });
  return { service, grant, rows, applied, enqueued, prisma };
}

function refusedWith(status: number, code: string): (error: unknown) => boolean {
  return (error: unknown) => {
    const refusal = error as { getStatus?: () => number; getResponse?: () => unknown };
    const body = refusal.getResponse?.() as { code?: unknown } | undefined;
    return refusal.getStatus?.() === status && body?.code === code;
  };
}

describe('the operator grant of an add-on', () => {
  it('writes the purchase marker at amount 0, no gateway, completed, and runs the purchase fulfilment once', async () => {
    const { grant, rows, applied, enqueued } = harness();
    const result = await grant();

    assert.equal(rows.length, 1);
    const row = rows[0];
    assert.equal(row.gatewayType, 'OPERATOR_GRANT');
    assert.equal(row.status, 'COMPLETED');
    assert.equal(row.purchaseType, 'ADDITIONAL');
    assert.equal(row.amount.toString(), '0');
    assert.equal(row.currency, 'RUB');
    assert.equal(row.idempotencyKey, `${OPERATOR_GRANT_KEY_PREFIX}${KEY}`);
    // The marker the fulfilment reads to raise the limit: the purchase's own.
    assert.equal(row.planSnapshot['snapshotSource'], 'ADDON_PURCHASE');
    assert.equal(row.planSnapshot['addOnId'], 'addon-1');
    assert.equal(row.planSnapshot['targetSubscriptionId'], 'sub-1');
    // The lifetime SOLD, not the catalogue row's: traffic on a plan that resets,
    // with every stage switch on, is «до сброса» — for a grant as for a sale.
    assert.equal(row.planSnapshot['lifetime'], 'UNTIL_NEXT_RESET');
    assert.equal(row.planSnapshot['sourceLineKey'], 'addon-1');
    assert.deepEqual(row.planSnapshot['operatorGrant'], { adminId: 'admin-7' });

    assert.deepEqual(applied, ['tx-1']);
    assert.deepEqual(enqueued, ['sync-tx-1']);
    assert.notEqual(row.fulfilledAt, null);
    assert.equal(result.replayed, false);
    assert.equal(result.fulfilled, true);
    assert.equal(result.checkoutUrl, null);
    assert.equal(result.paymentId, 'pay-1');
  });

  it('replays the same key without a second row or a second fulfilment', async () => {
    const { grant, rows, applied } = harness();
    await grant();
    const again = await grant();
    assert.equal(rows.length, 1);
    assert.deepEqual(applied, ['tx-1']);
    assert.equal(again.replayed, true);
    assert.equal(again.paymentId, 'pay-1');
  });

  it('refuses the same key for a different grant', async () => {
    const { grant } = harness({ secondPart: PART });
    await grant({ targetPart: 'primary' });
    await assert.rejects(() => grant({ targetPart: 'secondary' }), refusedWith(409, 'IDEMPOTENCY_KEY_CONFLICT'));
  });

  it('refuses a request without a usable key, before anything is read', async () => {
    const { grant, rows } = harness();
    for (const key of ['', 'short', 'has spaces in it', 'x'.repeat(129)]) {
      await assert.rejects(() => grant({ key }), refusedWith(400, 'OPERATOR_GRANT_KEY_REQUIRED'), key);
    }
    assert.equal(rows.length, 0);
  });

  it('asks the part of two exactly like the cabinet: required when both can, inferred never', async () => {
    const { grant, rows } = harness({ secondPart: PART });
    await assert.rejects(() => grant(), refusedWith(400, 'ADDON_TARGET_PART_REQUIRED'));
    assert.equal(rows.length, 0, 'refused before any row');

    const result = await grant({ targetPart: 'secondary' });
    assert.equal(result.targetPart, 'secondary');
    assert.equal(rows[0].planSnapshot['targetPart'], 'secondary');
    assert.equal(rows[0].planSnapshot['sourceLineKey'], 'addon-1:secondary');
  });

  it('refuses `secondary` on a subscription of one part with the cabinet code', async () => {
    const { grant } = harness();
    await assert.rejects(() => grant({ targetPart: 'secondary' }), refusedWith(400, 'ADDON_TARGET_PART_UNAVAILABLE'));
  });

  it('fails closed: a blocked subscriber, an inactive subscription, an archived add-on, an unknown subscription', async () => {
    await assert.rejects(() => harness({ blocked: true }).grant(), refusedWith(403, 'USER_BLOCKED'));
    await assert.rejects(() => harness({ status: 'EXPIRED' }).grant(), /active subscription/);
    await assert.rejects(() => harness({ addOnActive: false }).grant(), /Add-on not found/);
    const { service } = harness();
    await assert.rejects(
      () =>
        service.grantByOperator({
          subscriptionId: 'nope',
          addOnId: 'addon-1',
          idempotencyKey: KEY,
          adminId: 'admin-7',
          audience: CabinetView.all(),
        }),
      /Subscription not found/,
    );
  });

  it('a fulfilment that fails marks the grant FAILED, so neither a replay nor the sweep gives it later', async () => {
    const { grant, rows } = harness({ fulfilmentFails: true });
    await assert.rejects(() => grant(), /fulfilment failed/);
    assert.equal(rows[0].status, 'FAILED');
    assert.equal(rows[0].fulfilledAt, null);
    await assert.rejects(() => grant(), refusedWith(409, 'OPERATOR_GRANT_FAILED'));
  });

  it('is never a refund candidate: nothing was paid and there is no provider', () => {
    const { rows } = harness();
    void rows;
    assert.equal(
      providerRefundRecordRefusal({
        gatewayType: 'OPERATOR_GRANT',
        status: 'COMPLETED',
        fulfilledAt: new Date(),
        amount: new Prisma.Decimal(0),
        planSnapshot: {},
      } as never),
      'PAYMENT_REFUND_RECORD_NO_PROVIDER',
    );
  });
});

describe('the admin route of the grant', () => {
  function controller(world: World = {}) {
    const h = harness(world);
    const audits: Array<Record<string, unknown>> = [];
    const prisma = {
      ...h.prisma,
      adminAuditLog: {
        create: async (args: { data: Record<string, unknown> }) => {
          audits.push(args.data);
          return args.data;
        },
      },
    };
    const views: string[] = [];
    const ctrl = new AdminAddOnGrantsController(
      prisma as never,
      h.service,
      { listForSubscription: async () => ({}) } as never,
      {
        view: async (surface: string) => {
          views.push(surface);
          return CabinetView.all();
        },
      } as never,
    );
    const req = { headers: {}, ip: '127.0.0.1', socket: { remoteAddress: '127.0.0.1' } } as never;
    const post = () => ctrl.grant('sub-1', { addOnId: 'addon-1', idempotencyKey: KEY }, { id: 'admin-7' } as never, req);
    return { post, audits, views, rows: h.rows };
  }

  it('is a subscription mutation: subscriptions:edit, reading the offer subscriptions:view', () => {
    const grant = Reflect.getMetadata(REQUIRE_PERMISSION_KEY, AdminAddOnGrantsController.prototype.grant);
    assert.deepEqual(grant, [{ resource: 'subscriptions', action: 'edit' }]);
    const cls = Reflect.getMetadata(REQUIRE_PERMISSION_KEY, AdminAddOnGrantsController);
    assert.deepEqual(cls, [{ resource: 'subscriptions', action: 'view' }]);
  });

  it('audits a grant once, naming the payment, and a replay not again', async () => {
    const { post, audits, views } = controller();
    const first = await post();
    await post();
    assert.equal(audits.length, 1);
    assert.equal(audits[0]['action'], ADD_ON_GRANT_AUDIT_ACTION);
    const metadata = audits[0]['metadata'] as Record<string, unknown>;
    assert.equal(metadata['subscriptionId'], 'sub-1');
    assert.equal(metadata['addOnId'], 'addon-1');
    assert.equal(metadata['paymentId'], first.paymentId);
    // The subscriber's cabinet is the audience, not the operator's browser.
    assert.deepEqual(views, ['web', 'web']);
  });

  it('writes no audit row for a refused grant', async () => {
    const { post, audits, rows } = controller({ blocked: true });
    await assert.rejects(() => post(), refusedWith(403, 'USER_BLOCKED'));
    assert.equal(audits.length, 0);
    assert.equal(rows.length, 0);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AddOnEntitlementInspectionService } from '../src/modules/add-on-entitlements/services/add-on-entitlement-inspection.service';

function build(options: {
  entitlements?: unknown[];
  projection?: Record<string, unknown> | null;
  incidents?: unknown[];
  plans?: unknown[];
  /** The subscription's `secondPart`; `null` by default — a subscription of one part. */
  secondPart?: unknown;
  /** `false`: the subscription row is gone. */
  subscriptionExists?: boolean;
} = {}) {
  const prisma = {
    addOnEntitlement: { findMany: async () => options.entitlements ?? [] },
    subscriptionEffectiveProjection: {
      findUnique: async () => (options.projection === undefined ? null : options.projection),
    },
    entitlementIncident: { findMany: async () => options.incidents ?? [] },
    deviceReductionPlan: { findMany: async () => options.plans ?? [] },
    subscription: {
      findUnique: async () => (options.subscriptionExists === false ? null : { secondPart: options.secondPart ?? null }),
    },
  };
  return new AddOnEntitlementInspectionService(prisma as never);
}

/** The plan's second part as it is copied onto a subscription. */
const SECOND_PART = {
  internalSquads: ['squad-2'],
  trafficLimit: 100,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary',
};

/** One entitlement row, as the ledger holds it. */
function entitlement(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'ent-1', type: 'EXTRA_TRAFFIC', state: 'ACTIVE', lifetime: 'UNTIL_SUBSCRIPTION_END',
    valuePerUnit: 50, totalValue: 53687091200n, currency: 'USD',
    totalAmount: { toString: () => '2.50' },
    purchasedAt: new Date('2026-01-01T00:00:00.000Z'), activatedAt: null,
    expiresAt: null, terminalReason: null, sourceTransactionId: 'tx-1', sourceLineKey: 'addon-1',
    catalogRevision: 2, applicabilitySnapshot: {},
    ...over,
  };
}

describe('AddOnEntitlementInspectionService (T-013)', () => {
  it('serializes bigints/decimals/dates and stringifies revisions', async () => {
    const service = build({
      entitlements: [
        {
          id: 'ent-1', type: 'EXTRA_TRAFFIC', state: 'ACTIVE', lifetime: 'UNTIL_SUBSCRIPTION_END',
          valuePerUnit: 50, totalValue: 53687091200n, currency: 'USD',
          totalAmount: { toString: () => '2.50' },
          purchasedAt: new Date('2026-01-01T00:00:00.000Z'), activatedAt: new Date('2026-01-01T00:05:00.000Z'),
          expiresAt: null, terminalReason: null, sourceTransactionId: 'tx-1', sourceLineKey: 'addon-1', catalogRevision: 2,
        },
      ],
      projection: {
        desiredRevision: 7n, state: 'APPLIED', desiredTrafficLimitBytes: 53687091200n,
        desiredDeviceLimit: null, lastAppliedRevision: 6n,
      },
    });
    const result = await service.inspectSubscription('sub-1');
    assert.equal(result.entitlements[0]!.totalValue, '53687091200');
    assert.equal(result.entitlements[0]!.totalAmount, '2.50');
    assert.equal(result.entitlements[0]!.activatedAt, '2026-01-01T00:05:00.000Z');
    assert.equal(result.projection!.desiredRevision, '7');
    assert.equal(result.projection!.desiredTrafficLimitBytes, '53687091200');
    assert.equal(result.projection!.desiredDeviceLimit, null);
    assert.equal(result.projection!.lastAppliedRevision, '6');
  });

  it('returns only a bounded target COUNT for device plans (no raw HWIDs)', async () => {
    const service = build({
      plans: [
        {
          id: 'plan-1', state: 'PENDING', desiredLimit: 1, projectionRevision: 4n,
          selectedDevices: [{ hwid: 'secret-a', createdAt: 'x' }, { hwid: 'secret-b', createdAt: 'y' }],
          attempts: 0,
        },
      ],
    });
    const result = await service.inspectSubscription('sub-1');
    assert.equal(result.deviceReductionPlans[0]!.targetCount, 2);
    // The raw HWIDs must not leak into the inspection payload.
    assert.equal(JSON.stringify(result).includes('secret-a'), false);
  });

  it('returns a null projection when none exists', async () => {
    const service = build({ projection: null });
    const result = await service.inspectSubscription('sub-1');
    assert.equal(result.projection, null);
    assert.deepEqual(result.entitlements, []);
  });

  // The owner, 29.11: two traffic lines of the same add-on in this ledger look
  // like a duplicate, and reversing one without knowing its part takes away a
  // limit the operator did not mean to touch.
  it('names the part a traffic entitlement was bought for, with the plan’s own label', async () => {
    const service = build({
      secondPart: SECOND_PART,
      entitlements: [
        entitlement({ id: 'ent-second', applicabilitySnapshot: { targetPart: 'secondary' } }),
        // Bought before the parts were told apart: the first, as it always was.
        entitlement({ id: 'ent-first', applicabilitySnapshot: {} }),
        entitlement({ id: 'ent-primary', applicabilitySnapshot: { targetPart: 'primary' } }),
      ],
    });
    const result = await service.inspectSubscription('sub-1');
    assert.deepEqual(
      result.entitlements.map((row) => [row.id, row.targetPart, row.targetPartLabel]),
      [
        ['ent-second', 'secondary', 'Обход'],
        ['ent-first', 'primary', 'Обычные'],
        ['ent-primary', 'primary', 'Обычные'],
      ],
    );
  });

  it('names no part on a subscription of one part, for devices, or for a subscription that is gone', async () => {
    const onePart = build({ entitlements: [entitlement({ applicabilitySnapshot: { targetPart: 'secondary' } })] });
    const onePartRows = (await onePart.inspectSubscription('sub-1')).entitlements;
    assert.deepEqual([onePartRows[0]!.targetPart, onePartRows[0]!.targetPartLabel], [null, null]);

    const devices = build({
      secondPart: SECOND_PART,
      entitlements: [entitlement({ type: 'EXTRA_DEVICES', applicabilitySnapshot: { targetPart: 'secondary' } })],
    });
    const deviceRows = (await devices.inspectSubscription('sub-1')).entitlements;
    assert.deepEqual([deviceRows[0]!.targetPart, deviceRows[0]!.targetPartLabel], [null, null]);

    const gone = build({
      subscriptionExists: false,
      entitlements: [entitlement({ applicabilitySnapshot: { targetPart: 'secondary' } })],
    });
    const goneRows = (await gone.inspectSubscription('sub-1')).entitlements;
    assert.deepEqual([goneRows[0]!.targetPart, goneRows[0]!.targetPartLabel], [null, null]);
  });
});

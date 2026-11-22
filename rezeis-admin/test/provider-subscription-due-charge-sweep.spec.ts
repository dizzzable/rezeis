import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Prisma, ProviderSubscriptionStatus } from '@prisma/client';

import { providerSubscriptionSweepWhere } from '../src/modules/payments/services/provider-subscription.service';

const MINUTE = 60 * 1000;
const NOW = Date.UTC(2026, 10, 22, 21, 0, 0);

function liveClauses(): readonly Prisma.ProviderSubscriptionWhereInput[] {
  const where = providerSubscriptionSweepWhere(NOW);
  const live = (where.OR ?? []).find(
    (clause) => typeof clause.status === 'object' && clause.status !== null && 'in' in clause.status,
  );
  assert.ok(live, 'a clause for live subscriptions');
  assert.deepEqual((live.status as { in: ProviderSubscriptionStatus[] }).in, [
    ProviderSubscriptionStatus.ACTIVE,
    ProviderSubscriptionStatus.PAST_DUE,
  ]);
  return (live.OR ?? []) as readonly Prisma.ProviderSubscriptionWhereInput[];
}

function dateOf(value: unknown): number {
  assert.ok(value instanceof Date, String(value));
  return value.getTime();
}

describe('the provider-subscription sweep', () => {
  it('asks about a charge from two minutes after it is due, every five, for the first two hours', () => {
    const eager = liveClauses().find((clause) => {
      const due = clause.nextChargeAt as { gt?: unknown } | undefined;
      return due?.gt !== undefined;
    });
    assert.ok(eager, 'an eager clause for a charge just due');
    const due = eager.nextChargeAt as { lt: Date; gt: Date };
    assert.equal(dateOf(due.lt), NOW - 2 * MINUTE);
    assert.equal(dateOf(due.gt), NOW - 120 * MINUTE);
    assert.equal(dateOf((eager.lastSyncedAt as { lt: Date }).lt), NOW - 5 * MINUTE);
  });

  it('still looks hourly at a charge that stays missing after that, and daily at every live row', () => {
    const clauses = liveClauses();
    const late = clauses.find((clause) => {
      const due = clause.nextChargeAt as { lt?: unknown; gt?: unknown } | undefined;
      return due?.lt !== undefined && due.gt === undefined;
    });
    assert.ok(late, 'the hourly clause');
    assert.equal(dateOf((late.nextChargeAt as { lt: Date }).lt), NOW - 15 * MINUTE);
    assert.equal(dateOf((late.lastSyncedAt as { lt: Date }).lt), NOW - 60 * MINUTE);
    assert.ok(clauses.some((clause) => clause.lastSyncedAt === null));
    assert.ok(
      clauses.some(
        (clause) =>
          clause.nextChargeAt === undefined && clause.lastSyncedAt !== null &&
          dateOf((clause.lastSyncedAt as { lt: Date }).lt) === NOW - 24 * 60 * MINUTE,
      ),
    );
  });
});

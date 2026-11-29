import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PlanAvailability, PlanType, Prisma, SubscriptionStatus, TrafficLimitStrategy } from '@prisma/client';

import { MIGRATION_TARGET_SELECT } from '../src/modules/plans/migrations/plan-migration-facts.util';
import { PlanMigrationMoveService } from '../src/modules/plans/migrations/plan-migration-move.service';

/**
 * A plan migration moves the second part with the plan: the moved subscription
 * takes the target plan's second part beside its squads, or none when the
 * target has one part — in the same write, ahead of the sync job that creates,
 * follows or removes the second profile.
 *
 * The move's own write (`moveOne`) over a transaction double; the locks, the
 * skip rules and the term rotation are `plan-migration-postgres.spec.ts`'s.
 */

const SECOND_PART = {
  internalSquads: ['squad-bypass'],
  trafficLimit: 50,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary',
} as const;

function targetPlan(secondPart: unknown): Record<string, unknown> {
  return {
    id: 'plan-q',
    name: 'Q',
    deletedAt: null,
    description: null,
    tag: null,
    type: PlanType.BOTH,
    icon: null,
    availability: PlanAvailability.ALL,
    trialSettings: {},
    trafficLimit: 200,
    deviceLimit: 5,
    trafficLimitStrategy: TrafficLimitStrategy.NO_RESET,
    internalSquads: ['squad-q'],
    externalSquad: null,
    secondPart,
  };
}

/** A subscription on P that nobody adjusted: its columns are its snapshot's. */
function subscriptionOnP(): Record<string, unknown> {
  return {
    id: 'sub-1',
    userId: 'user-1',
    status: SubscriptionStatus.ACTIVE,
    isTrial: false,
    remnawaveId: '4471',
    trafficLimit: 100,
    deviceLimit: 3,
    internalSquads: ['squad-p'],
    externalSquad: null,
    planSnapshot: {
      id: 'plan-p',
      name: 'P',
      trafficLimit: 100,
      deviceLimit: 3,
      internalSquads: ['squad-p'],
      externalSquad: null,
    },
    expiresAt: new Date('2027-01-01T00:00:00.000Z'),
    user: { id: 'user-1', name: 'Anna', username: 'anna', telegramId: null, email: null },
  };
}

async function move(secondPart: unknown): Promise<{
  readonly writes: string[];
  readonly update: Record<string, unknown>;
}> {
  const writes: string[] = [];
  const updates: Array<Record<string, unknown>> = [];
  const tx = {
    subscriptionEffectiveProjection: { findUnique: async () => null },
    $executeRaw: async () => 1,
    subscription: {
      // The row on P has no second part: the carry reads it under the lock.
      findUnique: async () => ({ secondPart: null, secondTrafficLimit: null }),
      update: async (args: { readonly data: Record<string, unknown> }) => {
        writes.push('subscription.update');
        updates.push(args.data);
        return {};
      },
    },
    profileSyncJob: {
      create: async () => {
        writes.push('profileSyncJob.create');
        return { id: 'job-1' };
      },
    },
    adminUser: { findUnique: async () => null },
    adminAuditLog: { create: async () => ({}) },
  };
  const service = new PlanMigrationMoveService({} as never, {} as never, {} as never, {} as never);
  const moveOne = (
    service as unknown as {
      moveOne(
        tx: unknown,
        run: unknown,
        item: unknown,
        subscription: unknown,
        context: { readonly target: unknown; readonly hasActiveTerm: boolean },
      ): Promise<string | null>;
    }
  ).moveOne.bind(service);

  const syncJobId = await moveOne(
    tx,
    { id: 'run-1', sourcePlanId: 'plan-p', createdByAdminId: null, requestId: null, ipAddress: null, userAgent: null },
    {
      id: 'item-1',
      subscriptionId: 'sub-1',
      fromPlanId: 'plan-p',
      toPlanId: 'plan-q',
      status: 'PENDING',
      actorAdminId: null,
      actorRequestId: null,
      actorIpAddress: null,
      actorUserAgent: null,
    },
    subscriptionOnP(),
    { target: targetPlan(secondPart), hasActiveTerm: false },
  );

  assert.equal(syncJobId, 'job-1');
  assert.equal(updates.length, 1);
  return { writes, update: updates[0] as Record<string, unknown> };
}

describe('a plan migration moves the second part with the plan', () => {
  it('reads the target plan with its second part', () => {
    assert.equal(MIGRATION_TARGET_SELECT.secondPart, true);
  });

  it('gives the moved subscription the target plan\'s second part beside its squads', async () => {
    const { writes, update } = await move(SECOND_PART);

    assert.deepStrictEqual(update['internalSquads'], ['squad-q']);
    assert.deepStrictEqual(update['secondPart'], SECOND_PART);
    // With its effective limit: what Q issues.
    assert.equal(update['secondTrafficLimit'], SECOND_PART.trafficLimit);
    // Before the push: the sync job reads the row whole.
    assert.deepStrictEqual(writes, ['subscription.update', 'profileSyncJob.create']);
  });

  it('takes the second part away when the target plan has one part', async () => {
    for (const secondPart of [null, undefined]) {
      const { update } = await move(secondPart);

      assert.equal('secondPart' in update, true);
      assert.equal(update['secondPart'], Prisma.DbNull);
      assert.equal(update['secondTrafficLimit'], null);
    }
  });
});

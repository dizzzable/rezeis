import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PlanAvailability, PlanType, SubscriptionStatus } from '@prisma/client';

import {
  decideSecondPartPropagation,
  PlanSquadPropagationService,
  type PlanSquadPropagationSummary,
  sameSecondPart,
} from '../src/modules/plans/services/plan-squad-propagation.service';
import { PlansAdminService } from '../src/modules/plans/services/plans-admin.service';
import type { PlanSecondPart } from '../src/modules/plans/utils/plan-second-part.util';

/**
 * A PLAN'S EDIT REACHES ITS SUBSCRIBERS' SECOND PART (owner, 29.11).
 *
 * Until now the second part — its squads, its limit, its labels — reached an
 * existing subscriber only at a renewal, a plan change or a migration: the
 * plan's squad fan-out (`PlanSquadPropagationService`) moved the first part's
 * squads and nothing of the second. It moves the second part now, by the same
 * rule: a subscriber still on the plan's previous part takes the new one; one
 * whose part diverged keeps it and is counted; the effective limit follows the
 * renewal's rule (`carrySecondPartOntoPlan`); one push per subscriber, which
 * syncs the second profile from the row (created, updated or removed).
 *
 * The statements' effect on real rows is proved on PostgreSQL
 * (`plan-squad-propagation-postgres.spec.ts`); here the rule itself, and what
 * the service does with the database's answers.
 */

const GIB = 1024n ** 3n;
const SQUAD_A = '11111111-1111-4111-8111-111111111111';
const SQUAD_B = '22222222-2222-4222-8222-222222222222';
const BYPASS_1 = '44444444-4444-4444-8444-444444444444';
const BYPASS_2 = '55555555-5555-4555-8555-555555555555';
const BYPASS_3 = '66666666-6666-4666-8666-666666666666';

function part(overrides: Partial<PlanSecondPart> = {}): PlanSecondPart {
  return {
    internalSquads: [BYPASS_1],
    trafficLimit: 100,
    primaryLabel: 'Обычные',
    serverLabel: 'Обход',
    shownInApp: 'secondary',
    ...overrides,
  };
}

/** The part as the column holds it. */
function stored(value: PlanSecondPart): Record<string, unknown> {
  return { ...value, internalSquads: [...value.internalSquads] };
}

describe('one subscriber\'s second part under a plan edit', () => {
  it('a subscriber still on the plan\'s previous part takes the new squads, and needs a push', () => {
    const next = part({ internalSquads: [BYPASS_2] });
    const verdict = decideSecondPartPropagation({
      current: { secondPart: stored(part()), secondTrafficLimit: 100 },
      recordedContributionBytes: 0n,
      previous: part(),
      next,
    });

    assert.deepStrictEqual(verdict, {
      diverged: false,
      write: { secondPart: stored(next), secondTrafficLimit: 100 },
      pushNeeded: true,
    });
  });

  it('reads the squads as a set: another order is still the plan\'s previous part', () => {
    const verdict = decideSecondPartPropagation({
      current: { secondPart: stored(part({ internalSquads: [BYPASS_2, BYPASS_1] })), secondTrafficLimit: 100 },
      recordedContributionBytes: 0n,
      previous: part({ internalSquads: [BYPASS_1, BYPASS_2] }),
      next: part({ internalSquads: [BYPASS_3] }),
    });

    assert.equal(verdict.diverged, false);
    assert.notEqual(verdict.write, null);
  });

  it('leaves a part that diverged from the plan\'s previous one alone, and says so', () => {
    const verdict = decideSecondPartPropagation({
      current: { secondPart: stored(part({ internalSquads: [BYPASS_3] })), secondTrafficLimit: 100 },
      recordedContributionBytes: 0n,
      previous: part(),
      next: part({ internalSquads: [BYPASS_2] }),
    });

    assert.deepStrictEqual(verdict, { diverged: true, write: null, pushNeeded: false });
  });

  it('a plan that gains a part gives it to a subscriber with none, at the plan\'s limit', () => {
    const verdict = decideSecondPartPropagation({
      current: { secondPart: null, secondTrafficLimit: null },
      recordedContributionBytes: 0n,
      previous: null,
      next: part(),
    });

    assert.deepStrictEqual(verdict, {
      diverged: false,
      write: { secondPart: stored(part()), secondTrafficLimit: 100 },
      pushNeeded: true,
    });
  });

  it('…and leaves one that already holds a part of another version alone', () => {
    const verdict = decideSecondPartPropagation({
      current: { secondPart: stored(part({ internalSquads: [BYPASS_3] })), secondTrafficLimit: 40 },
      recordedContributionBytes: 0n,
      previous: null,
      next: part(),
    });

    assert.equal(verdict.diverged, true);
    assert.equal(verdict.write, null);
  });

  it('a plan that drops its part takes it away — both columns — and the push removes the profile', () => {
    const verdict = decideSecondPartPropagation({
      current: { secondPart: stored(part()), secondTrafficLimit: 100 },
      recordedContributionBytes: 0n,
      previous: part(),
      next: null,
    });

    assert.deepStrictEqual(verdict, {
      diverged: false,
      write: { secondPart: null, secondTrafficLimit: null },
      pushNeeded: true,
    });
  });

  describe('the effective limit follows the renewal\'s rule', () => {
    const previous = part({ trafficLimit: 100 });
    const next = part({ trafficLimit: 200 });

    it('still what the plan issued: the plan\'s new limit, now', () => {
      const verdict = decideSecondPartPropagation({
        current: { secondPart: stored(previous), secondTrafficLimit: 100 },
        recordedContributionBytes: 0n,
        previous,
        next,
      });

      assert.deepStrictEqual(verdict.write, { secondPart: stored(next), secondTrafficLimit: 200 });
      assert.equal(verdict.pushNeeded, true);
    });

    it('an operator\'s number stays; the part takes the new issued limit, and no push is due', () => {
      const verdict = decideSecondPartPropagation({
        current: { secondPart: stored(previous), secondTrafficLimit: 150 },
        recordedContributionBytes: 0n,
        previous,
        next,
      });

      assert.deepStrictEqual(verdict.write, { secondPart: stored(next), secondTrafficLimit: 150 });
      assert.equal(verdict.pushNeeded, false, 'the profile is given what it already has');
    });

    it('the live add-ons of the part the ledger recorded stay on top', () => {
      const verdict = decideSecondPartPropagation({
        current: { secondPart: stored(previous), secondTrafficLimit: 110 },
        recordedContributionBytes: 10n * GIB,
        previous,
        next,
      });

      assert.equal(verdict.write?.secondTrafficLimit, 210);
    });

    it('a plan that issues the part unlimited makes it unlimited', () => {
      const verdict = decideSecondPartPropagation({
        current: { secondPart: stored(previous), secondTrafficLimit: 100 },
        recordedContributionBytes: 0n,
        previous,
        next: part({ trafficLimit: null }),
      });

      assert.equal(verdict.write?.secondTrafficLimit, null);
      assert.equal(verdict.pushNeeded, true);
    });

    it('an operator\'s unlimited over a finite issued limit stays unlimited', () => {
      const verdict = decideSecondPartPropagation({
        current: { secondPart: stored(previous), secondTrafficLimit: null },
        recordedContributionBytes: 0n,
        previous,
        next,
      });

      assert.equal(verdict.write?.secondTrafficLimit, null);
      assert.equal(verdict.pushNeeded, false);
    });

    it('a mistyped limit is recoverable: the subscriber it reached is reached again by the correction', () => {
      const typo = part({ trafficLimit: 5 });
      const reached = decideSecondPartPropagation({
        current: { secondPart: stored(previous), secondTrafficLimit: 100 },
        recordedContributionBytes: 0n,
        previous,
        next: typo,
      });
      assert.equal(reached.write?.secondTrafficLimit, 5);

      const corrected = decideSecondPartPropagation({
        current: { secondPart: reached.write?.secondPart, secondTrafficLimit: reached.write?.secondTrafficLimit ?? null },
        recordedContributionBytes: 0n,
        previous: typo,
        next: previous,
      });
      assert.equal(corrected.write?.secondTrafficLimit, 100);
    });
  });

  it('a label edit moves the part and needs no push: Remnawave is given nothing new', () => {
    const next = part({ serverLabel: 'Обход 2', shownInApp: 'primary' });
    const verdict = decideSecondPartPropagation({
      current: { secondPart: stored(part()), secondTrafficLimit: 100 },
      recordedContributionBytes: 0n,
      previous: part(),
      next,
    });

    assert.deepStrictEqual(verdict, {
      diverged: false,
      write: { secondPart: stored(next), secondTrafficLimit: 100 },
      pushNeeded: false,
    });
  });

  it('writes nothing when the part and the limit already are what the plan gives', () => {
    const next = part({ serverLabel: 'Обход 2' });
    const verdict = decideSecondPartPropagation({
      current: { secondPart: stored(next), secondTrafficLimit: 100 },
      recordedContributionBytes: 0n,
      previous: part(),
      next,
    });

    assert.deepStrictEqual(verdict, { diverged: false, write: null, pushNeeded: false });
  });

  it('compares parts field by field, the squads as a set', () => {
    assert.equal(sameSecondPart(null, null), true);
    assert.equal(sameSecondPart(part(), null), false);
    assert.equal(
      sameSecondPart(part({ internalSquads: [BYPASS_1, BYPASS_2] }), part({ internalSquads: [BYPASS_2, BYPASS_1] })),
      true,
    );
    assert.equal(sameSecondPart(part(), part({ trafficLimit: 101 })), false);
    assert.equal(sameSecondPart(part(), part({ primaryLabel: 'Все' })), false);
  });
});

// ── The service, on the database's answers ──────────────────────────────────

interface FakeRow {
  readonly id: string;
  readonly status?: SubscriptionStatus;
  readonly linked?: boolean;
  /** The first part's squads, for the squad statement. */
  readonly internalSquads?: readonly string[];
  readonly secondPart: Record<string, unknown> | null;
  readonly secondTrafficLimit: number | null;
  readonly recordedSecondBytes?: bigint | null;
}

interface WrittenPart {
  readonly id: string;
  readonly second_part: unknown;
  readonly second_traffic_limit: number | null;
}

/**
 * A transaction that answers the propagation's statements, told apart by their
 * text, the way the database would for `rows`: the squad statement moves a row
 * still on SQUAD_A; the second part's read hands every row back; its write and
 * the pushes are recorded.
 */
function fakeTransaction(rows: readonly FakeRow[]) {
  const state = {
    squadScans: 0,
    secondPartScans: 0,
    secondPartWrites: [] as WrittenPart[],
    pushed: [] as string[],
  };
  const live = rows.filter((row) => row.status !== SubscriptionStatus.DELETED);
  const tx = {
    $queryRaw: async (query: { readonly strings?: readonly string[]; readonly values?: readonly unknown[] }) => {
      const text = (query.strings ?? []).join('?');
      const values = query.values ?? [];
      if (text.includes('WITH "candidates"')) {
        state.squadScans += 1;
        return live.map((row) => ({
          id: row.id,
          status: row.status ?? SubscriptionStatus.ACTIVE,
          linked: row.linked !== false,
          moved: (row.internalSquads ?? [SQUAD_A]).join(',') === SQUAD_A,
        }));
      }
      if (text.includes('"second_part" AS "secondPart"')) {
        state.secondPartScans += 1;
        assert.match(text, /FOR UPDATE OF s/, 'read under the row locks');
        return live.map((row) => ({
          id: row.id,
          status: row.status ?? SubscriptionStatus.ACTIVE,
          linked: row.linked !== false,
          secondPart: row.secondPart,
          secondTrafficLimit: row.secondTrafficLimit,
          recordedSecondBytes: row.recordedSecondBytes ?? null,
        }));
      }
      if (text.includes('jsonb_to_recordset')) {
        const json = values.find((value): value is string => typeof value === 'string' && value.startsWith('['));
        const list = JSON.parse(json ?? '[]') as WrittenPart[];
        state.secondPartWrites.push(...list);
        return list.map((write) => ({ id: write.id }));
      }
      if (text.includes('INSERT INTO "profile_sync_jobs"')) {
        const ids = values.find((value): value is string[] => Array.isArray(value)) ?? [];
        state.pushed.push(...ids);
        return ids.map((id) => ({ id: `job-${id}` }));
      }
      throw new Error(`unexpected statement: ${text.slice(0, 120)}`);
    },
  };
  return { tx, state };
}

function propagate(
  rows: readonly FakeRow[],
  input: {
    readonly previousSecondPart: PlanSecondPart | null;
    readonly nextSecondPart: PlanSecondPart | null;
    readonly nextInternalSquads?: readonly string[];
    readonly pushedWithResetRule?: readonly string[];
  },
) {
  const { tx, state } = fakeTransaction(rows);
  const service = new PlanSquadPropagationService({} as never, { enqueue: async () => undefined } as never);
  const answer = service.propagateInTransaction(tx as never, {
    planId: 'plan-1',
    previousInternalSquads: [SQUAD_A],
    previousExternalSquad: null,
    nextInternalSquads: input.nextInternalSquads ?? [SQUAD_A],
    nextExternalSquad: null,
    previousSecondPart: input.previousSecondPart === null ? null : stored(input.previousSecondPart),
    nextSecondPart: input.nextSecondPart === null ? null : stored(input.nextSecondPart),
    pushedWithResetRule: input.pushedWithResetRule,
  });
  return { answer, state };
}

describe('a plan\'s second-part edit reaches the subscriptions already sold', () => {
  it('moves every tracking subscriber\'s part, pushes the live linked ones once each, and counts the rest', async () => {
    const before = part();
    const after = part({ internalSquads: [BYPASS_2] });
    const { answer, state } = propagate(
      [
        { id: 'sub-live', secondPart: stored(before), secondTrafficLimit: 100 },
        { id: 'sub-limited', status: SubscriptionStatus.LIMITED, secondPart: stored(before), secondTrafficLimit: 100 },
        { id: 'sub-diverged', secondPart: stored(part({ internalSquads: [BYPASS_3] })), secondTrafficLimit: 100 },
        { id: 'sub-expired', status: SubscriptionStatus.EXPIRED, secondPart: stored(before), secondTrafficLimit: 100 },
        { id: 'sub-unlinked', linked: false, secondPart: stored(before), secondTrafficLimit: 100 },
      ],
      { previousSecondPart: before, nextSecondPart: after },
    );
    const { summary, syncJobIds } = await answer;

    assert.equal(state.squadScans, 0, 'the squads did not change: no squad statement');
    assert.equal(state.secondPartScans, 1, 'one read, whatever the plan\'s size');
    assert.deepStrictEqual(
      state.secondPartWrites.map((write) => write.id),
      ['sub-live', 'sub-limited', 'sub-expired', 'sub-unlinked'],
      'in one write',
    );
    assert.deepStrictEqual(state.secondPartWrites[0], {
      id: 'sub-live',
      second_part: stored(after),
      second_traffic_limit: 100,
    });
    assert.deepStrictEqual(state.pushed, ['sub-live', 'sub-limited']);
    assert.deepStrictEqual(syncJobIds, ['job-sub-live', 'job-sub-limited']);
    assert.equal(typeof summary.propagationId, 'string');
    assert.deepStrictEqual({ ...summary, propagationId: null }, {
      propagationId: null,
      subscriptionsUpdated: 0,
      subscriptionsSkippedDiverged: 0,
      secondPartUpdated: 4,
      secondPartSkippedDiverged: 1,
      syncJobsCreated: 2,
      syncJobsSkippedUnlinked: 1,
      pushedWithResetRule: 0,
    } satisfies PlanSquadPropagationSummary);
  });

  it('a subscriber whose squads and second part both move gets ONE push', async () => {
    const { answer, state } = propagate(
      [{ id: 'sub-1', secondPart: stored(part()), secondTrafficLimit: 100 }],
      { previousSecondPart: part(), nextSecondPart: part({ internalSquads: [BYPASS_2] }), nextInternalSquads: [SQUAD_B] },
    );
    const { summary } = await answer;

    assert.equal(state.squadScans, 1);
    assert.deepStrictEqual(state.pushed, ['sub-1']);
    assert.equal(summary.subscriptionsUpdated, 1);
    assert.equal(summary.secondPartUpdated, 1);
    assert.equal(summary.syncJobsCreated, 1);
  });

  it('a label edit rewrites the parts and pushes nobody', async () => {
    const { answer, state } = propagate(
      [
        { id: 'sub-1', secondPart: stored(part()), secondTrafficLimit: 100 },
        { id: 'sub-2', secondPart: stored(part()), secondTrafficLimit: 100 },
      ],
      { previousSecondPart: part(), nextSecondPart: part({ serverLabel: 'Обход 2' }) },
    );
    const { summary, syncJobIds } = await answer;

    assert.equal(state.secondPartWrites.length, 2);
    assert.deepStrictEqual(state.pushed, []);
    assert.deepStrictEqual(syncJobIds, []);
    assert.equal(summary.secondPartUpdated, 2);
    assert.equal(summary.syncJobsCreated, 0);
  });

  it('a plan that drops its part writes SQL NULL into both columns and pushes the removal', async () => {
    const { answer, state } = propagate(
      [{ id: 'sub-1', secondPart: stored(part()), secondTrafficLimit: 100 }],
      { previousSecondPart: part(), nextSecondPart: null },
    );
    await answer;

    assert.deepStrictEqual(state.secondPartWrites, [{ id: 'sub-1', second_part: null, second_traffic_limit: null }]);
    assert.deepStrictEqual(state.pushed, ['sub-1']);
  });

  it('when every subscriber diverged nothing is written or pushed, and the operator is told how many', async () => {
    const { answer, state } = propagate(
      [
        { id: 'sub-1', secondPart: stored(part({ internalSquads: [BYPASS_3] })), secondTrafficLimit: 100 },
        { id: 'sub-2', secondPart: null, secondTrafficLimit: null },
      ],
      { previousSecondPart: part(), nextSecondPart: part({ internalSquads: [BYPASS_2] }) },
    );
    const { summary, syncJobIds } = await answer;

    assert.deepStrictEqual(state.secondPartWrites, []);
    assert.deepStrictEqual(syncJobIds, []);
    assert.equal(summary.propagationId, null);
    assert.equal(summary.secondPartSkippedDiverged, 2);
    assert.equal(summary.secondPartUpdated, 0);
  });

  it('a subscriber whose reset rule the same save changed gets the rule\'s push, which reads its new part', async () => {
    const { answer, state } = propagate(
      [
        { id: 'sub-rule', secondPart: stored(part()), secondTrafficLimit: 100 },
        { id: 'sub-part-only', secondPart: stored(part()), secondTrafficLimit: 100 },
      ],
      {
        previousSecondPart: part(),
        nextSecondPart: part({ internalSquads: [BYPASS_2] }),
        pushedWithResetRule: ['sub-rule'],
      },
    );
    const { summary } = await answer;

    assert.deepStrictEqual(state.pushed, ['sub-part-only']);
    assert.equal(summary.pushedWithResetRule, 1);
  });

  it('carries the recorded add-on share of the part into the limit it writes', async () => {
    const { answer, state } = propagate(
      [{ id: 'sub-1', secondPart: stored(part()), secondTrafficLimit: 110, recordedSecondBytes: 10n * GIB }],
      { previousSecondPart: part(), nextSecondPart: part({ trafficLimit: 200 }) },
    );
    await answer;

    assert.equal(state.secondPartWrites[0]?.second_traffic_limit, 210);
  });

  it('a plan of one part before and after costs no second-part statement', async () => {
    const { answer, state } = propagate(
      [{ id: 'sub-1', secondPart: null, secondTrafficLimit: null }],
      { previousSecondPart: null, nextSecondPart: null, nextInternalSquads: [SQUAD_B] },
    );
    const { summary } = await answer;

    assert.equal(state.secondPartScans, 0);
    assert.equal(summary.secondPartUpdated, 0);
    assert.equal(summary.secondPartSkippedDiverged, 0);
  });
});

// ── «Сохранить» hands the propagation the plan's second part ───────────────

describe('a plan save hands the propagation the plan\'s second part before and after', () => {
  it('reads the previous part from the plan as it was, the next from the plan as saved', async () => {
    const before = part();
    const after = part({ internalSquads: [BYPASS_2], trafficLimit: 50 });
    const planRow = (secondPart: Record<string, unknown> | null) => ({
      id: 'plan-1',
      orderIndex: 1,
      name: 'Two parts',
      description: null,
      tag: null,
      icon: null,
      isActive: true,
      isArchived: false,
      archivedRenewMode: 'SELF_RENEW',
      type: PlanType.BOTH,
      availability: PlanAvailability.ALL,
      trafficLimit: 100,
      deviceLimit: 3,
      trafficLimitStrategy: 'MONTH',
      internalSquads: [SQUAD_A],
      externalSquad: null,
      secondPart,
      upgradeToPlanIds: [],
      replacementPlanIds: [],
      allowedUserIds: [],
      trialSettings: {},
      cashbackMode: 'INHERIT',
      cashbackPercent: null,
      createdAt: new Date('2026-11-01T00:00:00.000Z'),
      updatedAt: new Date('2026-11-01T00:00:00.000Z'),
      durations: [
        { id: 'duration-1', days: 30, isActive: true, cashbackPoints: null, prices: [{ id: 'price-1', currency: 'RUB', price: { toString: () => '299' } }] },
      ],
    });
    const handed: Array<Record<string, unknown>> = [];
    const propagation = {
      propagateInTransaction: async (_tx: unknown, input: Record<string, unknown>) => {
        handed.push(input);
        return { summary: { propagationId: null }, syncJobIds: [] };
      },
      enqueueAfterCommit: async () => 0,
    };
    const transactionClient = {
      $queryRaw: async () => [{ deletedAt: null }],
      plan: { update: async () => planRow(stored(after)) },
      adminAuditLog: { create: async () => undefined },
    };
    const prisma = {
      plan: { findUnique: async () => planRow(stored(before)) },
      $transaction: async <T>(callback: (client: never) => Promise<T>): Promise<T> => callback(transactionClient as never),
    };
    const service = new PlansAdminService(
      prisma as never,
      {} as never,
      {
        syncPlanSnapshotMetadata: async () => ({
          updated: 0,
          strategyChanged: 0,
          strategyChangedSubscriptionIds: [],
          followSubscriptionIds: [],
          syncJobIds: [],
        }),
      } as never,
      { assertPlanWriteIsValid: async () => undefined, findDeletedPlanHoldingName: async () => null } as never,
      propagation as never,
    );

    await service.updatePlan('plan-1', { secondPart: stored(after) } as never, {
      currentAdmin: { id: 'admin-1' } as never,
      requestMetadata: { requestId: null, remoteAddress: null, userAgent: null },
    });

    assert.equal(handed.length, 1);
    assert.deepStrictEqual(handed[0]?.['previousSecondPart'], stored(before));
    assert.deepStrictEqual(handed[0]?.['nextSecondPart'], stored(after));
  });
});

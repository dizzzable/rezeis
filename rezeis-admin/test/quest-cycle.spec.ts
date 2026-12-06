import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { QuestCompletionStatus, QuestRepeat, QuestType } from '@prisma/client';

import {
  currentCycleOf,
  cycleKeyOf,
  cycleNumberOf,
  isRepeatableQuest,
  type CycleCompletion,
} from '../src/modules/quests/services/quest-cycle';

/**
 * The cycle rule of a quest (`quest-cycle.ts`): which completion is the
 * current one, and when a repeatable quest opens again. The database side —
 * the unique key that makes the next cycle single-winner — is
 * `quest-repeat-cooldown-postgres.spec.ts`.
 */

const HOUR_MS = 3_600_000;
const NOW = new Date('2026-12-07T12:00:00.000Z');

function row(periodKey: string, status: QuestCompletionStatus, claimedAt: Date | null = null): CycleCompletion {
  return {
    id: `row-${periodKey || 'first'}`,
    periodKey,
    status,
    progress: 1,
    verifiedAt: null,
    claimedAt,
    rewardIssuedAt: claimedAt,
    createdAt: new Date(NOW.getTime() - 100 * HOUR_MS),
  };
}

const repeatable = { repeat: QuestRepeat.REPEATABLE, type: QuestType.INVITE_FRIENDS, cooldownHours: 24 };
const once = { repeat: QuestRepeat.ONCE, type: QuestType.INVITE_FRIENDS, cooldownHours: 24 };

describe('the cycle keys', () => {
  it('cycle 0 is the key every completion before the rule was written under', () => {
    assert.equal(cycleKeyOf(0), '');
    assert.equal(cycleNumberOf(''), 0);
    assert.equal(cycleKeyOf(3), 'cycle:3');
    assert.equal(cycleNumberOf('cycle:3'), 3);
  });

  it('reads nothing else as a cycle', () => {
    for (const key of ['cycle:', 'cycle:0', 'cycle:01', 'cycle:x', '2026-12', 'cycle:-1']) {
      assert.equal(cycleNumberOf(key), null, key);
    }
  });
});

describe('what may repeat', () => {
  it('only actions that can happen again, and only when the operator said so', () => {
    assert.equal(isRepeatableQuest(repeatable), true);
    assert.equal(isRepeatableQuest({ ...repeatable, type: QuestType.SUBSCRIBE_CHANNEL }), true);
    assert.equal(isRepeatableQuest({ ...repeatable, type: QuestType.PARTNER_TASK }), true);
    assert.equal(isRepeatableQuest(once), false);
    // A fact that happens once would pay again every cooldown, for ever.
    for (const type of [QuestType.LINK_TELEGRAM, QuestType.LINK_EMAIL, QuestType.INSTALL_PWA]) {
      assert.equal(isRepeatableQuest({ ...repeatable, type }), false, type);
    }
  });
});

describe('the current cycle', () => {
  it('a one-shot quest has one cycle, and a CLAIMED one stays claimed', () => {
    const claimed = row('', QuestCompletionStatus.CLAIMED, new Date(NOW.getTime() - 1000 * HOUR_MS));
    const cycle = currentCycleOf(once, [claimed], NOW);
    assert.equal(cycle.periodKey, '');
    assert.equal(cycle.completion?.status, QuestCompletionStatus.CLAIMED);
  });

  it('no row yet is cycle 0, counted from the beginning', () => {
    assert.deepEqual(currentCycleOf(repeatable, [], NOW), {
      periodKey: '',
      completion: null,
      startedAt: null,
      coolingDownUntil: null,
    });
  });

  it('an unclaimed completion is the current cycle — a new one never opens beside it', () => {
    const done = row('', QuestCompletionStatus.COMPLETED);
    const cycle = currentCycleOf(repeatable, [done], NOW);
    assert.equal(cycle.periodKey, '');
    assert.equal(cycle.completion, done);
  });

  it('a claimed cycle cools down for cooldownHours after the claim', () => {
    const claimedAt = new Date(NOW.getTime() - 23 * HOUR_MS);
    const cycle = currentCycleOf(repeatable, [row('', QuestCompletionStatus.CLAIMED, claimedAt)], NOW);
    assert.equal(cycle.periodKey, '');
    assert.equal(cycle.completion?.status, QuestCompletionStatus.CLAIMED);
    assert.equal(cycle.coolingDownUntil?.toISOString(), new Date(claimedAt.getTime() + 24 * HOUR_MS).toISOString());
  });

  it('after the cooldown the next cycle opens, with no row and the moment it opened', () => {
    const claimedAt = new Date(NOW.getTime() - 25 * HOUR_MS);
    const cycle = currentCycleOf(repeatable, [row('', QuestCompletionStatus.CLAIMED, claimedAt)], NOW);
    assert.equal(cycle.periodKey, 'cycle:1');
    assert.equal(cycle.completion, null);
    assert.equal(cycle.startedAt?.toISOString(), new Date(claimedAt.getTime() + 24 * HOUR_MS).toISOString());
  });

  it('no cooldown opens the next cycle at the claim', () => {
    const claimedAt = new Date(NOW.getTime() - 1);
    const cycle = currentCycleOf({ ...repeatable, cooldownHours: null }, [row('', QuestCompletionStatus.CLAIMED, claimedAt)], NOW);
    assert.equal(cycle.periodKey, 'cycle:1');
  });

  it('follows the highest cycle, and its start is the previous claim plus the cooldown', () => {
    const firstClaim = new Date(NOW.getTime() - 60 * HOUR_MS);
    const rows = [
      row('', QuestCompletionStatus.CLAIMED, firstClaim),
      row('cycle:1', QuestCompletionStatus.IN_PROGRESS),
      row('unrelated', QuestCompletionStatus.COMPLETED),
    ];
    const cycle = currentCycleOf(repeatable, rows, NOW);
    assert.equal(cycle.periodKey, 'cycle:1');
    assert.equal(cycle.completion?.status, QuestCompletionStatus.IN_PROGRESS);
    assert.equal(cycle.startedAt?.toISOString(), new Date(firstClaim.getTime() + 24 * HOUR_MS).toISOString());
  });

  it('a claimed row with no claim time cools down from when it was written, not for ever', () => {
    const legacy = row('', QuestCompletionStatus.CLAIMED, null);
    assert.equal(currentCycleOf(repeatable, [legacy], NOW).periodKey, 'cycle:1');
  });
});

import { Prisma, Quest, QuestCompletionStatus, QuestRepeat, QuestType } from '@prisma/client';

/**
 * ── A QUEST'S CYCLES: «Повтор» and «Перерыв» in the engine ────────────────
 *
 * `repeat` / `cooldownHours` were stored by the form and read by nothing: the
 * engine kept one completion per quest and user (`periodKey = ''`), so a
 * REPEATABLE quest was one-shot like every other. This is the rule that makes
 * it repeat.
 *
 * ONE ROW PER CYCLE, on the key the schema already has.
 * `@@unique([questId, userId, periodKey])` was built for this: cycle 0 is
 * `''` — every completion written before this rule, so nothing is migrated —
 * and cycle N is `cycle:N`. Each row runs the existing state machine on its
 * own (IN_PROGRESS → COMPLETED → CLAIMED, the reward guarded by
 * `rewardIssuedAt`), so a reward is paid once per completion and never twice.
 *
 * WHEN THE NEXT CYCLE OPENS: `cooldownHours` after the previous one was
 * CLAIMED (no cooldown = at once). Not after it was completed: a completion
 * the customer has not claimed yet is still the current cycle, and opening a
 * new one beside it would let the same action be cashed in twice.
 *
 * CONCURRENCY. The next key is a function of the latest row alone
 * (`cycle:<n+1>`), so two signals that both find the cycle open both try to
 * create the SAME key and the unique index lets exactly one in — the P2002
 * every writer already absorbs. No lock is taken and none is needed.
 *
 * WHAT CAN REPEAT. A quest whose action can happen again: friends invited
 * (counted from the moment the cycle opened), a channel membership verified
 * again, a partner task done again. Linking Telegram or an e-mail and
 * installing the app are facts that happen once — a REPEATABLE one of those
 * would pay the same fact again every cooldown, for ever — so the engine keeps
 * them one-shot whatever the flag says (fail closed).
 */

export const FIRST_CYCLE_KEY = '';

const CYCLE_PREFIX = 'cycle:';

const HOUR_MS = 60 * 60 * 1000;

/** The quest types whose action can happen again. */
export const REPEATABLE_QUEST_TYPES: ReadonlySet<QuestType> = new Set([
  QuestType.INVITE_FRIENDS,
  QuestType.SUBSCRIBE_CHANNEL,
  QuestType.PARTNER_TASK,
]);

export function isRepeatableQuest(quest: Pick<Quest, 'repeat' | 'type'>): boolean {
  return quest.repeat === QuestRepeat.REPEATABLE && REPEATABLE_QUEST_TYPES.has(quest.type);
}

/** The number of a cycle's key: `''` is 0, `cycle:N` is N; anything else is not a cycle (`null`). */
export function cycleNumberOf(periodKey: string): number | null {
  if (periodKey === FIRST_CYCLE_KEY) return 0;
  if (!periodKey.startsWith(CYCLE_PREFIX)) return null;
  const digits = periodKey.slice(CYCLE_PREFIX.length);
  if (!/^[1-9]\d{0,8}$/.test(digits)) return null;
  return Number(digits);
}

export function cycleKeyOf(cycle: number): string {
  return cycle === 0 ? FIRST_CYCLE_KEY : `${CYCLE_PREFIX}${cycle}`;
}

/** When the cycle after one CLAIMED at `claimedAt` opens. */
export function nextCycleOpensAt(quest: Pick<Quest, 'cooldownHours'>, claimedAt: Date): Date {
  const hours = quest.cooldownHours !== null && quest.cooldownHours > 0 ? quest.cooldownHours : 0;
  return new Date(claimedAt.getTime() + hours * HOUR_MS);
}

/** A completion row as the cycle rule reads it. */
export interface CycleCompletion {
  readonly id: string;
  readonly periodKey: string;
  readonly status: QuestCompletionStatus;
  readonly progress: number;
  readonly verifiedAt: Date | null;
  readonly claimedAt: Date | null;
  readonly rewardIssuedAt: Date | null;
  readonly createdAt: Date;
}

export const CYCLE_COMPLETION_SELECT = {
  id: true,
  periodKey: true,
  status: true,
  progress: true,
  verifiedAt: true,
  claimedAt: true,
  rewardIssuedAt: true,
  createdAt: true,
} as const;

export interface QuestCycle {
  /** The key the current cycle's completion lives (or is to be created) under. */
  readonly periodKey: string;
  /** Its row, or `null` when the cycle has none yet. */
  readonly completion: CycleCompletion | null;
  /**
   * When the current cycle opened — the moment its counted progress starts
   * from. `null` for cycle 0 (everything counts, as it always did).
   */
  readonly startedAt: Date | null;
  /** Set while the last cycle is CLAIMED and the next has not opened yet. */
  readonly coolingDownUntil: Date | null;
}

/**
 * The current cycle of `quest` for `userId`, from that user's rows (pure).
 * A one-shot quest has one cycle, `''`, whatever is stored beside it.
 */
export function currentCycleOf(
  quest: Pick<Quest, 'repeat' | 'type' | 'cooldownHours'>,
  rows: readonly CycleCompletion[],
  now: Date,
): QuestCycle {
  if (!isRepeatableQuest(quest)) {
    const only = rows.find((row) => row.periodKey === FIRST_CYCLE_KEY) ?? null;
    return { periodKey: FIRST_CYCLE_KEY, completion: only, startedAt: null, coolingDownUntil: null };
  }
  const numbered = rows
    .map((row) => ({ row, cycle: cycleNumberOf(row.periodKey) }))
    .filter((entry): entry is { row: CycleCompletion; cycle: number } => entry.cycle !== null)
    .sort((a, b) => b.cycle - a.cycle);
  const latest = numbered[0];
  if (latest === undefined) {
    return { periodKey: FIRST_CYCLE_KEY, completion: null, startedAt: null, coolingDownUntil: null };
  }
  const previous = numbered.find((entry) => entry.cycle === latest.cycle - 1);
  const startedAt =
    latest.cycle === 0 || previous === undefined
      ? null
      : nextCycleOpensAt(quest, previous.row.claimedAt ?? previous.row.createdAt);
  if (latest.row.status !== QuestCompletionStatus.CLAIMED) {
    return { periodKey: latest.row.periodKey, completion: latest.row, startedAt, coolingDownUntil: null };
  }
  // A CLAIMED row with no claim time is from before claims were stamped: its
  // cooldown runs from when it was written, never from "now" — that would
  // keep it cooling down for ever.
  const opensAt = nextCycleOpensAt(quest, latest.row.claimedAt ?? latest.row.createdAt);
  if (now.getTime() < opensAt.getTime()) {
    return { periodKey: latest.row.periodKey, completion: latest.row, startedAt, coolingDownUntil: opensAt };
  }
  return { periodKey: cycleKeyOf(latest.cycle + 1), completion: null, startedAt: opensAt, coolingDownUntil: null };
}

type CompletionReader = {
  readonly questCompletion: {
    findUnique(args: {
      where: Prisma.QuestCompletionWhereUniqueInput;
      select: typeof CYCLE_COMPLETION_SELECT;
    }): Promise<CycleCompletion | null>;
    findMany(args: {
      where: Prisma.QuestCompletionWhereInput;
      select: typeof CYCLE_COMPLETION_SELECT;
    }): Promise<CycleCompletion[]>;
  };
};

/** {@link currentCycleOf}, reading the user's rows of the quest. */
export async function readCurrentCycle(
  db: CompletionReader,
  quest: Pick<Quest, 'id' | 'repeat' | 'type' | 'cooldownHours'>,
  userId: string,
  now: Date = new Date(),
): Promise<QuestCycle> {
  // A one-shot quest reads its one row exactly as it always did: by the
  // unique key, cycle `''`.
  if (!isRepeatableQuest(quest)) {
    const only = await db.questCompletion.findUnique({
      where: { questId_userId_periodKey: { questId: quest.id, userId, periodKey: FIRST_CYCLE_KEY } },
      select: CYCLE_COMPLETION_SELECT,
    });
    return { periodKey: FIRST_CYCLE_KEY, completion: only, startedAt: null, coolingDownUntil: null };
  }
  const rows = await db.questCompletion.findMany({
    where: { questId: quest.id, userId },
    select: CYCLE_COMPLETION_SELECT,
  });
  return currentCycleOf(quest, rows, now);
}

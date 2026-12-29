import 'reflect-metadata';

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { QuestRepeat, QuestRewardType, QuestType } from '@prisma/client';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { PointsWalletService } from '../src/modules/points/services/points-wallet.service';
import { QuestProgressService } from '../src/modules/quests/services/quest-progress.service';
import { QuestQueryService } from '../src/modules/quests/services/quest-query.service';
import { QuestService } from '../src/modules/quests/services/quest.service';
import { QuestRewardService } from '../src/modules/quests/services/quest-reward.service';
import { RewardGrantService } from '../src/modules/rewards/reward-grant.service';

/**
 * «ПОВТОР» AND «ПЕРЕРЫВ» OF A QUEST, ON A REAL DATABASE (§6-6)
 * ════════════════════════════════════════════════════════════
 * A repeatable quest is completed again once the cooldown after its last
 * claim is over; a one-shot quest is not; each completion pays once. The
 * correctness rests on the `(quest_id, user_id, period_key)` unique index —
 * the next cycle's key is a function of the last row, so concurrent signals
 * race for ONE row — and on the single-winner claim of each row. Fakes cannot
 * show either, so this runs on PostgreSQL.
 *
 * The cooldown is passed by moving the last claim back in time rather than by
 * waiting: the rule reads `claimed_at`, nothing else.
 *
 * Skipped without TEST_DATABASE_URL; listed in the PostgreSQL job of ci.yml.
 */

const testUrl = process.env.TEST_DATABASE_URL;
const run = testUrl === undefined ? describe.skip : describe;
const prefix = `qrep-${process.pid}-${Date.now()}`;
const HOUR_MS = 3_600_000;

let prisma: PrismaService;
const created = { users: [] as string[], quests: [] as string[] };

run('repeatable quests and their cooldown — PostgreSQL', () => {
  let progress: QuestProgressService;
  let rewards: QuestRewardService;
  let query: QuestQueryService;
  let friends = 0;

  before(async () => {
    process.env.DATABASE_URL = testUrl;
    process.env.DATABASE_POOL_SIZE = '8';
    prisma = new PrismaService();
    await prisma.$connect();
    progress = new QuestProgressService(prisma);
    query = new QuestQueryService(prisma, progress);
    rewards = new QuestRewardService(
      prisma,
      { enqueue: async () => undefined } as never,
      {} as never,
      new RewardGrantService(new PointsWalletService()),
    );
  });

  after(async () => {
    if (prisma === undefined) return;
    await prisma.questCompletion.deleteMany({ where: { questId: { in: created.quests } } }).catch(() => undefined);
    await prisma.quest.deleteMany({ where: { id: { in: created.quests } } }).catch(() => undefined);
    await prisma.referral.deleteMany({ where: { referrerId: { in: created.users } } }).catch(() => undefined);
    await prisma.user.deleteMany({ where: { id: { in: created.users } } }).catch((error: unknown) => {
      console.error('quest repeat cleanup failed', error);
    });
    await prisma.$disconnect();
  });

  async function newUser(tag: string): Promise<string> {
    const id = `${prefix}-${tag}`;
    await prisma.user.create({ data: { id, referralCode: `${id}-ref`, name: id } });
    created.users.push(id);
    return id;
  }

  /** A friend of `referrerId` who qualified at `at`. */
  async function qualifiedFriend(referrerId: string, at: Date = new Date()): Promise<void> {
    friends += 1;
    const friend = await newUser(`friend-${friends}`);
    await prisma.referral.create({ data: { referrerId, referredId: friend, qualifiedAt: at } });
  }

  async function inviteQuest(repeat: QuestRepeat, cooldownHours: number | null): Promise<string> {
    const quest = await prisma.quest.create({
      data: {
        type: QuestType.INVITE_FRIENDS,
        title: { ru: 'Пригласи друга', en: 'Invite a friend' },
        rewardType: QuestRewardType.POINTS,
        rewardAmount: 5,
        repeat,
        cooldownHours,
        params: { requiredFriends: 1 },
        enabled: true,
      },
      select: { id: true },
    });
    created.quests.push(quest.id);
    return quest.id;
  }

  it('reports completed cycles, pending claims and confirmed payouts independently of the quota counter', async () => {
    const userId = await newUser('stats');
    const questId = await inviteQuest(QuestRepeat.REPEATABLE, 1);
    const now = new Date();
    await prisma.questCompletion.createMany({ data: [
      { questId, userId, periodKey: 'one', status: 'IN_PROGRESS' },
      { questId, userId, periodKey: 'two', status: 'COMPLETED' },
      { questId, userId, periodKey: 'three', status: 'CLAIMED' },
      { questId, userId, periodKey: 'four', status: 'CLAIMED', rewardIssuedAt: now },
      { questId, userId, periodKey: 'five', status: 'CLAIMED', rewardIssuedAt: now, rewardSnapshot: { amount: 5 } },
    ] });
    const row = (await new QuestService(prisma).list()).find(item => item.id === questId);
    assert.deepEqual(row?.engagement, { completed: 4, claimed: 3, issued: 1 });
    assert.equal(row?.issuedCount, 0);
    await prisma.quest.update({ where: { id: questId }, data: { enabled: false } });
  });

  const points = async (userId: string): Promise<number> =>
    (await prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { points: true } })).points;
  const rows = (questId: string, userId: string) =>
    prisma.questCompletion.findMany({ where: { questId, userId }, orderBy: { createdAt: 'asc' } });
  /** Passes the cooldown of the last claim by moving the claim back. */
  const backdateClaims = (questId: string, userId: string, hours: number) =>
    prisma.questCompletion.updateMany({
      where: { questId, userId, status: 'CLAIMED' },
      data: { claimedAt: new Date(Date.now() - hours * HOUR_MS) },
    });

  it('a one-shot quest pays once, whatever happens after', async () => {
    const userId = await newUser('once');
    const questId = await inviteQuest(QuestRepeat.ONCE, null);
    await qualifiedFriend(userId);
    await progress.advanceInvite(userId);
    await rewards.claim({ userId, questId });
    assert.equal(await points(userId), 5);

    await backdateClaims(questId, userId, 1000);
    await qualifiedFriend(userId);
    await progress.advanceInvite(userId);
    const again = await rows(questId, userId);
    assert.equal(again.length, 1, 'no second cycle');
    assert.equal(again[0]?.periodKey, '');
    await rewards.claim({ userId, questId });
    assert.equal(await points(userId), 5, 'a re-claim returns the snapshot, it does not pay');
  });

  it('a repeatable quest opens again after the cooldown, counts afresh, and pays once per completion', async () => {
    const userId = await newUser('repeat');
    const questId = await inviteQuest(QuestRepeat.REPEATABLE, 1);

    // Qualified well before the next cycle will open.
    await qualifiedFriend(userId, new Date(Date.now() - 3 * HOUR_MS));
    await progress.advanceInvite(userId);
    await rewards.claim({ userId, questId });
    assert.equal(await points(userId), 5);

    // Inside the cooldown: a new friend changes nothing, and the quest is hidden.
    await qualifiedFriend(userId);
    await progress.advanceInvite(userId);
    assert.equal((await rows(questId, userId)).length, 1);
    assert.equal((await query.listForUser(userId)).quests.some((quest) => quest.id === questId), false);
    await rewards.claim({ userId, questId });
    assert.equal(await points(userId), 5);

    // After it: the next cycle. Only the friend who qualified after the
    // cycle opened counts — the one that paid for the first reward does not.
    await backdateClaims(questId, userId, 2);
    await progress.advanceInvite(userId);
    const cycles = await rows(questId, userId);
    assert.deepEqual(cycles.map((row) => row.periodKey), ['', 'cycle:1']);
    assert.equal(cycles[1]?.status, 'COMPLETED');
    assert.equal(cycles[1]?.progress, 1, 'counted from the cycle start, not all time');
    const listed = (await query.listForUser(userId)).quests.find((quest) => quest.id === questId);
    assert.equal(listed?.claimable, true, 'offered again in the cabinet');

    await rewards.claim({ userId, questId });
    assert.equal(await points(userId), 10);
    await rewards.claim({ userId, questId });
    assert.equal(await points(userId), 10, 'the second claim of the same cycle pays nothing');
  });

  it('concurrent signals open ONE next cycle, and concurrent claims pay it once', async () => {
    const userId = await newUser('race');
    const questId = await inviteQuest(QuestRepeat.REPEATABLE, null);
    await qualifiedFriend(userId);
    await progress.advanceInvite(userId);
    await rewards.claim({ userId, questId });
    assert.equal(await points(userId), 5);

    // No cooldown: the next cycle is open at once. A friend who qualified after it.
    await backdateClaims(questId, userId, 1);
    await qualifiedFriend(userId);
    await Promise.all(Array.from({ length: 6 }, () => progress.advanceInvite(userId)));
    const cycles = await rows(questId, userId);
    assert.deepEqual(cycles.map((row) => row.periodKey), ['', 'cycle:1'], 'one row for the new cycle');

    const claims = await Promise.allSettled(Array.from({ length: 6 }, () => rewards.claim({ userId, questId })));
    assert.ok(claims.some((claim) => claim.status === 'fulfilled'));
    assert.equal(await points(userId), 10, 'paid once');
    const ledger = await prisma.pointsLedgerEntry.count({ where: { userId, source: 'QUEST_REWARD' } });
    assert.equal(ledger, 2, 'one ledger row per completion');
  });
});

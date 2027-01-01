import { activeRound, podium35, podiumToken, type Podium, type VerifiedRound } from './arena35';
import { activeRound37, result37, writeFacts37 } from './studio-round37';
import { linkPrize37, lockPrizeSources37, podium37, prizeToken37, tournament35, type Prize37 } from './tournament37';
import { seasonWindow37, type Sample37 } from './studio37';
import { ConflictException } from '@nestjs/common';
import { randomInt, randomUUID } from 'node:crypto';
import type { ExtensionPlayer, Prisma } from '@prisma/client';
import type { PrismaService } from '../../common/prisma/prisma.service';
import type { Event35 } from './business35';
import { Economy35Service, type Economy35Result } from './economy35.service';
import { hooks50 } from './platform-data50';
import { recovery } from './extension-operations';
import { runChain } from './wasm-registry';
import { refundStatus35 } from './refunds35';
import { args35, eligible35, result35 } from './policy35';
import { context40, current40, prepare40, saveRoom40, schemaId35, validMove40 } from './runtime40';
import {
  day, intDay, locked35, object35, paused35, principal35, subPlan35, sync35, type Active35, type Tx35,
} from './game35-shared';

export type Trigger35 = {
  event: Event35 | null; token: string; move: number; sourceId?: string; relatedId?: string;
  round?: VerifiedRound; podium?: Podium;
  studioFinish?: { id: string; samples: Sample37[] }; studioPrize?: Prize37;
  values?: number[]; roomVersion?: number;
};
const economy = new Economy35Service();

export function paid35(payment: { status: string; fulfilledAt: Date | null; amount: Prisma.Decimal; gatewayData: unknown }) {
  const data = object35(payment.gatewayData);
  return payment.status === 'COMPLETED' && !!payment.fulfilledAt && payment.amount.isPositive() && !payment.amount.isZero() &&
    !refundStatus35(payment) && !data.refundReversalClaimedAt && !(Number(data.refundedAmountTotal) > 0) &&
    !/chargeback/i.test(String(data.providerStatus ?? ''));
}
export async function attempts35(db: Tx35, installationId: string, userId: string, now: Date) {
  return db.extensionGameEntry.count({ where: {
    installationId, principal: principal35(installationId, userId), event: 'move',
    NOT: [{ token: { startsWith: 'arena:result:' } }, { token: { startsWith: 'arena:prize:' } },
      { token: { startsWith: 'studio:result:' } }, { token: { startsWith: 'studio:prize:' } }],
    createdAt: { gte: new Date(intDay(now) * day) },
  } });
}

// Epoch buckets provide durable deduplication but do not enforce a minimum
// interval. A delayed worker may run just before the next bucket starts.
export async function schedule35(db: Tx35, player: ExtensionPlayer, hours: number, now: Date) {
  const interval = hours * 3_600_000;
  const cutoff = new Date(now.getTime() - interval);
  if (player.joinedAt > cutoff) return null;
  const { installationId, userId } = player;
  const recent = await db.extensionGameEntry.findFirst({
    where: { installationId, principal: principal35(installationId, userId), event: 'schedule', createdAt: { gt: cutoff } },
    select: { id: true },
  });
  return recent ? null : 'schedule:' + Math.floor(now.getTime() / interval);
}

// A transaction header identifies the subscription only for a legacy
// single-item order. Combined renewals are authoritative line by line.
const paidSubscription = (subscriptionId: string): Prisma.TransactionWhereInput => ({
  OR: [{ subscriptionId, items: { none: {} } },
    { items: { some: { subscriptionId, appliedAt: { not: null }, amount: { gt: 0 } } } }],
});

export async function facts35(db: Tx35, game: Active35, userId: string, subscriptionId: string | null, now: Date) {
  const user = await db.user.findFirst({ where: { id: userId, isBlocked: false, anonymizedAt: null },
    select: { points: true, createdAt: true } });
  if (!user) return null;
  const sub = subscriptionId && await db.subscription.findFirst({
    where: { id: subscriptionId, userId }, select: { planSnapshot: true, status: true, startedAt: true, expiresAt: true, isTrial: true },
  });
  const active = sub && sub.status === 'ACTIVE' && (!sub.startedAt || sub.startedAt <= now) && (!sub.expiresAt || sub.expiresAt > now);
  const payment = game.policy.paidOnly && subscriptionId && sub && !sub.isTrial && await db.transaction.findFirst({
    // Never resurrect an older successful order when the latest fulfilled one was refunded.
    where: { userId, fulfilledAt: { not: null }, amount: { gt: 0 },
      ...paidSubscription(subscriptionId),
      purchaseType: { in: ['NEW', 'RENEW', 'UPGRADE'] } },
    orderBy: [{ fulfilledAt: 'desc' }, { id: 'desc' }],
  });
  return {
    ageDays: Math.max(0, Math.floor((now.getTime() - user.createdAt.getTime()) / day)), points: user.points,
    expiresAt: sub ? sub.expiresAt : null, status: sub ? sub.status : null, createdAt: user.createdAt,
    planId: sub ? subPlan35(sub.planSnapshot) : null, active: !!active,
    paid: !!payment && paid35(payment), paymentId: payment ? payment.id : null,
    daysLeft: sub && sub.expiresAt ? Math.max(0, Math.ceil((sub.expiresAt.getTime() - now.getTime()) / day)) : -1,
    attempts: await attempts35(db, game.row.id, userId, now),
  };
}
type Facts = NonNullable<Awaited<ReturnType<typeof facts35>>>;

export async function withinBudget(tx: Tx35, game: Active35, principal: string, now: Date, kind: string, amount: number,
  consuming?: {season:number; place:number}) {
  const budget = game.policy.budgets.find(b => b.kind === kind);
  if (!budget || amount > budget.perAction) return false;
  const debit = kind === 'points.debit';
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const league = kind === 'promocode.issue' && tournament35(game);
  const held = league ? await tx.$queryRaw<{userId:string;days:number}[]>`
    SELECT p.user_id AS "userId",r.days FROM extension_prizes90 r
    JOIN extension_players p ON p.id=r.player_id AND p.installation_id=r.installation_id
    WHERE r.installation_id=${game.row.id} AND r.generation=${game.row.generation}
      AND r.season=${seasonWindow37(league,+now).index-1} AND r.state='held'
      AND NOT (r.season=${consuming?.season ?? -1} AND r.place=${consuming?.place ?? 0})` : [];
  // Gross totals deliberately survive refunds, upgrades, restores and policy edits.
  const sum = async (since: Date, personal: boolean) => {
    const totals = await tx.extensionGameEntry.aggregate({
      where: { installationId: game.row.id, createdAt: { gte: since }, ...(personal && { principal }),
        ...(debit ? { cost: { gt: 0 } } : { kind }) },
      _sum: { cost: true, amount: true },
    });
    const reserved = held.reduce((n,r)=>n+(!personal || principal35(game.row.id,r.userId)===principal?r.days:0),0);
    return ((debit ? totals._sum.cost : totals._sum.amount) ?? 0) + reserved;
  };
  return await sum(new Date(intDay(now) * day), true) + amount <= budget.perUserDay &&
    await sum(start, true) + amount <= budget.perUserMonth && await sum(start, false) + amount <= budget.totalMonth;
}

function check(game: Active35, facts: Facts | null, trigger: Trigger35, player: ExtensionPlayer) {
  if (!facts) return 'stale';
  if (trigger.event === 'refund' || trigger.event === 'chargeback') return null;
  if (player.subscriptionId && !facts.active && trigger.event !== 'expiry') return 'subscription';
  // The attempt was already consumed at the start. Recheck all current account and subscription conditions.
  return eligible35(game.spec, game.policy, facts, trigger.round || trigger.podium || trigger.studioFinish || trigger.studioPrize ? 0 : trigger.move);
}

async function sourceValid(tx: Tx35, player: ExtensionPlayer, trigger: Trigger35, facts: Facts, game: Active35, now: Date) {
  const ownsLine = async (order: { id: string }) =>
    !player.subscriptionId || !!await tx.transaction.findFirst({
      where: { id: order.id, ...paidSubscription(player.subscriptionId) }, select: { id: true },
    });
  // These facts can change between the worker scan and the final transaction.
  switch (trigger.event) {
    case 'birthday':
      if (player.birthday !== (now.getUTCMonth() + 1) * 100 + now.getUTCDate() ||
          trigger.token !== 'birthday:' + now.getUTCFullYear()) return false;
      break;
    case 'expiry':
      if (!facts.expiresAt || facts.expiresAt > now || facts.expiresAt < player.joinedAt ||
          !['ACTIVE', 'EXPIRED'].includes(facts.status ?? '') ||
          trigger.token !== 'expiry:' + player.subscriptionId + ':' + facts.expiresAt.getTime()) return false;
      break;
    case 'login':
      if (player.lastVisit < player.joinedAt || trigger.token !== 'login:' + intDay(player.lastVisit)) return false;
      break;
    case 'registration':
      if (facts.createdAt < game.since || trigger.token !== 'registration:once') return false;
      break;
    case 'schedule':
      if (trigger.token !== await schedule35(tx, player, game.policy.scheduleHours, now)) return false;
      break;
  }
  const { event, sourceId, relatedId } = trigger;
  for (const id of new Set([sourceId, facts.paymentId].filter((x): x is string => !!x).sort())) {
    await tx.$queryRaw`SELECT id FROM transactions WHERE id = ${id} FOR SHARE`;
  }
  if (facts.paid && facts.paymentId) {
    const live = await tx.transaction.findUnique({ where: { id: facts.paymentId } });
    if (!live || !paid35(live) || live.userId !== player.userId || !await ownsLine(live)) return false;
  }
  if (!sourceId) return true;
  const payment = await tx.transaction.findUnique({ where: { id: sourceId } });
  if (!payment || !payment.fulfilledAt) return false;
  if (event === 'referral') {
    if (!relatedId || payment.userId === player.userId || !paid35(payment)) return false;
    // Keep this exact qualification in place through settlement, even if a
    // concurrent refund or a correction is clearing the referral edge.
    const qualified = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM referrals
      WHERE id = ${relatedId} AND referrer_id = ${player.userId} AND referred_id = ${payment.userId}
        AND qualified_transaction_id = ${sourceId} AND qualified_at >= ${player.joinedAt}
        AND level = 1 FOR SHARE`;
    return qualified.length === 1;
  }
  if (payment.userId !== player.userId || !await ownsLine(payment)) return false;
  if (event === 'refund' || event === 'chargeback') {
    const chargeback = /chargeback/i.test(String(object35(payment.gatewayData).providerStatus ?? ''));
    return payment.updatedAt >= player.joinedAt && chargeback === (event === 'chargeback') && refundStatus35(payment) === 'full';
  }
  if (payment.fulfilledAt < player.joinedAt || !paid35(payment)) return false;
  if (event === 'firstPurchase') return payment.purchaseType === 'NEW' && !await tx.transaction.findFirst({
    where: { userId: player.userId, amount: { gt: 0 }, OR: [
      { fulfilledAt: { lt: payment.fulfilledAt } }, { fulfilledAt: payment.fulfilledAt, id: { lt: payment.id } },
    ] }, select: { id: true },
  });
  return event === 'renewal' ? payment.purchaseType === 'RENEW' : event === 'addon' && payment.purchaseType === 'ADDITIONAL';
}

export async function perform35(db: PrismaService, game: Active35, player: ExtensionPlayer, trigger: Trigger35) {
  const { row, spec, policy } = game;
  const { event, move, token, studioFinish, studioPrize } = trigger;
  const { userId, subscriptionId } = player;
  if (player.installationId !== row.id || player.schemaId !== schemaId35(spec) || player.generation !== row.generation ||
      (event ? !spec.events.includes(event) || move !== 0 : !Number.isInteger(move) || !spec.moves[move - 1])) return 'stale';
  if (!validMove40(event || studioPrize ? undefined : spec.runtime, trigger)) return 'invalid';
  if (event && spec.runtime?.rooms) return 'invalid';
  const { round, podium } = trigger;
  if (spec.arena) {
    if (!!round === !!podium || event || (round && token !== 'arena:result:' + round.id) ||
        (podium && token !== podiumToken(podium))) return 'invalid';
  } else if (round || podium) return 'invalid';
  if (spec.studio) {
    // Background events are distinct from plays. Old 'move' requests cannot
    // invoke the winning branch or consume an additional attempt.
    if (event ? !!studioFinish || !!studioPrize : !!studioFinish === !!studioPrize) return 'invalid';
    if (studioFinish && token !== 'studio:result:' + studioFinish.id) return 'invalid';
  } else if (studioFinish) return 'invalid';
  if (studioPrize && (event || !tournament35(game) ||
      token !== prizeToken37(game, studioPrize.season, studioPrize.rank))) return 'invalid';
  const paymentEvent = event && ['firstPurchase', 'renewal', 'addon', 'referral', 'refund', 'chargeback'].includes(event);
  if (paymentEvent ? !trigger.sourceId || token !== event + ':' + trigger.sourceId : trigger.sourceId !== undefined) return 'stale';
  if (event === 'referral' && !trigger.relatedId) return 'stale';
  const key = { installationId: row.id, principal: principal35(row.id, userId), token };
  const duplicate = (tx: Tx35) => tx.extensionGameEntry.findUnique({
    where: { installationId_principal_token: key }, select: { status: true },
  });
  if (await duplicate(db)) return studioFinish || studioPrize || (spec.runtime && !event) ? 'stale' : null;
  if (await paused35(db, row.id)) return 'paused';
  const start = spec.studio ? await activeRound37(db, game, player, new Date()) : null;
  if (start && !studioFinish) return 'busy';
  if (studioFinish && start?.id !== studioFinish.id) return 'stale';
  const before = await facts35(db, game, userId, subscriptionId, new Date());
  const denied = check(game, before, trigger, player);
  if (!before || denied) return denied ?? 'stale';
  if (player.values.length !== 3 && player.values.length !== 67) return 'invalid';
  const storage: number[] = player.values.length === 3 ? Array(64).fill(0) : player.values.slice(3);
  const context = spec.runtime && !studioPrize ? await context40(db, spec.runtime, player) : null;
  if (context) {
    if (context.room?.version !== trigger.roomVersion) return 'stale';
    prepare40(storage, trigger.values ?? [], context, before.attempts, event);
  }
  const result = studioFinish && start && spec.studio
    ? await result37(spec.studio, start.sceneId, studioFinish.samples, start.seed, start.serverNow - start.start)
    : null;
  if (studioFinish && !result) return 'invalid';
  const args = args35(spec, result?.move ?? move, player.values.slice(0, 3), randomInt(10_000), event, before);
  if (result && start) writeFacts37(storage, result, new Date(start.start), before.attempts);
  if (round) {
    // An arena does not subscribe to business events. Its sixth argument is verified hits.
    args[5] = round.hits;
    storage[60] = round.streak;
    storage[61] = round.elapsed;
    storage[62] = round.day;
    storage[63] = before.attempts;
  }
  const reserved = podium ?? studioPrize;
  const outcome = reserved ? { state: player.values.slice(0, 3), reward: reserved.reward }
    : result35(spec, await runChain(db, row, game.pkg, args, false, storage), event, player.values[0]);
  if (!outcome) return 'invalid';
  const room = context?.room;
  const shared = room ? storage.slice(40, 48) : [];
  if (spec.runtime) storage.fill(0, 40);
  const persisted = studioPrize ? player.values : storage.some(n => n !== 0) ? [...outcome.state, ...storage] : outcome.state;
  const prize = spec.rewards[outcome.reward - 1];
  const cost = spec.moves[(result?.move ?? move) - 1]?.cost ?? 0;
  if ((spec.studio || spec.runtime?.tournament) && cost) return 'invalid';

  // WASM has exited. No database lock is held while a guest is executing.
  return db.$transaction(async tx => {
    await locked35(tx, game);
    if (recovery() || await paused35(tx, row.id)) return 'paused';
    const platform = await tx.settings.findUnique({ where: { id: 1 }, select: { accessMode: true } });
    if (platform?.accessMode === 'RESTRICTED' || platform?.accessMode === 'PURCHASE_BLOCKED') return 'paused';
    const prior = await duplicate(tx);
    if (prior) return prior.status === 'blocked' ? 'budget' : spec.runtime && !event ? 'stale' : null;
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
    if (subscriptionId) {
      await tx.$queryRaw`SELECT id FROM subscriptions WHERE id = ${subscriptionId} AND user_id = ${userId} FOR UPDATE`;
    }
    const current = await tx.extensionPlayer.findUnique({ where: { id: player.id } });
    if (!current || current.installationId !== row.id || current.userId !== userId || current.schemaId !== schemaId35(spec) ||
        current.generation !== row.generation || current.sequence !== player.sequence ||
        current.subscriptionId !== subscriptionId || current.birthday !== player.birthday) return 'stale';
    const now = new Date();
    if (context && spec.runtime && !await current40(tx, spec.runtime, current, context, now)) return 'stale';
    if (round) {
      const currentRound = await activeRound(tx, game, current, now);
      if (currentRound?.id !== round.id || intDay(now) !== round.day || currentRound.deadline !== round.deadline) return 'stale';
    }
    if (podium) {
      const winner = await podium35(tx, game, current, now);
      if (!winner || winner.date !== podium.date || winner.rank !== podium.rank || winner.reward !== podium.reward) return 'stale';
    }
    let award: Prize37 | null = null;
    if (spec.studio) {
      const currentRound = await activeRound37(tx, game, current, now);
      if (currentRound && !studioFinish) return 'busy';
      if (studioFinish && (!currentRound || !start || currentRound.id !== start.id ||
          currentRound.seed !== start.seed || currentRound.sceneId !== start.sceneId ||
          currentRound.start !== start.start || intDay(now) !== intDay(new Date(start.start)))) return 'stale';
    }
    if (studioPrize) {
      award = await podium37(tx, game, current, now);
      if (!award || award.reward !== studioPrize.reward || award.rank !== studioPrize.rank ||
          award.season !== studioPrize.season) return 'stale';
    }
    const f = await facts35(tx, game, userId, subscriptionId, now);
    const reason = check(game, f, trigger, player);
    if (!f || reason) return reason ?? 'stale';
    const studioSources = award && policy.paidOnly && f.paymentId
      ? await lockPrizeSources37(tx, game, current, award, f.paymentId) : undefined;
    if (studioSources === null) return 'stale';
    if ((spec.runtime && f.attempts !== before.attempts) ||
        f.paymentId !== before.paymentId || f.daysLeft !== before.daysLeft || f.ageDays !== before.ageDays ||
        f.planId !== before.planId || !await sourceValid(tx, current, trigger, f, game, now)) return 'stale';
    const id = randomUUID();
    const blocked = (cost > 0 && !await withinBudget(tx, game, key.principal, now, 'points.debit', cost)) ||
      (prize && !await withinBudget(tx, game, key.principal, now, prize.kind, prize.amount));
    const sequence = player.sequence + 1;
    const common = { id, ...key, event: event ?? 'move', playerId: player.id, sequence,
      generation: row.generation, createdAt: now };
    const league = tournament35(game);
    const window = league && seasonWindow37(league, now.getTime());
    // Lifetime counters can survive an upgrade. Only a strictly positive
    // difference produced by this accepted move enters its UTC window.
    const gain = spec.runtime?.tournament && !studioPrize ? outcome.state[0] - player.values[0] : 0;
    const score = result ?? (gain > 0 && window?.active ? { sceneId: 'runtime', score: gain } : null);
    const season = score && window?.active && (!league?.sceneIds || league.sceneIds.includes(score.sceneId))
      ? window.index : undefined;
    const studioSnapshot = score
      ? { studio: { type: 'result', sceneId: score.sceneId, score: score.score, ...(season !== undefined && { season }) } }
      : award
        ? { studio: { type: 'prize', rank: award.rank, season: award.season }, winners: award.winners,
            ...(studioSources && { studioSources: studioSources.map(item => item.payment) }) }
        : {};
    const advance = { sequence, ...(result && { nextCheck: now }) };
    const refused = async (reason: string) => {
      await tx.extensionGameEntry.create({ data: { ...common, status: 'blocked', snapshot: studioSnapshot } });
      await tx.extensionPlayer.update({ where: { id: player.id }, data: advance });
      return reason;
    };
    if (blocked) return refused('budget');
    // A domain refusal must not consume points or reroll a previously evaluated
    // event. The savepoint preserves its unique claim and the attempt counter.
    await tx.$executeRaw`SAVEPOINT game_effects`;
    let debit: Economy35Result | null, reward: Economy35Result | null;
    try {
      debit = cost ? await economy.apply(tx, {
        userId, subscriptionId, operation: 'points.debit', amount: cost, referenceKey: id + ':debit',
      }) : null;
      reward = prize ? await economy.apply(tx, {
        userId, subscriptionId, operation: prize.kind, amount: prize.amount, referenceKey: id + ':reward',
        message: prize.label, allowedPlanIds: policy.planIds,
      }) : null;
      if (spec.platform && !reserved) {
        try {
          await hooks50(tx, { game, player: current, f, now, score: outcome.state[0], sequence, move },
            event ?? 'move', id, trigger.values ?? []);
        } catch {
          // A package must not force a free reroll by conditionally failing
          // an FK, data binding, row limit or outbox reservation.
          throw new ConflictException();
        }
      }
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT game_effects`;
      await tx.$executeRaw`RELEASE SAVEPOINT game_effects`;
      return refused('invalid');
    }
    await tx.$executeRaw`RELEASE SAVEPOINT game_effects`;
    await sync35(tx, reward?.syncSubscriptionId ?? null);
    if (studioSources) await linkPrize37(tx, id, studioSources.map(item => item.entry));
    if (room) await saveRoom40(tx, current, room, shared);
    await tx.extensionGameEntry.create({ data: { ...common, status: 'applied', cost,
      kind: prize?.kind ?? null, amount: prize?.amount ?? 0,
      sourceId: event === 'refund' || event === 'chargeback' ? null : trigger.sourceId ?? f.paymentId,
      snapshot: { ...studioSnapshot, before: player.values, after: persisted, rewardIndex: outcome.reward,
        ...(room && { room: { id: room.id, version: room.version + 1, before: room.values, after: shared } }),
        ...(round && { hits: round.hits, streak: round.streak, elapsed: round.elapsed }),
        ...(podium && { rank: podium.rank, date: podium.date }),
        ...(reward && { rewardReceipt: reward.receipt }), ...(debit && { debitReceipt: debit.receipt }),
      },
    } });
    await tx.extensionPlayer.update({ where: { id: player.id },
      data: { ...advance, values: persisted, score: outcome.state[0] } });
    return null;
  });
}

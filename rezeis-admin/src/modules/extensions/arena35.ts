import { randomInt } from 'node:crypto';
import type { ExtensionPlayer } from '@prisma/client';
import type { Arena35 } from './business35';
import { day, intDay, object35, principal35, type Active35, type Tx35 } from './game35-shared';

export type Shot35 = [number, number, number];
export type VerifiedRound = { id: string; hits: number; streak: number; elapsed: number; deadline: number; day: number };
export type Podium = { date: number; rank: number; reward: number };

export function makeTargets(arena: Arena35) {
  return Array.from({ length: arena.shots }, () => randomInt(arena.targets.length));
}

// A short upload grace covers the last HTTP request. It never extends a shot timestamp.
export function scoreRound(arena: Arena35, targets: number[], samples: Shot35[], elapsed: number) {
  if (targets.length !== arena.shots || samples.length !== arena.shots || elapsed < 0 ||
      elapsed > arena.seconds * 1000 + 3000) return null;
  let previous = -arena.intervalMs, hits = 0, streak = 0, combo = 0;
  for (const [i, [x, y, at]] of samples.entries()) {
    const target = arena.targets[targets[i]];
    if (!target || !Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(at) ||
        x < 0 || y < 0 || x > 1000 || y > 1000 || at < previous + arena.intervalMs ||
        at > elapsed || at > arena.seconds * 1000) return null;
    previous = at;
    if ((target.x - x) ** 2 + (target.y - y) ** 2 <= target.radius ** 2) {
      hits++;
      streak = Math.max(streak, ++combo);
    } else combo = 0;
  }
  return { hits, streak, elapsed: previous };
}

export async function activeRound(tx: Tx35, game: Active35, player: ExtensionPlayer, now: Date) {
  const arena = game.spec.arena;
  if (!arena || player.generation !== game.row.generation) return null;
  const entry = await tx.extensionGameEntry.findUnique({
    where: { installationId_principal_token: {
      installationId: game.row.id, principal: principal35(game.row.id, player.userId),
      token: 'arena:start:' + player.id + ':' + player.sequence,
    } },
  });
  if (!entry || entry.generation !== player.generation || entry.playerId !== player.id ||
      entry.status !== 'applied' || entry.sequence !== player.sequence || intDay(entry.createdAt) !== intDay(now)) return null;
  const targets = object35(entry.snapshot).targets;
  const start = entry.createdAt.getTime();
  const deadline = start + arena.seconds * 1000;
  if (now.getTime() > deadline + 3000 || !Array.isArray(targets) || targets.length !== arena.shots ||
      !targets.every(n => Number.isInteger(n) && !!arena.targets[n])) return null;
  return { id: entry.id, targets: targets as number[], start, deadline, serverNow: now.getTime() };
}

// Only completed, settled rounds contribute to the prior UTC day. No mutable client rank or total.
// Tie-break by the moment the final result was recorded, then by the opaque player id.
export async function podium35(tx: Tx35, game: Active35, player: ExtensionPlayer, now: Date): Promise<Podium | null> {
  const codes = game.spec.arena?.dailyCodes;
  if (!codes?.length) return null;
  const date = intDay(now) - 1;
  const winners = await tx.$queryRaw<{ player_id: string }[]>`
    SELECT player_id FROM extension_game_entries
    WHERE installation_id = ${game.row.id} AND generation = ${game.row.generation}
      AND created_at >= ${new Date(date * day)} AND created_at < ${new Date((date + 1) * day)}
      AND status = 'applied' AND token LIKE 'arena:result:%'
    GROUP BY player_id
    HAVING sum((snapshot->>'hits')::int) > 0
    ORDER BY sum((snapshot->>'hits')::int) DESC, max(created_at), player_id LIMIT ${codes.length}`;
  const rank = winners.findIndex(w => w.player_id === player.id) + 1;
  if (!rank) return null;
  const prize = { date, rank, reward: codes[rank - 1] };
  const existing = await tx.extensionGameEntry.findFirst({
    where: { installationId: game.row.id, OR: [
      { token: podiumToken(prize) }, { playerId: player.id, token: { startsWith: 'arena:prize:' + date + ':' } },
    ] }, select: { id: true },
  });
  return existing ? null : prize;
}
export function podiumToken(prize: Podium) {
  return 'arena:prize:' + prize.date + ':' + prize.rank;
}

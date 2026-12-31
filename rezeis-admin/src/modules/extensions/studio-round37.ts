import { ServiceUnavailableException } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import type { ExtensionPlayer } from '@prisma/client';
import { z } from 'zod';
import { intDay, object35, principal35, type Active35, type Tx35 } from './game35-shared';
import { replayCooperative37, type Sample37, type Studio37 } from './studio37';

export type StudioRound37 = {
  id: string; sceneId: string; seed: number; start: number; deadline: number; serverNow: number;
};
export type Verified37 = {
  sceneId: string; scene: number; score: number; shots: number; hits: number;
  elapsed: number; streak: number; move: 1 | 2;
};
export const roundGrace37 = 3000;
const startData = z.object({
  sceneId: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  seed: z.int().min(1).max(2_147_483_647),
});

// This is a per-process CPU admission limit. The installation row lock
// and player cursor remain authoritative between processes and retries.
const running = new Set<string>();
export async function replaySlot37<T>(key: string, operation: () => Promise<T>): Promise<T> {
  if (running.size >= 3 || running.has(key)) throw new ServiceUnavailableException('Game replay busy');
  running.add(key);
  try { return await operation(); }
  finally { running.delete(key); }
}

export async function result37(
  studio: Studio37, sceneId: string, samples: Sample37[], seed: number, elapsed: number,
): Promise<Verified37 | null> {
  const index = studio.scenes.findIndex(s => s.id === sceneId);
  const scene = studio.scenes[index];
  if (!scene || samples.length !== scene.shots) return null;
  // Reject malformed tails before spending time on the first trajectory.
  let previous = -scene.intervalMs;
  for (const [, , , , press, release] of samples) {
    if (press < previous || release < press || release > elapsed || release < previous + scene.intervalMs) return null;
    previous = release;
  }
  const replay = await replayCooperative37(scene, samples, elapsed, seed,
    () => new Promise<void>(resolve => setImmediate(resolve)));
  return replay && {
    ...replay, sceneId, scene: index + 1, shots: scene.shots, move: replay.score >= scene.goal ? 2 : 1,
  };
}

/** Only server facts enter the eight reserved words. Never persist gesture samples. */
export function writeFacts37(storage: number[], result: Verified37, now: Date, attempts: number) {
  storage.splice(56, 8, result.scene, result.score, result.hits, result.shots,
    result.streak, result.elapsed, intDay(now), attempts);
}

// A single player cursor is authoritative across scenes. Generation, membership
// and sequence changes retire a reservation, even when a client replays its UUID.
export async function activeRound37(tx: Tx35, game: Active35, player: ExtensionPlayer, now: Date): Promise<StudioRound37 | null> {
  const studio = game.spec.studio;
  if (!studio || player.generation !== game.row.generation || player.installationId !== game.row.id ||
      player.schemaId !== game.spec.schema) return null;
  const row = await tx.extensionGameEntry.findFirst({
    where: {
      installationId: game.row.id, principal: principal35(game.row.id, player.userId), playerId: player.id,
      generation: game.row.generation, sequence: player.sequence, event: 'move', status: 'applied',
      token: { startsWith: 'studio:start:' }, createdAt: { gte: new Date(now.getTime() - 180_000 - roundGrace37) },
    },
    select: { id: true, snapshot: true, createdAt: true },
  });
  if (!row) return null;
  const data = startData.safeParse(object35(row.snapshot).studio).data;
  const scene = data && studio.scenes.find(s => s.id === data.sceneId);
  if (!data || !scene) return null;
  const start = row.createdAt.getTime();
  const deadline = start + scene.seconds * 1000;
  if (now.getTime() < start || now.getTime() > deadline + roundGrace37) return null;
  return { id: row.id, sceneId: data.sceneId, seed: data.seed, start, deadline, serverNow: now.getTime() };
}

export async function reserve37(
  tx: Tx35, game: Active35, player: ExtensionPlayer, sceneId: string, requestId: string, now: Date,
) {
  const studio = game.spec.studio;
  const scene = studio?.scenes.find(s => s.id === sceneId);
  if (!scene || !studio) return 'invalid';
  const end = now.getTime() + scene.seconds * 1000 + roundGrace37;
  // Do not admit a round that could settle into another quota or season.
  if (intDay(now) !== intDay(new Date(end))) return 'busy';
  const key = { installationId: game.row.id, principal: principal35(game.row.id, player.userId), token: 'studio:start:' + requestId };
  if (await tx.extensionGameEntry.findUnique({ where: { installationId_principal_token: key }, select: { id: true } }) ||
      await activeRound37(tx, game, player, now)) return 'stale';
  const sequence = player.sequence + 1;
  await tx.extensionGameEntry.create({ data: {
    ...key, playerId: player.id, generation: game.row.generation, event: 'move', status: 'applied',
    sequence, createdAt: now, snapshot: {
      before: player.values, after: player.values,
      studio: { type: 'start', sceneId: scene.id, seed: randomInt(1, 2_147_483_648) },
    },
  } });
  // The timer is the upper bound. An accepted result brings nextCheck forward.
  await tx.extensionPlayer.update({ where: { id: player.id }, data: { sequence, nextCheck: new Date(end + 1) } });
  return null;
}

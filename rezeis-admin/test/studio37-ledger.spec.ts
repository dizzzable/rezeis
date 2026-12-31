import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { it } from 'node:test';
import { business35, businessGrants35 } from '../src/modules/extensions/business35';
import { day, input35 } from '../src/modules/extensions/game35-shared';
import { result35 } from '../src/modules/extensions/policy35';
import { replaySlot37, result37, writeFacts37 } from '../src/modules/extensions/studio-round37';
import { seasonWindow37, type Studio37 } from '../src/modules/extensions/studio37';

const label = { ru: 'Клуб', en: 'Club' };
const studio: Studio37 = {
  sprites: [], tournament: { days: 7, scoring: 'sum', prizes: [2] },
  scenes: [{
    id: 'plain', title: label, seconds: 5, shots: 2, intervalMs: 200, goal: 5, gesture: 'tap',
    holdMs: 200, gravity: 0, bounce: 0, wind: 0,
    objects: [{ id: 'target', kind: 'target', shape: 'circle', x: 500, y: 500,
      w: 200, h: 200, vx: 0, vy: 0, fromMs: 0, toMs: 5000, points: 10, tone: 'accent', motion: 'none' }],
  }],
};

it('derives score, win, scene and the eight reserved words from a complete replay', async () => {
  const shot = [500,500,500,500,10,20] as const;
  const replay = await result37(studio, 'plain', [[...shot],[500,500,500,500,210,220]], 42, 221);
  assert.ok(replay);
  assert.equal(replay.move, 2);
  const memory = Array<number>(64).fill(17);
  writeFacts37(memory, replay, new Date(137 * day), 3);
  assert.deepEqual(memory.slice(0, 56), Array<number>(56).fill(17));
  assert.deepEqual(memory.slice(56), [1,20,2,2,2,220,137,3]);
  assert.equal((await result37(studio, 'plain', [[0,0,0,0,10,20],[0,0,0,0,210,220]], 42, 221))?.move, 1);
  assert.equal(await result37(studio, 'plain', [[...shot]], 42, 221), null);
  assert.equal(await result37(studio, 'absent', [[...shot],[500,500,500,500,210,220]], 42, 221), null);
  assert.equal(await result37(studio, 'plain', [[...shot],[500,500,500,500,210,220]], 42, 219), null);
  assert.equal(await result37(studio, 'plain', [[...shot],[500,500,500,500,210,220]], 42, 8001), null);
  assert.equal(await result37(studio, 'plain', [[...shot],[500,500,500,500,210,219]], 42, 1000), null);
});

it('blocks injected result fields, seed overrides, invalid scene IDs and mixed legacy traces', () => {
  const identity = { id: randomUUID(), sequence: 2, revision: 3, requestId: randomUUID(), subscriptionId: null };
  const start = { ...identity, action: 'start', sceneId: 'plain' };
  const finish = { ...identity, action: 'finish', roundId: randomUUID(), samples: [[100,100,100,100,200,210]] };
  assert.ok(input35.safeParse(start).success && input35.safeParse(finish).success);
  for (const patch of [{ seed: 1 }, { start: 5 }, { sceneId: '../x' }, { sceneId: '' }]) {
    assert.equal(input35.safeParse({ ...start, ...patch }).success, false);
  }
  for (const patch of [{ move: 2 }, { score: 1 }, { rank: 1 }, { seed: 1 }, { sceneId: 'plain' },
    { samples: Array(201).fill(finish.samples[0]) }, { samples: [...finish.samples, [100,100,200]] }]) {
    assert.equal(input35.safeParse({ ...finish, ...patch }).success, false);
  }
});

it('uses UTC epoch windows and reserves all place rewards even for scheduled WASM events', () => {
  assert.equal(seasonWindow37(studio.tournament!, 14 * day - 1).index, 1);
  assert.equal(seasonWindow37(studio.tournament!, 14 * day).index, 2);
  const spec = business35.parse({ studio, schema: 1, events: ['schedule'], leaderboard: true,
    readSubscription: false, readUser: false, moves: [{ label, cost: 0 }, { label, cost: 0 }],
    rewards: [{ kind: 'points.credit', label, amount: 1 }, { kind: 'promocode.issue', label, amount: 1 }] });
  const grants = businessGrants35(spec);
  for (const required of ['game.canvas', 'game.studio', 'game.leaderboard', 'promocode.issue', 'scheduler.run']) {
    assert.ok(grants.includes(required));
  }
  assert.ok(result35(spec, [0,0,0,1], null));
  assert.equal(result35(spec, [0,0,0,2], null), null);
  assert.equal(result35(spec, [0,0,0,2], 'schedule'), null);
});

it('bounds concurrent replays and releases admission on both error and success', async () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const first = replaySlot37('play:a', () => wait);
  try {
    await assert.rejects(replaySlot37('play:a', async () => 1), /busy/);
    await assert.rejects(replaySlot37('play:b', () => replaySlot37('play:c',
      () => replaySlot37('preview:d', async () => 1))), /busy/);
    assert.equal(await replaySlot37('play:b', async () => 2), 2);
  } finally { release(); await first; }
  assert.equal(await replaySlot37('play:a', async () => 3), 3);
});

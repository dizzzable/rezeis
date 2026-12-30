import 'reflect-metadata';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { scoreRound } from '../src/modules/extensions/arena35';
import { business35, businessGrants35, type Arena35 } from '../src/modules/extensions/business35';
import { input35 } from '../src/modules/extensions/game35-shared';
import { result35 } from '../src/modules/extensions/policy35';

const arena: Arena35 = { scene: 'orbit', shots: 3, seconds: 5, threshold: 2, intervalMs: 120,
  targets: [{ x: 100, y: 200, radius: 50 }, { x: 600, y: 500, radius: 100 }], dailyCodes: [1] };
const label = { ru: 'Код', en: 'Code' };
const game = { schema: 2, leaderboard: true, moves: [{ label, cost: 0 }, { label, cost: 0 }],
  events: [], readSubscription: false, readUser: false, arena,
  rewards: [{ kind: 'promocode.issue', label, amount: 1 }] };

it('validates all target coordinates, monotonic timing, duration and completion', () => {
  const pattern = [0,1,1];
  assert.deepEqual(scoreRound(arena, pattern, [[0,0,0],[600,500,130],[700,500,250]], 255),
    { hits: 2, streak: 2, elapsed: 250 });
  for (const [x, y, t, elapsed] of [[1001,500,300,330],[0,-1,300,330],[0,0,190,300],[0,0,300,280],
    [0,0,300,8001],[0,0,5001,6000]]) {
    assert.equal(scoreRound(arena, pattern, [[100,200,0],[300,200,130],[x,y,t]], elapsed), null);
  }
  assert.equal(scoreRound(arena, pattern, [[100,200,0]], 2000), null);
  assert.equal(input35.safeParse({ action: 'finish', hits: 42 }).success, false);
});
it('requires explicit canvas access and reserves podium codes for the host', () => {
  const parsed = business35.parse(game);
  assert.ok(businessGrants35(parsed).includes('game.canvas'));
  assert.equal(result35(parsed, [10,0,0,1], null), null);
  for (const patch of [{ arena: { ...arena, threshold: 4 } }, { arena: { ...arena, html: '<script>' } },
    { leaderboard: false }, { events: ['schedule'] }, { moves: [{ label, cost: 1 }, { label, cost: 0 }] },
    { rewards: [{ label, kind: 'points.credit', amount: 2 }] }]) {
    assert.equal(business35.safeParse({ ...game, ...patch }).success, false);
  }
});

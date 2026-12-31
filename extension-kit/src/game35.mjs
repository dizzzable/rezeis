import { z } from 'zod/v4';
import { boardBlocked35, events35 } from './business35.ts';
import { replay37, sample37, seasonWindow37 } from './studio37.ts';
import { evaluate34 } from './compute.mjs';

const counter = z.int().min(0).max(1_000_000);
const move = z.int().min(1).max(8);
const input = z.strictObject({
  move: move.optional(),
  values: z.array(z.int32()).max(8).optional(),
  now: z.int().min(0).max(8_640_000_000_000_000).optional(),
  roomVersion: z.int().min(0).max(2147483646).optional(),
  sceneId: z.string().max(32).optional(),
  seed: z.int().min(1).max(2147483647).optional(),
  samples: z.array(sample37).min(1).max(200).optional(),
  hits: z.int().min(0).max(240).optional(),
  streak: z.int().min(0).max(240).optional(),
  elapsed: z.int().min(0).max(180000).optional(),
  event: z.enum(events35).optional(),
  roll: z.int().min(0).max(9999).optional(),
  ageDays: z.int().min(0).max(100_000).optional(),
  daysLeft: z.int().min(-1).max(100_000).optional(),
  confirmCost: counter.optional(),
}).refine(value => [value.move, value.event, value.sceneId].filter(item => item !== undefined).length === 1 &&
  (value.sceneId !== undefined ? !!value.samples : !value.samples && value.seed === undefined));
const bank = z.array(z.int32()).length(64);
const scenario = z.strictObject({
  storage: bank.optional(),
  room: z.strictObject({
    id: z.int().min(1).max(64), version: z.int().min(0).max(2147483646),
    values: z.array(z.int32()).length(8),
  }).optional(),
  state: z.tuple([counter, counter, counter]).optional(),
  steps: z.array(input).min(1).max(12),
});

// Fixtures model the numeric ABI only. A preview never calls a rewards service.
// Rolls and facts are local test data. Live Rezeis derives them independently.
export function simulateGame35(game, modules, fixture, previous) {
  const parsed = scenario.safeParse(fixture);
  if (!parsed.success) return null;
  let state = parsed.data.state ?? previous?.state ?? [0, 0, 0];
  let storage = [...(parsed.data.storage ?? previous?.storage ?? Array(64).fill(0))];
  // A Studio preview models one day. The host counts starts independently of guest memory.
  let attempts = previous?.attempts ?? 0;
  const { runtime } = game;
  if (!runtime?.rooms && parsed.data.room) return null;
  let room = runtime?.rooms ? parsed.data.room ?? structuredClone(previous?.room) ??
    { id: 1, version: 0, values: Array(8).fill(0) } : null;
  if (room && room.id > runtime.rooms) return null;
  let tournament = previous?.tournament;
  let lastMoveAt = previous?.lastMoveAt ?? null;
  let serverNow = previous?.serverNow ?? 0;
  const day = 86_400_000;
  const steps = [];
  for (const step of parsed.data.steps) {
    const { event, roll = 5000 } = step;
    let move = step.move ?? 0;
    let round;
    let trace;
    if (runtime) {
      const values = step.values ?? [];
      if (event ? step.values !== undefined : values.length !== runtime.inputs.length ||
          values.some((v, i) => v < runtime.inputs[i].min || v > runtime.inputs[i].max)) return null;
      if (step.roomVersion !== room?.version) return null;
      const now = step.now ?? serverNow + 1000;
      if (now < serverNow || now > 8_640_000_000_000_000) return null;
      if (Math.floor(now / day) !== Math.floor(serverNow / day)) attempts = 0;
      serverNow = now;
      storage.fill(0, 40);
      if (room) storage.splice(40, 8, ...room.values);
      storage.splice(48, values.length, ...values);
      const elapsedMs = lastMoveAt === null ? -1 : Math.min(2147483647, now - lastMoveAt);
      storage.splice(56, 8, Math.floor(now / day), now % day, elapsedMs, attempts, room?.id ?? 0,
        room?.version ?? 0, values.length, event === 'referral' ? 1 : 0);
      trace = { now, elapsedMs, attempts, values, roomVersion: room?.version, facts: storage.slice(56) };
    } else if (step.now !== undefined || step.values !== undefined || step.roomVersion !== undefined) return null;
    if (step.sceneId !== undefined) {
      const index = game.studio?.scenes.findIndex(s => s.id === step.sceneId);
      const scene = game.studio?.scenes[index];
      if (!scene || step.hits !== undefined || step.streak !== undefined) return null;
      round = replay37(scene, step.samples, step.elapsed ?? scene.seconds*1000, step.seed ?? 1);
      if (!round) return null;
      move = round.score >= scene.goal ? 2 : 1;
      storage.splice(56, 8, index + 1, round.score, round.hits, scene.shots, round.streak, round.elapsed, 0, ++attempts);
    } else if (game.studio && !event) return null;
    if (move && boardBlocked35(game, move, state)) return null;
    const cost = move ? game.moves[move - 1]?.cost : 0;
    if (cost === undefined || cost !== (step.confirmCost ?? 0) || (event && !game.events.includes(event))) return null;
    if (game.arena) {
      const { hits, streak = 0, elapsed = game.arena.seconds * 1000 } = step;
      if (event || hits === undefined || hits > game.arena.shots || streak > hits ||
          elapsed > game.arena.seconds * 1000 || elapsed < (game.arena.shots - 1) * game.arena.intervalMs ||
          move !== (hits >= game.arena.threshold ? 2 : 1)) return null;
      storage[60] = streak;
      storage[61] = elapsed;
      storage[62] = 0;
      storage[63] = steps.length + 1;
    } else if (!round && (step.hits !== undefined || step.streak !== undefined || step.elapsed !== undefined)) return null;
    const code = game.arena ? step.hits : event ? events35.indexOf(event) + 1 : 0;
    const age = game.readUser ? step.ageDays ?? 0 : -1;
    const days = game.readSubscription ? step.daysLeft ?? -1 : -1;
    const raw = evaluate34(modules, { args: [move, ...state, roll, code, age, days], count: 4, storage });
    if (!raw?.ok || !bank.safeParse(raw.storage).success || raw.values.length !== 4 || raw.values.some(v => !counter.safeParse(v).success)) return null;
    const index = raw.values[3];
    if (game.studio?.tournament?.prizes.includes(index) || index > game.rewards.length || game.arena?.dailyCodes.includes(index) || (index && (event === 'refund' || event === 'chargeback'))) return null;
    if (runtime?.tournament) {
      // Only a positive increase during an active season can enter the
      // ranking. Reserved indices are never valid direct requests.
      const spec = runtime.tournament;
      const delta = raw.values[0] - state[0];
      if (spec.prizes.includes(index) || delta < 0) return null;
      const season = seasonWindow37(spec, serverNow);
      const old = tournament?.index === season.index ? tournament.score : 0;
      const earned = season.active ? delta : 0;
      const score = spec.scoring === 'sum' ? old + earned : Math.max(old, earned);
      tournament = { ...season, earned, score };
      trace.tournament = tournament;
    }
    state = raw.values.slice(0, 3);
    storage = raw.storage;
    if (runtime) {
      if (room) room = { ...room, version: room.version + 1, values: storage.slice(40, 48) };
      storage.fill(0, 40);
      if (move) { attempts++; lastMoveAt = serverNow; }
      trace.inventoryValues = storage.slice(0, runtime.inventory);
      trace.room = room;
    }
    steps.push({ ...(trace && { runtime: trace }), ...(round && { sceneId: step.sceneId, round }), move, event: event ?? null, roll, cost, state, rewardIndex: index,
      reward: index ? structuredClone(game.rewards[index - 1]) : null });
  }
  return { simulated: true, steps, state, storage, ...(tournament && { tournament }), ...(game.studio && { attempts }),
    ...(runtime && { room, lastMoveAt, serverNow, attempts, inventoryValues: storage.slice(0, runtime.inventory) }) };
}

// Trace the isolated WASM execution using synthetic inputs only. Stop on the
// first failure, never treat a partial trace as a committed Preview session.
export function debugGame40(game, modules, fixture) {
  const trace = [];
  const fail = (field, ru, en) => ({ completed: false, trace, failure: { field, ru, en } });
  const result = scenario.safeParse(fixture);
  if (!result.success) return fail(result.error.issues[0].path.join('/'),
    'Проверьте входные данные сценария', 'Check the fixture fields');
  const { steps, ...initial } = result.data;
  let previous;
  for (const [i, step] of steps.entries()) {
    const path = 'steps/' + i;
    const run = simulateGame35(game, modules, { ...(i ? {} : initial), steps: [step] }, previous);
    if (!run) {
      const expected = game.runtime.rooms ? previous?.room?.version ?? initial.room?.version ?? 0 : undefined;
      if (step.roomVersion !== expected) return fail(path + '/roomVersion',
        'Сверьте версию комнаты', 'Check the current room version');
      if (step.move && (game.moves[step.move - 1]?.cost !== (step.confirmCost ?? 0))) {
        return fail(path + '/move', 'Проверьте ход и его стоимость', 'Check move and cost');
      }
      if (step.event && !game.events.includes(step.event)) return fail(path + '/event',
        'Не выбрана подписка на событие', 'Event is not subscribed');
      if (step.now < previous?.serverNow) return fail(path + '/now',
        'Время не должно идти назад', 'Fixture time must be monotonic');
      const values = step.values ?? [];
      if (step.move && (values.length !== game.runtime.inputs.length ||
          values.some((v, idx) => v < game.runtime.inputs[idx].min || v > game.runtime.inputs[idx].max))) {
        return fail(path + '/values', 'Проверьте количество и диапазоны значений', 'Check value count and ranges');
      }
      return fail(path, 'Проверьте настройки сценария, результат WASM и индекс награды',
        'Check scenario settings, WASM output and reward index');
    }
    const before = previous?.storage ?? initial.storage ?? Array(64).fill(0);
    trace.push({
      ...run.steps[0],
      writes: run.storage.flatMap((value, slot) => value === before[slot] ? [] : [{ slot, from: before[slot], to: value }]),
    });
    previous = run;
  }
  return { completed: true, trace };
}

import { z } from 'zod/v4';
import { boardBlocked35, events35 } from './business35.ts';
import { replay37, sample37 } from './studio37.ts';
import { evaluate34 } from './compute.mjs';

const counter = z.int().min(0).max(1_000_000);
const move = z.int().min(1).max(8);
const input = z.strictObject({
  move: move.optional(),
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
  const steps = [];
  for (const step of parsed.data.steps) {
    const { event, roll = 5000 } = step;
    let move = step.move ?? 0;
    let round;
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
    state = raw.values.slice(0, 3);
    storage = raw.storage;
    steps.push({ ...(round && { sceneId: step.sceneId, round }), move, event: event ?? null, roll, cost, state, rewardIndex: index,
      reward: index ? structuredClone(game.rewards[index - 1]) : null });
  }
  return { simulated: true, steps, state, storage, ...(game.studio && { attempts }) };
}

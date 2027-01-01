// Canonical business ABI for the Kit and Rezeis. Sync using scripts/sync-package33.mjs.
import { z } from 'zod/v4';
import { parseMarkup } from './markup.ts';
import { studio37 } from './studio37.ts';

import {
  events35, placements60, replacePlacements60, platform50, platform60, platform90, platformGrants50, isNewOp90, invalidRoute80,
  platformPermissions50, platformPermissions60, platformPermissions70, platformPermissions80, platformPermissions90,
  validRoutes50, type Platform50,
} from './platform-spec50.ts';
export { events35 };
export type Event35 = typeof events35[number];

export const rewardKinds35 = [
  'points.credit', 'subscription.extend', 'subscription.traffic.add',
  'subscription.devices.add', 'discount.grant', 'promocode.issue', 'notification.send.self',
] as const;
export type RewardKind35 = typeof rewardKinds35[number];
export const rewardLimits35: Readonly<Record<RewardKind35, number>> = {
  'points.credit': 1_000_000, 'subscription.extend': 365, 'subscription.traffic.add': 10_000,
  'subscription.devices.add': 100, 'discount.grant': 90, 'promocode.issue': 365, 'notification.send.self': 1,
};
export const businessPermissions35 = [
  'game.state', 'game.leaderboard', 'game.canvas', 'game.studio',
  'game.runtime', 'game.rooms', 'game.audio', 'game.inventory',
  'runtime.home', 'runtime.subscriptions', 'runtime.bonuses', 'runtime.admin', 'user.read.self', 'subscription.read.self',
  'points.debit', 'events.subscribe', 'scheduler.run', ...rewardKinds35, ...platformPermissions50, ...platformPermissions60, ...platformPermissions70, ...platformPermissions80, ...platformPermissions90,
] as const;

const text = z.string().min(1).max(120).regex(/^(?=.*\S)[^\p{Cc}\u202a-\u202e\u2066-\u2069]+$/u)
  .refine(value => !/[\uD800-\uDFFF]/u.test(value));
const label = z.strictObject({ ru: text, en: text });
const reward = z.strictObject({
  kind: z.enum(rewardKinds35), amount: z.int().positive(), label,
}).refine(value => value.amount <= rewardLimits35[value.kind] &&
  (value.kind !== 'notification.send.self' || !/[<>]/.test(value.label.ru + value.label.en)), { path: ['amount'] });

// A bounded, host-rendered canvas. No markup, remote assets or script are accepted.
export const arena35 = z.strictObject({
  scene: z.enum(['rooftops', 'orbit', 'garden', 'arcade', 'custom']),
  artwork: z.array(z.strictObject({
    on: z.enum(['board', 'target', 'active', 'idle']),
    tone: z.enum(['accent', 'ink', 'text', 'surface']),
    motion: z.enum(['none', 'float', 'pulse', 'spin']),
    opacity: z.int().min(1).max(100),
    points: z.array(z.tuple([z.int().min(-100).max(100), z.int().min(-100).max(100)])).min(3).max(24),
  })).max(16).optional(),
  targets: z.array(z.strictObject({
    x: z.int().min(40).max(960), y: z.int().min(40).max(960),
    radius: z.int().min(30).max(350),
  })).min(1).max(32),
  shots: z.int().min(1).max(240),
  seconds: z.int().min(5).max(180),
  intervalMs: z.int().min(80).max(3000),
  threshold: z.int().min(1).max(240),
  dailyCodes: z.array(z.int().min(1).max(16)).max(10),
}).refine(a => (a.scene !== 'custom' || a.artwork?.some(layer => layer.on === 'target')) &&
  a.threshold <= a.shots && a.intervalMs * a.shots <= a.seconds * 1000);
export type Arena35 = z.infer<typeof arena35>;

const boundedText = (limit: number) => z.string().max(limit).refine(value =>
  !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value) && new TextEncoder().encode(value).length <= limit);
const runtimeBody = z.strictObject({
  js: boundedText(262144).refine(source => source.trim().length > 0),
  html: boundedText(16384), css: boundedText(16384),
  width: z.int().min(240).max(1280), height: z.int().min(160).max(960),
  surface: z.enum(['2d', 'webgl2']), audio: z.boolean(),
  inputs: z.array(z.strictObject({ min: z.int32(), max: z.int32() }).refine(range => range.min <= range.max)).max(8),
  inventory: z.int().min(0).max(16), rooms: z.int().min(0).max(64),
  tournament: z.strictObject({
    days: z.int().min(1).max(90), scoring: z.enum(['best', 'sum']),
    prizes: z.array(z.int().min(1).max(16)).min(1).max(10),
    startsOn: z.iso.date().refine(value => value >= '1970-01-01').optional(),
  }).optional(),
  placements: z.array(z.enum(['profile', 'home', 'subscriptions', 'bonuses', 'admin'])).min(1).max(5)
    .refine(values => new Set(values).size === values.length),
});
const runtimeBody60 = runtimeBody.extend({
  js: boundedText(1048576).refine(source => source.trim().length > 0),
  placements: z.array(z.enum(['profile', 'home', 'subscriptions', 'bonuses', 'admin', ...placements60]))
    .min(1).max(5 + placements60.length).refine(values => new Set(values).size === values.length),
});
function validMarkup(runtime: z.infer<typeof runtimeBody60>, ctx: z.RefinementCtx, dynamic: boolean, fullstack = false) {
  try { parseMarkup(runtime.html, runtime.css, dynamic, fullstack); }
  catch (error) {
    ctx.addIssue({ code: 'custom', path: [error instanceof RangeError && error.message === 'css' ? 'css' : 'html'] });
  }
}
export const runtime40 = runtimeBody.superRefine((runtime, ctx) => validMarkup(runtime, ctx, false));
export const runtime60 = runtimeBody60.superRefine((runtime, ctx) => validMarkup(runtime, ctx, true, true));
export type Runtime40 = z.infer<typeof runtime60>;

export const business35 = z.strictObject({
  sdk90: z.literal(true).optional(), sdk70: z.literal(true).optional(), app: z.literal(true).optional(),
  runtime: runtimeBody60.optional(),
  platform: z.union([platform50, platform60, platform90]).transform((value): Platform50 => value).optional(),
  studio: studio37.optional(),
  board: z.strictObject({
    columns: z.int().min(1).max(5),
    actions: z.array(z.strictObject({
      glyph: z.enum(['orb', 'roofs', 'gift', 'star', 'target', 'coin', 'bolt', 'heart']),
      meter: z.strictObject({ counter: z.int().min(0).max(2), goal: z.int().min(1).max(1_000_000) }).optional(),
      blocked: z.array(z.strictObject({ counter: z.int().min(0).max(2), value: z.int().min(0).max(1_000_000) })).max(8),
    })).min(1).max(8),
  }).optional(),
  arena: arena35.optional(),
  schema: z.int().min(1).max(1_000_000),
  moves: z.array(z.strictObject({ label, cost: z.int().min(0).max(1_000_000) })).max(8),
  rewards: z.array(reward).max(16),
  leaderboard: z.boolean(),
  events: z.array(z.enum(events35)).max(events35.length).refine(values => new Set(values).size === values.length),
  readUser: z.boolean(),
  readSubscription: z.boolean(),
}).superRefine((game, ctx) => {
  const full = game.platform?.fullstack;
  if (game.sdk90 ? (!game.sdk70 || !game.platform || !!invalidRoute80(game.platform)) :
      (full?.receipts || full?.connector || game.platform?.routes.some(r => r.operations.some(isNewOp90)))) {
    ctx.addIssue({code:'custom',path:['sdk90']});
  }
  if (game.sdk70 ? !full : !!(game.app || full?.integrations || full?.events || full?.calendar)) {
    ctx.addIssue({ code: 'custom', path: ['sdk70'] });
  }
  if (full?.forms && (!game.app || !game.sdk70)) {
    ctx.addIssue({ code:'custom', path:['platform','fullstack','forms'] });
  }
  if (game.app) {
    // Apps do not receive a WASM entry point, economic actions or game events.
    // The host may still grant separately declared price rules and service events.
    if (!game.runtime || game.moves.length || game.rewards.length || game.leaderboard || game.events.length ||
        game.readUser || game.readSubscription || game.runtime.tournament || game.runtime.rooms ||
        game.runtime.inventory || game.runtime.inputs.length || game.platform?.routes.some(r => r.trigger !== 'api')) {
      ctx.addIssue({ code: 'custom', path: ['app'] });
    }
  } else if (!game.moves.length) ctx.addIssue({ code: 'custom', path: ['moves'] });
  if (game.runtime) {
    const fullstack = !!game.platform?.fullstack;
    if (!fullstack && !runtimeBody.safeParse(game.runtime).success) ctx.addIssue({ code: 'custom', path: ['runtime'] });
    validMarkup(game.runtime, ctx, !!game.platform && game.platform.ui !== 'canvas', fullstack);
  }
  if (game.platform?.fullstack?.replace &&
      !game.runtime?.placements.some(place => replacePlacements60.includes(place))) {
    ctx.addIssue({ code: 'custom', path: ['platform', 'fullstack', 'replace'] });
  }
  if (game.platform && !validRoutes50(game.platform, game)) ctx.addIssue({ code: 'custom', path: ['platform', 'routes'] });
}).refine(game => !game.board || (!game.arena && game.board.actions.length === game.moves.length),
  { path: ['board'] }).refine(game => !game.arena || (
  game.events.length === 0 && game.moves.length === 2 && game.moves.every(move => move.cost === 0) &&
  (!game.arena.dailyCodes.length || game.leaderboard) &&
  game.arena.dailyCodes.every(i => game.rewards[i - 1]?.kind === 'promocode.issue')
), { path: ['arena'] }).refine(game => !game.studio || (
  !game.board && !game.arena && game.moves.length === 2 && game.moves.every(move => move.cost === 0) &&
  (!game.studio.tournament || (game.leaderboard && game.studio.tournament.prizes.every(i => !!game.rewards[i - 1])))
), { path: ['studio'] }).refine(game => !game.runtime || (!game.studio && !game.arena && !game.board),
  { path: ['runtime'] }).refine(game => !game.runtime?.rooms || (!game.readUser && !game.readSubscription && !game.events.length),
  { path: ['runtime', 'rooms'] }).refine(game => !game.runtime?.tournament || (
  game.runtime.rooms === 0 && game.leaderboard && !game.events.length && game.moves.every(move => move.cost === 0) &&
  game.runtime.tournament.prizes.every(i => game.rewards[i - 1]?.kind === 'promocode.issue')
), { path: ['runtime', 'tournament'] });
export type Business35 = z.infer<typeof business35>;

export function businessGrants35(b: Business35): string[] {
  const grants = new Set<string>();
  if (b.sdk70) grants.add('catalog.launch');
  if (!b.app) grants.add('game.state');
  if (!b.app && (b.arena || b.board || b.studio || b.runtime)) grants.add('game.canvas');
  if (b.runtime) {
    grants.add(b.app ? 'app.runtime' : 'game.runtime');
    if (b.runtime.rooms) grants.add('game.rooms');
    if (b.runtime.audio) grants.add(b.app ? 'app.audio' : 'game.audio');
    if (b.runtime.inventory) grants.add('game.inventory');
    for (const slot of b.runtime.placements) if (slot !== 'profile') grants.add('runtime.' + slot);
  }
  if (b.platform) for (const grant of platformGrants50(b.platform)) grants.add(grant);
  if (b.studio) grants.add('game.studio');
  if (b.leaderboard) grants.add('game.leaderboard');
  if (b.readUser) grants.add('user.read.self');
  if (b.readSubscription) grants.add('subscription.read.self');
  if (b.moves.some(move => move.cost > 0)) grants.add('points.debit');
  if (b.events.some(event => event !== 'schedule')) grants.add('events.subscribe');
  if (b.events.includes('schedule')) grants.add('scheduler.run');
  for (const item of b.rewards) grants.add(item.kind);
  return [...grants];
}

/** Only public game counters can affect the controls. Private WASM memory is not a view model. */
export function boardBlocked35(game: Business35, move: number, state: readonly number[]) {
  const button = game.board?.actions[move - 1];
  return !!button && (!!(button.meter && state[button.meter.counter] >= button.meter.goal) ||
    button.blocked.some(rule => state[rule.counter] === rule.value));
}

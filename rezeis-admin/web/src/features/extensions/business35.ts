// Canonical business ABI for the Kit and Rezeis. Sync using scripts/sync-package33.mjs.
import { z } from 'zod/v4';

// Numeric event IDs in WASM are 1-based. Keep the order stable.
export const events35 = [
  'registration', 'firstPurchase', 'renewal', 'addon', 'referral', 'login',
  'birthday', 'refund', 'chargeback', 'expiry', 'schedule',
] as const;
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
  'game.state', 'game.leaderboard', 'user.read.self', 'subscription.read.self',
  'points.debit', 'events.subscribe', 'scheduler.run', ...rewardKinds35,
] as const;

const text = z.string().min(1).max(120).regex(/^(?=.*\S)[^\p{Cc}\u202a-\u202e\u2066-\u2069]+$/u)
  .refine(value => !/[\uD800-\uDFFF]/u.test(value));
const label = z.strictObject({ ru: text, en: text });
const reward = z.strictObject({
  kind: z.enum(rewardKinds35), amount: z.int().positive(), label,
}).refine(value => value.amount <= rewardLimits35[value.kind] &&
  (value.kind !== 'notification.send.self' || !/[<>]/.test(value.label.ru + value.label.en)), { path: ['amount'] });

export const business35 = z.strictObject({
  schema: z.int().min(1).max(1_000_000),
  moves: z.array(z.strictObject({ label, cost: z.int().min(0).max(1_000_000) })).min(1).max(8),
  rewards: z.array(reward).max(16),
  leaderboard: z.boolean(),
  events: z.array(z.enum(events35)).max(events35.length).refine(values => new Set(values).size === values.length),
  readUser: z.boolean(),
  readSubscription: z.boolean(),
});
export type Business35 = z.infer<typeof business35>;

export function businessGrants35(b: Business35): string[] {
  const grants = new Set<string>(['game.state']);
  if (b.leaderboard) grants.add('game.leaderboard');
  if (b.readUser) grants.add('user.read.self');
  if (b.readSubscription) grants.add('subscription.read.self');
  if (b.moves.some(move => move.cost > 0)) grants.add('points.debit');
  if (b.events.some(event => event !== 'schedule')) grants.add('events.subscribe');
  if (b.events.includes('schedule')) grants.add('scheduler.run');
  for (const item of b.rewards) grants.add(item.kind);
  return [...grants];
}

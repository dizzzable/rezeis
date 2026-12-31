import { ConflictException } from '@nestjs/common';
import type { ExtensionInstallation, Prisma } from '@prisma/client';
import { z } from 'zod';
import { checkedTargets60 } from './fullstack60';
import { ensureStorage50 } from './storage50';
import { sample37 } from './studio37';
import { businessGrants35, businessPermissions35, events35, rewardKinds35, type Business35, type Event35 } from './business35';

const positive = z.int().positive().max(1_000_000_000);
const budget = z.strictObject({
  kind: z.enum([...rewardKinds35, 'points.debit']),
  perAction: positive, perUserDay: positive, perUserMonth: positive, totalMonth: positive,
}).refine(b => b.perAction <= b.perUserDay && b.perUserDay <= b.perUserMonth && b.perUserMonth <= b.totalMonth);
export const policy35 = z.strictObject({
  grants: z.array(z.enum(businessPermissions35)).min(1).max(46),
  attemptsPerDay: z.int().positive().max(1500),
  minAgeDays: z.int().min(0).max(3650),
  paidOnly: z.boolean(),
  planIds: z.array(z.string().min(1).max(96)).max(500),
  scheduleHours: z.int().min(1).max(720),
  budgets: z.array(budget).max(8),
});
export type Policy35 = z.infer<typeof policy35>;
export function approved35(b: Business35, saved: unknown) {
  const policy = policy35.safeParse(saved).data;
  const grants = businessGrants35(b);
  const expected = new Set<string>(b.rewards.map(r => r.kind));
  if (b.moves.some(m => m.cost)) expected.add('points.debit');
  if (!policy || (!b.board && policy.attemptsPerDay > 1000) || policy.grants.length !== grants.length || grants.some(g => !policy.grants.some(k => k === g)) ||
      new Set(policy.planIds).size !== policy.planIds.length || policy.budgets.length !== expected.size ||
      policy.budgets.some(limit => !expected.delete(limit.kind))) throw new ConflictException('EXTENSION_GRANTS_REQUIRED');
  return policy;
}

export async function activateGame35(tx: Prisma.TransactionClient, row: ExtensionInstallation, b: Business35, key?: string) {
  // The refund sweep uses this row lock even when a game is disabled.
  // Serialize before checking pending decisions, not only on the later write.
  const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM extension_installations
    WHERE id = ${row.id} AND generation = ${row.generation} AND NOT enabled AND NOT removed FOR UPDATE`;
  if (!locked.length) throw new ConflictException('EXTENSION_CONFLICT');
  const where = { installationId: row.id };
  const game = await tx.extensionGame.findUnique({ where });
  if (!game || game.generation !== row.generation || game.activatedAt ||
      await tx.extensionGameEntry.count({ where: { ...where, status: 'manual' } })) {
    throw new ConflictException('EXTENSION_GRANTS_REQUIRED');
  }
  approved35(b, game.policy);
  if (b.platform) {
    try { await ensureStorage50(tx, row.id, b.platform.storage); }
    catch { throw new ConflictException('EXTENSION_CONFLICT'); }
    const generation = row.generation + 1;
    const saved = await tx.extensionPlatform.findUnique({ where });
    if (saved?.generation !== generation) throw new ConflictException('EXTENSION_GRANTS_REQUIRED');
    if (!key) throw new ConflictException('EXTENSION_GRANTS_REQUIRED');
    try { checkedTargets60(b.platform, saved, key); }
    catch { throw new ConflictException('EXTENSION_GRANTS_REQUIRED'); }
  }
  await tx.extensionGame.update({ where, data: { generation: row.generation + 1, activatedAt: new Date() } });
}

const value = z.int().min(0).max(1_000_000);
const state35 = z.tuple([value, value, value]);
export const preview35 = z.strictObject({
  values: z.array(z.int32()).max(8).optional(),
  roomStorage: z.array(z.int32()).length(8).optional(),
  roomVersion: z.int32().nonnegative().optional(),
  roomId: z.int().min(1).max(64).optional(),
  elapsedMs: z.int32().min(-1).optional(),
  hits: z.int().min(0).max(240).optional(),
  sceneId: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/).optional(),
  samples: z.array(sample37).min(1).max(200).optional(),
  seed: z.int().min(1).max(2_147_483_647).optional(),
  generation: z.int().positive(), policy: policy35, move: z.int().min(0).max(8), event: z.enum(events35).nullable(),
  storage: z.array(z.int32()).length(64).optional(),
  state: state35, roll: z.int().min(0).max(9999), ageDays: z.int().min(0).max(100_000),
  daysLeft: z.int().min(-1).max(100_000), points: z.int().min(0).max(1_000_000_000), paid: z.boolean(),
  planId: z.string().min(1).max(96).nullable(), attempts: value,
});
export type Facts35 = Pick<z.infer<typeof preview35>, 'ageDays' | 'daysLeft' | 'points' | 'paid' | 'planId' | 'attempts'>;
export function needsSub35(b: Business35, p: Policy35) {
  return !!(p.paidOnly || p.planIds.length || b.readSubscription || b.events.includes('expiry') ||
    b.rewards.some(r => r.kind.startsWith('subscription.')));
}
export function eligible35(b: Business35, p: Policy35, f: Facts35, move: number) {
  if (f.ageDays < p.minAgeDays) return 'age';
  if (p.paidOnly && !f.paid) return 'paid';
  if (p.planIds.length && (!f.planId || !p.planIds.includes(f.planId))) return 'plan';
  if (needsSub35(b, p) && !f.planId) return 'subscription';
  if (move) {
    if (!b.moves[move - 1]) return 'invalid';
    if (f.attempts >= p.attemptsPerDay) return 'attempts';
    if (f.points < b.moves[move - 1].cost) return 'points';
  }
  return null;
}
export function args35(b: Business35, move: number, state: number[], roll: number, event: Event35 | null, f: Facts35) {
  return [move, ...state, roll, event ? events35.indexOf(event) + 1 : 0,
    b.readUser ? f.ageDays : -1, b.readSubscription ? f.daysLeft : -1];
}
export function result35(b: Business35, output: number[] | null, event: Event35 | null, previousScore = 0) {
  if (!output || output.length !== 4 || !state35.safeParse(output.slice(0, 3)).success ||
      !Number.isInteger(output[3]) || output[3] < 0 || output[3] > b.rewards.length || b.arena?.dailyCodes.includes(output[3]) ||
      b.studio?.tournament?.prizes.includes(output[3]) ||
      (b.runtime?.tournament && (output[0] < previousScore || b.runtime.tournament.prizes.includes(output[3]))) ||
      (output[3] !== 0 && (event === 'refund' || event === 'chargeback'))) return null;
  return { state: output.slice(0, 3), reward: output[3] };
}

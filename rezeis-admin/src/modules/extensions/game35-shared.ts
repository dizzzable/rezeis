import { createHash } from 'node:crypto';
import { ConflictException, NotFoundException } from '@nestjs/common';
import type { ExtensionInstallation, Prisma } from '@prisma/client';
import { z } from 'zod';
import { formAction80 } from './form-command80';
import { sample37 } from './studio37';
import { type Business35 } from './business35';
import { readRegistered, type NoticePackage } from './extension-package';
import { open50 } from './platform-webhook50';
import { approved35, type Policy35 } from './policy35';

export type Tx35 = Prisma.TransactionClient;
export type Game35 = { row: ExtensionInstallation; pkg: NoticePackage; spec: Business35 };
export type Active35 = Game35 & { policy: Policy35; since: Date };
export const day = 86_400_000;
export const intDay = (at: Date) => Math.floor(at.getTime() / day);
export const principal35 = (id: string, user: string) =>
  createHash('sha256').update(JSON.stringify([id, user])).digest('hex');
export const object35 = (x: unknown): Record<string, unknown> =>
  x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {};
export const subName35 = (x: unknown) => {
  const name = object35(x).name;
  return typeof name === 'string' ? name.slice(0, 96) : '';
};
export const subPlan35 = (x: unknown) => {
  const id = object35(x).id;
  return typeof id === 'string' && id ? id : null;
};
export const identity35 = z.union([
  z.strictObject({ userId: z.string().min(1).max(96) }),
  z.strictObject({ telegramId: z.string().regex(/^[1-9]\d{0,17}$/) }),
]);
const command = { id: z.uuid(), revision: z.int().positive(), sequence: z.int().nonnegative(),
  subscriptionId: z.string().min(1).max(96).nullable(), requestId: z.uuid() };
const knownRuntimes = z.array(z.strictObject({ id: command.id, revision: command.revision }))
  .min(1).max(4).refine(items => new Set(items.map(item => item.id)).size === items.length).optional();
export const input35 = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('list'), knownRuntimes }),
  formAction80,
  z.strictObject({ action: z.literal('catalog') }),
  z.strictObject({ action: z.literal('favorites') }),
  z.strictObject({ action: z.literal('favorite'), id:command.id, revision:command.revision, enabled:z.boolean() }),
  z.strictObject({ action: z.literal('open'), id: command.id, revision: command.revision, knownRuntimes }),
  z.strictObject({ action: z.literal('start'), ...command, sceneId: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/).optional() }),
  z.strictObject({ action: z.literal('podium'), ...command }),
  z.strictObject({ action: z.literal('finish'), ...command, roundId: z.uuid(),
    samples: z.union([
      z.array(z.tuple([z.int().min(0).max(1000), z.int().min(0).max(1000), z.int().min(0).max(180000)])).min(1).max(240),
      z.array(sample37).min(1).max(200),
    ]) }),
  z.strictObject({ action: z.literal('leave'), ...command }),
  z.strictObject({ action: z.literal('join'), ...command }),
  z.strictObject({ action: z.literal('move'), ...command, move: z.int().min(1).max(8), knownRuntimes,
    values: z.array(z.int32()).max(8).optional(), roomVersion: z.int32().nonnegative().optional(),
    confirmation: z.string().regex(/^\d{13}\.[a-f0-9]{64}$/).optional() }),
]);
export type Command35 = Exclude<z.infer<typeof input35>, { action: 'list' | 'open' | 'catalog' | 'favorite' | 'favorites' | 'forms' }>;

export async function game35(db: Tx35, id: string, key: string): Promise<Game35> {
  const row = await db.extensionInstallation.findUnique({ where: { id } });
  if (!row || row.removed || row.extensionId.startsWith('hot:')) throw new NotFoundException();
  const file = await db.extensionPackage.findUnique({
    where: { installationId_version: { installationId: id, version: row.currentVersion } },
  });
  if (!file) throw new NotFoundException();
  const pkg = readRegistered(Buffer.from(file.archive), file.sha256, key);
  const version = pkg.manifest.apiVersion;
  const spec = pkg.ui.business;
  if (!spec || (version === '9.0') !== !!spec.sdk90 || (spec.sdk70 ? version !== '7.0' && version !== '8.0' && version !== '9.0' :
      version !== (spec.platform?.fullstack ? '6.0' : spec.platform ? '5.0' : spec.runtime ? '4.0' : spec.studio ? '3.7' : '3.5')) ||
      pkg.manifest.id !== row.extensionId ||
      pkg.manifest.version !== row.currentVersion || pkg.manifest.publisher !== row.publisher || pkg.sha256 !== file.sha256) {
    throw new NotFoundException();
  }
  return { row, pkg, spec };
}

// Retain the decryption capability only on a verified server instance.
// The guest, API DTO and event caller never obtain a target or its key.
const aliases = new WeakMap<Active35, (blob: string) => Set<string>>();
export function connectedAliases35(game: Active35, blob: string) {
  const read = aliases.get(game);
  if (!read) throw new ConflictException('EXTENSION_CONFLICT');
  return read(blob);
}

export async function active35(db: Tx35, id: string, key: string): Promise<Active35> {
  const game = await game35(db, id, key);
  const { row, spec, pkg } = game;
  const policy = await db.extensionGame.findUnique({ where: { installationId: id } });
  if (!row.enabled || !policy?.activatedAt || policy.generation !== row.generation ||
      pkg.manifest.permissions.length !== row.grants.length || pkg.manifest.permissions.some(g => !row.grants.includes(g))) {
    throw new NotFoundException();
  }
  const verified = { ...game, policy: approved35(spec, policy.policy), since: policy.activatedAt };
  if (spec.platform && row.grants.includes('platform.webhook')) {
    aliases.set(verified, blob => new Set(open50(blob, key, id, row.generation).map(target => target.alias)));
  }
  return verified;
}

export async function locked35(tx: Tx35, game: Active35) {
  const { id, generation, currentVersion } = game.row;
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM extension_installations
    WHERE id = ${id} AND generation = ${generation} AND enabled AND NOT removed
    AND current_version = ${currentVersion} AND grants = ${game.row.grants}::text[] FOR UPDATE`;
  if (!rows.length) throw new ConflictException('EXTENSION_CONFLICT');
}
export const paused35 = async (tx: Tx35, installationId: string) => !!await tx.extensionGameEntry.findFirst({
  where: { installationId, status: 'manual' }, select: { id: true },
});

export async function sync35(tx: Tx35, subscriptionId: string | null) {
  if (!subscriptionId) return;
  const sub = await tx.subscription.findUniqueOrThrow({ where: { id: subscriptionId }, select: { remnawaveId: true } });
  // The host's existing pending-job sweep dispatches this only after commit.
  await tx.profileSyncJob.create({ data: {
    subscriptionId, action: sub.remnawaveId ? 'UPDATE' : 'CREATE', status: 'PENDING', payload: { source: 'PLUGIN' },
  } });
}

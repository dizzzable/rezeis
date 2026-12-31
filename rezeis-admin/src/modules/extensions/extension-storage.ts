import { createHash } from 'node:crypto';

import { ConflictException, ForbiddenException, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';

import type { PrismaService } from '../../common/prisma/prisma.service';
import { inspectPackage, invalid, validate, type NoticePackage } from './extension-package';
import { MAX_MODULE34, MAX_MODULES34, limits33 as maximum } from './package33';

const partSize = 1024 * 1024;
const limit = (max: number) => z.int().min(1024).max(max);
const limitsSchema = z.strictObject({
  fix: limit(maximum.fix), theme: limit(maximum.theme), page: limit(maximum.page),
  game: limit(maximum.game), module: limit(maximum.module),
});

export const wasmPolicy = z.strictObject({
  maxModuleBytes: limit(MAX_MODULE34), maxModules: z.int().min(1).max(MAX_MODULES34),
  memoryMiB: z.int().min(16).max(128), timeoutMs: z.int().min(100).max(5000),
  concurrency: z.int().min(1).max(3), violationLimit: z.int().min(2).max(20),
});
export type WasmPolicy = z.infer<typeof wasmPolicy>;
export const defaultWasm: WasmPolicy = {
  maxModuleBytes: MAX_MODULE34, maxModules: MAX_MODULES34, memoryMiB: 32, timeoutMs: 1500,
  concurrency: 1, violationLimit: 3,
};

export function permitsModules(policy: WasmPolicy, pkg: NoticePackage) {
  const modules = pkg.index?.modules;
  return !!modules && (pkg.index?.declaredPages ?? 0) <= policy.memoryMiB * 16 &&
    modules.length <= policy.maxModules && modules.every(m => m.bytes <= policy.maxModuleBytes);
}

type Tx = Prisma.TransactionClient;
type Actor = { id: string; tokenVersion: number };

export async function readLimits(db: Tx) {
  const { revision, wasm, ...limits } = await db.extensionPackageLimits.findUniqueOrThrow({
    where: { id: 1 }, select: { revision: true, wasm: true, fix: true, theme: true, page: true, game: true, module: true },
  });
  return { revision, limits, maximum, wasm: wasm == null ? defaultWasm : wasmPolicy.parse(wasm) };
}

export async function lockRegistry(tx: Tx, actor: Actor) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('rezeis:extension-registry')::bigint)`;
  const actors = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM admin_users WHERE id = ${actor.id} AND role = 'DEV'
      AND is_active AND NOT must_change_password AND token_version = ${actor.tokenVersion} FOR SHARE
  `;
  if (!actors.length) throw new ForbiddenException();
}

export async function updateLimits(db: PrismaService, actor: Actor, raw: unknown) {
  const { revision, limits, wasm } = validate(
    z.strictObject({ revision: z.int().positive(), limits: limitsSchema, wasm: wasmPolicy.optional() }), raw, 'limits');
  return db.$transaction(async tx => {
    await lockRegistry(tx, actor);
    const previous = await readLimits(tx);
    if (previous.revision !== revision) throw new ConflictException('EXTENSION_CONFLICT');
    await tx.extensionPackageLimits.update({ where: { id: 1 }, data: { ...limits, ...(wasm && { wasm }), revision: { increment: 1 } } });
    await tx.adminAuditLog.create({ data: {
      adminUserId: actor.id, action: 'extensions.limits',
      metadata: { revision: revision + 1, limits, previous: previous.limits, wasm: wasm ?? previous.wasm, previousWasm: previous.wasm },
    } });
    return { revision: revision + 1, limits, maximum, wasm: wasm ?? previous.wasm };
  });
}

// Size policy governs new uploads, not previously accepted versions. Recheck
// under the registry lock at confirmation so changing a limit revokes old reviews.
export async function checkLimits(db: Tx, pkg: NoticePackage) {
  const stats = pkg.packageStats;
  if (!stats) return;
  const policy = await readLimits(db);
  const { limits } = policy;
  const kind = stats.kind === 'app' ? 'module' : stats.kind;
  if (pkg.index?.modules && !permitsModules(policy.wasm, pkg)) invalid('ui.json/compute/modules', 'LIMIT');
  if (Math.max(stats.bytes, stats.unpackedBytes) > limits[kind]) {
    throw new PayloadTooLargeException({
      code: 'EXTENSION_PACKAGE_LIMIT', message: 'EXTENSION_PACKAGE_LIMIT',
      kind, limit: limits[kind],
    });
  }
  return policy;
}

const peaks = { peakUploadBytes: 0, peakValidationRss: 0, peakValidationArrayBuffers: 0 };
export function validationMemory() {
  const { rss, heapUsed, arrayBuffers } = process.memoryUsage();
  return { rss, heapUsed, arrayBuffers, ...peaks };
}

export function inspectUpload(bytes: Buffer) {
  peaks.peakUploadBytes = Math.max(peaks.peakUploadBytes, bytes.length);
  try {
    return inspectPackage(bytes);
  } finally {
    const { rss, arrayBuffers } = process.memoryUsage();
    peaks.peakValidationRss = Math.max(peaks.peakValidationRss, rss);
    peaks.peakValidationArrayBuffers = Math.max(peaks.peakValidationArrayBuffers, arrayBuffers);
  }
}

// Keep the original ZIP intact for history and rollback, but never serialize
// 50 MiB in a single Prisma request or fetch the binary on placement/list reads.
export async function saveParts(db: Tx, installationId: string, version: string, bytes: Buffer) {
  for (let offset = 0; offset < bytes.length; offset += partSize) {
    await db.extensionPackagePart.create({
      data: { installationId, version, part: offset / partSize, data: new Uint8Array(bytes.subarray(offset, offset + partSize)) },
      select: { part: true },
    });
  }
}

export function referencesAsset(pkg: NoticePackage, slot: string, path: string) {
  if (slot === 'cabinet.login' || slot === 'cabinet.register') return pkg.ui.skin?.bannerAsset === path;
  const app = slot.startsWith('admin.') ? pkg.ui.studio?.admin : pkg.ui.studio?.cabinet;
  return !!app && (app.theme?.fontAsset === path || app.theme?.backgroundAsset === path ||
    app.pages.some(page => page.items.some(item =>
      item.iconAsset === path || (item.type === 'image' && item.asset === path))));
}

export async function readAsset(db: Tx, installationId: string, pkg: NoticePackage, path: string) {
  const asset = pkg.index?.assets.find(entry => entry.path === path);
  if (!asset) throw new NotFoundException();
  const first = Math.floor(asset.offset / partSize);
  const last = Math.floor((asset.offset + asset.bytes - 1) / partSize);
  const parts = await db.extensionPackagePart.findMany({
    where: { installationId, version: pkg.manifest.version, part: { gte: first, lte: last } },
    orderBy: { part: 'asc' }, select: { part: true, data: true },
  });
  if (parts.length !== last - first + 1 || parts.some((p, i) => p.part !== first + i)) throw new NotFoundException();
  const start = asset.offset % partSize;
  const bytes = Buffer.concat(parts.map(p => p.data)).subarray(start, start + asset.bytes);
  if (bytes.length !== asset.bytes || createHash('sha256').update(bytes).digest('hex') !== asset.sha256) {
    throw new NotFoundException();
  }
  return { mime: asset.mime, bytes };
}

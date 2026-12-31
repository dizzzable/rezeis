import { cancel50 } from './platform-data50';
import { createHash } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import type { ExtensionInstallation, ExtensionWasmUsage } from '@prisma/client';
import type { PrismaService } from '../../common/prisma/prisma.service';
import { events35 } from './business35';
import { result35 } from './policy35';
import { execute34, type Compute34Result } from './compute34';
import { accepts } from './extension-compute';
import { invalid, type NoticePackage } from './extension-package';
import { permitsModules, readLimits, type WasmPolicy } from './extension-storage';

export async function inspectChain(pkg: NoticePackage, bytes: Buffer, policy: WasmPolicy) {
  const modules = pkg.index!.modules!.map(m => bytes.subarray(m.offset, m.offset + m.bytes));
  const result = await execute34(modules, { ...policy, timeoutMs: 5000 }, pkg.manifest.id);
  if (!result.ok) {
    if (result.reason === 'busy' || result.reason === 'unavailable') throw new ServiceUnavailableException();
    invalid('ui.json/compute/modules', result.reason === 'abi' ? 'ABI' : 'LIMIT');
  }
  return result.peakPages;
}

const windowMs = 10 * 60 * 1000;
const recent = (usage: ExtensionWasmUsage | null, now: Date) =>
  usage?.violations.filter(at => at.getTime() > now.getTime() - windowMs) ?? [];

export function diagnostics34(usage: ExtensionWasmUsage | null, revision: number) {
  if (!usage || usage.generation !== revision) return undefined;
  const { calls, errors, cpuMs, peakPages, autoDisabled, lastReason, lastAt } = usage;
  return { calls, errors, cpuMs, peakPages, autoDisabled, lastReason, lastAt, violations: recent(usage, new Date()).length };
}

type Outcome = Compute34Result | { ok: false; reason: 'output' | 'policy' };

// Never hold a connection/lock during guest execution. Serialize the short write
// with grant changes and reject stale outcomes (including late timeouts).
async function record(db: PrismaService, row: ExtensionInstallation, policyRevision: number, outcome: Outcome) {
  return db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('rezeis:extension-registry')::bigint)`;
    const { id, generation, enabled } = row;
    const live = await tx.extensionInstallation.findFirst({
      where: { id, generation, enabled, removed: false }, select: { wasmUsage: true },
    });
    if (!live) return false;
    const { revision, wasm } = await readLimits(tx);
    if (revision !== policyRevision) return false;
    const prev = live.wasmUsage?.generation === generation ? live.wasmUsage : null;
    const now = new Date();
    const violations = recent(prev, now);
    const reason = outcome.ok ? null : outcome.reason;
    // Refusals due to operator policy, pressure or host failures cannot revoke grants.
    const fault = enabled && (reason === 'trap' || reason === 'timeout' || reason === 'memory' || reason === 'abi');
    if (fault) violations.push(now);
    const disable = fault && violations.length >= wasm.violationLimit;
    if (disable) {
      await tx.extensionInstallation.update({
        where: { id }, data: { enabled: false, grants: [], generation: { increment: 1 } },
      });
      if (row.grants.includes('platform.storage')) await cancel50(tx, id);
      await tx.adminAuditLog.create({ data: {
        action: 'extensions.wasm.autoDisable',
        metadata: { installationId: id, generation, version: row.currentVersion, reason, violations: violations.length },
      } });
    }
    const stats = {
      generation: generation + Number(disable), calls: (prev?.calls ?? 0) + 1,
      errors: (prev?.errors ?? 0) + Number(!outcome.ok), violations,
      peakPages: Math.max(prev?.peakPages ?? 0, outcome.ok ? outcome.peakPages : 0),
      cpuMs: (prev?.cpuMs ?? 0) + (outcome.ok ? outcome.cpuMs : 0),
      autoDisabled: disable || !!prev?.autoDisabled,
      lastReason: prev?.autoDisabled ? prev.lastReason : reason, lastAt: now,
    };
    await tx.extensionWasmUsage.upsert({
      where: { installationId: id }, create: { installationId: id, ...stats }, update: stats,
    });
    return !disable;
  });
}

// Read only authenticated byte ranges. Avoid loading the entire archive and
// avoid the multi-MiB Prisma result expansion for many binary parts at once.
async function binaries(db: PrismaService, id: string, pkg: NoticePackage) {
  const result: Buffer[] = [];
  const partSize = 1024 * 1024;
  for (const m of pkg.index!.modules!) {
    const bytes = Buffer.alloc(m.bytes);
    let consumed = 0;
    while (consumed < bytes.length) {
      const cursor = m.offset + consumed;
      const part = Math.floor(cursor / partSize);
      const slice = await db.extensionPackagePart.findUnique({
        where: { installationId_version_part: { installationId: id, version: pkg.manifest.version, part } },
        select: { data: true },
      });
      const offset = cursor % partSize;
      const take = Math.min(partSize - offset, bytes.length - consumed);
      if (!slice || slice.data.length < offset + take) return null;
      bytes.set(slice.data.subarray(offset, offset + take), consumed);
      consumed += take;
    }
    if (createHash('sha256').update(bytes).digest('hex') !== m.sha256) return null;
    result.push(bytes);
  }
  return result;
}

// Budget the DB read too, before allocating the first module. The child
// launcher has a second independent cap which also includes upload validation.
const active = new Map<string, number>();
let reserved = 0;
let reading = 0;

export async function calculateChain(db: PrismaService, row: ExtensionInstallation, pkg: NoticePackage,
  inputs: number[], parameters: number[]) {
  if (pkg.ui.business) return null;
  const program = pkg.ui.compute!;
  if (inputs.length !== program.inputs.length || parameters.length !== program.parameters.length ||
      inputs.some((n, i) => !accepts(program.inputs[i], n)) ||
      parameters.some((n, i) => !accepts(program.parameters[i], n))) return null;
  const args = Array.from({ length: 8 }, (_, i) => (i < 4 ? inputs[i] : parameters[i - 4]) ?? 0);
  return runChain(db, row, pkg, args, false);
}

export async function runChain(db: PrismaService, row: ExtensionInstallation, pkg: NoticePackage,
  args: number[], playground: boolean, storage?: number[]) {
  const program = pkg.ui.compute!;
  const { revision, wasm } = await readLimits(db);
  const bytes = pkg.index!.modules!.reduce((size, m) => size + m.bytes, 0);
  const count = active.get(row.id) ?? 0;
  if (reading >= 3 || count >= wasm.concurrency || reserved + bytes > 50 * 1024 * 1024) {
    throw new ServiceUnavailableException('Extension runtime busy');
  }
  reading++;
  reserved += bytes;
  active.set(row.id, count + 1);
  try {
    let outcome: Outcome = { ok: false, reason: 'policy' };
    if (permitsModules(wasm, pkg)) {
      const modules = await binaries(db, row.id, pkg);
      if (!modules) return null;
      // Multi-part reads can straddle a revoke or a stricter policy. Avoid
      // launching stale work, then check again atomically before delivery.
      const current = await db.extensionInstallation.findFirst({
        where: { id: row.id, generation: row.generation, enabled: row.enabled, removed: false }, select: { id: true },
      });
      if (!current || (await readLimits(db)).revision !== revision) return null;
      const result = await execute34(modules, wasm, row.extensionId, { args, count: program.outputs.length, ...(storage && { storage }) });
      outcome = result;
      // Illegal state, invented prizes and rewards on reversal violate the game ABI.
      if (result.ok && pkg.ui.business && !result35(pkg.ui.business, result.values,
          pkg.ui.business.arena ? null : events35[args[5] - 1] ?? null, args[1])) {
        outcome = { ok: false, reason: 'abi' };
      }
      if (result.ok && result.values.some((n, i) => {
        const labels = program.outputs[i].labels;
        return labels && (n < 0 || n >= labels.length);
      })) outcome = { ok: false, reason: 'output' };
    }
    if (!playground && !await record(db, row, revision, outcome)) return null;
    if (!outcome.ok && (outcome.reason === 'busy' || outcome.reason === 'unavailable')) {
      throw new ServiceUnavailableException('Extension runtime unavailable');
    }
    if (storage && outcome.ok) {
      if (outcome.storage?.length !== 64) return null;
      storage.splice(0, 64, ...outcome.storage);
    }
    return outcome.ok ? outcome.values : null;
  } finally {
    reading--;
    reserved -= bytes;
    const left = active.get(row.id)! - 1;
    if (left) active.set(row.id, left);
    else active.delete(row.id);
  }
}

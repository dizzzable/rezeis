import { ConflictException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { ExtensionInstallation, Prisma } from '@prisma/client';
import { z } from 'zod';
import type { PrismaService } from '../../common/prisma/prisma.service';
import { runCompute, verifyProgram } from './extension-compute';
import { httpHotReader, operation, type HotReader } from './hot-broker';
import { hotPackage } from './hot-package';
import { validate } from './extension-package';
import { activeGrants, archivedVersion, conflicts, measure, recovery, storage, usageOf, versionPage } from './extension-operations';

type Actor = { id: string; tokenVersion: number };
type Tx = Prisma.TransactionClient;
type Row = ExtensionInstallation;
const hash = z.hash('sha256');
const generation = z.int().positive();
const approval = z.strictObject({ sha256: hash, generation: z.int().nonnegative() });
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('activate'), generation, sha256: hash, grants: z.array(z.string().max(64)).max(5) }),
  z.strictObject({ action: z.literal('disable'), generation }),
  z.strictObject({ action: z.literal('remove'), generation }),
  z.strictObject({ action: z.literal('purge'), generation, confirm: z.literal('erase-local-data') }),
  z.strictObject({ action: z.literal('rollback'), generation,
    target: z.strictObject({ version: archivedVersion, sha256: hash }).optional(),
  }),
]);
const usage = z.strictObject({ revision: generation, inputs: z.array(z.int()).min(1).max(4) });
const query = z.strictObject({ generation, operation });
const namespace = 'hot:';
const fail = (): never => { throw new ConflictException(); };
const denied = (): never => { throw new ForbiddenException(); };
function principal(row: Row) {
  const value = z.strictObject({ ownerId: z.string().min(1), tokenVersion: z.int() }).safeParse(row.settings);
  return value.success ? value.data : denied();
}
function later(next: string, previous: string) {
  const a = next.split('.').map(Number);
  const b = previous.split('.').map(Number);
  return a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] > b[2])));
}
export const isHot = (row: Row | { extensionId: string }) => row.extensionId.startsWith(namespace);

export class HotRegistry {
  private readonly reads = new Map<string, number>();
  private running = 0;

  constructor(private readonly db: PrismaService, private readonly env: NodeJS.ProcessEnv = process.env,
    private readonly reader: HotReader = httpHotReader(env)) {}

  paused() {
    return recovery(this.env.REZEIS_EXTENSIONS_SAFE_MODE);
  }

  available() {
    return /^(true|1|yes|on)$/i.test(this.env.REZEIS_EXTENSIONS_PREVIEW?.trim() ?? '') &&
      !!this.env.REZEIS_HOT_PUBLISHERS;
  }

  private async authorize(db: Tx, actor: Actor) {
    if (!this.available()) throw new NotFoundException();
    if (!actor?.id || !Number.isSafeInteger(actor.tokenVersion)) denied();
    const admin = await db.adminUser.findFirst({ where: {
      id: actor.id, isActive: true, role: 'DEV', mustChangePassword: false, tokenVersion: actor.tokenVersion,
    }, select: { id: true } });
    if (!admin) denied();
  }

  private async mutate<T>(actor: Actor, fn: (tx: Tx) => Promise<T>) {
    return this.db.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('rezeis:extension-registry')::bigint)`;
      await tx.$queryRaw`SELECT id FROM admin_users WHERE id = ${actor.id} FOR SHARE`;
      await this.authorize(tx, actor);
      return fn(tx);
    });
  }

  private async audit(tx: Tx, actor: Actor, row: Row, action: string) {
    await tx.adminAuditLog.create({ data: { adminUserId: actor.id, action: 'extensions.hot.' + action, metadata: {
      installationId: row.id, extensionId: row.extensionId.slice(namespace.length), generation: row.generation,
      version: row.currentVersion, grants: row.grants,
    } } });
  }

  private async current(db: Tx, row: Row, version = row.currentVersion) {
    const saved = await db.extensionPackage.findUnique({ where: { installationId_version: { installationId: row.id, version } } });
    if (!saved) return fail();
    const pkg = hotPackage(Buffer.from(saved.archive), this.env);
    const m = pkg.display;
    if (m.sha256 !== saved.sha256 || m.publisher !== row.publisher || namespace + m.extensionId !== row.extensionId ||
        m.version !== version) fail();
    return pkg;
  }

  private async view(db: Tx, row: Row) {
    const { display } = await this.current(db, row);
    const { ownerId } = principal(row);
    const { operations, extensionId, version, sha256 } = display;
    const profile = { installationId: row.id, generation: row.generation, extensionId, version, sha256, ownerId, operations };
    return { ...display, installationId: row.id, generation: row.generation, enabled: row.enabled,
      removed: row.removed, previousVersion: row.previousVersion, profile: row.enabled ? profile : null };
  }

  async list(actor: Actor) {
    await this.authorize(this.db, actor);
    const rows = await this.db.extensionInstallation.findMany({
      where: { extensionId: { startsWith: namespace } }, orderBy: { id: 'asc' }, take: 50,
    });
    const output = [];
    for (const row of rows) {
      if (principal(row).ownerId !== actor.id) continue;
      try {
        if (row.enabled && principal(row).tokenVersion !== actor.tokenVersion) denied();
        output.push(await this.view(this.db, row));
      } catch {
        // Keep revocation available even after the publisher trust record has been revoked.
        output.push({ installationId: row.id, generation: row.generation, extensionId: row.extensionId.slice(namespace.length),
          version: row.currentVersion, removed: row.removed, enabled: row.enabled, unavailable: true });
      }
    }
    return output;
  }

  async versions(actor: Actor, id: string, offset?: string) {
    await this.authorize(this.db, actor);
    const row = await this.db.extensionInstallation.findUnique({ where: { id } });
    if (!row || !isHot(row) || principal(row).ownerId !== actor.id) return denied();
    const [page, totals] = await Promise.all([versionPage(this.db, id, offset), storage(this.db, [id])]);
    return { generation: row.generation, ...page, totals: totals.get(id), usage: usageOf(id, row.generation) };
  }

  async inspect(actor: Actor, bytes: Buffer) {
    if (this.paused()) throw new ConflictException('Extension recovery mode');
    await this.authorize(this.db, actor);
    const { display, compute } = hotPackage(bytes, this.env);
    await verifyProgram(compute.wasm);
    const old = await this.db.extensionInstallation.findUnique({ where: { extensionId: namespace + display.extensionId } });
    if (old && principal(old).ownerId !== actor.id) denied();
    const existing = old && await this.db.extensionPackage.findUnique({
      where: { installationId_version: { installationId: old.id, version: display.version } },
      select: { sha256: true },
    });
    const invalidUpdate = !!old && (
      old.publisher !== display.publisher || (existing && existing.sha256 !== display.sha256) ||
      (old.removed ? !existing || display.version !== old.currentVersion : !later(display.version, old.currentVersion))
    );
    return { ...display, generation: old?.generation ?? 0, currentVersion: old?.currentVersion ?? null,
      preview: { action: compute.action, inputs: compute.inputs, outputs: compute.outputs },
      preflight: { invalidUpdate, conflicts: conflicts(display.permissions, await activeGrants(this.db), old?.id) } };
  }

  async install(actor: Actor, bytes: Buffer, raw: unknown) {
    const expected = validate(approval, raw, 'approval');
    const preview = await this.inspect(actor, bytes);
    if (expected.sha256 !== preview.sha256 || expected.generation !== preview.generation) fail();
    return this.mutate(actor, async tx => {
      const { display } = hotPackage(bytes, this.env);
      const { version, sha256, publisher } = display;
      const extensionId = namespace + display.extensionId;
      const old = await tx.extensionInstallation.findUnique({ where: { extensionId } });
      if (expected.sha256 !== sha256 || (old?.generation ?? 0) !== expected.generation) fail();
      if (old && (principal(old).ownerId !== actor.id || old.publisher !== publisher)) denied();
      if (old && (old.removed ? version !== old.currentVersion : !later(version, old.currentVersion))) fail();
      if (!old && await tx.extensionInstallation.count() >= 50) fail();
      const settings = { ownerId: actor.id, tokenVersion: actor.tokenVersion };
      const row = old ? await tx.extensionInstallation.update({ where: { id: old.id }, data: {
        generation: { increment: 1 }, enabled: false, removed: false, grants: [], settings,
        currentVersion: version, previousVersion: old.removed ? old.previousVersion : old.currentVersion,
      } }) : await tx.extensionInstallation.create({ data: { extensionId, publisher, currentVersion: version, settings } });
      const saved = await tx.extensionPackage.findUnique({ where: {
        installationId_version: { installationId: row.id, version },
      } });
      if (saved ? saved.sha256 !== sha256 : old?.removed) fail();
      if (!saved) {
        if (await tx.extensionPackage.count({ where: { installationId: row.id } }) >= 32) fail();
        await tx.extensionPackage.create({ data: { installationId: row.id, version, sha256, archive: new Uint8Array(bytes) } });
      }
      await this.audit(tx, actor, row, old ? (old.removed ? 'restore' : 'update') : 'install');
      return this.view(tx, row);
    });
  }

  async command(actor: Actor, id: string, raw: unknown) {
    const cmd = validate(command, raw, 'command');
    return this.mutate(actor, async tx => {
      const row = await tx.extensionInstallation.findUnique({ where: { id } });
      if (!row || !isHot(row) || principal(row).ownerId !== actor.id) return denied();
      if (row.generation !== cmd.generation || (row.removed && cmd.action !== 'purge')) fail();
      const data: Prisma.ExtensionInstallationUpdateInput = {
        enabled: false, grants: [], generation: { increment: 1 },
      };
      if (cmd.action === 'purge') {
        if (row.enabled) fail();
        await this.audit(tx, actor, row, 'purge');
        await tx.extensionPackage.deleteMany({ where: { installationId: id } });
        await tx.extensionInstallation.delete({ where: { id } });
        return { installationId: id, generation: row.generation, removed: true, enabled: false, profile: null };
      }
      if (cmd.action === 'activate') {
        if (this.paused()) fail();
        const { display } = await this.current(tx, row);
        if (row.enabled || display.sha256 !== cmd.sha256 ||
            JSON.stringify(display.permissions) !== JSON.stringify(cmd.grants)) fail();
        for (const slot of display.slots) {
          const used = await tx.extensionInstallation.count({ where: {
            enabled: true, removed: false, grants: { hasSome: ['ui.' + slot, 'sandbox.' + slot] },
            NOT: { grants: { has: 'catalog.launch' } },
          } });
          if (used >= 4) fail();
        }
        data.enabled = true;
        data.settings = { ownerId: actor.id, tokenVersion: actor.tokenVersion };
        data.grants = display.permissions;
      }
      if (cmd.action === 'rollback') {
        const version = cmd.target?.version ?? row.previousVersion;
        if (!version || version === row.currentVersion) return fail();
        const previous = await this.current(tx, row, version);
        if (cmd.target && previous.display.sha256 !== cmd.target.sha256) fail();
        data.currentVersion = version;
        data.previousVersion = cmd.target ? row.currentVersion : null;
      }
      if (cmd.action === 'remove') data.removed = true;
      const updated = await tx.extensionInstallation.update({ where: { id }, data });
      await this.audit(tx, actor, updated, cmd.action);
      if (cmd.action === 'remove' || cmd.action === 'disable') {
        return { installationId: id, generation: updated.generation, enabled: false, removed: updated.removed, profile: null };
      }
      return this.view(tx, updated);
    });
  }

  private async live(id: string, revision: number) {
    if (this.paused()) return denied();
    const row = await this.db.extensionInstallation.findFirst({ where: { id, enabled: true, removed: false, generation: revision } });
    if (!row || !isHot(row)) return denied();
    const { ownerId, tokenVersion } = principal(row);
    await this.authorize(this.db, { id: ownerId, tokenVersion });
    const pkg = await this.current(this.db, row);
    if (JSON.stringify(row.grants) !== JSON.stringify(pkg.display.permissions)) denied();
    return { row, ownerId, ...pkg };
  }

  async read(actor: Actor, id: string, raw: unknown) {
    await this.authorize(this.db, actor);
    const input = validate(query, raw, 'request');
    const { ownerId, display } = await this.live(id, input.generation);
    if (ownerId !== actor.id || !display.operations.includes(input.operation)) denied();
    const now = Date.now();
    const key = id + ':' + input.operation;
    for (const [k, until] of this.reads) if (until <= now) this.reads.delete(k);
    if (this.running >= 4 || this.reads.has(key)) throw new ServiceUnavailableException();
    this.reads.set(key, now + 1000);
    this.running++;
    try {
      const result = await measure(id, input.generation, () => this.reader({
        installationId: id, ownerId, version: display.version, sha256: display.sha256,
        extensionId: display.extensionId, ...input,
      }));
      const fresh = await this.live(id, input.generation);
      if (fresh.ownerId !== actor.id || fresh.display.sha256 !== display.sha256) denied();
      return result;
    } finally { this.running--; }
  }

  async cards(slot: 'admin.dashboard' | 'cabinet.profile', available: number) {
    if (this.paused() || !this.available() || available < 1) return [];
    const rows = await this.db.extensionInstallation.findMany({
      where: { enabled: true, removed: false, extensionId: { startsWith: namespace }, grants: { has: 'sandbox.' + slot } },
      select: { id: true, generation: true }, take: available, orderBy: { id: 'asc' },
    });
    const result = [];
    for (const row of rows) {
      try {
        const { display: m, compute } = await this.live(row.id, row.generation);
        if (!m.slots.includes(slot)) continue;
        result.push({ id: row.id, revision: row.generation, component: 'compute' as const,
          title: m.title, message: m.message, tone: 'info' as const,
          compute: { action: compute.action, inputs: compute.inputs, outputs: compute.outputs } });
      } catch { /* Invalid, revoked or changing packages don't suppress other cards. */ }
    }
    return result;
  }

  async calculate(id: string, body: unknown, mode: 'profile' | 'dashboard') {
    const { revision, inputs } = validate(usage, body, 'compute');
    const { display, compute } = await this.live(id, revision);
    if (!display.slots.includes(mode === 'profile' ? 'cabinet.profile' : 'admin.dashboard')) return denied();
    const results = await measure(id, revision, () => runCompute(compute, inputs, []));
    if (!results) return null;
    const updated = await this.live(id, revision);
    return display.sha256 === updated.display.sha256 ? { revision, results } : null;
  }
}

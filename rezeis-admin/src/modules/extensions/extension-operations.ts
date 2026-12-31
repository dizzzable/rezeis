import type { ExtensionInstallation, ExtensionPackage } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { PrismaService } from '../../common/prisma/prisma.service';
import { authSlots, readRegistered, validate } from './extension-package';

export const archivedVersion = z.string().regex(/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/);
export const requestedPanel = z.string().regex(/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){3}$/);

// Process-level recovery works even when an installation cannot be parsed.
// Unknown nonempty values pause instead of accidentally running a package.
export function recovery(value: unknown = process.env.REZEIS_EXTENSIONS_SAFE_MODE): boolean {
  return typeof value === 'string' ? !/^(?:0|false|off|no|)$/i.test(value.trim()) : value === true;
}

type Occupant = Pick<ExtensionInstallation, 'id' | 'grants' | 'extensionId'>;
// A fix for an earlier panel is dormant. Its permission may still be
// stored, but only fixes targeting the selected release reserve a place.
export function forPanel<T extends Occupant>(rows: T[], files: Map<string, ExtensionPackage>, panel: string, key?: string) {
  return rows.filter((row) => {
    if (!row.grants.some((g) => g.startsWith('fix.'))) return true;
    const saved = files.get(row.id);
    if (!saved) return true;
    try {
      const pkg = readRegistered(Buffer.from(saved.archive), saved.sha256, key);
      if (pkg.sha256 !== saved.sha256 || pkg.manifest.id !== row.extensionId || !pkg.ui.hotfix) return true;
      return pkg.ui.hotfix.panelVersion === panel;
    } catch {
      return true;
    }
  });
}

export async function activeGrants(db: PrismaService, panel?: string, key?: string) {
  const rows = await db.extensionInstallation.findMany({
    where: { enabled: true, removed: false },
    select: { id: true, extensionId: true, currentVersion: true, grants: true },
  });
  const fixes = rows.filter((row) => row.grants.some((g) => g.startsWith('fix.')));
  if (!panel || !fixes.length) return rows;
  const files = await db.extensionPackage.findMany({
    where: {
      OR: fixes.map((row) => ({ installationId: row.id, version: row.currentVersion })),
    },
  });
  return forPanel(rows, new Map(files.map((f) => [f.installationId, f])), panel, key);
}

// A runtime shortcut and a declarative card share the same four places.
// Keep both directions symmetric when installing the second package.
export const runtimeSlots = {
  'cabinet.dashboard': 'runtime.home',
  'cabinet.subscription': 'runtime.subscriptions',
  'cabinet.plans': 'runtime.plans',
  'cabinet.support': 'runtime.support',
  'cabinet.referrals': 'runtime.referrals',
  'cabinet.settings.transactions': 'runtime.transactions',
  'cabinet.settings.notifications': 'runtime.notifications',
  'cabinet.settings.faq': 'runtime.faq',
  'cabinet.promo': 'runtime.promo',
  'cabinet.events': 'runtime.events',
} as const;

// Report only the count for a private sandbox owned by somebody else.
export function conflicts(permissions: readonly string[], active: Occupant[], ownId?: string) {
  const catalog = permissions.includes('catalog.launch');
  const others = active.filter((row) => row.id !== ownId && row.grants.includes('catalog.launch') === catalog);
  // SDK 7 occupies a separate, paginated catalog. Its shortcuts are never
  // counted against the four legacy notices, games or sandbox widgets.
  if (catalog) return others.length < 24 ? [] : [{
    slot: 'catalog.launch', limit: 24, used: others.length, occupants: others.map(row => row.extensionId),
  }];
  const issues: { slot: string; limit: number; used: number; occupants: string[] }[] = [];
  for (const grant of permissions) {
    let keys = [grant],
      limit = 1;
    const slot = Object.entries(runtimeSlots).find(([, value]) => value === grant)?.[0]
      ?? grant.replace(/^(ui|sandbox)\./, '');
    if (authSlots.some((s) => s === slot)) {
      keys = authSlots
        .filter((s) => s === 'cabinet.auth' || slot === 'cabinet.auth' || slot === s)
        .map((s) => 'ui.' + s);
    } else if (slot in runtimeSlots || grant.startsWith('ui.') || (grant.startsWith('sandbox.') && grant !== 'sandbox.execute')) {
      keys = ['ui.' + slot, 'sandbox.' + slot];
      if (Object.prototype.hasOwnProperty.call(runtimeSlots, slot)) keys.push(runtimeSlots[slot as keyof typeof runtimeSlots]);
      limit = 4;
    } else if (!grant.startsWith('fix.') && !grant.startsWith('layout.')) continue;
    const used = others.filter((row) => keys.some((key) => row.grants.includes(key)));
    if (used.length >= limit) {
      issues.push({
        slot,
        used: used.length,
        limit,
        occupants: used.filter((row) => !row.extensionId.startsWith('hot:')).map((row) => row.extensionId),
      });
    }
  }
  return issues;
}

type Usage = { calls: number; errors: number; totalMs: number; maxMs: number; lastAt: string };
const counters = new Map<string, Usage>();
export const usageOf = (id: string, generation: number) => counters.get(id + ':' + generation) ?? null;

// Never record an input, output, error text, account identifier or credential.
// Includes time spent waiting on the worker or broker. Not CPU time.
export async function measure<T>(id: string, generation: number, call: () => Promise<T>): Promise<T> {
  const started = performance.now();
  let success = false;
  try {
    const result = await call();
    success = result !== null;
    return result;
  } finally {
    const key = id + ':' + generation;
    const elapsed = Math.round(performance.now() - started);
    const previous = counters.get(key);
    counters.delete(key);
    counters.set(key, {
      calls: (previous?.calls ?? 0) + 1,
      errors: (previous?.errors ?? 0) + (success ? 0 : 1),
      totalMs: (previous?.totalMs ?? 0) + elapsed,
      maxMs: Math.max(previous?.maxMs ?? 0, elapsed),
      lastAt: new Date().toISOString(),
    });
    if (counters.size > 128) counters.delete(counters.keys().next().value!);
  }
}

// Load metadata in a bounded page. The API never returns archive bytes, state,
// progress or users. Count bytes on the server across all retained versions.
export async function versionPage(db: PrismaService, id: string, offset: unknown) {
  const skip = validate(z.string().regex(/^(0|[1-9]\d{0,8})$/), offset ?? '0', 'offset');
  const versions = await db.$queryRaw<
    {
      version: string;
      sha256: string;
      bytes: number;
      createdAt: Date;
    }[]
  >(Prisma.sql`
    SELECT version, sha256, COALESCE((
      SELECT SUM(octet_length(data))::int FROM extension_package_parts p
      WHERE p.installation_id = a.installation_id AND p.version = a.version
    ), octet_length(archive)) AS bytes, created_at AS "createdAt"
    FROM extension_packages a WHERE installation_id = ${id}
    ORDER BY created_at DESC, version DESC LIMIT 17 OFFSET ${Number(skip)}
  `);
  return { versions: versions.slice(0, 16), next: versions.length > 16 ? Number(skip) + 16 : null };
}

export async function storage(db: PrismaService, ids: string[]) {
  if (!ids.length) return new Map<string, { bytes: number; versions: number }>();
  const totals = await db.$queryRaw<{ id: string; bytes: number; versions: number }[]>(Prisma.sql`
    SELECT installation_id AS id, SUM(COALESCE((
      SELECT SUM(octet_length(data))::int FROM extension_package_parts p
      WHERE p.installation_id = a.installation_id AND p.version = a.version
    ), octet_length(archive)))::float8 AS bytes, COUNT(*)::int AS versions
    FROM extension_packages a WHERE installation_id IN (${Prisma.join(ids)}) GROUP BY installation_id
  `);
  return new Map(totals.map(({ id, ...total }) => [id, total]));
}

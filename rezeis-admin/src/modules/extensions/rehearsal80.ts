import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { NoticePackage } from './extension-package';
import {
  type Tx50,
  type Catalog50,
  table50,
  column50,
  lockedCatalog50,
  checkLinks50,
  migrate50,
  evolve50,
  reject50,
} from './storage50-schema';

function surface(pkg: NoticePackage) {
  const biz = pkg.ui.business;
  const app = biz?.platform;
  const tables = app?.storage.tables ?? [];
  const full = app?.fullstack;
  return {
    permissions: pkg.manifest.permissions,
    placements: [...pkg.ui.slots, ...(biz?.runtime?.placements ?? [])],
    tables: tables.map((t) => t.name),
    columns: tables.flatMap((t) =>
      t.columns.map((c) => [t.name, c.name, c.type, c.references].filter(Boolean).join('.')),
    ),
    indexes: tables.flatMap((t) => (t.indexes ?? []).map((i) => t.name + '.' + i)),
    external: [
      ...(full?.integrations ?? []).map((t) => t.route + '(' + t.fields.join(',') + ')'),
      ...(app?.routes.flatMap((t) => (t.webhook ? [t.webhook] : [])) ?? []),
      ...[full?.events?.alias, full?.calendar?.alias].filter((x): x is string => !!x),
    ],
    forms: (full?.forms ?? []).flatMap((f) =>
      f.fields.map((c) => [f.id, c.name, c.type, f.route].filter(Boolean).join('.')),
    ),
  };
}
export function compare80(current: NoticePackage, next: NoticePackage) {
  const a = surface(current),
    b = surface(next);
  const changes = (Object.keys(a) as (keyof typeof a)[])
    .map((kind) => {
      const before = new Set<string>(a[kind]),
        after = new Set<string>(b[kind]);
      return {
        kind,
        added: [...after].filter((v) => !before.has(v)),
        removed: [...before].filter((v) => !after.has(v)),
      };
    })
    .filter((c) => c.added.length + c.removed.length);
  const bounds = (pkg: NoticePackage) => {
    const storage = pkg.ui.business?.platform?.storage;
    return storage ? [storage.maxRows, storage.maxBytes] : [0, 0];
  };
  return {
    from: current.manifest.version,
    to: next.manifest.version,
    changes,
    before: bounds(current),
    after: bounds(next),
  };
}

// Reuse the production DDL, with an independent namespace and savepoint.
// Only metadata leaves Postgres. Never execute the uploaded guest.
export async function rehearse80(tx: Tx50, id: string, a: NoticePackage, b: NoticePackage) {
  const report = compare80(a, b);
  const current = a.ui.business?.platform?.storage,
    next = b.ui.business?.platform?.storage;
  const settings = await tx.extensionPlatform.findUnique({
    where: { installationId: id },
    select: { approval: true },
  });
  const approval = settings?.approval as { origins?: { host: string }[] } | null;
  const hosts = [
    ...new Set(
      (Array.isArray(approval?.origins) ? approval.origins : [])
        .map((o) => o.host)
        .filter((h) => typeof h === 'string' && /^[a-z0-9.-]{1,253}$/.test(h)),
    ),
  ];
  const base = { ...report, hosts };
  if (!current && !next) return { ...base, status: 'none', rows: 0 };
  await tx.$executeRaw`SAVEPOINT sdk80_trial`;
  let prior: Catalog50 | null = null;
  try {
    prior = await lockedCatalog50(tx, id, 'offline');
    if (!current || !next) reject50();
    const stage = randomUUID();
    let meta = evolve50(prior, current);
    await migrate50(tx, stage, undefined, meta.ceiling);
    if (prior) {
      let count = 0;
      for (const t of prior.ceiling.tables) {
        const cols = Prisma.join([
          Prisma.sql`principal`,
          Prisma.sql`id`,
          ...t.columns.map((c) => column50(c.name)),
        ]);
        count += await tx.$executeRaw(Prisma.sql`INSERT INTO ${table50(stage, t.name)} (${cols})
          SELECT ${cols} FROM ${table50(id, t.name)}`);
      }
      if (count !== prior.rows) reject50();
      // The copied rows can queue deferred FK checks. PostgreSQL will reject
      // ALTER TABLE until the copy's references have been verified.
      await checkLinks50(tx, stage, meta.ceiling);
    }
    for (const requested of [next, current]) {
      const after = evolve50(meta, requested);
      await migrate50(tx, stage, meta.ceiling, after.ceiling);
      await checkLinks50(tx, stage, after.ceiling);
      for (const t of requested.tables) {
        const cols = Prisma.join([Prisma.sql`id`, ...t.columns.map((c) => column50(c.name))]);
        await tx.$queryRaw(Prisma.sql`SELECT count(*) FROM (SELECT ${cols} FROM ${table50(stage, t.name)}) s`);
      }
      meta = after;
    }
    return { ...base, status: 'passed', rows: meta.rows };
  } catch {
    return { ...base, status: 'blocked', rows: prior?.rows ?? 0 };
  } finally {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT sdk80_trial`;
    await tx.$executeRaw`RELEASE SAVEPOINT sdk80_trial`;
  }
}

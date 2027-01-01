import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { rowBytes50 } from './storage50-query';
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
export async function rehearse80(tx: Tx50, id: string, a: NoticePackage, b: NoticePackage, sample=false) {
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
  const volumes:{table:string; rows:number; bytes:number; copied:number}[]=[];
  const base = { ...report, hosts, sample, volumes };
  if (!current && !next) return { ...base, status: 'none', rows: 0 };
  await tx.$executeRaw`SAVEPOINT sdk80_trial`;
  let prior: Catalog50 | null = null;
  let count=0;
  try {
    prior = await lockedCatalog50(tx, id, 'offline');
    if (!current || !next) reject50();
    const stage = randomUUID();
    let meta = evolve50(prior, current);
    await migrate50(tx, stage, undefined, meta.ceiling);
    if (prior) {
      for (const t of prior.ceiling.tables) {
        const source = table50(id,t.name);
        const [stats] = await tx.$queryRaw<{rows:number;bytes:number}[]>(Prisma.sql`
          SELECT count(*)::int AS rows,coalesce(sum(${rowBytes50}),0)::int AS bytes FROM ${source} AS t`);
        const cols = Prisma.join([Prisma.sql`principal`,Prisma.sql`id`, ...t.columns.map(c=>column50(c.name))]);
        const limit = sample ? Prisma.sql`ORDER BY principal,id LIMIT 32` : Prisma.empty;
        const copied = await tx.$executeRaw(Prisma.sql`INSERT INTO ${table50(stage, t.name)} (${cols})
          SELECT ${cols} FROM ${source} ${limit}`);
        volumes.push({ table:t.name,rows:stats.rows,bytes:stats.bytes,copied });
        count+=copied;
      }
      if (!sample && count!==prior.rows) reject50();
      if (sample) {
        // Close references for the same principal only. Cycles terminate as
        // soon as no unseen parent is found. Large graphs require a full trial.
        let budget=512;
        for (;;) {
          const start=count;
          for (const table of prior.ceiling.tables) for (const ref of table.columns) {
            if (!ref.references) continue;
            if (--budget<0) reject50();
            const parent=prior.ceiling.tables.find(t=>t.name===ref.references) ?? reject50();
            const target=table50(stage,parent.name);
            const columns=[Prisma.sql`principal`, Prisma.sql`id`, ...parent.columns.map(c=>column50(c.name))];
            const added=await tx.$executeRaw(Prisma.sql`
              INSERT INTO ${target} (${Prisma.join(columns)})
              SELECT ${Prisma.join(columns.map(c=>Prisma.sql`p.${c}`))}
              FROM ${table50(id,parent.name)} AS p
              JOIN (SELECT DISTINCT principal, ${column50(ref.name)} AS target
                FROM ${table50(stage,table.name)}) AS r ON p.principal=r.principal AND p.id=r.target
              WHERE NOT EXISTS (SELECT 1 FROM ${target} AS d WHERE d.principal=p.principal AND d.id=p.id)
              LIMIT 4097`);
            count+=added;
            if (count>4096) reject50();
            const info=volumes.find(v=>v.table===parent.name) ?? reject50();
            info.copied+=added;
          }
          if (start===count) break;
        }
      }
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
    return { ...base, status: 'passed', rows: count };
  } catch {
    return { ...base, status: 'blocked', rows: count };
  } finally {
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT sdk80_trial`;
    await tx.$executeRaw`RELEASE SAVEPOINT sdk80_trial`;
  }
}

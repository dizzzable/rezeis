import { createHash } from 'node:crypto';
import type { PrismaService } from '../../common/prisma/prisma.service';
import { active35 } from './game35-shared';
import { recovery } from './extension-operations';
import { policy50 } from './platform-data50';
import { sectionLayout60 } from './fullstack60';

export const CATALOG_LIMIT = 24;
export const CATALOG_GRANT = 'catalog.launch';

async function snapshot(db: PrismaService) {
  return db.extensionInstallation.findMany({
    where: { enabled: true, removed: false, grants: { has: CATALOG_GRANT } },
    orderBy: { id: 'asc' }, take: CATALOG_LIMIT,
    select: { id:true, generation:true, extensionId:true, grants:true, updatedAt:true, currentVersion:true,
      platform:{ select:{ generation:true, approval:true } }, game:{select:{generation:true, activatedAt:true}} },
  });
}
type Row = Awaited<ReturnType<typeof snapshot>>[number];

async function describe(db: PrismaService, row: Row, key: string) {
  if (!row.game?.activatedAt || row.game.generation !== row.generation || row.platform?.generation !== row.generation) return null;
  const game = await active35(db, row.id, key);
  const { runtime, platform, sdk70 } = game.spec;
  if (!sdk70 || !runtime || !platform?.fullstack || row.generation !== game.row.generation) return null;
  const access = await policy50(db,game);
  if (!access.caps) return null;
  const sections = sectionLayout60(platform, access.caps, runtime.placements);
  const places = runtime.placements.filter(place => place !== 'admin' &&
    !sections.some(item => item.place === place && item.position === 'hidden'));
  if (!places.length) return null;
  return { ...(game.spec.sdk90 && {sdk90:true}), ...(row.grants.includes('fullstack.forms') && {forms:true}), id:row.id, revision:row.generation, title:game.pkg.manifest.name,
    kind:game.spec.app ? 'app' as const : 'game' as const,
    places, sections:sections.filter(s => s.position !== 'hidden')
      .map(s => ({place:s.place,order:s.order,position:s.position,replace:s.replace})) };
}

type Item = Awaited<ReturnType<typeof describe>>;
type CacheEntry = {stamp:string; expires:number; task:Promise<Item>};
const fingerprint = (row: Row) => createHash('sha256').update(JSON.stringify(row)).digest('hex');

// Only immutable public labels and launch positions are shared. Program code,
// accounts, opt-ins and eligibility are never in this cache. Opening a card
// always goes through Game35Service and reads current approvals and membership.
export class Catalog70 {
  private readonly cache = new Map<string,CacheEntry>();
  async list(db: PrismaService, key: string) {
    const rows = await snapshot(db);
    const live = new Set(rows.map(row => row.id));
    for (const id of this.cache.keys()) if (!live.has(id)) this.cache.delete(id);
    const items: NonNullable<Item>[] = [];
    // Limit cold starts to two archive verifications at a time; concurrent
    // readers of the same revision share its in-flight verification.
    for (let i=0; i<rows.length; i+=2) {
      const pair = await Promise.all(rows.slice(i,i+2).map(row => {
        const stamp = fingerprint(row);
        const old = this.cache.get(row.id);
        if (old && old.stamp === stamp && old.expires > Date.now()) return old.task;
        const task = describe(db,row,key).catch(() => null);
        const entry = {stamp, task, expires: Date.now()+300_000};
        this.cache.set(row.id,entry);
        void task.then(item => {
          if (!item && this.cache.get(row.id) === entry) this.cache.delete(row.id);
        });
        return task;
      }));
      for (const card of pair) if (card) items.push(card);
    }
    const latest = items.length ? await snapshot(db) : [];
    const current = new Map(latest.map(row => [row.id,fingerprint(row)]));
    const prior = new Map(rows.map(row => [row.id,fingerprint(row)]));
    return recovery() ? [] : items.filter(item => current.get(item.id) === prior.get(item.id));
  }
}

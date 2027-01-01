import { createHash, randomUUID } from 'node:crypto';
import type { PrismaService } from '../../common/prisma/prisma.service';
import type { Tx35 } from './game35-shared';
import { groupAdmission90 } from './events90';
import { recovery } from './extension-operations';
import type { send50 } from './platform-webhook50';

export const domainLimits80 = { concurrent: 2, perMinute: 30 } as const;

// Shared by the old webhook outbox and the calendar/service-event outbox.
// One host means one budget regardless of path, alias, version or process.
// The lock protects admission only. It never spans DNS or network I/O.
export async function acquireDomain80(db: PrismaService, url: string) {
  const host = new URL(url).hostname;
  const digest = createHash('sha256').update(host).digest();
  const id = randomUUID();
  return db.$transaction(async tx => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'delivery80:'+digest.toString('hex')},0))`;
    const group = await groupAdmission90(tx,digest);
    if (!group.allowed) return null;
    const count = await tx.$executeRaw`
      INSERT INTO extension_delivery_slots80(id,domain,acquired_at,busy_until,approved_group)
      SELECT ${id}::uuid,${digest},statement_timestamp(),statement_timestamp()+interval '15 seconds',${group.name}::text
      FROM extension_delivery_slots80
      WHERE domain=${digest} AND acquired_at>statement_timestamp()-interval '1 minute'
      HAVING count(*) < ${domainLimits80.perMinute}
        AND count(*) FILTER(WHERE released_at IS NULL AND busy_until>statement_timestamp()) < ${domainLimits80.concurrent}`;
    return count ? id : null;
  });
}

export async function releaseDomain80(db: PrismaService, id: string) {
  await db.$executeRaw`UPDATE extension_delivery_slots80 SET released_at=clock_timestamp()
    WHERE id=${id}::uuid AND released_at IS NULL`;
}

export async function budgetedDelivery80(db: PrismaService, transport: typeof send50,
  ...[target, message, authorized]: Parameters<typeof send50>) {
  const started = performance.now();
  const slot = await acquireDomain80(db, target.url);
  if (!slot) return 'throttled' as const;
  try {
    // Leave room for the transport's 3-second timeout before the lease ends.
    return await transport(target, message, async () => await authorized() &&
      !recovery() && performance.now() - started < 10_000);
  } finally {
    // A crash cannot permanently reserve capacity. A failed release must not
    // change an already received ACK into a second delivery.
    await releaseDomain80(db, slot).catch(() => undefined);
  }
}

// Only independent, committed capture records are repairable. Never scan a
// customer's earlier purchases, guess consent, renew a deadline, or requeue a
// delivered/erased job. A policy edit, leave/rejoin or revocation invalidates
// the historical proof even when the new settings appear identical.
export async function repairSources80(db: PrismaService) {
  if (recovery()) return 0;
  return db.$executeRaw`
    WITH picked AS MATERIALIZED (
      SELECT * FROM extension_sources80 WHERE state='missing'
      ORDER BY at,id LIMIT 64 FOR UPDATE SKIP LOCKED
    ), eligible AS (
      SELECT s.*,p.joined_at,p.id AS player
      FROM picked s
      JOIN extension_installations i ON i.id=s.installation_id AND i.generation=s.generation
      JOIN extension_job_policies a ON a.installation_id=i.id AND a.generation=i.generation AND a.revision=s.revision
      JOIN extension_approvals80 h ON h.revision=a.revision AND h.installation_id=i.id AND h.generation=i.generation
        AND h.closed_at IS NULL AND h.opened_at<=s.at AND h.kinds=a.kinds AND h.schedules=a.schedules
        AND h.destination_hash=sha256(convert_to(a.destinations,'UTF8'))
      JOIN extension_members80 m ON m.epoch=s.epoch AND m.generation=i.generation AND m.installation_id=i.id
        AND m.closed_at IS NULL AND m.opened_at<=s.at
      JOIN extension_players p ON p.id=m.player_id AND p.installation_id=i.id AND p.generation=i.generation
        AND p.joined_at=m.joined_at
      JOIN users u ON u.id=p.user_id AND NOT u.is_blocked AND u.anonymized_at IS NULL
      JOIN extension_platforms f ON f.installation_id=i.id AND f.generation=i.generation
      WHERE s.expires_at>statement_timestamp() AND i.enabled AND NOT i.removed AND s.event=ANY(a.kinds)
        AND i.grants @> ARRAY['fullstack.events','platform.webhook','fullstack.service']::text[]
        AND NOT EXISTS(SELECT 1 FROM settings WHERE id=1 AND access_mode IN ('RESTRICTED','PURCHASE_BLOCKED'))
        AND NOT EXISTS(SELECT 1 FROM extension_game_entries g WHERE g.installation_id=i.id AND g.status='manual')
    ), restored AS (
      INSERT INTO extension_jobs(id,installation_id,generation,revision,player_id,joined_at,event,token,source,
        reverses,reversal,at,next_at,expires_at)
      SELECT id,installation_id,generation,revision,player,joined_at,event,token,source,reverses,reversal,at,
        statement_timestamp(),expires_at FROM eligible
      ON CONFLICT DO NOTHING RETURNING id
    )
    UPDATE extension_sources80 s SET state=CASE
      WHEN s.expires_at<=statement_timestamp() THEN 'expired'
      WHEN EXISTS(SELECT 1 FROM restored r WHERE r.id=s.id) THEN 'recovered'
      WHEN EXISTS(SELECT 1 FROM extension_jobs j WHERE j.id=s.id) THEN 'captured'
      ELSE 'denied' END
    FROM picked b WHERE s.id=b.id`;
}

export async function cleanupDelivery80(db: PrismaService, warn: () => void) {
  // Independent statements. A delayed migration of a companion feature or
  // a cleanup failure must not block other maintenance or live deliveries.
  const steps = [
    () => db.$executeRaw`WITH candidates AS MATERIALIZED (
      SELECT i.id FROM extension_installations i WHERE EXISTS (
        SELECT 1 FROM extension_seasons90 s WHERE s.installation_id=i.id AND s.mode='managed' AND s.ends_at<=now()
      ) ORDER BY i.id LIMIT 64 FOR UPDATE SKIP LOCKED
    ), ended AS (
      UPDATE extension_seasons90 SET mode='closed',revision=gen_random_uuid()::text
      WHERE mode='managed' AND ends_at<=now() AND installation_id IN (SELECT id FROM candidates)
      RETURNING installation_id,generation,season
    ) DELETE FROM extension_prizes90 p USING ended
      WHERE p.installation_id=ended.installation_id AND p.generation=ended.generation
        AND p.season=ended.season AND p.state='held'`,
    () => db.$executeRaw`DELETE FROM extension_event_trace90 WHERE at<now()-interval '30 days'`,
    () => db.$executeRaw`DELETE FROM extension_event_receipts90 WHERE at<now()-interval '30 days'`,
    () => db.$executeRaw`DELETE FROM extension_delivery_slots80 WHERE acquired_at<=now()-interval '2 minutes'`,
    () => db.$executeRaw`DELETE FROM extension_sources80 WHERE expires_at<now()-interval '30 days'`,
    () => db.$executeRaw`DELETE FROM extension_members80 WHERE closed_at<now()-interval '32 days'`,
    () => db.$executeRaw`DELETE FROM extension_approvals80 WHERE closed_at<now()-interval '32 days'`,
    () => db.$executeRaw`DELETE FROM extension_transfers80 WHERE expires_at<=now()`,
    () => db.$executeRaw`DELETE FROM extension_submissions80 WHERE created_at<now()-interval '30 days'`,
  ];
  for (const step of steps) {
    try { await step(); } catch { warn(); }
  }
}

export async function health80(db: Tx35, id: string, generation: number) {
  const byEvent = await db.$queryRaw<Array<{
    event: string; queued: number; sent: number; canceled: number; expired: number; failed: number;
    throttled: number; oldest: number | null;
  }>>`
    SELECT event,
      count(*) FILTER(WHERE state='queued')::int AS queued,
      count(*) FILTER(WHERE state='sent')::int AS sent,
      count(*) FILTER(WHERE state='canceled')::int AS canceled,
      count(*) FILTER(WHERE state='expired')::int AS expired,
      count(*) FILTER(WHERE state='failed')::int AS failed,
      count(*) FILTER(WHERE state='queued' AND reason='domain-limit')::int AS throttled,
      floor(extract(epoch FROM statement_timestamp()-min(at) FILTER(WHERE state='queued')))::int AS oldest
    FROM extension_jobs WHERE installation_id=${id} AND generation=${generation}
      AND (at>=statement_timestamp()-interval '24 hours' OR state='queued')
    GROUP BY event ORDER BY event`;
  const [repair] = await db.$queryRaw<Array<{ missing:number; recovered:number; denied:number; expired:number }>>`
    SELECT count(*) FILTER(WHERE state='missing')::int AS missing,
      count(*) FILTER(WHERE state='recovered')::int AS recovered,
      count(*) FILTER(WHERE state='denied')::int AS denied,
      count(*) FILTER(WHERE state='expired')::int AS expired
    FROM extension_sources80 WHERE installation_id=${id} AND generation=${generation}
      AND at>=statement_timestamp()-interval '24 hours'`;
  const decisions = await db.$queryRaw<Array<{ opened: Date; closed: Date|null; kinds: string[]; schedules: number }>>`
    SELECT opened_at AS opened,closed_at AS closed,kinds,cardinality(schedules) AS schedules
    FROM extension_approvals80 WHERE installation_id=${id} AND generation=${generation}
    ORDER BY opened_at DESC LIMIT 8`;
  return { byEvent, repair, decisions, limits: domainLimits80 };
}

import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import type { ExtensionJob, ExtensionJobPolicy } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { shouldRunSchedules } from '../../common/runtime/process-role.util';
import { recovery } from './extension-operations';
import { facts35, paid35 } from './game35-ledger';
import { day, paused35, type Tx35 } from './game35-shared';
import { eligible35, needsSub35 } from './policy35';
import { schemaId35 } from './runtime40';
import { activeJobs70, aliases70, calendarSlots70, targets70 } from './jobs70';
import { budgetedDelivery80, cleanupDelivery80, repairSources80 } from './delivery80';
import { send50, type JobMessage70 } from './platform-webhook50';

const attempts = 6;
const lease = 60_000;
const gate = async (tx: Tx35, id: string) => {
  const settings = await tx.settings.findUnique({ where: { id: 1 }, select: { accessMode: true } });
  return !recovery() && settings?.accessMode !== 'RESTRICTED' &&
    settings?.accessMode !== 'PURCHASE_BLOCKED' && !await paused35(tx, id);
};

export async function scheduleJobs70(db: PrismaService, policy: ExtensionJobPolicy, key: string, now: Date) {
  const { installationId, generation, revision, cursor } = policy;
  if (recovery() || !policy.schedules.length || cursor >= now) return;
  const { full } = await activeJobs70(db, installationId, generation, key);
  aliases70(full, policy.kinds, policy.schedules);
  const rows = full.calendar?.schedules.filter(s => policy.schedules.includes(s.id))
    .flatMap(rule => calendarSlots70(rule, cursor > policy.activatedAt ? cursor : policy.activatedAt, now).map(slot => ({
      ...slot, installationId, generation, revision, nextAt: now, event: 'calendar', source: rule.id,
    }))) ?? [];
  await db.$transaction(async tx => {
    const changed = await tx.extensionJobPolicy.updateMany({
      where: { installationId, generation, revision, cursor }, data: { cursor: now },
    });
    if (changed.count && rows.length && await gate(tx, installationId)) {
      await tx.extensionJob.createMany({ data: rows, skipDuplicates: true });
    }
  });
}

type Member = { userId: string; subscriptionId: string | null; schemaId: number };

// Authorization, membership, source and the *exact lease* must still agree
// in the same PostgreSQL snapshot after the slower eligibility checks. No
// transaction spans DNS or the network request. This is the last DB read.
async function currentDelivery(db: Tx35, job: ExtensionJob, policy: ExtensionJobPolicy,
  grants: string[], member: Member | null) {
  const [record] = await db.$queryRaw<Parameters<typeof paid35>[0][]>`
    SELECT t.status::text AS status,t.fulfilled_at AS "fulfilledAt",t.amount,t.gateway_data AS "gatewayData"
    FROM extension_jobs j
    JOIN extension_installations i ON i.id=j.installation_id AND i.generation=j.generation
    JOIN extension_platforms f ON f.installation_id=i.id AND f.generation=i.generation
    JOIN extension_job_policies a ON a.installation_id=i.id AND a.generation=i.generation AND a.revision=j.revision
    JOIN extension_approvals80 h ON h.revision=a.revision AND h.installation_id=i.id AND h.generation=i.generation
      AND h.closed_at IS NULL AND h.kinds=a.kinds AND h.schedules=a.schedules
      AND h.destination_hash=sha256(convert_to(a.destinations,'UTF8'))
    LEFT JOIN extension_players p ON p.id=j.player_id AND p.installation_id=i.id AND p.generation=i.generation
      AND p.joined_at=j.joined_at
    LEFT JOIN users u ON u.id=p.user_id AND NOT u.is_blocked AND u.anonymized_at IS NULL
    LEFT JOIN extension_members80 m ON m.player_id=p.id AND m.generation=i.generation AND m.installation_id=i.id
      AND m.joined_at=p.joined_at AND m.closed_at IS NULL
    LEFT JOIN extension_sources80 s ON s.id=j.id
    LEFT JOIN transactions t ON j.event='purchaseConfirmed' AND t.id=j.source AND t.user_id=u.id
    WHERE j.id=${job.id} AND j.installation_id=${job.installationId} AND j.generation=${job.generation}
      AND j.revision=${job.revision} AND j.at=${job.at} AND j.expires_at=${job.expiresAt}
      AND j.event=${job.event} AND j.source=${job.source} AND j.token=${job.token}
      AND j.reverses IS NOT DISTINCT FROM ${job.reverses}::text
      AND j.reversal IS NOT DISTINCT FROM ${job.reversal}::text
      AND j.state='queued' AND j.attempts=${job.attempts} AND j.next_at=${job.nextAt}
      AND i.enabled AND NOT i.removed AND i.grants=${grants}::text[] AND a.destinations=${policy.destinations}
      AND NOT EXISTS(SELECT 1 FROM settings WHERE id=1 AND access_mode IN ('RESTRICTED','PURCHASE_BLOCKED'))
      AND NOT EXISTS(SELECT 1 FROM extension_game_entries g WHERE g.installation_id=i.id AND g.status='manual')
      AND (
        (j.event='calendar' AND j.source=ANY(a.schedules) AND j.player_id IS NULL AND j.at>a.activated_at)
        OR (
          j.event=ANY(a.kinds) AND m.epoch IS NOT NULL AND p.id=${job.playerId} AND u.id=${member?.userId ?? null}
          AND p.schema_id=${member?.schemaId ?? null} AND p.subscription_id IS NOT DISTINCT FROM ${member?.subscriptionId ?? null}::text
          AND (
            (s.epoch=m.epoch AND s.installation_id=i.id AND s.generation=i.generation AND s.revision=a.revision
              AND s.event=j.event AND s.source=j.source AND s.token=j.token AND s.at=j.at AND s.expires_at=j.expires_at
              AND s.reverses IS NOT DISTINCT FROM j.reverses AND s.reversal IS NOT DISTINCT FROM j.reversal
              AND s.state IN ('captured','missing','recovered'))
            -- Only imported SDK 7 consent has a separate, later history
            -- baseline. The queued job must still postdate both real grants.
            OR (s.id IS NULL AND m.joined_at<=j.at AND a.activated_at<=j.at
              AND m.opened_at>j.at AND h.opened_at>j.at)
          )
          AND (
            (j.event='purchaseConfirmed' AND t.id IS NOT NULL AND (
              p.subscription_id IS NULL OR
              (p.subscription_id=t.subscription_id AND NOT EXISTS(SELECT 1 FROM transaction_items li WHERE li.transaction_id=t.id))
              OR EXISTS(SELECT 1 FROM transaction_items li WHERE li.transaction_id=t.id
                AND li.subscription_id=p.subscription_id AND li.amount>0 AND li.applied_at IS NOT NULL)))
            OR (j.event='paymentReversed' AND EXISTS(
              SELECT 1 FROM extension_jobs original WHERE original.id=j.reverses AND original.event='purchaseConfirmed'
                AND original.source=j.source AND original.player_id=p.id AND original.joined_at=p.joined_at
                AND original.installation_id=i.id AND original.generation=i.generation AND original.revision=a.revision))
            OR (j.event='planChanged' AND EXISTS(
              SELECT 1 FROM subscriptions sub WHERE sub.id=j.source AND sub.user_id=u.id
                AND (p.subscription_id IS NULL OR p.subscription_id=sub.id)))
            OR (j.event='supportReply' AND EXISTS(
              SELECT 1 FROM support_ticket_messages msg JOIN support_tickets ticket ON ticket.id=msg.ticket_id
              WHERE msg.id=j.source AND msg.author_type='ADMIN' AND ticket.user_id=u.id AND ticket.channel='CABINET'))
          )
        )
      )`;
  return !!record && (job.event !== 'purchaseConfirmed' || paid35(record));
}

export async function prepareDelivery90(db: Tx35, job: ExtensionJob, key: string, now: Date) {
  const { installationId, generation, revision, event, source } = job;
  if (!source || recovery() || job.expiresAt <= now || job.nextAt <= now) return;
  const policy = await db.extensionJobPolicy.findFirst({ where: { installationId, generation, revision } });
  if (!policy || !await gate(db, installationId)) return;
  const { game, full } = await activeJobs70(db, installationId, generation, key);
  aliases70(full, policy.kinds, policy.schedules);
  const calendar = event === 'calendar';
  const alias = calendar ? full.calendar?.alias : full.events?.alias;
  if (!alias) return;
  const message: JobMessage70 = { id: job.id, event, at: job.at.toISOString(), route: calendar ? source : alias };
  let member: Member | null = null;
  if (calendar) {
    const rule = full.calendar?.schedules.find(r => r.id === source);
    if (!rule || !policy.schedules.includes(source) || job.playerId || job.at > now) return;
    const [slot] = calendarSlots70(rule, new Date(+job.at - 1), job.at);
    if (!slot || slot.token !== job.token || +slot.expiresAt !== +job.expiresAt) return;
  } else {
    if (!policy.kinds.includes(event) || !job.playerId || !job.joinedAt) return;
    member = await db.extensionPlayer.findFirst({ where: {
      id: job.playerId, installationId, generation, joinedAt: job.joinedAt, schemaId: schemaId35(game.spec),
      user: { isBlocked: false, anonymizedAt: null },
    }, select: { userId:true, subscriptionId:true, schemaId:true } });
    if (!member) return;
    // A refund can itself invalidate paidOnly or expire a subscription. Still
    // deliver the compensating record for this exact, still-consenting member.
    if (event === 'paymentReversed') {
      const kind = job.reversal;
      if (!job.reverses || (kind !== 'full' && kind !== 'partial' && kind !== 'chargeback')) return;
      message.reverses = job.reverses;
      message.reversal = kind;
    } else {
      const facts = await facts35(db, game, member.userId, member.subscriptionId, now);
      if (!facts || eligible35(game.spec, game.policy, facts, 0) || needsSub35(game.spec, game.policy) && !facts.active) return;
    }
  }
  const target = targets70(policy, key).find(t => t.alias === alias);
  if (!target || !await currentDelivery(db, job, policy, game.row.grants, member)) return;
  return { target, message };
}

// Do not hold database locks during DNS resolution or HTTPS. The attempts
// counter is also the fencing token for late responses from expired leases.
export async function deliverJob70(db: PrismaService, id: string, key: string, transport = send50) {
  const now = new Date();
  const leaseEnd = new Date(+now + lease);
  const claim = await db.extensionJob.updateManyAndReturn({
    where: { id, state: 'queued', nextAt: { lte: now }, expiresAt: { gt: now }, attempts: { lt: attempts },
      OR: [{reason:null},{reason:{not:'awaiting-receipt'}}] },
    data: { attempts: { increment: 1 }, nextAt: leaseEnd, reason:null },
  });
  const job = claim[0];
  if (!job) return;
  let sent: boolean | 'throttled' = false;
  let revoked = false;
  let protectedAttempt = false;
  try {
    const payload = await prepareDelivery90(db, job, key, new Date());
    if (!payload) revoked = true;
    else {
      const approved = async () => {
        if (revoked) return false;
        if (recovery() || Date.now() >= Math.min(+leaseEnd, +job.expiresAt)) return false;
        // Set the durable unknown-outcome fence before handing the
        // request to HTTPS. A process lost after this point cannot resend it.
        const marked = await db.$executeRaw`
          UPDATE extension_jobs j SET reason='awaiting-receipt'
          FROM (SELECT revision FROM extension_event_policy90
            WHERE revision=${job.revision} AND receipts FOR SHARE) p
          WHERE p.revision=j.revision
            AND j.id=${id} AND j.state='queued' AND j.attempts=${job.attempts} AND j.next_at=${leaseEnd}`;
        protectedAttempt = marked===1;
        // The account check stays last even for legacy at-least-once delivery.
        const checked = await prepareDelivery90(db, job, key, new Date());
        revoked = !checked || checked.target.url!==payload.target.url || checked.target.secret!==payload.target.secret;
        return !revoked && !recovery() && Date.now()<Math.min(+leaseEnd,+job.expiresAt);
      };
      sent = await budgetedDelivery80(db, transport, payload.target, payload.message, approved);
    }
  } catch { /* No customer or endpoint details in logs. Retry with a stable ID. */ }
  const fence = { id, state: 'queued', attempts: job.attempts, nextAt: leaseEnd };
  if (sent === 'throttled') {
    // No HTTP attempt was made. Keep the same event id and retry budget.
    const nextAt = new Date(Date.now() + 30_000);
    await db.extensionJob.updateMany({ where: fence, data: {
      state: nextAt >= job.expiresAt ? 'expired' : 'queued', reason: 'domain-limit',
      attempts: { decrement: 1 }, nextAt,
    } });
    return;
  }
  if (protectedAttempt && !sent && !revoked) {
    await db.extensionJob.updateMany({where:fence,data:{state:'failed',reason:'unknown'}});
    return;
  }
  const nextAt = new Date(Date.now() + 30_000 * (2 ** (job.attempts - 1)));
  const state = revoked ? 'canceled' : sent ? 'sent' : job.attempts >= attempts ? 'failed' :
    nextAt >= job.expiresAt ? 'expired' : 'queued';
  await db.extensionJob.updateMany({ where: fence,
    data: { state, nextAt, reason: revoked ? 'revoked' : sent ? null : 'delivery' } });
}

const batchSize = 32;
type Due70 = { id: string; installationId: string };

// A bad package cannot hold the front of the calendar queue forever. Keep
// its cursor untouched for TTL-bounded catch-up, rotating the scan instead.
export async function calendarBatch70(db: PrismaService, now: Date, after: string) {
  const where = { schedules: { isEmpty: false }, cursor: { lt: now } };
  const page = await db.extensionJobPolicy.findMany({
    where: { ...where, installationId: { gt: after } }, orderBy: { installationId: 'asc' }, take: batchSize,
  });
  if (!after || page.length === batchSize) return page;
  const wrap = await db.extensionJobPolicy.findMany({
    where: { ...where, installationId: { lte: after } }, orderBy: { installationId: 'asc' }, take: batchSize - page.length,
  });
  return [...page, ...wrap];
}

// Start with one due job per installation, earliest deadline first inside
// each lane. Rotate the first lane when there are more tenants than slots.
// Only opaque ids leave PostgreSQL, never message or credential contents.
export function dueJobs70(db: PrismaService, now: Date, after: string) {
  return db.$queryRaw<Due70[]>`
    SELECT id, installation_id AS "installationId" FROM (
      SELECT id, installation_id, row_number() OVER (
        PARTITION BY installation_id ORDER BY expires_at, next_at, at, id
      ) AS position
      FROM extension_jobs
      WHERE state='queued' AND next_at <= ${now} AND expires_at > ${now} AND attempts < ${attempts}
        AND reason IS DISTINCT FROM 'awaiting-receipt'
    ) ranked
    WHERE position <= ${batchSize}
    ORDER BY position, CASE WHEN installation_id > ${after} THEN 0 ELSE 1 END, installation_id
    LIMIT ${batchSize}`;
}

// Keep one in-flight request per installation in this process. A stalled
// destination should not consume the entire minute for unrelated operators.
export async function deliveryLanes70(rows: Due70[], ready: () => boolean, send: (job: Due70) => Promise<void>) {
  const pending = rows.slice();
  const busy = new Set<string>();
  const consume = async () => {
    while (pending.length && ready()) {
      const index = pending.findIndex(job => !busy.has(job.installationId));
      if (index < 0) break;
      const [job] = pending.splice(index, 1);
      busy.add(job.installationId);
      try { await send(job); } finally { busy.delete(job.installationId); }
    }
  };
  await Promise.all([consume(), consume(), consume()]);
}

@Injectable()
export class Jobs70Service {
  private busy = false;
  private calendarAfter = '';
  private deliveryAfter = '';
  private readonly log = new Logger(Jobs70Service.name);
  constructor(private readonly db: PrismaService, private readonly config: ConfigService) {}

  @Cron('*/1 * * * *', { name: 'extension-jobs-70' })
  async tick() {
    if (this.busy || !shouldRunSchedules()) return;
    this.busy = true;
    try {
      await cleanupDelivery80(this.db, () => this.log.warn('Deferred extension retention sweep'));
      if (recovery() || this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) return;
      try { await repairSources80(this.db); }
      catch { this.log.warn('Extension journal repair deferred'); }
      const key = this.config.getOrThrow<string>('REZEIS_CRYPT_KEY');
      const now = new Date();
      const scheduled = await calendarBatch70(this.db, now, this.calendarAfter);
      for (const policy of scheduled) {
        if (recovery() || Date.now() - +now > 10_000) break;
        this.calendarAfter = policy.installationId;
        try { await scheduleJobs70(this.db, policy, key, now); }
        catch { this.log.warn('Calendar reconciliation deferred'); }
      }
      await this.db.extensionJob.updateMany({where:{state:'queued',reason:'awaiting-receipt',nextAt:{lte:now}},
        data:{state:'failed',reason:'unknown'}});
      await this.db.extensionJob.updateMany({ where: { state: 'queued', expiresAt: { lte: now } },
        data: { state: 'expired', reason: 'deadline' } });
      await this.db.extensionJob.updateMany({ where: { state: 'queued', nextAt: { lte: now }, attempts: { gte: attempts } },
        data: { state: 'failed', reason: 'delivery' } });
      // Keep payment identities while the decision is active, so a late
      // reversal still references the exact original event, across restarts.
      await this.db.$executeRaw`DELETE FROM extension_jobs j WHERE j.expires_at < ${new Date(+now - 30 * day)}
        AND (j.event NOT IN ('purchaseConfirmed','paymentReversed') OR NOT EXISTS (
          SELECT 1 FROM extension_job_policies p WHERE p.revision=j.revision))`;
      const due = await dueJobs70(this.db, now, this.deliveryAfter);
      await deliveryLanes70(due, () => !recovery() && Date.now() - +now < 40_000, async job => {
        this.deliveryAfter = job.installationId;
        try { await deliverJob70(this.db, job.id, key); }
        catch { this.log.warn('Extension job deferred'); }
      });
    } catch {
      this.log.warn('Extension service sweep deferred');
    } finally { this.busy = false; }
  }
}

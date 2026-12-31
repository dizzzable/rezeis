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
    .flatMap(rule => calendarSlots70(rule, cursor, now).map(slot => ({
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

async function prepare(db: PrismaService, job: ExtensionJob, key: string, now: Date) {
  const { installationId, generation, revision, event, source } = job;
  if (!source || recovery() || job.expiresAt <= now) return;
  const policy = await db.extensionJobPolicy.findFirst({ where: { installationId, generation, revision } });
  if (!policy || !await gate(db, installationId)) return;
  const { game, full } = await activeJobs70(db, installationId, generation, key);
  aliases70(full, policy.kinds, policy.schedules);
  const calendar = event === 'calendar';
  const alias = calendar ? full.calendar?.alias : full.events?.alias;
  if (!alias) return;
  const message: JobMessage70 = { id: job.id, event, at: job.at.toISOString(), route: calendar ? source : alias };
  if (calendar) {
    if (!policy.schedules.includes(source) || job.playerId || job.token.split(':')[0] !== source) return;
  } else {
    if (!policy.kinds.includes(event) || !job.playerId || !job.joinedAt) return;
    const player = await db.extensionPlayer.findFirst({ where: {
      id: job.playerId, installationId, generation, joinedAt: job.joinedAt, schemaId: schemaId35(game.spec),
      user: { isBlocked: false, anonymizedAt: null },
    } });
    if (!player) return;
    // A replay of a journalled fact cannot cross a leave/rejoin boundary,
    // even if both joins happened during the same clock millisecond.
    const [proof] = await db.$queryRaw<{valid:boolean}[]>`
      SELECT EXISTS (
        SELECT 1 FROM extension_members80 m JOIN extension_approvals80 a
          ON a.installation_id=m.installation_id AND a.generation=m.generation
        LEFT JOIN extension_sources80 s ON s.id=${job.id}
        WHERE m.installation_id=${installationId} AND m.generation=${generation}
          AND m.player_id=${player.id} AND m.joined_at=${player.joinedAt} AND m.closed_at IS NULL
          AND a.revision=${revision} AND a.closed_at IS NULL AND ${event}=ANY(a.kinds)
          AND a.destination_hash=sha256(convert_to(${policy.destinations}::text,'UTF8'))
          AND ((s.epoch=m.epoch AND s.revision=a.revision AND s.event=${event}
              AND s.source=${source} AND s.token=${job.token} AND s.state NOT IN ('expired','denied'))
            -- A live SDK 7 job queued before both history baselines may
            -- finish. Never synthesize or backfill those pre-migration jobs.
            OR (s.id IS NULL AND m.opened_at>${job.at} AND a.opened_at>${job.at}))
      ) AS valid`;
    if (!proof?.valid) return;
    const { userId, subscriptionId } = player;
    // A refund can itself invalidate paidOnly or expire a subscription. Still
    // deliver the compensating record for this exact, still-consenting member.
    if (event === 'paymentReversed') {
      const kind = job.reversal;
      if (!job.reverses || (kind !== 'full' && kind !== 'partial' && kind !== 'chargeback')) return;
      const original = await db.extensionJob.findFirst({ where: { id: job.reverses, revision, source,
        playerId: player.id, joinedAt: player.joinedAt, event: 'purchaseConfirmed' }, select: { id: true } });
      if (!original) return;
      message.reverses = original.id;
      message.reversal = kind;
    } else {
      const facts = await facts35(db, game, userId, subscriptionId, now);
      if (!facts || eligible35(game.spec, game.policy, facts, 0) || needsSub35(game.spec, game.policy) && !facts.active) return;
      if (event === 'purchaseConfirmed') {
        const payment = await db.transaction.findFirst({ where: { id: source, userId,
          ...(subscriptionId && { OR: [
            { subscriptionId, items: { none: {} } },
            { items: { some: { subscriptionId, amount: { gt: 0 }, appliedAt: { not: null } } } },
          ] }),
        }, select: { status: true, fulfilledAt: true, amount: true, gatewayData: true } });
        if (!payment || !paid35(payment)) return;
      } else if (event === 'planChanged') {
        if ((subscriptionId && source !== subscriptionId) ||
            !await db.subscription.findFirst({ where: { id: source, userId }, select: { id: true } })) return;
      } else if (event === 'supportReply') {
        if (!await db.supportTicketMessage.findFirst({ where: { id: source, authorType: 'ADMIN',
          ticket: { userId, channel: 'CABINET' } }, select: { id: true } })) return;
      } else return;
    }
  }
  const target = targets70(policy, key).find(t => t.alias === alias);
  if (!target || !await db.extensionJob.findFirst({ where: {
    id: job.id, state: 'queued', attempts: job.attempts, nextAt: { gt: now }, expiresAt: { gt: now },
  }, select: { id: true } })) return;
  return { target, message };
}

// Do not hold database locks during DNS resolution or HTTPS. The attempts
// counter is also the fencing token for late responses from expired leases.
export async function deliverJob70(db: PrismaService, id: string, key: string, transport = send50) {
  const now = new Date();
  const leaseEnd = new Date(+now + lease);
  const claim = await db.extensionJob.updateManyAndReturn({
    where: { id, state: 'queued', nextAt: { lte: now }, expiresAt: { gt: now }, attempts: { lt: attempts } },
    data: { attempts: { increment: 1 }, nextAt: leaseEnd },
  });
  const job = claim[0];
  if (!job) return;
  let sent: boolean | 'throttled' = false;
  let revoked = false;
  try {
    const payload = await prepare(db, job, key, new Date());
    if (!payload) revoked = true;
    else {
      const approved = async () => {
        if (revoked) return false;
        const live = await prepare(db, job, key, new Date());
        revoked = !live || live.target.url !== payload.target.url || live.target.secret !== payload.target.secret ||
          recovery() || Date.now() >= Math.min(+leaseEnd, +job.expiresAt);
        return !revoked;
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

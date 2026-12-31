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
  let sent = false;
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
      sent = await transport(payload.target, payload.message, approved);
    }
  } catch { /* No customer or endpoint details in logs. Retry with a stable ID. */ }
  const nextAt = new Date(Date.now() + 30_000 * (2 ** (job.attempts - 1)));
  const state = revoked ? 'canceled' : sent ? 'sent' : job.attempts >= attempts ? 'failed' :
    nextAt >= job.expiresAt ? 'expired' : 'queued';
  await db.extensionJob.updateMany({ where: { id, state: 'queued', attempts: job.attempts },
    data: { state, nextAt, reason: revoked ? 'revoked' : sent ? null : 'delivery' } });
}

@Injectable()
export class Jobs70Service {
  private busy = false;
  private readonly log = new Logger(Jobs70Service.name);
  constructor(private readonly db: PrismaService, private readonly config: ConfigService) {}

  @Cron('*/1 * * * *', { name: 'extension-jobs-70' })
  async tick() {
    if (this.busy || !shouldRunSchedules() || recovery() || this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) return;
    this.busy = true;
    try {
      const key = this.config.getOrThrow<string>('REZEIS_CRYPT_KEY');
      const now = new Date();
      const scheduled = await this.db.extensionJobPolicy.findMany({
        where: { schedules: { isEmpty: false }, cursor: { lt: now } },
        orderBy: [{ cursor: 'asc' }, { installationId: 'asc' }], take: 32,
      });
      for (const policy of scheduled) {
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
      const due = await this.db.extensionJob.findMany({
        where: { state: 'queued', nextAt: { lte: now } }, select: { id: true },
        take: 32, orderBy: [{ nextAt: 'asc' }, { at: 'asc' }, { id: 'asc' }],
      });
      for (const job of due) {
        if (recovery() || Date.now() - +now > 40_000) break;
        try { await deliverJob70(this.db, job.id, key); }
        catch { this.log.warn('Extension job deferred'); }
      }
    } finally { this.busy = false; }
  }
}

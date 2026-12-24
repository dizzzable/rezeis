import { randomUUID } from 'node:crypto';
import { getProcessRole, shouldRunSchedules } from '../../common/runtime/process-role.util';
import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import type { NeixConnectSettings } from '@prisma/client';
import { NeixConnectFailure, NeixConnectAttemptClient } from './neix-connect-attempt';
import { NeixConnectEvents } from './neix-connect-events';
import type { ConnectOperator } from './neix-connect-operator';
import type { NeixConnectService } from './neix-connect.service';

const DAY = 86400000;
const leaseMs = 90000;
const pageSize = 25;

/** Follow the worker role and scheduler lease. PostgreSQL also serializes each project. */
export class NeixConnectScheduler implements OnApplicationBootstrap, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private stopped = false;
  private readonly owner = randomUUID();

  constructor(private readonly operator: ConnectOperator, private readonly client: NeixConnectAttemptClient,
    private readonly service: NeixConnectService, private readonly events: NeixConnectEvents) {}

  onApplicationBootstrap() {
    if (getProcessRole() === 'api') return;
    const schedule = () => {
      if (this.stopped || this.timer) return;
      this.timer = setTimeout(() => {
        this.timer = undefined;
        void this.tick().catch(() => undefined).finally(schedule);
      }, 5000);
      this.timer.unref();
    };
    schedule();
  }

  async onModuleDestroy() {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.running?.catch(() => undefined);
  }

  tick(): Promise<void> {
    if (this.stopped || !shouldRunSchedules()) return Promise.resolve();
    this.running ??= this.run().finally(() => { this.running = undefined; });
    return this.running;
  }

  private async run() {
    const { db } = this.operator;
    const cfg = await this.operator.current();
    if (!cfg.enabled || cfg.nextRunAt.getTime() > Date.now()) return;
    const { project, revision } = cfg;
    const now = new Date();
    const lease = await db.neixConnectSettings.updateMany({
      where: { project, enabled: true, revision, nextRunAt: { lte: now },
        OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
      data: { owner: this.owner, leaseUntil: new Date(Date.now() + leaseMs) },
    });
    if (!lease.count) return;
    let failed = false;
    let backlog = false;
    let userCursor = cfg.userCursor;
    let attemptCursor = cfg.attemptCursor;
    const owns = { project, owner: this.owner };
    const renew = async () => {
      if (this.stopped || !shouldRunSchedules()) return false;
      const updated = await db.neixConnectSettings.updateMany({
        where: { ...owns, revision, enabled: true, leaseUntil: { gt: new Date() } },
        data: { leaseUntil: new Date(Date.now() + leaseMs) },
      });
      return updated.count === 1;
    };
    try {
      // Check the lease before every potentially slow delivery/page, including a long recovery sweep.
      const guarded = new NeixConnectAttemptClient(async (request) => {
        if (!(await renew())) throw new Error('Connect cycle stopped');
        return this.client.transport(request);
      });
      const events = new NeixConnectEvents(db, guarded, {
        ...this.events.settings, reminders: cfg.reminders, leadHours: cfg.leadHours,
      });
      if (!(await renew())) return;
      await this.cleanup(cfg);
      const revokes = await db.neixConnectConsent.findMany({ where: { project, revokePending: true }, take: pageSize });
      for (const row of revokes) {
        if (!(await renew())) return;
        if (!row.bindingId || row.generation === null) continue;
        try {
          await this.client.revoke(row.bindingId, Number(row.generation));
        } catch (error) {
          if (!(error instanceof NeixConnectFailure && [404, 410].includes(error.status))) {
            failed = true;
            continue;
          }
        }
        await db.neixConnectConsent.updateMany({
          where: { project, bindingId: row.bindingId, generation: row.generation },
          data: { revokePending: false },
        });
      }
      if (!(await renew())) return;
      // Activation can arrive after the browser left the form or without a webhook.
      const pending = await db.neixConnectConsent.findMany({
        where: { project, bindingId: null, revokedAt: null, createdAt: { gt: new Date(Date.now() - DAY) },
          ...(attemptCursor ? { attemptId: { gt: attemptCursor } } : {}) },
        orderBy: { attemptId: 'asc' }, take: pageSize,
      });
      for (const { attemptId, userId, sessionRef } of pending) {
        if (!(await renew())) return;
        try { await this.service.handle({ action: 'inspect', attemptId, userId, sessionRef }); }
        catch (error) {
          if (error instanceof NeixConnectFailure && [404, 410].includes(error.status)) {
            await db.neixConnectConsent.updateMany({ where: { project, attemptId, bindingId: null }, data: { revokedAt: new Date() } });
          } else failed = true;
        }
        attemptCursor = attemptId;
      }
      if (pending.length < pageSize) attemptCursor = null;
      if (!(await renew())) return;
      const sync = await events.sync();
      if (sync.hasMore) {
        backlog = true;
        return;
      }
      const accounts = await db.neixConnectConsent.groupBy({
        by: ['userId'], where: { project, revokedAt: null, bindingId: { not: null },
          ...(userCursor ? { userId: { gt: userCursor } } : {}) },
        orderBy: { userId: 'asc' }, take: pageSize,
      });
      for (const { userId } of accounts) {
        if (!(await renew())) return;
        try {
          if (cfg.reminders) await events.reminders(userId);
          else await events.flush(userId);
        } catch { failed = true; }
        userCursor = userId;
      }
      if (accounts.length < pageSize) userCursor = null;
      backlog = !!(userCursor || attemptCursor);
    } catch { failed = true; }
    finally {
      const completed = new Date();
      await db.neixConnectSettings.updateMany({
        where: { ...owns, revision },
        data: { owner: null, leaseUntil: null, lastRunAt: completed, lastFailed: failed, userCursor, attemptCursor,
          nextRunAt: new Date(completed.getTime() + (backlog && !failed ? 0 : cfg.intervalSeconds * 1000)) },
      });
      // An operator may have changed the revision mid-cycle.
      await db.neixConnectSettings.updateMany({ where: owns, data: { owner: null, leaseUntil: null } });
    }
  }

  private async cleanup({ project, retentionDays, lastCleanupAt }: NeixConnectSettings) {
    const db = this.operator.db;
    await db.neixConnectSession.deleteMany({ where: { project, expiresAt: { lte: new Date() } } });
    if (lastCleanupAt && Date.now() - lastCleanupAt.getTime() < DAY) return;
    const cutoff = new Date(Date.now() - retentionDays * DAY);
    await db.$transaction(async (tx) => {
      await tx.neixConnectDelivery.deleteMany({ where: { project, receivedAt: { lt: cutoff } } });
      await tx.neixConnectConsent.deleteMany({ where: { project, revokePending: false, OR: [
        { revokedAt: { lt: cutoff } }, { bindingId: null, createdAt: { lt: cutoff } },
      ] } });
      // Retain every open outbox entry and the latest revision of each independent stream.
      await tx.$executeRaw`DELETE FROM neix_connect_events e
        WHERE e.project = ${project} AND e.published_at < ${cutoff} AND e.expires_at < ${cutoff}
        AND EXISTS (SELECT 1 FROM neix_connect_events newer WHERE newer.project=e.project
          AND newer.subscription_ref=e.subscription_ref AND newer.revision > e.revision
          AND newer.published_at IS NOT NULL)`;
      await tx.neixConnectSettings.updateMany({ where: { project, owner: this.owner }, data: { lastCleanupAt: new Date() } });
    });
  }
}

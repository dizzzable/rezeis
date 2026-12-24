import { randomUUID } from 'node:crypto';
import { ConflictException, Controller, Header, HttpCode, Optional, Post, Req, ServiceUnavailableException } from '@nestjs/common';
import type { Request } from 'express';
import type { NeixConnectConsent, NeixConnectEvent, Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';

import { dateTime, generation, NeixConnectFailure, readResponse, ref, type NeixConnectAttemptClient } from './neix-connect-attempt';
import { ConnectOperator } from './neix-connect-operator';
import type { EventSettings } from './neix-connect-config';
import { changes, verifiedChange, type ConnectChange } from './neix-connect-hooks';
import { assertConnectAccount } from './neix-connect.service';

const accepted = z.strictObject({ eventId: ref, revision: generation, result: z.enum(['accepted', 'duplicate', 'stale']) });
const read = z.strictObject({ eventId: ref, readAt: dateTime, changed: z.boolean() });
const status = z.object({ eventId: ref, readAt: dateTime.nullable(), revision: generation });
const base = '/sdk/v1/connect/';
type Tx = Prisma.TransactionClient;
const reminder = (ru: boolean) => ru
  ? { title: 'Подписка скоро закончится', body: 'Проверьте срок действия подписки и при необходимости продлите её.' }
  : { title: 'Your subscription expires soon', body: 'Check the expiration date and renew if needed.' };

/** One outbox per project. The ordinary notification row remains the cabinet's source of read state. */
export class NeixConnectEvents {
  constructor(private readonly db: PrismaClient, private readonly client: NeixConnectAttemptClient,
    readonly settings: EventSettings) {}

  private get project() { return this.settings.project; }

  // An operator-enabled Connect sweep, independent of the Telegram user's per-channel dedup window.
  async reminders(userId: string) {
    if (!this.settings.reminders) return [];
    await assertConnectAccount(this.db, userId);
    const rows = await this.db.neixConnectConsent.findMany({
      where: { userId, project: this.project, revokedAt: null, bindingId: { not: null } },
    });
    const queued = new Set<string>();
    for (const row of rows) {
      const current = await this.refresh(row);
      if (!current?.grants.includes('inbox') || !current.grants.includes('renew')) continue;
      for (const subscriptionRef of current.subscriptionRefs) {
        const index = row.subscriptionRefs.indexOf(subscriptionRef);
        if (index < 0 || !row.subscriptionIds[index]) continue;
        const id = await this.stage(row, row.subscriptionIds[index], subscriptionRef);
        if (id) queued.add(id);
      }
    }
    await this.flush(userId);
    return [...queued];
  }

  private async stage(row: NeixConnectConsent, subscriptionId: string, subscriptionRef: string) {
    const { project, userId, subscriberRef } = row;
    return this.db.$transaction(async (tx) => {
      // Serialize just this subscription. No remote call runs while a lock is held.
      const aliases = await tx.$queryRaw<Array<{ref: string}>>`
        SELECT ref FROM neix_connect_aliases WHERE project = ${project} AND user_id = ${userId}
          AND subscription_id = ${subscriptionId} AND ref = ${subscriptionRef} FOR UPDATE`;
      if (!aliases.length) return null;
      const sub = await tx.subscription.findFirst({
        where: { id: subscriptionId, userId }, select: { expiresAt: true, status: true },
      });
      if (!sub || !await tx.neixConnectConsent.count({
        where: { project, userId, attemptId: row.attemptId, revokedAt: null },
      })) return null;
      const history = await tx.neixConnectEvent.findMany({
        where: { project, subscriptionRef }, orderBy: { revision: 'desc' },
      });
      let revision = history[0]?.revision ?? 0;
      const cancelled = new Set(history.filter((evt) => evt.operation === 'cancel').map((evt) => evt.periodRef));
      const now = Date.now();
      // A new deadline is evidence the subscription has actually changed. A checkout alone never cancels.
      for (const prior of history) {
        if (prior.operation !== 'upsert' || cancelled.has(prior.periodRef)) continue;
        if (sub.status === 'ACTIVE' && prior.expiresAt.getTime() > now &&
            prior.expiresAt.getTime() === sub.expiresAt?.getTime()) return prior.eventId;
        await tx.neixConnectEvent.create({ data: {
          project, userId, subscriberRef, subscriptionRef, operation: 'cancel',
          revision: ++revision, periodRef: prior.periodRef, expiresAt: prior.expiresAt,
        } });
      }
      if (sub.status !== 'ACTIVE' || !sub.expiresAt || sub.expiresAt.getTime() <= now ||
          sub.expiresAt.getTime() > now + this.settings.leadHours * 3600000) return null;
      const expiresAt = sub.expiresAt;
      const { language } = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { language: true } });
      const notice = await tx.userNotificationEvent.create({
        data: { userId, type: 'neix_subscription_expiring', payload: {
          subscriptionId, expiresAt: expiresAt.toISOString(), language, ...reminder(language === 'RU'),
        } },
      });
      const event = await tx.neixConnectEvent.create({ data: {
        project, userId, subscriberRef, subscriptionRef, operation: 'upsert', expiresAt,
        periodRef: randomUUID(), revision: ++revision, notificationId: notice.id,
      } });
      return event.eventId;
    });
  }

  private async publish(row: NeixConnectEvent) {
    const { eventId, subscriberRef, subscriptionRef, operation, periodRef, revision } = row;
    const notice = row.notificationId && await this.db.userNotificationEvent.findFirst({
      where: { id: row.notificationId, userId: row.userId }, select: { payload: true },
    });
    if (!notice && operation === 'upsert') throw new ConflictException();
    const ru = !!notice && z.object({ language: z.literal('RU') }).safeParse(notice.payload).success;
    const body = {
      schemaVersion: 1, eventId, subscriberRef, subscriptionRef, operation, periodRef, revision,
      topic: 'renewal', type: 'subscription.expiring', occurredAt: row.occurredAt.toISOString(),
      ...(operation === 'cancel' ? {} : {
        expiresAt: row.expiresAt.toISOString(), ...reminder(ru), action: { kind: 'renew' },
      }),
    };
    const response = await this.client.transport({
      method: 'POST', path: base + 'events', permission: 'events:write', cache: 'no-store', body,
    });
    const ack = readResponse(response, (raw) => accepted.safeParse(raw), 202);
    if (ack.eventId !== eventId || ack.revision !== revision) throw new ConflictException();
    await this.db.neixConnectEvent.updateMany({
      where: { project: this.project, eventId, publishedAt: null }, data: { publishedAt: new Date() },
    });
  }

  // A second binding to another subscription cannot authorize this publication or receipt.
  private async maySend(row: NeixConnectEvent, receipt: boolean) {
    const { userId, subscriberRef, subscriptionRef } = row;
    const matches = await this.db.neixConnectConsent.findMany({
      where: { project: this.project, userId, subscriberRef, revokedAt: null, bindingId: { not: null },
        subscriptionRefs: { has: subscriptionRef }, grants: { has: 'inbox' } },
    });
    for (const consent of matches) {
      const live = await this.refresh(consent);
      if (!live?.subscriptionRefs.includes(subscriptionRef) || !live.grants.includes('inbox') ||
          (!receipt && !live.grants.includes('renew'))) continue;
      const id = consent.subscriptionIds[consent.subscriptionRefs.indexOf(subscriptionRef)];
      if (id && await this.db.subscription.count({
        where: { id, userId, user: { isBlocked: false },
          ...(!receipt ? { status: 'ACTIVE' as const, expiresAt: row.expiresAt } : {}) },
      })) return true;
    }
    return false;
  }

  async flush(userId: string) {
    const where = { project: this.project, userId };
    const pending = await this.db.neixConnectEvent.findMany({
      where: { ...where, publishedAt: null }, orderBy: [{ subscriptionRef: 'asc' }, { revision: 'asc' }],
    });
    for (const row of pending) {
      if (row.operation === 'upsert' && (!this.settings.reminders || row.expiresAt.getTime() <= Date.now() ||
          !await this.maySend(row, false))) continue;
      try { await this.publish(row); }
      catch (error) {
        if (!(error instanceof NeixConnectFailure) || error.code !== 'revision_gap') throw error;
        // A stream has one current deadline. Its cancel is a complete empty snapshot at
        // that revision. Replaying a missed, already superseded upsert would alert someone late.
        const boundary = row.operation === 'cancel' ? row : await this.db.neixConnectEvent.findFirst({
          where: { ...where, subscriptionRef: row.subscriptionRef, operation: 'cancel', revision: row.revision - 1 },
        });
        if (!boundary) throw error;
        const { revision, subscriberRef, subscriptionRef } = boundary;
        const eventId = 'snapshot_' + boundary.eventId;
        const response = await this.client.transport({
          method: 'POST', path: base + 'events/renewal-snapshot', permission: 'events:write', cache: 'no-store',
          body: { eventId, subscriberRef, subscriptionRef, revision, topic: 'renewal', items: [] },
        });
        const ack = readResponse(response, (raw) => accepted.safeParse(raw), 202);
        if (ack.eventId !== eventId || ack.revision !== revision) throw new ConflictException();
        await this.db.neixConnectEvent.updateMany({
          where: { ...where, subscriptionRef, revision: { lte: revision }, publishedAt: null },
          data: { publishedAt: new Date(), readSyncedAt: new Date() },
        });
        if (row.operation === 'upsert') await this.publish(row);
      }
    }
    const reads = await this.db.neixConnectEvent.findMany({
      where: { ...where, publishedAt: { not: null }, readSyncedAt: null, notification: { userId, readAt: { not: null } } },
      include: { notification: { select: { readAt: true } } },
    });
    for (const row of reads) {
      if (!row.notification?.readAt || !await this.maySend(row, true)) continue;
      const result = await this.client.transport({
        method: 'POST', path: base + 'events/' + row.eventId + '/read', permission: 'receipts:write', cache: 'no-store',
        body: { subscriberRef: row.subscriberRef, subscriptionRef: row.subscriptionRef,
          readAt: row.notification.readAt.toISOString() },
      });
      const ack = readResponse(result, (raw) => read.safeParse(raw));
      if (ack.eventId !== row.eventId) throw new ConflictException();
      await this.db.neixConnectEvent.updateMany({
        where: { ...where, eventId: row.eventId, readSyncedAt: null }, data: { readSyncedAt: new Date(ack.readAt) },
      });
    }
  }

  private async refresh(row: NeixConnectConsent) {
    if (!row.bindingId || !row.generation || row.revokedAt) return null;
    const live = await this.client.activeBinding({ bindingId: row.bindingId, generation: Number(row.generation) })
      .catch(async (error: unknown) => {
        if (!(error instanceof NeixConnectFailure) || ![404, 410].includes(error.status)) throw error;
        await this.db.neixConnectConsent.updateMany({
          where: { project: this.project, attemptId: row.attemptId, revokedAt: null }, data: { revokedAt: new Date() },
        });
        return null;
      });
    if (!live) return null;
    if (live.subscriberRef !== row.subscriberRef || live.subscriptionRefs.some((r) => !row.subscriptionRefs.includes(r)) ||
        live.grants.some((g) => !row.grants.includes(g))) throw new ConflictException();
    const update = await this.db.neixConnectConsent.updateMany({
      where: { project: this.project, attemptId: row.attemptId, bindingId: live.bindingId,
        generation: live.generation, scopeVersion: { lte: live.scopeVersion }, revokedAt: null },
      data: { scopeVersion: live.scopeVersion, grants: live.grants, subscriptionRefs: live.subscriptionRefs,
        subscriptionIds: live.subscriptionRefs.map((r) => row.subscriptionIds[row.subscriptionRefs.indexOf(r)]) },
    });
    if (!update.count) throw new ConflictException();
    return live;
  }

  private async fromRemote(tx: Tx, row: NeixConnectEvent, at: Date) {
    if (!row.notificationId) return;
    await tx.userNotificationEvent.updateMany({
      where: { id: row.notificationId, userId: row.userId, readAt: null }, data: { readAt: at },
    });
    await tx.neixConnectEvent.updateMany({
      where: { project: this.project, eventId: row.eventId, readSyncedAt: null }, data: { readSyncedAt: at },
    });
  }

  async apply(item: ConnectChange) {
    const project = this.project;
    // A receipt for an unfamiliar version must not widen the cached consent. Refresh first.
    if (item.type === 'event.read' || (item.type === 'binding.scope_changed' && item.status === 'active')) {
      const existing = await this.db.neixConnectConsent.findFirst({ where: {
        project, subscriberRef: item.subscriberRef, bindingId: item.bindingId, generation: item.generation,
        revokedAt: null, scopeVersion: { lt: item.scopeVersion },
      } });
      if (existing) await this.refresh(existing);
    }
    return this.db.$transaction(async (tx) => {
      const once = await tx.neixConnectDelivery.createMany({
        data: [{ project, deliveryId: item.deliveryId }], skipDuplicates: true,
      });
      if (!once.count) return false;
      const where = { project, bindingId: item.bindingId, generation: item.generation,
        subscriberRef: item.subscriberRef, revokedAt: null };
      if (item.type === 'binding.revoked' || ('status' in item && item.status !== 'active')) {
        await tx.neixConnectConsent.updateMany({ where, data: { revokedAt: new Date(item.occurredAt) } });
        await tx.neixConnectSession.deleteMany({ where: { project, consent: {
          bindingId: item.bindingId, subscriberRef: item.subscriberRef, generation: item.generation,
        } } });
      } else if (item.type === 'event.read') {
        const consent = await tx.neixConnectConsent.findFirst({ where: {
          ...where, scopeVersion: item.scopeVersion, subscriptionRefs: { has: item.subscriptionRef }, grants: { has: 'inbox' },
        } });
        if (!consent) return false;
        const event = await tx.neixConnectEvent.findFirst({ where: {
          project, userId: consent.userId, eventId: item.eventId,
          subscriberRef: item.subscriberRef, subscriptionRef: item.subscriptionRef,
        } });
        if (event) await this.fromRemote(tx, event, new Date(item.occurredAt));
      }
      return true;
    });
  }

  async sync() {
    const project = this.project;
    let cursor = (await this.db.neixConnectCursor.findUnique({ where: { project } }))?.cursor;
    let processed = 0;
    for (let page = 0; page < 50; page++) {
      const res = await this.client.transport({ method: 'GET', cache: 'no-store', permission: 'changes:read',
        path: base + 'changes?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '') });
      if (cursor && res.status === 410) {
        await this.reconcile();
        await this.db.neixConnectCursor.deleteMany({ where: { project, cursor } });
        cursor = undefined;
        continue;
      }
      const batch = readResponse(res, (raw) => changes.safeParse(raw));
      for (const item of batch.items) if (await this.apply(item)) processed++;
      if (batch.hasMore && cursor === batch.nextCursor) throw new ConflictException();
      const saved = cursor
        ? await this.db.neixConnectCursor.updateMany({ where: { project, cursor }, data: { cursor: batch.nextCursor } })
        : await this.db.neixConnectCursor.createMany({ data: [{ project, cursor: batch.nextCursor }], skipDuplicates: true });
      if (!saved.count || !batch.hasMore) return { processed };
      cursor = batch.nextCursor;
    }
    return { processed, hasMore: true };
  }

  private async reconcile() {
    const project = this.project;
    for (const row of await this.db.neixConnectConsent.findMany({ where: { project, revokedAt: null, bindingId: { not: null } } })) {
      await this.refresh(row);
    }
    const rows = await this.db.neixConnectEvent.findMany({
      where: { project, publishedAt: { not: null }, readSyncedAt: null, notificationId: { not: null } },
    });
    for (const row of rows) {
      const res = await this.client.transport({ method: 'GET', cache: 'no-store', permission: 'receipts:read',
        path: base + 'events/' + row.eventId });
      if (res.status === 404) continue;
      const stored = readResponse(res, (raw) => status.safeParse(raw));
      if (stored.eventId !== row.eventId || stored.revision !== row.revision) throw new ConflictException();
      if (stored.readAt) await this.db.$transaction((tx) => this.fromRemote(tx, row, new Date(stored.readAt!)));
    }
  }
}

@Controller('neix-connect')
export class NeixWebhookController {
  constructor(private readonly events: NeixConnectEvents, @Optional() private readonly operator?: ConnectOperator) {}

  @Post('webhook')
  @Header('Cache-Control', 'no-store')
  @HttpCode(204)
  async receive(@Req() req: Request & { rawBody?: Buffer }) {
    const item = verifiedChange(req.rawBody, req.headers, this.events.settings);
    await this.operator?.requireEnabled();
    try { await this.events.apply(item); }
    catch { throw new ServiceUnavailableException(); }
  }
}

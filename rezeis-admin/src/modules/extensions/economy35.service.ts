import { createHash, randomBytes } from 'node:crypto';

import { ConflictException, Injectable } from '@nestjs/common';
import { PointsLedgerSource, Prisma } from '@prisma/client';
import { z } from 'zod';

import { MAX_DISCOUNT_PERCENT } from '../../common/utils/discount.util';
import { SubscriptionTermService } from '../add-on-entitlements/services/subscription-term.service';
import { grantTermLimitBonusInTransaction } from '../add-on-entitlements/services/term-limit-bonus.util';
import { PointsWalletService } from '../points/services/points-wallet.service';
import { patchSnapshotNumeric } from '../subscriptions/services/plan-inherited-limits.util';

type Tx = Prisma.TransactionClient;
const day = 86_400_000;
const maxInt = 2_147_483_647;
const maxima = {
  'points.credit': 1_000_000,
  'points.debit': 1_000_000,
  'subscription.extend': 365,
  'subscription.traffic.add': 10_000,
  'subscription.devices.add': 100,
  'discount.grant': MAX_DISCOUNT_PERCENT,
  'promocode.issue': 365,
  'notification.send.self': 1,
} as const;

export interface Economy35Input {
  readonly userId: string;
  readonly subscriptionId: string | null;
  readonly operation: string;
  readonly amount: number;
  readonly referenceKey: string;
  readonly allowedPlanIds?: readonly string[];
  readonly tournament?: { readonly place: number; readonly season: number };
  readonly message?: { readonly ru: string; readonly en: string };
}

export interface Economy35Result {
  readonly receipt: Prisma.InputJsonObject;
  readonly syncSubscriptionId: string | null;
  readonly promoCode?: string;
}

type Reversal = { manual: boolean; syncSubscriptionId: string | null };
const manual: Reversal = { manual: true, syncSubscriptionId: null };
const done: Reversal = { manual: false, syncSubscriptionId: null };

function deny(): never {
  throw new ConflictException('EXTENSION_CONFLICT');
}

function valid(operation: string, amount: number): boolean {
  return typeof operation === 'string' && Object.prototype.hasOwnProperty.call(maxima, operation) && Number.isSafeInteger(amount) &&
    amount >= 1 && amount <= maxima[operation as keyof typeof maxima];
}

// The journal retains a pseudonymous receipt. Only the server may supply it
// for compensation. Cross-account or cross-entry mistakes must fail closed.
function binding(userId: string, referenceKey: string, operation: string, amount: number): string {
  return createHash('sha256').update(JSON.stringify([userId, referenceKey, operation, amount])).digest('hex');
}

const receiptSchema = z.object({
  binding: z.hash('sha256'), operation: z.string(), amount: z.int().positive(),
  id: z.string().min(1).optional(), noticeId: z.string().min(1).optional(), previous: z.int().nonnegative().optional(),
  updated: z.int().nonnegative().optional(), debits: z.int().nonnegative().optional(),
  orders: z.int().nonnegative().optional(),
});

async function lockUser(tx: Tx, id: string) {
  await tx.$queryRaw(Prisma.sql`SELECT id FROM users WHERE id = ${id} FOR UPDATE`);
  return tx.user.findUnique({
    where: { id, anonymizedAt: null },
    select: { isBlocked: true, personalDiscount: true, points: true, language: true, updatedAt: true },
  });
}

async function lockSubscription(tx: Tx, userId: string, id: string) {
  await tx.$queryRaw(Prisma.sql`SELECT id FROM subscriptions WHERE id = ${id} AND user_id = ${userId} FOR UPDATE`);
  const sub = await tx.subscription.findFirst({
    where: { id, userId, status: 'ACTIVE' },
    select: { id: true, startedAt: true, expiresAt: true, trafficLimit: true, deviceLimit: true, planSnapshot: true },
  });
  const now = new Date();
  if (!sub || (sub.startedAt && sub.startedAt > now) || (sub.expiresAt && sub.expiresAt <= now)) return null;
  return sub;
}

function allowed(snapshot: Prisma.JsonValue, plans: readonly string[]): boolean {
  if (!plans.length) return true;
  return !!snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) &&
    typeof snapshot.id === 'string' && plans.includes(snapshot.id);
}

/**
 * Called only by the trusted game dispatcher after its claim, consent and
 * budget checks. No external IO. The caller commits the claim, economic
 * writes and sync-job intent together, then dispatches after commit.
 */
@Injectable()
export class Economy35Service {
  private readonly wallet = new PointsWalletService();
  private readonly terms = new SubscriptionTermService();

  public async apply(tx: Tx, input: Economy35Input): Promise<Economy35Result> {
    const { userId, referenceKey, operation, amount, subscriptionId, allowedPlanIds = [] } = input;
    if (!userId || !referenceKey || !valid(operation, amount)) deny();
    const user = await lockUser(tx, userId);
    if (!user || user.isBlocked) deny();
    const receipt = { operation, amount, binding: binding(userId, referenceKey, operation, amount) };
    const syncSubscriptionId = null;

    switch (operation) {
      case 'points.credit':
      case 'points.debit': {
        const credit = operation === 'points.credit';
        if (credit && user.points > maxInt - amount) deny();
        // Compare an immutable debit count at refund time. A later credit
        // must never mask that these points might have been spent.
        const debits = credit ? await tx.pointsLedgerEntry.count({ where: { userId, delta: { lt: 0 } } }) : 0;
        const movement = await this.wallet.apply(tx, {
          userId, referenceKey, source: PointsLedgerSource.PLUGIN,
          delta: credit ? amount : -amount, details: { operation },
        });
        if (!movement.applied) deny();
        return { receipt: { ...receipt, id: movement.entryId, debits }, syncSubscriptionId };
      }
      case 'discount.grant': {
        const previous = user.personalDiscount;
        if (previous < 0 || previous + amount > MAX_DISCOUNT_PERCENT) deny();
        const orders = await tx.transaction.count({ where: { userId } });
        const row = await tx.user.update({
          where: { id: userId }, data: { personalDiscount: previous + amount }, select: { updatedAt: true },
        });
        return { receipt: { ...receipt, previous, orders, updated: row.updatedAt.getTime() }, syncSubscriptionId };
      }
      case 'promocode.issue': {
        // The extra owner binding works for both web and Telegram accounts.
        // On older builds ALLOWED with no Telegram ids cannot be redeemed.
        const promo = await tx.promocode.create({
          data: {
            ownerUserId: userId, availability: 'ALLOWED', allowedTelegramIds: [], allowedPlanIds: [...allowedPlanIds],
            code: 'GAME-' + randomBytes(12).toString('hex').toUpperCase(),
            rewardType: 'DURATION', reward: amount, maxActivations: 1, lifetime: 30,
          },
          select: { id: true, code: true },
        });
        // The player can retrieve a personal code after a later game move.
        // This is an inbox row only. Never invoke a delivery channel.
        const notice = await tx.userNotificationEvent.create({
          data: { userId, type: 'PLUGIN_PROMOCODE', payload: user.language === 'RU' ? {
            title: input.tournament ? `Место №${input.tournament.place} · Сезон ${input.tournament.season}` : 'Промокод от расширения',
            text: `Ваш код ${promo.code} на продление подписки. Дней продления — ${amount}. Используйте код в течение 30 дней.`,
          } : {
            title: input.tournament ? `Place #${input.tournament.place} · Season ${input.tournament.season}` : 'Extension promo code',
            text: `Use code ${promo.code} to extend your subscription. Days added upon redemption — ${amount}. Redeem within 30 days.`,
          } },
          select: { id: true },
        });
        return { receipt: { ...receipt, id: promo.id, noticeId: notice.id }, promoCode: promo.code, syncSubscriptionId };
      }
      case 'notification.send.self': {
        const text = input.message?.[user.language === 'RU' ? 'ru' : 'en'];
        if (!text || text.length > 512 || !text.trim() || /[<>\p{Cc}]/u.test(text)) deny();
        const event = await tx.userNotificationEvent.create({
          data: { userId, type: 'PLUGIN_REWARD', payload: {
            title: user.language === 'RU' ? 'Сообщение расширения' : 'Extension message', text: text.trim(),
          } },
          select: { id: true },
        });
        return { receipt: { ...receipt, id: event.id }, syncSubscriptionId };
      }
    }

    if (!subscriptionId) deny();
    const sub = await lockSubscription(tx, userId, subscriptionId);
    if (!sub || !allowed(sub.planSnapshot, allowedPlanIds)) deny();
    if (operation === 'subscription.extend') {
      if (!sub.expiresAt) deny();
      const previous = sub.expiresAt.getTime();
      await this.moveExpiry(tx, sub.id, previous + amount * day, referenceKey);
      return { receipt: { ...receipt, id: sub.id, previous }, syncSubscriptionId: sub.id };
    }

    const traffic = operation === 'subscription.traffic.add';
    const column = traffic ? 'trafficLimit' : 'deviceLimit';
    const current = sub[column];
    if (current === null || current <= 0 || current > maxInt - amount) deny();
    const added = await grantTermLimitBonusInTransaction(tx, {
      subscriptionId, resource: traffic ? 'TRAFFIC' : 'DEVICES', value: amount,
      source: 'REWARD', sourceRef: 'PLUGIN:' + referenceKey,
    });
    if (added.outcome === 'NOT_IN_MODEL') {
      const next = current + amount;
      await tx.subscription.update({
        where: { id: sub.id },
        data: { [column]: next, planSnapshot: patchSnapshotNumeric(sub.planSnapshot, column, next) as Prisma.InputJsonValue },
      });
    }
    return {
      receipt: { ...receipt, id: sub.id, previous: current, ...(added.outcome === 'GRANTED' && { bonusId: added.bonusId }) },
      syncSubscriptionId: sub.id,
    };
  }

  private async moveExpiry(tx: Tx, subscriptionId: string, expiry: number, referenceKey: string) {
    await tx.subscription.update({ where: { id: subscriptionId }, data: { expiresAt: new Date(expiry) } });
    const align = await this.terms.alignTailToExpiryInTransaction(tx, subscriptionId, {
      correlationId: 'plugin:' + referenceKey, actorType: 'SYSTEM',
    });
    if (align.outcome === 'SCHEDULED_SUCCESSOR_BLOCKS' || align.outcome === 'SUBSCRIPTION_DELETED') deny();
  }

  public async reverse(tx: Tx, input: { userId: string; referenceKey: string; receipt: unknown }): Promise<Reversal> {
    const { userId, referenceKey } = input;
    const parsed = receiptSchema.safeParse(input.receipt);
    if (!userId || !referenceKey || !parsed.success) return manual;
    const { operation, amount, id, previous, updated, debits, orders } = parsed.data;
    if (!valid(operation, amount) || parsed.data.binding !== binding(userId, referenceKey, operation, amount)) return manual;
    const user = await lockUser(tx, userId);
    if (!user) return manual;

    switch (operation) {
      case 'points.credit':
      case 'points.debit': {
        const original = await tx.pointsLedgerEntry.findUnique({
          where: { source_referenceKey: { source: 'PLUGIN', referenceKey } },
          select: { id: true, userId: true, delta: true },
        });
        const credit = operation === 'points.credit';
        if (!original || original.id !== id || original.userId !== userId ||
            original.delta !== (credit ? amount : -amount)) return manual;
        if (credit && await tx.pointsLedgerEntry.count({ where: { userId, delta: { lt: 0 } } }) !== debits) return manual;
        if (!credit && user.points > maxInt - amount) return manual;
        const movement = await this.wallet.apply(tx, {
          userId, referenceKey: 'reverse:' + referenceKey, source: PointsLedgerSource.PLUGIN,
          delta: -original.delta, details: { operation, reversed: true },
        });
        return movement.applied ? done : manual;
      }
      case 'discount.grant': {
        if (previous === undefined || user.personalDiscount !== previous + amount || updated !== user.updatedAt.getTime() ||
            orders !== await tx.transaction.count({ where: { userId } })) return manual;
        await tx.user.update({ where: { id: userId }, data: { personalDiscount: previous } });
        return done;
      }
      case 'subscription.extend': {
        if (!id || !previous || previous <= Date.now()) return manual;
        const sub = await lockSubscription(tx, userId, id);
        if (!sub || sub.expiresAt?.getTime() !== previous + amount * day || previous <= Date.now()) return manual;
        const queued = await tx.subscriptionTerm.findFirst({
          where: { subscriptionId: id, status: 'SCHEDULED', startsAt: { gte: new Date(previous) } }, select: { id: true },
        });
        if (queued) return manual;
        await this.moveExpiry(tx, sub.id, previous, 'reverse:' + referenceKey);
        return { manual: false, syncSubscriptionId: sub.id };
      }
      case 'promocode.issue': {
        if (!id) return manual;
        await tx.$queryRaw(Prisma.sql`SELECT id FROM promocodes WHERE id = ${id} FOR UPDATE`);
        const code = await tx.promocode.findFirst({
          where: { id, ownerUserId: userId, rewardType: 'DURATION', reward: amount, maxActivations: 1 },
          select: { id: true, _count: { select: { activations: true } } },
        });
        if (!code || code._count.activations) return manual;
        await tx.promocode.update({ where: { id }, data: { isActive: false, archivedAt: new Date() } });
        if (parsed.data.noticeId) {
          await tx.userNotificationEvent.deleteMany({ where: { id: parsed.data.noticeId, userId, type: 'PLUGIN_PROMOCODE' } });
        }
        return done;
      }
      case 'notification.send.self': {
        if (!id) return manual;
        await tx.userNotificationEvent.deleteMany({ where: { id, userId, type: 'PLUGIN_REWARD', readAt: null } });
        return done;
      }
      // Consumption of device slots and traffic happens outside Rezeis.
      // Never claw back a paid limit based on an unverified usage snapshot.
      default: return manual;
    }
  }
}

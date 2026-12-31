import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import { Prisma, type ExtensionPlayer } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { shouldRunSchedules } from '../../common/runtime/process-role.util';
import { recovery } from './extension-operations';
import { active35, intDay, paused35, principal35, type Active35 } from './game35-shared';
import { perform35, schedule35, type Trigger35 } from './game35-ledger';
import { activeRound37 } from './studio-round37';
import { reverse35 } from './refunds35';
import type { Event35 } from './business35';
import { checkout50 } from './platform-checkout50';
import { schemaId35 } from './runtime40';

type Candidate = { event: Event35; ref: string; related?: string };
type Member = ExtensionPlayer & { user: { createdAt: Date } };

// Never accept an event or its timestamp from the web client. Each fact is
// claimed by a stable business ID across retries, versions and re-enrolment.
export async function due35(db: PrismaService, game: Active35, player: Member, now: Date): Promise<Trigger35[]> {
  // A tick can take its lease just before a start. Defer events without
  // consuming their keys. The ledger also checks again under the write lock.
  if (game.spec.studio && await activeRound37(db, game, player, now)) return [];
  const events = game.spec.events;
  const { installationId, userId, subscriptionId, lastVisit, joinedAt } = player;
  const principal = principal35(installationId, userId);
  const items: Trigger35[] = [];
  function add(event: Event35, ref: string | number, payment = false, relatedId?: string) {
    if (events.includes(event)) items.push({
      event, token: event + ':' + ref, move: 0, ...(payment && { sourceId: String(ref), relatedId }),
    });
  }
  if (player.user.createdAt >= game.since) add('registration', 'once');
  if (lastVisit >= joinedAt) add('login', intDay(lastVisit));
  if (player.birthday === (now.getUTCMonth() + 1) * 100 + now.getUTCDate()) add('birthday', now.getUTCFullYear());
  if (events.includes('schedule')) {
    const token = await schedule35(db, player, game.policy.scheduleHours, now);
    if (token) items.push({ event: 'schedule', token, move: 0 });
  }
  if (events.includes('expiry') && subscriptionId) {
    const sub = await db.subscription.findFirst({ where: { id: subscriptionId, userId,
      expiresAt: { gte: joinedAt, lte: now }, status: { in: ['ACTIVE', 'EXPIRED'] } }, select: { expiresAt: true } });
    if (sub?.expiresAt) add('expiry', subscriptionId + ':' + sub.expiresAt.getTime());
  }
  if (events.some(e => ['firstPurchase', 'renewal', 'addon', 'refund', 'chargeback', 'referral'].includes(e))) {
    // Limit only AFTER eliminating previously issued events. A long-lived
    // account must never get stuck re-reading its first page of purchases.
    const candidates = await db.$queryRaw<Candidate[]>(Prisma.sql`
      WITH payments AS (
        SELECT t.id, t.user_id, t.purchase_type, t.subscription_id, t.fulfilled_at, t.updated_at,
          upper(t.gateway_data->>'providerStatus') AS provider,
          CASE
            WHEN t.gateway_data->>'refundedAmountTotal' IS NOT NULL AND
              CASE WHEN (t.gateway_data->>'refundedAmountTotal') ~ '^[0-9]{1,20}([.][0-9]{1,8})?$'
              THEN (t.gateway_data->>'refundedAmountTotal')::numeric NOT IN (0,t.amount) ELSE TRUE END THEN NULL
            WHEN t.gateway_data->>'partialRefundAt' IS NOT NULL AND
              COALESCE(t.gateway_data->>'refundedAmountTotal','0') ~ '^0+([.]0+)?$' THEN NULL
            WHEN t.status IN ('CANCELED','REFUNDED') OR t.gateway_data->>'refundReversedAt' IS NOT NULL
              OR upper(t.gateway_data->>'providerStatus') IN ('CHARGEBACK','CHARGEBACKED','REVERSED','REFUNDED','REFUNDED_PAYMENT','REFUND_PAID') THEN 'refund'
            WHEN t.status = 'COMPLETED' AND COALESCE(t.gateway_data->>'refundedAmountTotal','0') ~ '^0+([.]0+)?$'
              AND NOT COALESCE(t.gateway_data ?| ARRAY['manualRefundRecordedAt','refundPurchaseCanceledAt','refundReversalClaimedAt'],false)
              AND upper(COALESCE(t.gateway_data->>'providerStatus','')) NOT IN ('DISPUTED','PARTIAL_REFUND','PARTIALLY_REFUNDED','REFUND_PROCESS') THEN 'paid'
          END AS result
        FROM transactions t WHERE t.amount > 0 AND t.fulfilled_at IS NOT NULL AND
          (t.user_id = ${userId} OR t.id IN (SELECT qualified_transaction_id FROM referrals WHERE referrer_id = ${userId} AND qualified_at >= ${joinedAt}))
      ), facts AS (
        SELECT t.id AS ref, NULL::text AS related,
          CASE
            WHEN t.result = 'refund'
              THEN CASE WHEN t.provider LIKE '%CHARGEBACK%' THEN 'chargeback' ELSE 'refund' END
            WHEN t.result = 'paid' AND t.fulfilled_at >= ${joinedAt} THEN CASE
              WHEN t.purchase_type = 'RENEW' THEN 'renewal'
              WHEN t.purchase_type = 'ADDITIONAL' THEN 'addon'
              WHEN t.purchase_type = 'NEW' AND NOT EXISTS (
                SELECT 1 FROM transactions older WHERE older.user_id = t.user_id AND older.amount > 0
                AND (older.fulfilled_at, older.id) < (t.fulfilled_at, t.id)
              ) THEN 'firstPurchase' END
          END AS event, t.updated_at AS at
        FROM payments t WHERE t.user_id = ${userId} AND t.updated_at >= ${joinedAt}
          ${subscriptionId ? Prisma.sql`AND (
            (t.subscription_id = ${subscriptionId} AND NOT EXISTS (SELECT 1 FROM transaction_items li WHERE li.transaction_id=t.id))
            OR EXISTS (SELECT 1 FROM transaction_items li WHERE li.transaction_id=t.id
              AND li.subscription_id=${subscriptionId} AND li.amount > 0 AND li.applied_at IS NOT NULL)
          )` : Prisma.empty}
        UNION ALL SELECT r.qualified_transaction_id, r.id, 'referral', r.qualified_at
          FROM referrals r JOIN payments p ON p.id=r.qualified_transaction_id AND p.result='paid' AND p.user_id=r.referred_id WHERE r.referrer_id = ${userId} AND r.level = 1
            AND r.qualified_at >= ${joinedAt} AND r.qualified_transaction_id IS NOT NULL
      )
      SELECT ref, event, related FROM facts f WHERE event IN (${Prisma.join([...events])})
        AND NOT EXISTS (SELECT 1 FROM extension_game_entries e
          WHERE e.installation_id = ${installationId} AND e.principal = ${principal}
            AND e.token = f.event || ':' || f.ref)
        ORDER BY at, ref LIMIT 8`);
    for (const item of candidates) add(item.event, item.ref, true, item.related ?? undefined);
  }
  if (!items.length) return [];
  const seen = await db.extensionGameEntry.findMany({ where: { installationId, principal, token: { in: items.map(x => x.token) } },
    select: { token: true } });
  return items.filter(item => !seen.some(s => s.token === item.token));
}

@Injectable()
export class Events35Service {
  private busy = false;
  private nextGame = 0;
  private readonly log = new Logger(Events35Service.name);

  constructor(private readonly db: PrismaService, private readonly config: ConfigService) {}

  @Cron('*/1 * * * *', { name: 'extension-business-sweep' })
  async tick() {
    if (!shouldRunSchedules() || this.busy) return;
    this.busy = true;
    try {
      // Reconcile already granted effects even after the guest is disabled.
      await reverse35(this.db);
      if (this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true || recovery()) return;
      const games = await this.db.extensionInstallation.findMany({
        where: { removed: false, enabled: true, grants: { hasSome: ['scheduler.run', 'events.subscribe', 'platform.checkout'] } },
        orderBy: { id: 'asc' }, select: { id: true },
      });
      // Rotate the starting point so a slow installation cannot starve the
      // rest of the catalog. The per-member lease also covers multiple workers.
      const until = Date.now() + 45_000;
      for (let i = 0; i < games.length && Date.now() < until; i++) {
        const { id } = games[this.nextGame % games.length];
        this.nextGame = (this.nextGame + 1) % games.length;
        try { await this.process(id, until); }
        catch { this.log.warn('Game reconciliation deferred'); }
      }
    } catch { this.log.warn('Extension sweep deferred'); }
    finally { this.busy = false; }
  }

  async process(id: string, until = Infinity) {
    if (recovery() || this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true || await paused35(this.db, id)) return;
    const game = await active35(this.db, id, this.config.getOrThrow<string>('REZEIS_CRYPT_KEY'));
    if (!game.spec.events.length && !game.row.grants.includes('platform.checkout')) return;
    const now = new Date();
    const members = await this.db.extensionPlayer.findMany({
      where: { installationId: id, generation: game.row.generation, schemaId: schemaId35(game.spec), nextCheck: { lte: now },
        user: { isBlocked: false, anonymizedAt: null } },
      include: { user: { select: { createdAt: true } } }, take: 50, orderBy: [{ nextCheck: 'asc' }, { id: 'asc' }],
    });
    for (const player of members) {
      if (recovery() || Date.now() >= until || Date.now() - now.getTime() > 25_000) break;
      // Claim a short lease. Unique event keys and the revision-checked
      // transaction remain the final fence across multiple worker processes.
      const lease = await this.db.extensionPlayer.updateMany({ where: {
        id: player.id, generation: game.row.generation, nextCheck: { lte: now },
      }, data: { nextCheck: new Date(now.getTime() + 45_000) } });
      if (!lease.count) continue;
      try {
        if (game.row.grants.includes('platform.checkout')) {
          try { await checkout50(this.db, game, player, now); }
          catch { this.log.warn('Deferred extension checkout event'); }
          if (!game.spec.events.length) continue;
        }
        const pending = await due35(this.db, game, player, now);
        for (const trigger of pending) {
          const fresh = await this.db.extensionPlayer.findUnique({ where: { id: player.id } });
          if (!fresh || fresh.generation !== player.generation || fresh.joinedAt.getTime() !== player.joinedAt.getTime()) break;
          const reason = await perform35(this.db, game, fresh, trigger);
          if (!reason || reason === 'budget' || reason === 'paused') break;
        }
      } catch { this.log.warn('Game event deferred'); }
    }
  }
}

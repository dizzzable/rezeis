import { ConflictException } from '@nestjs/common';
import { Prisma, type ExtensionGameEntry, type ExtensionPlayer } from '@prisma/client';
import { z } from 'zod';

import type { PrismaService } from '../../common/prisma/prisma.service';
import { Economy35Service } from './economy35.service';
import { object35, principal35, sync35, type Tx35 } from './game35-shared';

type Payment = { status: string; fulfilledAt: Date | null; gatewayData: unknown; amount: Prisma.Decimal };
type Candidate = { installationId: string; id: string };
const number = z.int().min(0).max(1_000_000);
const state = z.array(z.int32()).refine(values =>
  (values.length === 3 || values.length === 67) && values.slice(0, 3).every(n => number.safeParse(n).success));
const receipt = z.object({ operation: z.string(), amount: z.int().positive() }).passthrough();
const snapshot = z.object({
  before: state, after: state, rewardReceipt: receipt.optional(), debitReceipt: receipt.optional(),
  room: z.strictObject({
    id: z.int().min(1).max(64), version: z.int32().positive(),
    before: z.array(z.int32()).length(8), after: z.array(z.int32()).length(8),
  }).optional(),
});
const economy = new Economy35Service();
const fullProvider = ['CHARGEBACK', 'CHARGEBACKED', 'REVERSED', 'REFUNDED', 'REFUNDED_PAYMENT', 'REFUND_PAID'];
const uncertainProvider = ['DISPUTED', 'PARTIAL_REFUND', 'PARTIALLY_REFUNDED', 'REFUND_PROCESS'];

// Partial totals take precedence over a provider's umbrella "refunded" label.
// An in-progress request alone is never permission to claw anything back.
export function refundStatus35(payment: Payment): 'full' | 'manual' | null {
  const data = object35(payment.gatewayData);
  const provider = String(data.providerStatus ?? '').toUpperCase();
  const total = data.refundedAmountTotal;
  let amountKnown = false;
  if (total != null) {
    if ((typeof total !== 'number' && typeof total !== 'string') || !/^\d{1,20}(?:\.\d{1,8})?$/.test(String(total))) {
      return 'manual';
    }
    const value = new Prisma.Decimal(total);
    if (value.gt(0)) {
      if (!value.eq(payment.amount)) return 'manual';
      amountKnown = true;
    }
  }
  if (data.partialRefundAt && !amountKnown) return 'manual';
  const stamped = typeof data.refundReversedAt === 'string' && data.refundReversedAt.length > 0;
  if (payment.status === 'REFUNDED' || stamped || fullProvider.includes(provider) ||
      (payment.status === 'CANCELED' && !!payment.fulfilledAt)) return 'full';
  if (amountKnown || data.manualRefundRecordedAt || data.refundPurchaseCanceledAt ||
      uncertainProvider.includes(provider) || payment.status === 'FAILED') return 'manual';
  return null;
}

// Bind the operator decision to refund facts only. A receipt update, a
// provider poll or a different decimal spelling must not pause the game.
// No raw provider data or private review fields are exposed to the UI.
const fingerprint = Prisma.sql`encode(sha256(convert_to(jsonb_build_array(
  t.id, t.status::text, t.amount, t.fulfilled_at IS NOT NULL,
  CASE WHEN t.gateway_data->>'refundedAmountTotal' ~ '^[0-9]{1,20}([.][0-9]{1,8})?$'
       THEN trim_scale((t.gateway_data->>'refundedAmountTotal')::numeric)::text
       ELSE t.gateway_data->>'refundedAmountTotal' END,
  upper(t.gateway_data->>'providerStatus'),
  COALESCE(t.gateway_data->>'refundReversedAt', '') <> '',
  COALESCE(t.gateway_data->>'partialRefundAt', '') <> '',
  COALESCE(t.gateway_data->>'manualRefundRecordedAt', '') <> '',
  COALESCE(t.gateway_data->>'refundPurchaseCanceledAt', '') <> ''
)::text, 'UTF8')), 'hex')`;

async function paymentFingerprint(tx: Tx35, sourceId: string): Promise<string> {
  const [row] = await tx.$queryRaw<{ hash: string }[]>(Prisma.sql`
    SELECT ${fingerprint} AS hash FROM (VALUES (1)) v(n)
    LEFT JOIN transactions t ON t.id = ${sourceId}`);
  return row.hash;
}

async function stamp(tx: Tx35, entry: ExtensionGameEntry, hash: string, status: 'manual' | 'resolved') {
  await tx.extensionGameEntry.update({
    where: { id: entry.id },
    data: { status, snapshot: { ...object35(entry.snapshot), refundReview: hash } as Prisma.InputJsonObject },
  });
}

// The controller holds the registry lock and has checked actor, revision and
// disabled state. Serialize with the refund sweep in the same lock order.
// A changed payment while the operator was reviewing requires a fresh decision.
export async function resolveRefund35(tx: Tx35, installationId: string, id: string): Promise<boolean> {
  await tx.$queryRaw`SELECT id FROM extension_installations WHERE id = ${installationId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM extension_game_entries WHERE id = ${id} AND installation_id = ${installationId} FOR UPDATE`;
  const entry = await tx.extensionGameEntry.findFirst({ where: { installationId, id, status: 'manual' } });
  if (!entry?.sourceId) throw new ConflictException('EXTENSION_CONFLICT');
  await tx.$queryRaw`SELECT id FROM transactions WHERE id = ${entry.sourceId} FOR SHARE`;
  const hash = await paymentFingerprint(tx, entry.sourceId);
  const prior = object35(entry.snapshot).refundReview;
  const accepted = prior === undefined || prior === hash;
  await stamp(tx, entry, hash, accepted ? 'resolved' : 'manual');
  return accepted;
}

async function compensate(
  tx: Tx35, entry: ExtensionGameEntry, player: ExtensionPlayer, payer: string,
): Promise<boolean> {
  const { installationId, principal, event, sourceId, id, sequence, amount, cost, kind } = entry;
  const { userId } = player;
  if (player.installationId !== installationId || principal !== principal35(installationId, userId)) return false;
  if (event === 'referral') {
    // Fulfilment can clear the qualification during reversal. Never follow
    // a replaced/deleted edge or a new qualification for another payment.
    const relation = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM referrals
      WHERE referrer_id = ${userId} AND referred_id = ${payer} AND level = 1
        AND created_at <= ${entry.createdAt}
        AND (qualified_transaction_id IS NULL OR qualified_transaction_id = ${sourceId}) FOR SHARE`;
    if (payer === userId || !relation.length) return false;
  } else if (payer !== userId) return false;

  const parsed = snapshot.safeParse(entry.snapshot);
  if (!parsed.success) return false;
  const { before, after, rewardReceipt, debitReceipt, room } = parsed.data;
  if ((rewardReceipt?.operation ?? null) !== kind || (rewardReceipt?.amount ?? 0) !== amount ||
      (debitReceipt?.amount ?? 0) !== cost || (debitReceipt && debitReceipt.operation !== 'points.debit')) return false;
  const changed = before.length !== after.length || before.some((v, i) => after[i] !== v);
  // A later game move can have consumed the state or the purchased turn.
  // A pure ledger credit with unchanged state can be checked independently.
  if ((changed || cost > 0) && (player.sequence !== sequence || player.generation !== entry.generation ||
      player.score !== after[0] || player.values.length !== after.length ||
      player.values.some((v, i) => after[i] !== v))) return false;
  // A later participant may already have consumed the shared state. Never
  // rewind somebody else's move or revive a previously accepted command.
  if (room && room.before.some((v, i) => room.after[i] !== v)) {
    if (room.version === 2_147_483_647) return false;
    const restored = await tx.extensionGameRoom.updateMany({
      where: { installationId, room: room.id, generation: entry.generation, version: room.version,
        values: { equals: room.after } },
      data: { values: room.before, version: { increment: 1 } },
    });
    if (!restored.count) return false;
  }

  let sync: string | null = null;
  if (rewardReceipt) {
    const result = await economy.reverse(tx, { userId, referenceKey: id + ':reward', receipt: rewardReceipt });
    if (result.manual) return false;
    sync = result.syncSubscriptionId;
  }
  if (debitReceipt) {
    const result = await economy.reverse(tx, { userId, referenceKey: id + ':debit', receipt: debitReceipt });
    if (result.manual) return false;
  }
  if (changed) {
    const restored = await tx.extensionPlayer.updateMany({
      where: { id: player.id, installationId, userId, sequence, generation: entry.generation },
      data: { values: before, score: before[0], sequence: { increment: 1 } },
    });
    if (!restored.count) return false;
  }
  await sync35(tx, sync);
  return true;
}

async function processOne(tx: Tx35, candidate: Candidate) {
  // Same serialization point as play, but a disabled or upgraded plugin
  // cannot prevent reversal of a reward its earlier revision awarded.
  const locked = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM extension_installations
    WHERE id = ${candidate.installationId} FOR UPDATE`;
  if (!locked.length) return;
  await tx.$queryRaw`SELECT id FROM extension_game_entries WHERE id = ${candidate.id} FOR UPDATE`;
  const entry = await tx.extensionGameEntry.findFirst({ where: { ...candidate, status: { in: ['applied', 'resolved'] } } });
  if (!entry?.sourceId) return;
  await tx.$queryRaw`SELECT id FROM extension_players WHERE id = ${entry.playerId} FOR UPDATE`;
  const player = await tx.extensionPlayer.findUnique({ where: { id: entry.playerId } });
  if (player) await tx.$queryRaw`SELECT id FROM users WHERE id = ${player.userId} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM transactions WHERE id = ${entry.sourceId} FOR SHARE`;
  if (entry.status === 'resolved') {
    // The operator may already have compensated the original movement.
    // Reopen for review only. Never run the automatic reversal a second time.
    const hash = await paymentFingerprint(tx, entry.sourceId);
    if (hash !== object35(entry.snapshot).refundReview) await stamp(tx, entry, hash, 'manual');
    return;
  }
  const payment = await tx.transaction.findUnique({
    where: { id: entry.sourceId },
    select: { amount: true, gatewayData: true, status: true, userId: true, fulfilledAt: true },
  });
  const result = payment ? refundStatus35(payment) : 'manual';
  if (!result) return;

  // A later renewal can be the current payment at claim time. A refund of
  // an earlier contributing payment must also reach the award, even after
  // disable or upgrade. Follow at most one authenticated result-to-prize
  // link, under the same installation lock. Never re-run a manual decision.
  const prizeId = object35(entry.snapshot).studioPrizeId;
  if (typeof prizeId === 'string' && (entry.token.startsWith('studio:result:') ||
      (entry.token.startsWith('move:') && object35(object35(entry.snapshot).studio).sceneId === 'runtime'))) {
    const prize = await tx.extensionGameEntry.findFirst({
      where: { id: prizeId, installationId: entry.installationId, generation: entry.generation,
        playerId: entry.playerId, principal: entry.principal, status: 'applied', token: { startsWith: 'studio:prize:' },
        snapshot: { path: ['studioSources'], array_contains: [entry.sourceId] } },
    });
    if (prize) {
      // The manual review and fingerprint must refer to the actual refund.
      const linked = await tx.extensionGameEntry.update({ where: { id: prize.id }, data: { sourceId: entry.sourceId } });
      await reverseEntry(tx, linked, player, entry.sourceId, result === 'full' ? payment?.userId : undefined);
    }
  }
  await reverseEntry(tx, entry, player, entry.sourceId, result === 'full' ? payment?.userId : undefined);
}

async function reverseEntry(tx: Tx35, entry: ExtensionGameEntry, player: ExtensionPlayer | null,
  sourceId: string, payer: string | undefined) {
  let reversed = false;
  if (payer && player) {
    // A move may combine a paid turn, a reward, and state. A refusal of
    // any leg must leave all three untouched, while persisting the pause.
    await tx.$executeRaw`SAVEPOINT plugin_refund`;
    try {
      reversed = await compensate(tx, entry, player, payer);
    } catch (error) {
      if (!(error instanceof ConflictException)) throw error;
    }
    if (!reversed) await tx.$executeRaw`ROLLBACK TO SAVEPOINT plugin_refund`;
    await tx.$executeRaw`RELEASE SAVEPOINT plugin_refund`;
  }
  if (reversed) await tx.extensionGameEntry.update({ where: { id: entry.id }, data: { status: 'reversed' } });
  else await stamp(tx, entry, await paymentFingerprint(tx, sourceId), 'manual');
}

// Keep the scan bounded even for long-lived installations. Do not copy
// gateway payloads, user identifiers or receipt contents into application logs.
export async function reverse35(db: PrismaService, installationId?: string): Promise<void> {
  const candidates = await db.$queryRaw<Candidate[]>(Prisma.sql`
    SELECT e.id, e.installation_id AS "installationId" FROM extension_game_entries e
    LEFT JOIN transactions t ON t.id = e.source_id
    WHERE e.status IN ('applied', 'resolved') AND e.source_id IS NOT NULL
      ${installationId ? Prisma.sql`AND e.installation_id = ${installationId}` : Prisma.empty}
      AND ((e.status = 'resolved' AND e.snapshot->>'refundReview' IS DISTINCT FROM ${fingerprint})
        OR (e.status = 'applied' AND (t.id IS NULL OR t.status IN ('REFUNDED', 'FAILED')
        OR (t.status = 'CANCELED' AND t.fulfilled_at IS NOT NULL)
        OR COALESCE(t.gateway_data->>'refundedAmountTotal','0') !~ '^0+(\\.0+)?$'
        OR COALESCE(t.gateway_data->>'refundReversedAt','') <> ''
        OR COALESCE(t.gateway_data->>'partialRefundAt','') <> ''
        OR COALESCE(t.gateway_data->>'refundPurchaseCanceledAt','') <> ''
        OR COALESCE(t.gateway_data->>'manualRefundRecordedAt','') <> ''
        OR UPPER(t.gateway_data->>'providerStatus') IN (${Prisma.join([...fullProvider, ...uncertainProvider])}))))
    ORDER BY e.created_at ASC, e.id ASC LIMIT 50`);
  for (const candidate of candidates) {
    await db.$transaction(tx => processOne(tx, candidate));
  }
}

import type { ExtensionPlayer } from '@prisma/client';
import type { PrismaService } from '../../common/prisma/prisma.service';
import { recovery } from './extension-operations';
import { facts35 } from './game35-ledger';
import { day, locked35, paused35, principal35, type Active35 } from './game35-shared';
import { eligible35, needsSub35 } from './policy35';
import { hooks50 } from './platform-data50';

// Observe pending checkout drafts. No guest runs in the critical payment
// path and no hook can alter a quote, grant a benefit or assert settlement.
export async function checkout50(db: PrismaService, game: Active35, player: ExtensionPlayer, now: Date) {
  const { installationId, generation, userId, subscriptionId } = player;
  const principal = principal35(installationId, userId);
  const from = new Date(Math.max(+player.joinedAt, +now - day));
  const types = game.spec.platform?.routes.map(r => r.trigger) ?? [];
  const purchase = types.includes('beforePurchase');
  const renewal = types.includes('beforeRenewal');
  if ((!purchase && !renewal) || recovery()) return;
  const drafts = await db.$queryRaw<{ id: string }[]>`
    SELECT t.id FROM transactions t
    WHERE t.user_id = ${userId} AND t.status = 'PENDING' AND t.amount > 0 AND t.fulfilled_at IS NULL
      AND t.created_at >= ${from} AND t.created_at <= ${now}
      AND ((${purchase} AND t.purchase_type = 'NEW' AND ${!subscriptionId})
        OR (${renewal} AND t.purchase_type = 'RENEW' AND ( ${!subscriptionId} OR (t.subscription_id = ${subscriptionId}
          AND NOT EXISTS (SELECT 1 FROM transaction_items li WHERE li.transaction_id = t.id))
          OR EXISTS (SELECT 1 FROM transaction_items li WHERE li.transaction_id = t.id AND li.subscription_id = ${subscriptionId}))))
      AND NOT EXISTS (SELECT 1 FROM extension_calls c WHERE c.installation_id = ${installationId}
        AND c.generation = ${generation} AND c.principal = ${principal} AND c.token = 'checkout:' || t.id)
    ORDER BY t.created_at, t.id LIMIT 4`;
  for (const { id } of drafts) {
    await db.$transaction(async tx => {
      await locked35(tx, game);
      const access = await tx.settings.findUnique({ where: { id: 1 }, select: { accessMode: true } });
      if (access?.accessMode === 'RESTRICTED' || access?.accessMode === 'PURCHASE_BLOCKED' || recovery() ||
          await paused35(tx, installationId)) return;
      const member = await tx.extensionPlayer.findFirst({ where: {
        id: player.id, installationId, generation, userId, subscriptionId, joinedAt: player.joinedAt,
      } });
      if (!member) return;
      const pending = await tx.$queryRaw<{ kind: string }[]>`
        SELECT t.purchase_type::text AS kind FROM transactions t WHERE t.id = ${id} AND t.user_id = ${userId}
          AND t.status = 'PENDING' AND t.amount > 0 AND t.fulfilled_at IS NULL AND t.created_at >= ${from}
          AND ((${purchase} AND t.purchase_type = 'NEW' AND ${!subscriptionId})
            OR (${renewal} AND t.purchase_type = 'RENEW' AND (${!subscriptionId} OR (t.subscription_id = ${subscriptionId}
              AND NOT EXISTS (SELECT 1 FROM transaction_items li WHERE li.transaction_id = t.id))
              OR EXISTS (SELECT 1 FROM transaction_items li WHERE li.transaction_id = t.id
                AND li.subscription_id = ${subscriptionId})))) FOR SHARE OF t`;
      if (!pending.length) return;
      const event = pending[0].kind === 'NEW' ? 'beforePurchase' : 'beforeRenewal';
      const f = await facts35(tx, game, userId, subscriptionId, now);
      if (!f || eligible35(game.spec, game.policy, f, 0) || (needsSub35(game.spec, game.policy) && !f.active)) return;
      const token = 'checkout:' + id;
      const claimed = await tx.extensionCall.createMany({ skipDuplicates: true, data: [{
        installationId, generation, principal, token, route: event, duration: 0, createdAt: now,
      }] });
      if (claimed.count) await hooks50(tx, { game, player: member, f, now, score: member.values[0],
        sequence: member.sequence, move: 0 }, event, token, []);
    });
  }
}

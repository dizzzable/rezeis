import { ConflictException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import type { SubscriptionQuotePriceInterface } from '../subscriptions/interfaces/subscription-quote.interface';
import { recovery } from './extension-operations';
import { active35, paused35, type Active35, type Tx35 } from './game35-shared';
import { facts35 } from './game35-ledger';
import { eligible35, needsSub35 } from './policy35';
import { readApproval60 } from './fullstack60';
import { schemaId35 } from './runtime40';
import { selectCheckout60 } from './platform-spec50';

// Internal evidence never crosses JSON, even on a public quote. A browser
// cannot supply an offer, a participant or an installation revision.
type Grant = { generation: number; installationId: string; userId: string; playerId: string; joinedAt: Date; hook: string; subscriptionId: string | null; game: Active35 };
const witnesses = new WeakMap<object, Grant>();
export function carryOffer60<T extends object>(from: object, to: T) {
  const grant = witnesses.get(from);
  if (grant) witnesses.set(to, grant);
  return to;
}
export function hasOffer60(item: object) { return witnesses.has(item); }

export async function assertOffers60(tx: Tx35, userId: string, items: readonly object[]) {
  const proofs = items.map(item => witnesses.get(item)).filter((v): v is Grant => !!v);
  if (!proofs.length) return;
  const fail = (): never => { throw new ConflictException('EXTENSION_OFFER_CHANGED'); };
  // Match the ledger lock order. Take all installation locks before the
  // account, including when a combined renewal uses more than one offer.
  const ids = [...new Set(proofs.map(g => g.installationId))].sort();
  for (const id of ids) {
    await tx.$queryRaw`SELECT id FROM extension_installations WHERE id = ${id} FOR SHARE`;
  }
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
  for (const sub of [...new Set(proofs.map(g => g.subscriptionId))].sort()) {
    if (sub) await tx.$queryRaw`SELECT id FROM subscriptions WHERE id = ${sub} AND user_id = ${userId} FOR SHARE`;
  }
  const access = await tx.settings.findUnique({ where: { id: 1 }, select: { accessMode: true } });
  if (recovery() || access?.accessMode === 'RESTRICTED' || access?.accessMode === 'PURCHASE_BLOCKED') fail();
  for (const { installationId, generation, playerId, joinedAt, hook, subscriptionId, game, userId: owner } of proofs) {
    if (userId !== owner) fail();
    const matches = await tx.$queryRaw<{ id: string }[]>`
      SELECT i.id FROM extension_installations i
      JOIN extension_players p ON p.installation_id = i.id AND p.generation = i.generation
      JOIN extension_platforms s ON s.installation_id = i.id AND s.generation = i.generation
      WHERE i.id = ${installationId} AND p.id = ${playerId} AND p.user_id = ${userId}
        AND p.joined_at = ${joinedAt} AND p.subscription_id IS NOT DISTINCT FROM ${subscriptionId}::text
        AND i.generation = ${generation} AND i.enabled AND NOT i.removed
        AND i.grants = ${game.row.grants}::text[] AND (s.approval->'hooks') ? ${hook}
      FOR SHARE OF p, s`;
    if (!matches.length || await paused35(tx, installationId)) fail();
    const facts = await facts35(tx, game, userId, subscriptionId, new Date());
    if (!facts || (needsSub35(game.spec, game.policy) && !facts.active) ||
      eligible35(game.spec, game.policy, facts, 0)) fail();
  }
}

export const assertOffer60 = (tx: Tx35, userId: string, item: object) => assertOffers60(tx, userId, [item]);

export async function price60(db: Tx35, config: ConfigService | undefined, price: SubscriptionQuotePriceInterface,
  userId: string, planId: string, action: string, target?: string | null) {
  if (config?.get('REZEIS_EXTENSIONS_PREVIEW') !== true || recovery() ||
    !['NEW', 'ADDITIONAL', 'RENEW'].includes(action) || !['RUB', 'USD'].includes(price.currency) ||
    price.gatewayType === 'PARTNER_BALANCE' || price.discountPercent !== 0 || price.discountSource !== 'NONE' ||
    !/^[0-9]{1,10}(?:\.[0-9]{1,2}0*)?$/.test(price.price)) return price;
  const base = new Prisma.Decimal(price.price);
  if (base.lte(0) || !base.eq(price.originalPrice)) return price;
  const amountMinor = base.times(100).toNumber();
  if (price.currency === 'RUB' && !base.isInteger()) return price;
  // Only current memberships occupy a candidate slot. The registry admits
  // four legacy apps and a separate catalog. Do not truncate before finding
  // the best eligible rule. No user or price crosses the boundary.
  const candidates = await db.$queryRaw<{ id: string }[]>`
    SELECT DISTINCT i.id FROM extension_installations i
    JOIN extension_players p ON p.installation_id = i.id AND p.generation = i.generation
    JOIN extension_platforms s ON s.installation_id = i.id AND s.generation = i.generation
    WHERE p.user_id = ${userId} AND i.enabled AND NOT i.removed AND 'fullstack.hooks' = ANY(i.grants)
      AND jsonb_typeof(s.approval->'hooks') = 'array' AND s.approval->'hooks' <> '[]'::jsonb
    ORDER BY i.id`;
  if (!candidates.length) return price;
  const access = await db.settings.findUnique({ where: { id: 1 }, select: { accessMode: true } });
  if (access?.accessMode === 'RESTRICTED' || access?.accessMode === 'PURCHASE_BLOCKED') return price;
  let best = 0;
  let witness: Grant | undefined;
  for (const { id } of candidates) {
    const game = await active35(db, id, config.getOrThrow<string>('REZEIS_CRYPT_KEY'))
      .catch(() => { throw new ConflictException('EXTENSION_OFFER_CHANGED'); });
    const app = game.spec.platform;
    if (!app?.fullstack?.hooks) continue;
    const generation = game.row.generation;
    const policy = await db.extensionPlatform.findFirst({ where: { installationId: id, generation } });
    if (!policy) continue;
    const approval = readApproval60(app, policy.approval);
    const offer = selectCheckout60(app.fullstack.hooks.filter(rule => approval.hooks.includes(rule.id)),
      { on: action === 'RENEW' ? 'renewal' : 'purchase', amountMinor, currency: price.currency, planId });
    if (!offer || offer.discountMinor <= best || await paused35(db, id)) continue;
    const player = await db.extensionPlayer.findFirst({ where: { userId, generation,
      installationId: id, schemaId: schemaId35(game.spec) } });
    if (!player || (player.subscriptionId && action === 'RENEW' && player.subscriptionId !== target)) continue;
    const facts = await facts35(db, game, userId, player.subscriptionId, new Date());
    if (!facts || (needsSub35(game.spec, game.policy) && !facts.active) ||
      eligible35(game.spec, game.policy, facts, 0)) continue;
    best = offer.discountMinor;
    witness = { generation, installationId: id, playerId: player.id, joinedAt: player.joinedAt, hook: offer.id, userId, subscriptionId: player.subscriptionId, game };
  }
  if (!witness) return price;
  const result = { ...price, price: base.minus(new Prisma.Decimal(best).div(100)).toFixed(price.currency === 'RUB' ? 0 : 2),
    // The amount is authoritative. TransactionItem stores integral percent.
    discountPercent: Number(BigInt(best) * BigInt(100) / BigInt(amountMinor)), discountSource: 'PURCHASE' as const };
  witnesses.set(result, witness);
  return result;
}

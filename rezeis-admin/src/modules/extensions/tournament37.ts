import { Prisma, type ExtensionPlayer } from '@prisma/client';
import { z } from 'zod';
import { day, object35, principal35, type Active35, type Tx35 } from './game35-shared';
import { activeRound37 } from './studio-round37';
import { seasonWindow37, type Studio37, type StudioView37 } from './studio37';
import { schemaId35 } from './runtime40';

const winners37 = z.array(z.object({ player: z.string().min(1).max(96), score: z.int().positive().max(90_000_000_000) })).max(10);
type Winner = z.infer<typeof winners37>[number];
export type Prize37 = { season: number; rank: number; reward: number; winners: Winner[] };

export const prizeToken37 = (game: Active35, season: number, rank: number) =>
  'studio:prize:' + game.row.generation + ':' + season + ':' + rank;

const eligiblePayment37 = Prisma.sql`pay.status = 'COMPLETED' AND pay.fulfilled_at IS NOT NULL AND pay.amount > 0
  AND COALESCE(pay.gateway_data->>'refundedAmountTotal','0') ~ '^0+([.]0+)?$'
  AND NOT COALESCE(pay.gateway_data ?| ARRAY['manualRefundRecordedAt','partialRefundAt','refundReversedAt',
      'refundPurchaseCanceledAt','refundReversalClaimedAt'], false)
  AND upper(COALESCE(pay.gateway_data->>'providerStatus','')) NOT IN ('DISPUTED','PARTIAL_REFUND',
    'PARTIALLY_REFUNDED','REFUND_PROCESS','CHARGEBACK','CHARGEBACKED','REVERSED','REFUNDED',
    'REFUNDED_PAYMENT','REFUND_PAID')`;

export function tournament35(game: Active35): Studio37['tournament'] {
  return game.spec.studio?.tournament ?? game.spec.runtime?.tournament;
}

// Only server-replayed Studio results and accepted positive WASM deltas
// count. Neither the lifetime score nor a client-supplied result is a turn.
function settled37(game: Active35, season: number, onlyPlayer?: ExtensionPlayer, currentMembership = false) {
  const league = tournament35(game)!;
  const start = seasonWindow37(league, 0).start + season * league.days * day;
  const result = game.spec.runtime
    ? Prisma.sql`e.token LIKE 'move:%' AND e.snapshot->'studio'->>'sceneId' = 'runtime'
        AND (e.snapshot->'studio'->>'score')::integer > 0`
    : Prisma.sql`e.token LIKE 'studio:result:%'`;
  return Prisma.sql`
      SELECT e.player_id AS player, e.id AS entry, e.created_at AS finished, e.source_id AS payment,
        (e.snapshot->'studio'->>'score')::integer AS points
      FROM extension_game_entries e
      JOIN extension_players p ON p.id = e.player_id AND p.installation_id = e.installation_id
        AND p.generation = e.generation AND p.schema_id = ${schemaId35(game.spec)}
      JOIN users u ON u.id = p.user_id AND NOT u.is_blocked AND u.anonymized_at IS NULL
      LEFT JOIN transactions pay ON pay.id = e.source_id AND pay.user_id = p.user_id
      WHERE e.installation_id = ${game.row.id} AND e.generation = ${game.row.generation}
        AND e.created_at >= ${new Date(start)} AND e.created_at < ${new Date(start + league.days * day)}
        AND e.status = 'applied' AND ${result}
        ${currentMembership ? Prisma.sql`AND e.created_at>=p.joined_at AND e.created_at>=${game.since}` : Prisma.empty}
        ${league.sceneIds ? Prisma.sql`AND e.snapshot->'studio'->>'sceneId' IN (${Prisma.join(league.sceneIds)})` : Prisma.empty}
        ${onlyPlayer ? Prisma.sql`AND e.player_id = ${onlyPlayer.id} AND e.principal = ${principal35(game.row.id, onlyPlayer.userId)}` : Prisma.empty}
        AND ((e.source_id IS NULL AND NOT ${game.policy.paidOnly}) OR (${eligiblePayment37}))`;
}

export async function top37(tx: Tx35, game: Active35, season: number, onlyPlayer?: ExtensionPlayer, currentMembership = false) {
  const league = tournament35(game);
  if (!league || season < 0) return [];
  const ranking = league.scoring === 'best' ? Prisma.sql`max(points)` : Prisma.sql`sum(points)`;
  const rows = await tx.$queryRaw<{ player: string; score: number }[]>(Prisma.sql`
    WITH settled AS (${settled37(game, season, onlyPlayer, currentMembership)})
    SELECT player, (${ranking})::float8 AS score
    FROM settled
    GROUP BY player
    HAVING ${ranking} > 0
    ORDER BY score DESC, max(finished), player LIMIT 10`);
  return winners37.parse(rows);
}

// Caller holds the installation, user and current subscription locks. A renewal
// must not substitute a new payment for the one that earned a winning score.
// Bound both the lock set and the private receipt, independent of round count.
export async function lockPrizeSources37(tx: Tx35, game: Active35, player: ExtensionPlayer,
  award: Prize37, currentPayment: string, currentMembership = false) {
  const league = tournament35(game);
  const winner = award.winners[award.rank - 1];
  if (!league || winner?.player !== player.id) return null;
  const limit = 128;
  const contributions = league.scoring === 'best'
    ? Prisma.sql`SELECT payment, entry, points AS score FROM settled
        WHERE points > 0 ORDER BY points DESC, finished, entry LIMIT 1`
    : Prisma.sql`SELECT payment, min(entry) AS entry, sum(points)::float8 AS score FROM settled
        WHERE points > 0 GROUP BY payment LIMIT ${limit + 1}`;
  const rows = await tx.$queryRaw<{ payment: string; entry: string; score: number }[]>(Prisma.sql`
    WITH settled AS (${settled37(game, award.season, player, currentMembership)}) ${contributions}`);
  if (rows.length > limit || rows.reduce((sum, item) => sum + item.score, 0) !== winner.score) return null;
  const sources = rows.map(item => item.payment);
  const needed = [...new Set([...sources, currentPayment])];
  // PostgreSQL rechecks the payment predicates after waiting for a refund.
  const locked = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT pay.id FROM transactions pay
    WHERE pay.user_id = ${player.userId} AND pay.id IN (${Prisma.join(needed)}) AND ${eligiblePayment37}
    ORDER BY pay.id FOR SHARE`);
  return locked.length === needed.length ? rows : null;
}

// Each score can belong to exactly one window. Link one result per payment
// directly to the claim so refunds never need to rescan a season or JSON index.
export async function linkPrize37(tx: Tx35, prizeId: string, entries: string[]) {
  const linked = await tx.$executeRaw(Prisma.sql`
    UPDATE extension_game_entries SET snapshot = snapshot || jsonb_build_object('studioPrizeId', ${prizeId}::text)
    WHERE id IN (${Prisma.join(entries)}) AND status = 'applied'
      AND (token LIKE 'studio:result:%' OR (token LIKE 'move:%' AND snapshot->'studio'->>'sceneId' = 'runtime'))
      AND NOT (snapshot ? 'studioPrizeId')`);
  if (linked !== entries.length) throw new Error('Invalid Studio payment linkage');
}

// The first settled claim stores the previous window's ordered places. A
// reversal or a departed winner cannot silently promote another player into
// a place already allocated. Holds are serialized by locked35 in perform35.
export async function podium37(tx: Tx35, game: Active35, player: ExtensionPlayer, now: Date): Promise<Prize37 | null> {
  const league = tournament35(game);
  if (!league || player.generation !== game.row.generation || player.installationId !== game.row.id) return null;
  const current = seasonWindow37(league, now.getTime());
  const season = current.index - 1;
  if (season < 0 || current.start <= game.since.getTime()) return null;
  const prefix = 'studio:prize:' + game.row.generation + ':' + season + ':';
  // Use the installation/principal/time index before any cross-account
  // aggregation. Most visitors did not play during the previous window.
  const previous = await tx.extensionGameEntry.findFirst({
    where: { installationId: game.row.id, principal: principal35(game.row.id, player.userId), playerId: player.id,
      generation: game.row.generation, status: 'applied', token: { startsWith: game.spec.runtime ? 'move:' : 'studio:result:' },
      createdAt: { gte: new Date(current.start - league.days * day), lt: new Date(current.start) } },
    select: { id: true },
  });
  if (!previous) return null;
  // A managed or explicitly closed season cannot also be claimed via the
  // historical self-service route. perform35 rechecks after locked35.
  const [managed] = await tx.$queryRaw<{mode:string}[]>`
    SELECT mode FROM extension_seasons90 WHERE installation_id=${game.row.id}
      AND generation=${game.row.generation} AND season=${season}`;
  if (managed && managed.mode !== 'automatic') return null;
  const claims = await tx.extensionGameEntry.findMany({
    where: { installationId: game.row.id, generation: game.row.generation, token: { startsWith: prefix },
      createdAt: { gte: new Date(current.start) } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 10,
    select: { playerId: true, snapshot: true, token: true },
  });
  if (claims.some(c => c.playerId === player.id)) return null;
  const winners = claims.length
    ? winners37.safeParse(object35(claims[0].snapshot).winners).data
    : await top37(tx, game, season);
  if (!winners) return null;
  const rank = winners.findIndex(w => w.player === player.id) + 1;
  if (!rank || rank > league.prizes.length || claims.some(c => c.token === prefix + rank)) return null;
  if (claims.length && (await top37(tx, game, season, player))[0]?.score !== winners[rank - 1].score) return null;
  return { season, rank, winners, reward: league.prizes[rank - 1] };
}

export async function league40(tx: Tx35, game: Active35, player: ExtensionPlayer, now: Date) {
  const config = game.spec.runtime?.tournament;
  if (!config || player.generation !== game.row.generation || player.installationId !== game.row.id ||
      player.schemaId !== schemaId35(game.spec)) return null;
  const standings = await top37(tx, game, seasonWindow37(config, now.getTime()).index);
  return {
    rank: (await podium37(tx, game, player, now))?.rank ?? null,
    standings: standings.map((item, index) => ({ rank: index + 1, score: item.score, self: item.player === player.id })),
    prizeLabels: config.prizes.map(i => game.spec.rewards[i - 1].label),
  };
}

export async function studioView(tx: Tx35, game: Active35, player: ExtensionPlayer | null, now: Date): Promise<StudioView37 | null> {
  const config = game.spec.studio;
  if (!config) return null;
  const tournament = config.tournament;
  const joined = player?.generation === game.row.generation;
  const standings = joined && tournament ? await top37(tx, game, seasonWindow37(tournament, now.getTime()).index) : [];
  const entry = joined ? await tx.extensionGameEntry.findFirst({
    where: { installationId: game.row.id, principal: principal35(game.row.id, player.userId),
      playerId: player.id, generation: game.row.generation,
      status: 'applied', token: { startsWith: 'studio:result:' } },
    orderBy: { createdAt: 'desc' }, select: { snapshot: true },
  }) : null;
  const last = object35(object35(entry?.snapshot).studio).score;
  return {
    config, serverNow: now.getTime(),
    ...(tournament && { prizeLabels: tournament.prizes.map(i => game.spec.rewards[i - 1].label) }),
    round: joined ? await activeRound37(tx, game, player, new Date()) : null,
    rank: joined ? (await podium37(tx, game, player, now))?.rank ?? null : null,
    lastScore: typeof last === 'number' ? last : null,
    standings: standings.map((item, index) => ({ rank: index + 1, score: item.score, self: item.player === player?.id })),
  };
}

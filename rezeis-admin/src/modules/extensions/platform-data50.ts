import type { ExtensionPlayer } from '@prisma/client';
import { ConflictException } from '@nestjs/common';
import { z } from 'zod';
import { bind50, bind60, bind90, checkout50, isRead50, type Platform50, type Route50 } from './platform-spec50';
import { connectorAllowed90, readApproval60, type Approval60 } from './fullstack60';
import { executeStorage50 } from './storage50';
import { type Active35, type Tx35, connectedAliases35, intDay, principal35 } from './game35-shared';
import type { Facts35 } from './policy35';

export const apiInput50 = z.strictObject({
  id: z.uuid(), revision: z.int().positive(),
  // A UUID has a single identity, independent of the client's letter case.
  requestId: z.uuid().toLowerCase(),
  route: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  args: z.array(z.union([z.int32(), z.boolean(), z.string().max(256)])).max(8),
  readonly: z.literal(true).optional(),
});

export function client50(app: Platform50, disabled: string[], grant?: Approval60) {
  const origins = grant?.origins?.filter(t => connectorAllowed90(app,grant,t.alias));
  const routes = app.routes.filter(r => r.trigger === 'api' && !disabled.includes(r.name));
  return { ui: app.ui, ...(app.fullstack && { fullstack: true as const }), ...(app.fullstack?.replace && { replace: true as const }),
    ...(app.routes.some(r => checkout50.some(trigger => r.trigger === trigger)) && { checkout: true as const }),
    ...(app.fullstack?.events && { webhookEvents: app.fullstack.events.kinds }),
    ...(origins?.length && { integrations: [...new Set(origins.map(t => t.host))] }),
    routes: [...routes.map(r => r.name), ...origins?.filter(t=>!app.fullstack?.forms?.some(f=>f.route===t.alias)).map(t => t.alias) ?? []], readonly: routes.filter(isRead50).map(r => r.name),
    shared: app.routes.some(r => r.scope === 'shared'), webhook: !!(app.fullstack?.events || app.fullstack?.calendar) || app.routes.some(r => !!r.webhook) };
}

export async function policy50(tx: Tx35, game: Active35) {
  const policy = await tx.extensionPlatform.findUnique({ where: { installationId: game.row.id } });
  if (!policy || policy.generation !== game.row.generation) throw new ConflictException();
  const caps = game.spec.platform?.fullstack ? readApproval60(game.spec.platform, policy.approval) : undefined;
  return { ...policy, caps };
}

type Context = { game: Active35; player: ExtensionPlayer; f: Facts35; now: Date; score: number; sequence: number; move: number };
async function run(tx: Tx35, ctx: Context, route: Route50, args: (string | boolean | number)[],
  caps: Awaited<ReturnType<typeof policy50>>['caps']) {
  const { player, f, now, score, sequence, move, game: { row, spec } } = ctx;
  const app = spec.platform;
  if (!app || (route.scope === 'shared' && (spec.readUser || spec.readSubscription))) throw new ConflictException();
  const values = (spec.sdk90 ? bind90 : app.fullstack ? bind60 : bind50)(route, args, {
    principal: principal35(row.id, player.userId), day: intDay(now), score, sequence, move,
    ...(spec.readUser && { ageDays: f.ageDays, points: f.points }),
    ...(spec.readSubscription && { planId: f.planId ?? '', daysLeft: f.daysLeft }),
  });
  const principal = route.scope === 'shared' ? 'shared:all' : 'personal:' + player.userId;
  return executeStorage50(tx, row.id, app.storage, principal, values, caps,
    spec.sdk90 ? JSON.stringify([player.id,player.joinedAt.getTime()]) : '');
}

// All hooks share the ledger transaction. Neither the browser nor a queue
// retry can synthesize a server event, debit, reward or new membership.
export async function hooks50(tx: Tx35, ctx: Context, event: string, entry: string, args: number[]) {
  const app = ctx.game.spec.platform;
  if (!app) return;
  const policy = await policy50(tx, ctx.game);
  const { installationId, generation } = policy;
  let connected: Set<string> | undefined;
  for (const route of app.routes) {
    if (event === 'api' || route.trigger !== event || policy.disabled.includes(route.name)) continue;
    await run(tx, ctx, route, args, policy.caps);
    if (!route.webhook || !policy.destinations) continue;
    connected ??= connectedAliases35(ctx.game, policy.destinations);
    if (!connected.has(route.webhook)) continue;
    const queued = await tx.extensionDelivery.count({ where: { installationId, generation, status: 'queued' } });
    if (queued >= 500) throw new ConflictException();
    await tx.extensionDelivery.create({ data: {
      installationId, generation, entry, event, playerId: ctx.player.id, route: route.name,
    } });
  }
}

export async function call50(tx: Tx35, ctx: Context, input: z.infer<typeof apiInput50>) {
  const { game, player, now } = ctx;
  const start = performance.now();
  const route = game.spec.platform?.routes.find(r => r.name === input.route && r.trigger === 'api');
  if (!route || (input.readonly && !isRead50(route)) || (route.scope === 'shared' && !isRead50(route))) return null;
  const policy = await policy50(tx, game);
  if (policy.disabled.includes(route.name)) return null;
  const { installationId, generation } = policy;
  const principal = principal35(installationId, player.userId);
  const key = { installationId, generation, principal, token: input.requestId };
  const createdAt = { gt: new Date(now.getTime() - 60_000) };
  // The installation row lock serializes quota and replay checks across nodes.
  if (await tx.extensionCall.count({ where: { installationId, principal, createdAt } }) >= policy.quota ||
      await tx.extensionCall.count({ where: { installationId, createdAt } }) >= 1200 ||
      await tx.extensionCall.findUnique({ where: { installationId_generation_principal_token: key } })) return null;
  const rows = await run(tx, ctx, route, input.args, policy.caps);
  if (Buffer.byteLength(JSON.stringify({ rows })) > 65536) throw new ConflictException();
  await tx.extensionCall.create({ data: { ...key, route: route.name, duration: Math.ceil(performance.now() - start) } });
  return { rows };
}

export async function cancel50(tx: Tx35, installationId: string) {
  await tx.extensionPlatform.deleteMany({ where: { installationId } });
  await tx.extensionDelivery.updateMany({ where: { installationId, status: 'queued' }, data: { status: 'canceled' } });
}

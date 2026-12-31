import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import type { ExtensionDelivery } from '@prisma/client';
import { PrismaService } from '../../common/prisma/prisma.service';
import { shouldRunSchedules } from '../../common/runtime/process-role.util';
import { recovery } from './extension-operations';
import { active35, day, locked35, paused35, type Tx35 } from './game35-shared';
import { policy50 } from './platform-data50';
import { budgetedDelivery80 } from './delivery80';
import { open50, send50 } from './platform-webhook50';
import { schemaId35 } from './runtime40';
import { facts35 } from './game35-ledger';
import { eligible35, needsSub35 } from './policy35';

// A single, short, leased delivery per transaction. Recheck the live host and
// member on every retry. A crash after dispatch may duplicate an HTTP POST,
// so the recipient must deduplicate by the stable event id.
async function prepare(tx: Tx35, job: ExtensionDelivery, key: string, now: Date) {
  const { installationId, generation } = job;
  const row = await tx.extensionInstallation.findUnique({ where: { id: installationId } });
  if (!row?.enabled || row.removed || row.generation !== generation || !row.grants.includes('platform.webhook')) return;
  const game = await active35(tx, installationId, key);
  if (game.row.generation !== generation) return;
  await locked35(tx, game);
  const policy = await policy50(tx, game);
  const route = game.spec.platform?.routes.find(r => r.name === job.route && r.trigger === job.event);
  if (!route?.webhook || !policy.destinations || policy.disabled.includes(job.route) || await paused35(tx, installationId)) return;
  const access = await tx.settings.findUnique({ where: { id: 1 }, select: { accessMode: true } });
  if (access?.accessMode === 'RESTRICTED' || access?.accessMode === 'PURCHASE_BLOCKED') return;
  const player = await tx.extensionPlayer.findFirst({ where: { id: job.playerId, installationId, generation,
    schemaId: schemaId35(game.spec), joinedAt: { lte: job.createdAt } } });
  if (!player) return;
  if (job.event === 'beforePurchase' || job.event === 'beforeRenewal') {
    if (player.subscriptionId && job.event === 'beforePurchase') return;
    if (!job.entry.startsWith('checkout:') || !await tx.transaction.findFirst({ where: {
      id: job.entry.slice(9), userId: player.userId, status: 'PENDING', fulfilledAt: null, amount: { gt: 0 },
      purchaseType: job.event === 'beforePurchase' ? 'NEW' : 'RENEW',
      createdAt: { gte: player.joinedAt },
      ...(player.subscriptionId && { OR: [
        { subscriptionId: player.subscriptionId, items: { none: {} } },
        { items: { some: { subscriptionId: player.subscriptionId } } },
      ] }),
    }, select: { id: true } })) return;
  } else if (!await tx.extensionGameEntry.findFirst({ where: { id: job.entry, playerId: player.id,
    generation, installationId, status: 'applied', event: job.event } })) return;
  const f = await facts35(tx, game, player.userId, player.subscriptionId, now);
  if (!f || eligible35(game.spec, game.policy, f, 0) || (needsSub35(game.spec, game.policy) && !f.active)) return;
  return open50(policy.destinations, key, installationId, generation).find(t => t.alias === route.webhook);
}

export async function dispatch50(db: PrismaService, id: string, key: string, transport = send50) {
  const now = new Date();
  const lease = await db.$transaction(async tx => {
    const job = await tx.extensionDelivery.findFirst({ where: { id, status: 'queued', nextAt: { lte: now } } });
    if (!job) return;
    const target = job.attempts < 4 && job.createdAt.getTime() > +now - day ? await prepare(tx, job, key, now) : undefined;
    const { count } = await tx.extensionDelivery.updateMany({ where: { id, status: 'queued', attempts: job.attempts,
      nextAt: { lte: now } }, data: target ? { attempts: { increment: 1 }, nextAt: new Date(+now + 60_000) }
      : { status: job.attempts >= 4 ? 'failed' : 'canceled' } });
    if (count && target) return { target, job };
  });
  if (!lease) return;
  const { target, job } = lease;
  // No DB transaction spans outbound I/O. Revocation cancels future sends,
  // but cannot recall a message that already left this process.
  const live = async () => !recovery() && !!await db.extensionDelivery.findFirst({ where: { id,
    status: 'queued', attempts: job.attempts + 1,
    installation: { generation: job.generation, enabled: true, removed: false, grants: { has: 'platform.webhook' },
      players: { some: { id: job.playerId, generation: job.generation, joinedAt: { lte: job.createdAt },
        user: { isBlocked: false, anonymizedAt: null } } } },
  }, select: { id: true } });
  if (!await live()) return;
  let revoked = false;
  const authorized = async () => {
    if (revoked) return false;
    // DNS may outlive the invoice or a user's entitlement. Recheck all
    // mutable prerequisites and the exact destination immediately before
    // submitting. A transient database failure remains retryable.
    const current = !recovery() && await db.$transaction(async tx => {
      const now = new Date();
      const claim = await tx.extensionDelivery.findFirst({ where: {
        id, status: 'queued', attempts: job.attempts + 1, generation: job.generation,
        nextAt: { gt: now }, createdAt: { gt: new Date(+now - day) },
      } });
      if (!claim) return false;
      const fresh = await prepare(tx, claim, key, now);
      return fresh?.alias === target.alias && fresh.url === target.url && fresh.secret === target.secret;
    });
    revoked = !current || recovery();
    return !revoked;
  };
  const ok = await budgetedDelivery80(db, transport, target, { id, event: job.event, route: job.route, at: job.createdAt.toISOString() },
    authorized).catch(() => false);
  const fence = { id, status: 'queued', attempts: job.attempts + 1, nextAt: new Date(+now + 60_000) };
  if (ok === 'throttled') {
    await db.extensionDelivery.updateMany({ where: fence, data: {
      attempts: { decrement: 1 }, nextAt: new Date(Date.now() + 30_000),
    } });
    return;
  }
  await db.extensionDelivery.updateMany({ where: fence,
    data: { status: revoked ? 'canceled' : ok ? 'delivered' : job.attempts >= 3 ? 'failed' : 'queued',
      nextAt: new Date(Date.now() + 30_000 * (4 ** job.attempts)) } });
}

@Injectable()
export class PlatformJobs50 {
  private running = false;
  private readonly log = new Logger(PlatformJobs50.name);
  constructor(private readonly db: PrismaService, private readonly config: ConfigService) {}

  @Cron('*/1 * * * *', { name: 'extension-platform-delivery' })
  async tick() {
    if (!shouldRunSchedules() || this.running || recovery() || this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) return;
    this.running = true;
    try {
      await this.db.extensionCall.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - day) } } });
      await this.db.extensionDelivery.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 7 * day) } } });
      const jobs = await this.db.extensionDelivery.findMany({ where: { status: 'queued', nextAt: { lte: new Date() } },
        orderBy: { nextAt: 'asc' }, take: 10, select: { id: true } });
      for (const { id } of jobs) {
        try { await dispatch50(this.db, id, this.config.getOrThrow<string>('REZEIS_CRYPT_KEY')); }
        catch { this.log.warn('Deferred extension delivery'); }
      }
    } catch { this.log.warn('Deferred extension queue sweep'); }
    finally { this.running = false; }
  }
}

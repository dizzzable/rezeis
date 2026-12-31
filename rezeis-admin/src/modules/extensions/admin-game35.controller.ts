import {
  Body, ConflictException, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CurrentAdmin } from '../auth/decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard';
import { CurrentAdminInterface } from '../auth/interfaces/current-admin.interface';
import { RequirePermission } from '../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../rbac/guards/rbac.guard';
import { ExtensionPreviewGuard } from './admin-extensions.controller';
import { validate } from './extension-package';
import { recovery } from './extension-operations';
import { cancel50 } from './platform-data50';
import { lockRegistry } from './extension-storage';
import { boardBlocked35 } from './business35';
import { game35, object35 } from './game35-shared';
import { replaySlot37, result37, writeFacts37 } from './studio-round37';
import { resolveRefund35 } from './refunds35';
import { approved35, args35, eligible35, policy35, preview35, result35 } from './policy35';
import { runChain } from './wasm-registry';
import { preview40, schemaId35 } from './runtime40';

const generation = z.int().positive();
const studioJournal = z.object({
  type: z.enum(['start', 'result', 'prize']),
  sceneId: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/).optional(),
  score: z.int().min(0).max(1_000_000).optional(), rank: z.int().min(1).max(10).optional(),
  season: z.int().nonnegative().optional(),
});
function conflict(): never { throw new ConflictException('EXTENSION_CONFLICT'); }

@Controller('admin/extensions/installations/:id/business')
@UseGuards(AdminJwtAuthGuard, ExtensionPreviewGuard, RbacGuard)
@RequirePermission('settings', 'edit')
export class AdminGame35Controller {
  constructor(private readonly db: PrismaService, private readonly config: ConfigService) {}

  private get key() { return this.config.getOrThrow<string>('REZEIS_CRYPT_KEY'); }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async detail(@Param('id', ParseUUIDPipe) id: string) {
    const { row, spec } = await game35(this.db, id, this.key);
    const where = { installationId: id };
    const [saved, plans, pending, history] = await Promise.all([
      this.db.extensionGame.findUnique({ where }),
      this.db.plan.findMany({ where: { isArchived: false }, orderBy: { name: 'asc' }, select: { id: true, name: true } }),
      this.db.extensionGameEntry.findMany({ where: { ...where, status: 'manual' }, orderBy: { createdAt: 'asc' }, take: 50 }),
      this.db.extensionGameEntry.findMany({ where: { ...where, status: { not: 'manual' } }, orderBy: { createdAt: 'desc' }, take: 50 }),
    ]);
    const users = await this.db.extensionPlayer.findMany({ where: { installationId: id, id: { in: pending.map(e => e.playerId) } },
      select: { id: true, userId: true } });
    const journal = [...pending, ...history].slice(0, 50).map(e => ({
      id: e.id, at: e.createdAt.toISOString(), event: e.event, status: e.status, kind: e.kind,
      // Never relay the seed, winning player IDs or WASM memory from the ledger.
      ...(e.token.startsWith('studio:') && { studio: studioJournal.safeParse(object35(e.snapshot).studio).data }),
      amount: e.amount, cost: e.cost, userId: users.find(u => u.id === e.playerId && e.status === 'manual')?.userId ?? null,
      sourceId: e.status === 'manual' ? e.sourceId : null,
    }));
    // Only compatible limits can be reused as a draft. No permission is preselected.
    let draft;
    if (saved && saved.generation !== row.generation) {
      try { draft = { ...approved35(spec, saved.policy), grants: [] }; }
      catch { /* An incompatible package starts with a new policy. */ }
    }
    const platformReady = spec.platform && !!await this.db.extensionPlatform.findFirst({
      where: { installationId: id, generation: row.generation + Number(!row.enabled) }, select: { installationId: true },
    });
    return { generation: row.generation, plans, journal, draft, paused: pending.length > 0,
      ...(spec.platform && { platformReady }),
      policy: saved?.generation === row.generation ? approved35(spec, saved.policy) : null };
  }

  @Post()
  @HttpCode(200)
  async save(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = validate(z.strictObject({ generation, policy: policy35 }), body, 'policy');
    await this.db.$transaction(async tx => {
      await lockRegistry(tx, actor);
      const { row, spec, pkg } = await game35(tx, id, this.key);
      if (row.generation !== input.generation || row.enabled) conflict();
      const policy = approved35(spec, input.policy);
      if (policy.planIds.length && await tx.plan.count({
        where: { id: { in: policy.planIds }, isArchived: false },
      }) !== policy.planIds.length) conflict();
      const installation = await tx.extensionInstallation.update({ where: { id }, data: { generation: { increment: 1 } } });
      if (spec.platform) await cancel50(tx, id);
      const data = { generation: installation.generation, policy, activatedAt: null };
      await tx.extensionGame.upsert({ where: { installationId: id }, create: { installationId: id, ...data }, update: data });
      await tx.adminAuditLog.create({ data: { adminUserId: actor.id, action: 'extensions.game.policy',
        metadata: { id, sha256: pkg.sha256, generation: installation.generation, policy } } });
    });
    return this.detail(id);
  }

  @Post('birthday')
  @HttpCode(200)
  async birthday(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = validate(z.strictObject({ generation, userId: z.string().min(1).max(96),
      month: z.int().min(1).max(12), day: z.int().min(1).max(31) }), body, 'birthday');
    if (new Date(Date.UTC(2000, input.month - 1, input.day)).getUTCMonth() !== input.month - 1) conflict();
    await this.db.$transaction(async tx => {
      await lockRegistry(tx, actor);
      const { row, spec } = await game35(tx, id, this.key);
      if (row.generation !== input.generation || !spec.events.includes('birthday')) conflict();
      const result = await tx.extensionPlayer.updateMany({ where: {
        installationId: id, userId: input.userId, schemaId: schemaId35(spec),
      }, data: { birthday: input.month * 100 + input.day, nextCheck: new Date() } });
      if (!result.count) conflict();
      await tx.adminAuditLog.create({ data: { adminUserId: actor.id, action: 'extensions.game.birthday',
        metadata: { id, userId: input.userId, generation: row.generation } } });
    });
    return { ok: true };
  }

  @Post('resolve')
  @HttpCode(200)
  async resolve(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = validate(z.strictObject({ generation, id: z.uuid() }), body, 'resolve');
    const accepted = await this.db.$transaction(async tx => {
      await lockRegistry(tx, actor);
      const { row } = await game35(tx, id, this.key);
      if (row.generation !== input.generation || row.enabled) conflict();
      const resolved = await resolveRefund35(tx, id, input.id);
      await tx.extensionInstallation.update({ where: { id }, data: { generation: { increment: 1 } } });
      await tx.adminAuditLog.create({ data: { adminUserId: actor.id, action: resolved ? 'extensions.game.resolved' : 'extensions.game.reviewChanged',
        metadata: { id, entry: input.id, generation: row.generation } } });
      return resolved;
    });
    if (!accepted) conflict();
    return this.detail(id);
  }

  @Post('preview')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async preview(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    if (recovery()) conflict();
    const input = validate(preview35, body, 'preview');
    const { row, spec, pkg } = await game35(this.db, id, this.key);
    if (row.generation !== input.generation) conflict();
    const policy = approved35(spec, input.policy);
    const { state, event, roll, sceneId, samples, seed } = input;
    let move = input.move;
    const deny = (reason: string) => ({ state, reason, reward: 0, cost: 0 });
    if (event ? move !== 0 || !spec.events.includes(event) : !spec.moves[move - 1]) return deny('invalid');
    const storage: number[] = input.storage ?? Array(64).fill(0);
    if (spec.runtime) {
      if (!preview40(spec.runtime, storage, event, input)) return deny('invalid');
    } else if (input.values || input.roomStorage || input.roomVersion !== undefined ||
        input.roomId !== undefined || input.elapsedMs !== undefined) return deny('invalid');
    const studio = spec.studio;
    if (studio && !event) {
      const scene = studio.scenes.find(s => s.id === sceneId);
      if (!scene || !samples || !seed) return deny('invalid');
      const result = await replaySlot37('preview:' + id,
        () => result37(studio, scene.id, samples, seed, scene.seconds * 1000));
      if (!result) return deny('invalid');
      move = result.move;
      writeFacts37(storage, result, new Date(), input.attempts + 1);
    } else if (samples || sceneId || seed) return deny('invalid');
    if (move && boardBlocked35(spec, move, state)) return deny('invalid');
    const reversal = event === 'refund' || event === 'chargeback';
    const reason = eligible35(spec, policy, input, move);
    if (reason && !reversal) return deny(reason);
    const args = args35(spec, move, state, roll, event, input);
    if (spec.arena) {
      if (input.hits === undefined || input.hits > spec.arena.shots || move !== (input.hits >= spec.arena.threshold ? 2 : 1)) return deny('invalid');
      args[5] = input.hits;
      storage[60] = input.hits;
      storage[61] = spec.arena.seconds * 1000;
      storage[62] = 0;
      storage[63] = input.attempts + 1;
    } else if (input.hits !== undefined) return deny('invalid');
    const result = result35(spec, await runChain(this.db, row, pkg, args, true, storage), event, state[0]);
    if (!result) return deny('invalid');
    const prize = spec.rewards[result.reward - 1];
    const cost = spec.moves[move - 1]?.cost ?? 0;
    if (policy.budgets.some(b => (b.kind === 'points.debit' ? cost : prize?.kind === b.kind ? prize.amount : 0) > b.perAction)) {
      return deny('budget');
    }
    return { ...result, storage, cost, reason: reversal ? 'reversal' : null };
  }
}

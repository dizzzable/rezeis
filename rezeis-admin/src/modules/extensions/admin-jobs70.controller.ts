import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CurrentAdmin } from '../auth/decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard';
import { CurrentAdminInterface } from '../auth/interfaces/current-admin.interface';
import { RequirePermission } from '../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../rbac/guards/rbac.guard';
import { ExtensionPreviewGuard } from './admin-extensions.controller';
import { recovery } from './extension-operations';
import { lockRegistry } from './extension-storage';
import { open50, seal50 } from './platform-webhook50';
import type { Fullstack70 } from './platform-spec50';
import { health80 } from './delivery80';
import { probeInput80, rehearseDelivery80 } from './probe80';
import { activeJobs70, aliases70, configureJobs70, rejectJobs70, sealScope70, targets70 } from './jobs70';

@Controller('admin/extensions/installations/:id/jobs')
@UseGuards(AdminJwtAuthGuard, ExtensionPreviewGuard, RbacGuard)
@RequirePermission('settings', 'edit')
export class AdminJobs70Controller {
  constructor(private readonly db: PrismaService, private readonly config: ConfigService) {}
  private get key() { return this.config.getOrThrow<string>('REZEIS_CRYPT_KEY'); }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async status(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string) {
    return this.db.$transaction(async tx => {
      await lockRegistry(tx, actor);
      const row = await tx.extensionInstallation.findUnique({ where: { id }, select: { generation: true } });
      if (!row) rejectJobs70();
      const where = { installationId: id, generation: row.generation };
      const stored = await tx.extensionJobPolicy.findFirst({ where });
      const stopped = !!stored && !stored.kinds.length && !stored.schedules.length && !stored.destinations;
      const policy = stopped ? null : stored;
      // A damaged or rotated destination must not strand an active approval.
      // Keep the exact revision and allow a DEV to revoke it without the key.
      let full: Fullstack70 | undefined;
      let targets: Array<{ alias: string; origin: string }> = [];
      let unavailable = false;
      try {
        full = (await activeJobs70(tx, id, row.generation, this.key)).full;
        if (policy) {
          const expected = aliases70(full, policy.kinds, policy.schedules);
          const decrypted = targets70(policy, this.key);
          if (decrypted.length !== expected.length || decrypted.some(t => !expected.includes(t.alias))) rejectJobs70();
          targets = decrypted.map(t => ({ alias: t.alias, origin: new URL(t.url).origin }));
        }
      } catch (error) {
        if (!policy) throw error;
        unavailable = true;
      }
      const recent = await tx.extensionJob.findMany({ where, orderBy: [{ at: 'desc' }, { id: 'desc' }], take: 20,
        select: { id: true, event: true, at: true, state: true, attempts: true, reason: true, nextAt: true,
          expiresAt: true, reversal: true, reverses: true, source: true } });
      const delivery = await health80(tx, id, row.generation);
      return { delivery, generation: row.generation, revision: policy?.revision ?? null,
        ...(stopped && stored && { stoppedRevision: stored.revision }),
        events: full?.events ?? null, calendar: full?.calendar ?? null,
        kinds: policy?.kinds ?? [], schedules: policy?.schedules ?? [], targets,
        ...(unavailable && { unavailable: true }),
        recent: recent.map(({ source, ...job }) => ({ ...job,
          ...(job.event === 'calendar' && source && { schedule: source }),
        })) };
    });
  }

  @Post('probe')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async probe(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const input = probeInput80.safeParse(raw).data;
    if (!input || recovery()) rejectJobs70();
    return this.db.$transaction(async tx => {
      await lockRegistry(tx, actor);
      const { full } = await activeJobs70(tx, id, input.generation, this.key);
      if (input.event === 'calendar' ? !full.calendar : !full.events?.kinds.includes(input.event)) rejectJobs70();
      return rehearseDelivery80(input.event);
    });
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async change(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string, @Body() raw: unknown) {
    const input = configureJobs70.safeParse(raw).data;
    if (!input) rejectJobs70();
    return this.db.$transaction(async tx => {
      await lockRegistry(tx, actor);
      const { generation, action } = input;
      const where = { installationId: id };
      const old = await tx.extensionJobPolicy.findUnique({ where });
      if ((old?.revision ?? null) !== input.revision || (old && old.generation !== generation)) rejectJobs70();
      if (action === 'stop' && (!old || (!old.kinds.length && !old.schedules.length && !old.destinations))) rejectJobs70();
      const now = new Date();
      const revision = randomUUID();
      if (action === 'configure') {
        if (recovery()) rejectJobs70();
        const { full, platform } = await activeJobs70(tx, id, generation, this.key);
        const { kinds, schedules, endpoints } = input;
        const aliases = aliases70(full, kinds, schedules);
        const controls = platform.caps?.sealed ? open50(platform.caps.sealed, this.key, 'control:' + id, generation) : [];
        const integrations = platform.caps?.apiKey
          ? open50(platform.caps.apiKey, this.key, 'integration:' + id, generation) : [];
        const hooks = platform.destinations ? open50(platform.destinations, this.key, id, generation) : [];
        if (endpoints.length !== aliases.length || endpoints.some(t => !aliases.includes(t.alias) ||
            new URL(t.url).pathname === '/v1/control' ||
            [...controls, ...integrations].some(c => c.secret === t.secret || c.url === t.url) ||
            [...hooks, ...endpoints].some(h => h.secret === t.secret && h.url !== t.url))) rejectJobs70();
        const data = { ...where, generation, revision, kinds, schedules, activatedAt: now, cursor: now,
          destinations: seal50(endpoints, this.key, sealScope70(id, revision), generation) ?? rejectJobs70() };
        await tx.extensionJobPolicy.upsert({ where, create: data, update: data });
      } else {
        // Delete the credentials and permissions but keep a compare-and-swap
        // marker until the installation's generation changes. Otherwise an
        // old first-time approval (revision=null) can undo an explicit stop.
        await tx.extensionJobPolicy.update({ where, data: {
          revision, kinds: [], schedules: [], destinations: '', activatedAt: now, cursor: now,
        } });
      }
      if (old) await tx.extensionJob.updateMany({ where: { revision: old.revision, state: 'queued' },
        data: { state: 'canceled', reason: 'revoked' } });
      await tx.adminAuditLog.create({ data: { adminUserId: actor.id, action: 'extensions.jobs.' + action,
        metadata: { ...where, generation, ...(action === 'configure' && { kinds: input.kinds,
          schedules: input.schedules, destinations: input.endpoints.map(t => new URL(t.url).origin) }) } } });
      return action === 'configure' ? { revision } : { revision: null, stoppedRevision: revision };
    });
  }
}

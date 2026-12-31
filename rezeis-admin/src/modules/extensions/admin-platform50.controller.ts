import {
  Body, ConflictException, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post,
  StreamableFile, UploadedFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileInterceptor } from '@nestjs/platform-express';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CurrentAdmin } from '../auth/decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard';
import { CurrentAdminInterface } from '../auth/interfaces/current-admin.interface';
import { RequirePermission } from '../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../rbac/guards/rbac.guard';
import { ExtensionPreviewGuard, UploadBudget } from './admin-extensions.controller';
import { recovery } from './extension-operations';
import { lockRegistry } from './extension-storage';
import { game35 } from './game35-shared';
import { dropStorage50, exportStorage50, restoreStorage50, statsStorage50 } from './storage50';
import { endpoints50, open50, seal50 } from './platform-webhook50';
import { cancel50 } from './platform-data50';

const generation = z.int().positive();
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('configure'), generation, confirm: z.literal(true),
    quota: z.int().min(1).max(120), disabled: z.array(z.string().max(32)).max(24), endpoints: endpoints50 }),
  z.strictObject({ action: z.literal('export'), generation }),
  z.strictObject({ action: z.literal('erase'), generation, confirm: z.literal(true) }),
]);
function reject(): never { throw new ConflictException('EXTENSION_CONFLICT'); }

@Controller('admin/extensions/installations/:id/platform')
@UseGuards(AdminJwtAuthGuard, ExtensionPreviewGuard, RbacGuard)
@RequirePermission('settings', 'edit')
export class AdminPlatform50Controller {
  constructor(private readonly db: PrismaService, private readonly config: ConfigService) {}
  private get key() { return this.config.getOrThrow<string>('REZEIS_CRYPT_KEY'); }

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async status(@Param('id', ParseUUIDPipe) id: string) {
    return this.db.$transaction(async tx => {
      const storage = await statsStorage50(tx, id);
      const { row, spec } = await game35(tx, id, this.key);
      if (!spec.platform) reject();
      const installationId = row.id;
      const revision = row.generation + Number(!row.enabled);
      const settings = await tx.extensionPlatform.findFirst({ where: { installationId, generation: revision } });
      const destinations = settings?.destinations ? open50(settings.destinations, this.key, id, revision)
        .map(t => ({ alias: t.alias, origin: new URL(t.url).origin })) : [];
      const where = { installationId };
      const calls = await tx.extensionCall.aggregate({ where: { ...where,
        createdAt: { gte: new Date(Date.now() - 86_400_000) }, NOT: { token: { startsWith: 'checkout:' } },
      }, _count: true, _sum: { duration: true } });
      const wasm = await tx.extensionWasmUsage.findUnique({ where, select: { calls: true, peakPages: true, cpuMs: true, errors: true } });
      const deliveries = await tx.extensionDelivery.groupBy({ by: ['status'], where, _count: true });
      const recent = await tx.extensionDelivery.findMany({ where, orderBy: { createdAt: 'desc' }, take: 12,
        select: { event: true, route: true, status: true, attempts: true, createdAt: true } });
      return { generation: row.generation, storage, destinations, disabled: settings?.disabled ?? [],
        quota: settings?.quota ?? 60, calls: calls._count, elapsed: calls._sum.duration ?? 0, wasm, recent,
        deliveries: Object.fromEntries(deliveries.map(item => [item.status, item._count])) };
    });
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async change(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = command.safeParse(body).data;
    if (!input) reject();
    const result = await this.apply(actor, id, input);
    return Buffer.isBuffer(result) ? new StreamableFile(result, { type: 'application/octet-stream',
      disposition: 'attachment; filename="extension.rzxdata"' }) : result;
  }

  @Post('restore')
  @HttpCode(200)
  @UseInterceptors(UploadBudget, FileInterceptor('file', {
    limits: { files: 1, fields: 2, fieldSize: 64, fileSize: 16 * 1024 * 1024 + 1, parts: 4 },
  }))
  async restore(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown, @UploadedFile() file?: Express.Multer.File) {
    const input = z.strictObject({ generation: z.coerce.number().int().positive(), confirm: z.literal('true') }).safeParse(body).data;
    if (!input || !file?.buffer?.length) reject();
    return this.apply(actor, id, { action: 'restore', generation: input.generation, bytes: file.buffer });
  }

  private async apply(actor: CurrentAdminInterface, id: string,
    input: z.infer<typeof command> | { action: 'restore'; generation: number; bytes: Buffer }) {
    if (recovery()) reject();
    return this.db.$transaction(async tx => {
      await lockRegistry(tx, actor);
      const { row, spec } = await game35(tx, id, this.key);
      if (row.enabled || row.generation !== input.generation || !spec.platform) reject();
      const where = { installationId: id };
      const next = row.generation + 1;
      const metadata = { installationId: id, generation: row.generation, version: row.currentVersion,
        ...(input.action === 'configure' && { disabled: input.disabled, quota: input.quota,
          destinations: input.endpoints.map(t => ({ alias: t.alias, origin: new URL(t.url).origin })) }) };
      await tx.adminAuditLog.create({ data: { adminUserId: actor.id, action: 'extensions.platform.' + input.action, metadata } });
      if (input.action === 'export') return exportStorage50(tx, id, this.key);
      await tx.extensionInstallation.update({ where: { id }, data: { generation: next } });
      await cancel50(tx, id);
      if (input.action === 'configure') {
        const { routes } = spec.platform;
        const { disabled, endpoints, quota } = input;
        if (new Set(disabled).size !== disabled.length || disabled.some(d => !routes.some(r => r.name === d)) ||
          endpoints.some(t => !routes.some(r => r.webhook === t.alias && !disabled.includes(r.name)))) reject();
        // Keep the approved economy only for this exact, still-disabled revision.
        const policy = await tx.extensionGame.updateMany({ where: { ...where, generation: row.generation, activatedAt: null },
          data: { generation: next } });
        if (!policy.count) reject();
        await tx.extensionPlatform.create({ data: { ...where, generation: next + 1, disabled, quota,
          destinations: seal50(endpoints, this.key, id, next + 1) } });
      } else if (input.action === 'restore') {
        await restoreStorage50(tx, id, spec.platform.storage, input.bytes, this.key);
      } else {
        await dropStorage50(tx, id);
        await tx.extensionCall.deleteMany({ where });
        await tx.extensionDelivery.deleteMany({ where });
      }
      return { generation: next };
    }, { timeout: 30_000 }).catch(() => reject());
  }
}

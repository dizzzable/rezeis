import {
  BadRequestException, Body, ConflictException, Controller, Get, Header, NotFoundException,
  Patch, ServiceUnavailableException, UseGuards,
} from '@nestjs/common';
import type { NeixConnectSettings, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard';
import { RequirePermission } from '../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../rbac/guards/rbac.guard';
import { connectConfig } from './neix-connect-config';

export function connectEnvironment(env: NodeJS.ProcessEnv) {
  if (env.NEIX_CONNECT_ENABLED !== 'true') return null;
  if (env.REZEIS_INTERNAL_SIGNATURE_MODE?.trim().toLowerCase() !== 'require' ||
      (env.REZEIS_INTERNAL_SHARED_SECRET?.trim().length ?? 0) < 32) {
    throw new Error('NEIX Connect requires signed internal HTTP');
  }
  const parsed = connectConfig.safeParse({
    project: env.NEIX_CONNECT_PROJECT, issuer: env.NEIX_CONNECT_ISSUER,
    apiOrigin: env.NEIX_CONNECT_API_ORIGIN ?? env.NEIX_CONNECT_ISSUER, projectKey: env.NEIX_CONNECT_PROJECT_KEY,
    webhookSecret: env.NEIX_CONNECT_WEBHOOK_SECRET, loopbackPath: '/connect/return',
    httpsRedirects: env.NEIX_CONNECT_REDIRECTS?.split(',').map((s) => s.trim()).filter(Boolean) ?? [],
    ...(env.NEIX_CONNECT_PREVIOUS_SECRET ? { previous: {
      secret: env.NEIX_CONNECT_PREVIOUS_SECRET, until: env.NEIX_CONNECT_PREVIOUS_UNTIL,
    } } : {}),
  });
  if (!parsed.success || parsed.data.projectKey === parsed.data.webhookSecret) {
    throw new Error('Invalid NEIX Connect configuration');
  }
  return parsed.data;
}

const controls = z.strictObject({
  revision: z.number().int().positive(),
  enabled: z.boolean(), reminders: z.boolean(), renewals: z.boolean(),
  supportUrl: z.string().max(512).refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && url.href === value;
  }).nullable(),
  leadHours: z.number().int().min(1).max(168), intervalSeconds: z.number().int().min(15).max(3600),
  retentionDays: z.number().int().min(30).max(365),
});

export class ConnectOperator {
  constructor(readonly db: PrismaClient, readonly project: string | null) {}

  async current(): Promise<NeixConnectSettings> {
    if (!this.project) throw new NotFoundException();
    const existing = await this.db.neixConnectSettings.findUnique({ where: { project: this.project } });
    return existing ?? this.db.neixConnectSettings.upsert({
      where: { project: this.project }, create: { project: this.project }, update: {},
    });
  }

  async requireEnabled() {
    const row = await this.current();
    if (!row.enabled) throw new ServiceUnavailableException();
    return row;
  }

  async snapshot() {
    const project = this.project;
    if (!project) return { configured: false } as const;
    const row = await this.current();
    const [bound, queued, revoking] = await Promise.all([
      this.db.neixConnectConsent.count({ where: { project, bindingId: { not: null }, revokedAt: null } }),
      this.db.neixConnectEvent.count({ where: { project, publishedAt: null } }),
      this.db.neixConnectConsent.count({ where: { project, revokePending: true } }),
    ]);
    const { enabled, reminders, renewals, supportUrl, leadHours, intervalSeconds, retentionDays, revision } = row;
    return {
      configured: true, project, bound, queued, revoking, lastRunAt: row.lastRunAt, lastFailed: row.lastFailed,
      settings: { enabled, reminders, renewals, supportUrl, leadHours, intervalSeconds, retentionDays, revision },
    } as const;
  }

  async save(raw: unknown) {
    const project = this.project;
    if (!project) throw new NotFoundException();
    const input = controls.safeParse(raw);
    if (!input.success) throw new BadRequestException();
    const { revision, ...options } = input.data;
    await this.db.$transaction(async (tx) => {
      const updated = await tx.neixConnectSettings.updateMany({
        where: { project, revision }, data: { ...options, revision: { increment: 1 }, nextRunAt: new Date() },
      });
      if (!updated.count) throw new ConflictException();
      if (!options.enabled) await tx.neixConnectSession.deleteMany({ where: { project } });
    });
    return this.snapshot();
  }
}

@Controller('admin/neix-connect')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
export class ConnectSettingsController {
  constructor(private readonly operator: ConnectOperator) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @RequirePermission('settings', 'view')
  get() { return this.operator.snapshot(); }

  @Patch()
  @Header('Cache-Control', 'no-store')
  @RequirePermission('settings', 'edit')
  save(@Body() body: unknown) { return this.operator.save(body); }
}

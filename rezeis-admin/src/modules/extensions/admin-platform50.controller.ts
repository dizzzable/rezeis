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
import { endpoints50, seal50 } from './platform-webhook50';
import { active35 } from './game35-shared';
import { sectionLayout60, approve60, checkedTargets60, control60, manager60, readApproval60, storeApproval60 } from './fullstack60';
import { chunk70, download70, export70, maximum70, restore70, upload70 } from './backup70';
import { filter90, inbox80, review80 } from './forms80';
import { stage80, reader80, export80, part80 } from './transfer80';
import { cancel50 } from './platform-data50';

const generation = z.int().positive();
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('configure'), generation, confirm: z.literal(true),
    quota: z.int().min(1).max(120), disabled: z.array(z.string().max(32)).max(96), endpoints: endpoints50, fullstack: approve60.optional() }),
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
      let checked: ReturnType<typeof checkedTargets60> | undefined;
      if (settings) {
        try { checked = checkedTargets60(spec.platform, settings, this.key); }
        catch { /* Leave access to diagnostics and explicit replacement, never to stale controls. */ }
      }
      const decision = checked?.grant;
      const destinations = checked?.destinations ?? [];
      const where = { installationId };
      const calls = await tx.extensionCall.aggregate({ where: { ...where,
        createdAt: { gte: new Date(Date.now() - 86_400_000) }, NOT: { token: { startsWith: 'checkout:' } },
      }, _count: true, _sum: { duration: true } });
      const wasm = await tx.extensionWasmUsage.findUnique({ where, select: { calls: true, peakPages: true, cpuMs: true, errors: true } });
      const deliveries = await tx.extensionDelivery.groupBy({ by: ['status'], where, _count: true });
      const recent = await tx.extensionDelivery.findMany({ where, orderBy: { createdAt: 'desc' }, take: 12,
        select: { event: true, route: true, status: true, attempts: true, createdAt: true } });
      return { generation: row.generation, ...(settings && !checked && { accessUnavailable: true }),
        ...(decision && { approval: { trust: decision.trust, hooks: decision.hooks,
          ...(decision.layout && { layout: decision.layout }), control: !!decision.sealed,
          maxRows: decision.maxRows, maxBytes: decision.maxBytes, tables: decision.tables, columns: decision.columns, routes: decision.routes } }),
        connectorExpiresAt: decision?.connectorExpiresAt, storage, destinations, integrations: decision?.origins ?? [], disabled: settings?.disabled ?? [],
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

  @Post('control')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async control(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = manager60.safeParse(body).data;
    if (!input || recovery()) reject();
    const { action, generation } = input;
    const metadata = { installationId: id, generation, requestId: input.id, operation: action };
    const grant = await this.db.$transaction(async tx => {
      await lockRegistry(tx, actor);
      const { spec, row } = await active35(tx, id, this.key);
      const app = spec.platform;
      if (row.generation !== generation || !row.grants.includes('fullstack.service') || !app?.fullstack?.service) reject();
      const p = await tx.extensionPlatform.findFirst({ where: { installationId: id, generation } });
      const { sealed } = readApproval60(app, p?.approval);
      if (!sealed) reject();
      await tx.adminAuditLog.create({ data: { adminUserId: actor.id, action: 'extensions.control.request', metadata } });
      return { sealed, appId: app.fullstack.service.id, version: app.fullstack.service.version };
    });
    const check = () => this.db.$transaction(async tx => {
      await lockRegistry(tx, actor);
      if (recovery()) return false;
      const decision = await tx.extensionPlatform.findFirst({ where: {
        installationId: id, generation,
        installation: { enabled: true, removed: false, generation, grants: { has: 'fullstack.service' } },
      }, select: { approval: true } });
      // Re-read the exact encrypted destination. An already resolved address
      // is no longer authorized after a control key or endpoint is revoked.
      return !!decision && !!decision.approval && typeof decision.approval === 'object' &&
        !Array.isArray(decision.approval) && decision.approval.sealed === grant.sealed;
    });
    try {
      const result = await control60(this.key, grant.sealed, { id: input.id, installationId: id, generation,
        action, appId: grant.appId, version: grant.version }, check);
      if (!await check()) reject();
      await this.db.adminAuditLog.create({ data: { adminUserId: actor.id, action: 'extensions.control.complete',
        metadata: { ...metadata, state: result.state, version: result.version } } });
      return result;
    } catch {
      await this.db.adminAuditLog.create({ data: { adminUserId: actor.id, action: 'extensions.control.unknown', metadata } });
      return reject();
    }
  }

  @Post('archive')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async archive(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = z.strictObject({ generation }).safeParse(body).data;
    if (!input || recovery()) reject();
    const owner = JSON.stringify([actor.id, actor.tokenVersion, id, input.generation]);
    const { stream, length } = await download70(owner, file => this.db.$transaction(async tx => {
      await lockRegistry(tx, actor);
      const { spec, row } = await game35(tx, id, this.key);
      if (!spec.platform || row.enabled || row.generation !== input.generation) reject();
      await tx.adminAuditLog.create({ data: { adminUserId: actor.id, action: 'extensions.platform.archive',
        metadata: { id, generation: input.generation } } });
      return export70(tx, id, this.key, file);
    }, { timeout: 240_000 })).catch(() => reject());
    return new StreamableFile(stream, { length, type: 'application/octet-stream',
      disposition: 'attachment; filename="extension.rzx70"' });
  }

  @Post('forms')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async submissions(@CurrentAdmin() actor:CurrentAdminInterface,@Param('id',ParseUUIDPipe) id:string,@Body() body:unknown) {
    const input=z.union([review80,filter90]).safeParse(body).data;
    if (!input||recovery()) reject();
    return this.db.$transaction(async tx=>{
      await lockRegistry(tx,actor);
      const {row,spec}=await active35(tx,id,this.key);
      const forms=spec.platform?.fullstack?.forms;
      if (!forms||!row.grants.includes('fullstack.forms')||row.generation!==input.generation||recovery()) reject();
      if ('page' in input) return inbox80(tx,this.key,id,row.generation,forms,input,actor.id);
      if ((input.state==='clarify') !== !!input.field) reject();
      if (!spec.sdk90 && input.state!=='accepted' && input.state!=='declined') reject();
      const [current]=await tx.$queryRaw<{reviewer:string|null; form:string; clarify:string|null}[]>`
        SELECT reviewer_id AS reviewer,form_id AS form,clarification AS clarify FROM extension_submissions80
        WHERE request_id=${input.requestId} AND installation_id=${id} AND generation=${row.generation}
        AND state='pending' AND created_at>now()-interval '30 days' FOR UPDATE`;
      if (!current) reject();
      if (current.reviewer && current.reviewer!==actor.id) {
        if (input.state!=='claim' || await tx.adminUser.findFirst({where:{id:current.reviewer,isActive:true,role:'DEV'}})) reject();
      }
      const {state}=input;
      if ((state==='release' && current.reviewer!==actor.id) ||
          (state==='accepted' && current.clarify) ||
          (state==='clarify' && (current.clarify || !forms.find(f=>f.id===current.form)?.fields.some(f=>f.name===input.field)))) reject();
      const changed=state==='claim'||state==='release'
        ? await tx.$executeRaw`UPDATE extension_submissions80 SET reviewer_id=${state==='claim'?actor.id:null} WHERE request_id=${input.requestId}`
        : state==='clarify'
          ? await tx.$executeRaw`UPDATE extension_submissions80 SET reviewer_id=${actor.id},clarification=${input.field} WHERE request_id=${input.requestId}`
          : await tx.$executeRaw`UPDATE extension_submissions80 SET state=${state},payload=NULL,clarification=NULL,reviewer_id=${actor.id}
            WHERE request_id=${input.requestId}`;
      if (!changed) reject();
      await tx.adminAuditLog.create({data:{adminUserId:actor.id,action:'extensions.forms.'+input.state,
        metadata:{installationId:id,generation:row.generation,request:input.requestId}}});
      return {ok:true};
    });
  }

  @Post('archive/download')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async download(@CurrentAdmin() actor:CurrentAdminInterface,@Param('id',ParseUUIDPipe) id:string,@Body() body:unknown) {
    const input=z.union([z.strictObject({generation}),z.strictObject({generation,token:z.uuid(),
      offset:z.int().nonnegative().max(maximum70)})]).safeParse(body).data;
    if (!input||recovery()) reject();
    const result=await this.db.$transaction(async tx=>{
      await lockRegistry(tx,actor);
      const where={id,generation:input.generation,enabled:false,removed:false};
      if(recovery()||!await tx.extensionInstallation.findFirst({where,select:{id:true}})) reject();
      const scope={actor,id,generation:input.generation};
      if ('token' in input) return part80(tx,this.key,scope,input.token,input.offset);
      if (!(await game35(tx,id,this.key)).spec.platform) reject();
      const snapshot=await export80(tx,this.key,scope);
      await tx.adminAuditLog.create({data:{adminUserId:actor.id,action:'extensions.platform.archive',
        metadata:{id,generation:input.generation,bytes:snapshot.total}}});
      return snapshot;
    },{timeout:240_000}).catch(()=>reject());
    return Buffer.isBuffer(result) ? new StreamableFile(result,{type:'application/octet-stream',length:result.length}):result;
  }

  @Post('archive/stage')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @UseInterceptors(UploadBudget, FileInterceptor('file', {
    limits: { files: 1, fields: 5, fieldSize: 64, fileSize: chunk70 + 1, parts: 7 },
  }))
  async stage(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown, @UploadedFile() part?: Express.Multer.File) {
    const input = z.strictObject({ generation: z.coerce.number().int().positive(),
      offset: z.coerce.number().int().nonnegative(), total: z.coerce.number().int().positive().max(maximum70),
      token: z.uuid().optional(), reset: z.literal('true').optional() }).safeParse(body).data;
    if (!input || !part?.buffer?.length || recovery()) reject();
    return this.db.$transaction(async tx => {
      await lockRegistry(tx, actor);
      const where = { id, enabled:false, removed:false, generation:input.generation };
      if (recovery() || !await tx.extensionInstallation.findFirst({ where, select:{ id:true } })) reject();
      if (!input.offset && !(await game35(tx,id,this.key)).spec.platform) reject();
      return stage80(tx,this.key,{ actor,id,generation:input.generation },{ ...input,reset:!!input.reset },part.buffer);
    }).catch(() => reject());
  }

  @Post('archive/apply')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  async commitArchive(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown) {
    const input = z.strictObject({ generation, token:z.uuid(), digest:z.hash('sha256'), confirm:z.literal(true) }).safeParse(body).data;
    if (!input || recovery()) reject();
    return this.db.$transaction(async tx => {
      await lockRegistry(tx,actor);
      const { spec,row } = await game35(tx,id,this.key);
      if (recovery() || row.enabled || row.generation!==input.generation || !spec.platform) reject();
      const reader = await reader80(tx,this.key,{actor,id,generation:input.generation},input.token);
      await restore70(tx,id,spec.platform.storage,this.key,reader);
      if (reader.fingerprint()!==input.digest || recovery()) reject();
      await tx.extensionInstallation.update({where:{id,generation:input.generation,enabled:false,removed:false},
        data:{generation:{increment:1}}});
      await cancel50(tx,id);
      await tx.$executeRaw`DELETE FROM extension_transfers80 WHERE token=${input.token}`;
      await tx.adminAuditLog.create({data:{adminUserId:actor.id,action:'extensions.platform.restore',
        metadata:{id,generation:input.generation,bytes:(await reader.stat()).size}}});
      return { applied:true, generation:input.generation+1 };
    },{timeout:240_000}).catch(() => reject());
  }

  @Post('archive/restore')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @UseInterceptors(UploadBudget, FileInterceptor('file', {
    limits: { files: 1, fields: 5, fieldSize: 64, fileSize: chunk70 + 1, parts: 7 },
  }))
  async upload(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown, @UploadedFile() part?: Express.Multer.File) {
    const input = z.strictObject({ generation: z.coerce.number().int().positive(), confirm: z.literal('true'),
      offset: z.coerce.number().int().nonnegative(), total: z.coerce.number().int().positive().max(maximum70),
      token: z.uuid().optional() }).safeParse(body).data;
    if (!input || !part?.buffer?.length || recovery()) reject();
    const owner = JSON.stringify([actor.id, actor.tokenVersion, id, input.generation]);
    const where = { id, generation: input.generation, enabled: false, removed: false };
    if (!await this.db.extensionInstallation.findFirst({ where, select: { id: true } })) reject();
    return upload70(owner, input, part.buffer, file => this.db.$transaction(async tx => {
      await lockRegistry(tx, actor);
      const { row, spec } = await game35(tx, id, this.key);
      if (recovery() || row.enabled || row.generation !== input.generation || !spec.platform) reject();
      await restore70(tx, id, spec.platform.storage, this.key, file);
      await tx.extensionInstallation.update({ where, data: { generation: { increment: 1 } } });
      await cancel50(tx, id);
      await tx.adminAuditLog.create({ data: { adminUserId: actor.id, action: 'extensions.platform.restore',
        metadata: { id, generation: input.generation, bytes: input.total } } });
    }, { timeout: 240_000 })).catch(() => reject());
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
          ...(input.fullstack && { trust: input.fullstack.trust, hooks: input.fullstack.hooks,
            ...(input.fullstack.integrations?.length && { integrations: input.fullstack.integrations.map(t => ({ alias: t.alias, host: new URL(t.url).hostname })) }),
            ...(input.fullstack.connectorMinutes && { connectorMinutes: input.fullstack.connectorMinutes }),
            ...(input.fullstack.layout && { layout: input.fullstack.layout }),
            control: !!input.fullstack.control?.length, maxRows: input.fullstack.maxRows, maxBytes: input.fullstack.maxBytes }),
          destinations: input.endpoints.map(t => ({ alias: t.alias, origin: new URL(t.url).origin })) }) };
      await tx.adminAuditLog.create({ data: { adminUserId: actor.id, action: 'extensions.platform.' + input.action, metadata } });
      if (input.action === 'export') return exportStorage50(tx, id, this.key);
      await tx.extensionInstallation.update({ where: { id }, data: { generation: next } });
      await cancel50(tx, id);
      if (input.action === 'configure') {
        const { routes } = spec.platform;
        if (!!input.fullstack !== !!spec.platform.fullstack) reject();
        const approval = input.fullstack ? storeApproval60(spec.platform, input.fullstack, this.key, id, next + 1) : undefined;
        if (approval) sectionLayout60(spec.platform, approval, spec.runtime!.placements);
        if ([...input.fullstack?.control ?? [], ...input.fullstack?.integrations ?? []].some(t => input.endpoints.some(d => d.secret === t.secret || d.url === t.url))) reject();
        const { disabled, endpoints, quota } = input;
        if (new Set(disabled).size !== disabled.length || disabled.some(d => !routes.some(r => r.name === d)) ||
          endpoints.some(t => !routes.some(r => r.webhook === t.alias && !disabled.includes(r.name)))) reject();
        // Keep the approved economy only for this exact, still-disabled revision.
        const policy = await tx.extensionGame.updateMany({ where: { ...where, generation: row.generation, activatedAt: null },
          data: { generation: next } });
        if (!policy.count) reject();
        await tx.extensionPlatform.create({ data: { ...where, generation: next + 1, disabled, quota, ...(approval && { approval }),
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

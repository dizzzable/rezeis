import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CurrentAdmin } from '../auth/decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard';
import { CurrentAdminInterface } from '../auth/interfaces/current-admin.interface';
import { RequirePermission } from '../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../rbac/guards/rbac.guard';
import { ExtensionPreviewGuard } from './admin-extensions.controller';
import { lockRegistry } from './extension-storage';
import { recovery } from './extension-operations';
import { activeJobs70,aliases70 } from './jobs70';
import { locked35,type Tx35 } from './game35-shared';
import { prepareDelivery90 } from './jobs70.service';
import { conflict90,currentGroup90,eventHealth90,group90,receipt90,saveGroup90,trace90,verifyReceipt90 } from './events90';

const read = z.strictObject({generation:z.coerce.number().int().positive(),revision:z.uuid(),eventId:z.uuid().optional()});
const review = z.strictObject({generation:z.int().positive(),revision:z.uuid(),eventId:z.uuid(),confirm:z.literal(true),
  action:z.enum(['received','retry']),receipt:receipt90});

@Controller('admin/extensions/installations/:id/events')
@UseGuards(AdminJwtAuthGuard,ExtensionPreviewGuard,RbacGuard)
@RequirePermission('settings','edit')
export class AdminEvents90Controller {
  constructor(private readonly db:PrismaService, private readonly config:ConfigService) {}
  private get key() { return this.config.getOrThrow<string>('REZEIS_CRYPT_KEY'); }

  private async auth(tx:Tx35,actor:CurrentAdminInterface,id:string,input:{generation:number;revision:string}){
    await lockRegistry(tx,actor);
    if(recovery()) conflict90();
    const {game,full}=await activeJobs70(tx,id,input.generation,this.key);
    await locked35(tx,game);
    const policy=await tx.extensionJobPolicy.findFirst({where:{installationId:id,generation:input.generation,revision:input.revision}});
    if(!policy) conflict90();
    aliases70(full,policy.kinds,policy.schedules);
    return policy;
  }

  @Get()
  @Header('Cache-Control','private, no-store')
  async status(@CurrentAdmin() actor:CurrentAdminInterface,@Param('id',ParseUUIDPipe) id:string,@Query() raw:unknown){
    const input=read.safeParse(raw).data;
    if(!input) conflict90();
    return this.db.$transaction(async tx=>{
      const policy=await this.auth(tx,actor,id,input);
      if(input.eventId) return trace90(tx,policy,input.eventId);
      return eventHealth90(tx,policy);
    });
  }

  @Post('policy')
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  async configure(@CurrentAdmin() actor:CurrentAdminInterface,@Param('id',ParseUUIDPipe) id:string,@Body() raw:unknown){
    const input=group90.safeParse(raw).data;
    if(!input) conflict90();
    return this.db.$transaction(async tx=>{
      const policy=await this.auth(tx,actor,id,input);
      const decision=randomUUID();
      await saveGroup90(tx,policy,this.key,decision,input);
      await tx.adminAuditLog.create({data:{adminUserId:actor.id,action:'extensions.events.configure',
        metadata:{installationId:id,generation:input.generation,revision:input.revision,decision,
          group:input.group,parallel:input.parallel,rate:input.rate,receipts:input.receipts}}});
      return {decision};
    });
  }

  @Post('receipt')
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  async reconcile(@CurrentAdmin() actor:CurrentAdminInterface,@Param('id',ParseUUIDPipe) id:string,@Body() raw:unknown){
    const input=review.safeParse(raw).data;
    if(!input || input.eventId!==input.receipt.id || (input.action==='retry')!==(input.receipt.outcome==='absent')) conflict90();
    return this.db.$transaction(async tx=>{
      const policy=await this.auth(tx,actor,id,input);
      if(!(await currentGroup90(tx,policy))?.receipts) conflict90();
      const now=new Date();
      const [last]=await tx.$queryRaw<{at:Date}[]>`
        SELECT at FROM extension_event_trace90 WHERE event_id=${input.eventId} AND installation_id=${id}
          AND generation=${input.generation} AND phase='failed' AND reason='unknown' ORDER BY seq DESC LIMIT 1`;
      if(!last) conflict90();
      // A temporary in-transaction lease allows the exact same proof, member,
      // expiry and eligibility fence as a normal delivery. Nothing is sent.
      const [job]=await tx.extensionJob.updateManyAndReturn({
        where:{id:input.eventId,installationId:id,generation:input.generation,revision:input.revision,
          state:'failed',reason:'unknown',expiresAt:{gt:now}},
        data:{state:'queued',reason:'verifying',nextAt:new Date(+now+60_000)},
      });
      if(!job || input.action==='retry' && job.attempts>=6) conflict90();
      const payload=await prepareDelivery90(tx,job,this.key,now);
      if(!payload || !verifyReceipt90(input.receipt,payload.target.secret,last.at,now)) conflict90();
      const digest=createHash('sha256').update(input.receipt.signature).digest('hex');
      await tx.$executeRaw`INSERT INTO extension_event_receipts90(id,installation_id,event_id,outcome)
        VALUES(${digest},${id},${job.id},${input.receipt.outcome})`;
      const state=input.action==='retry'?'queued':'sent';
      await tx.extensionJob.update({where:{id:job.id},data:{state,reason:input.action==='retry'?'retry-approved':'verified',
        nextAt:now}});
      await tx.adminAuditLog.create({data:{adminUserId:actor.id,action:'extensions.events.'+input.action,
        metadata:{installationId:id,generation:input.generation,eventId:job.id,attempt:job.attempts}}});
      return {state};
    },{timeout:10000}).catch(()=>conflict90());
  }
}

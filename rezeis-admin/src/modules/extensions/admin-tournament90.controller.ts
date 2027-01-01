import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { PrismaService } from '../../common/prisma/prisma.service';
import { CurrentAdmin } from '../auth/decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard';
import { CurrentAdminInterface } from '../auth/interfaces/current-admin.interface';
import { RequirePermission } from '../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../rbac/guards/rbac.guard';
import { ExtensionPreviewGuard } from './admin-extensions.controller';
import { lockRegistry } from './extension-storage';
import { awardCommand90, awardOperation90, awardView90, competition90, rejectAward90 } from './awards90';

@Controller('admin/extensions/installations/:id/tournament')
@UseGuards(AdminJwtAuthGuard,ExtensionPreviewGuard,RbacGuard)
@RequirePermission('settings','edit')
export class AdminTournament90Controller {
  constructor(private readonly db:PrismaService, private readonly config:ConfigService) {}
  private get key() { return this.config.getOrThrow<string>('REZEIS_CRYPT_KEY'); }

  @Get()
  @Header('Cache-Control','private, no-store')
  async status(@CurrentAdmin() actor:CurrentAdminInterface, @Param('id',ParseUUIDPipe) id:string,
    @Query('generation') raw:string) {
    const generation=z.coerce.number().int().positive().safeParse(raw).data;
    if(!generation) rejectAward90();
    return this.db.$transaction(async tx=>{
      await lockRegistry(tx,actor);
      return awardView90(tx,await competition90(tx,id,this.key,generation));
    },{timeout:10000});
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control','private, no-store')
  async change(@CurrentAdmin() actor:CurrentAdminInterface,@Param('id',ParseUUIDPipe) id:string,@Body() raw:unknown) {
    const cmd=awardCommand90.safeParse(raw).data;
    if(!cmd) rejectAward90();
    const fingerprint=createHash('sha256').update(JSON.stringify([id,actor.id,cmd])).digest('hex');
    return this.db.$transaction(async tx=>{
      await lockRegistry(tx,actor);
      const comp=await competition90(tx,id,this.key,cmd.generation);
      const [old]=await tx.$queryRaw<{fingerprint:string;outcome:string}[]>`
        SELECT fingerprint,outcome FROM extension_award_ops90 WHERE request_id=${cmd.requestId}`;
      if(old) {
        if(old.fingerprint!==fingerprint) rejectAward90();
        return {outcome:old.outcome,replay:true};
      }
      const outcome=await awardOperation90(tx,comp,cmd);
      const place='place' in cmd?cmd.place:null;
      await tx.$executeRaw`INSERT INTO extension_award_ops90(request_id,actor,fingerprint,installation_id,generation,season,action,place,outcome)
        VALUES(${cmd.requestId},${actor.id},${fingerprint},${id},${cmd.generation},${cmd.season},${cmd.action},${place},${outcome})`;
      await tx.adminAuditLog.create({data:{adminUserId:actor.id,action:'extensions.tournament.'+cmd.action,
        metadata:{installationId:id,generation:cmd.generation,season:cmd.season,requestId:cmd.requestId,place,outcome,
          ...(cmd.action==='configure' && {stock:cmd.stock,budget:cmd.budget,threshold:cmd.threshold})}}});
      return {outcome,replay:false};
    },{timeout:10000}).catch(()=>rejectAward90());
  }
}

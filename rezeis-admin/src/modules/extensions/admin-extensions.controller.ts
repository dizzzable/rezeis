import {
  Body, CallHandler, CanActivate, Controller, ExecutionContext, ForbiddenException, Get, Header,
  HttpCode, Injectable, NotFoundException, Param, ParseUUIDPipe, Post, Query, UploadedFile,
  NestInterceptor, ServiceUnavailableException, StreamableFile, UseGuards, UseInterceptors,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { finalize } from 'rxjs';

import { CurrentAdmin } from '../auth/decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard';
import { CurrentAdminInterface } from '../auth/interfaces/current-admin.interface';
import { RequirePermission } from '../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../rbac/guards/rbac.guard';
import { invalid } from './extension-package';
import { MAX_PACKAGE33 } from './package33';
import { ExtensionRegistryService } from './extension-registry.service';

@Injectable()
export class ExtensionPreviewGuard implements CanActivate {
  public constructor(private readonly config: ConfigService) {}

  public canActivate(context: ExecutionContext): boolean {
    if (this.config.get('REZEIS_EXTENSIONS_PREVIEW') !== true) throw new NotFoundException();
    const { user } = context.switchToHttp().getRequest<{ user?: CurrentAdminInterface }>();
    if (!user?.isActive || user.role !== UserRole.DEV || user.mustChangePassword) throw new ForbiddenException();
    return true;
  }
}

const Upload = FileInterceptor('file', {
  // Multer rejects the boundary itself. inspectPackage enforces the inclusive ceiling.
  limits: { files: 1, fields: 2, parts: 4, fieldSize: 128, fieldNameSize: 32, fileSize: MAX_PACKAGE33 + 1 },
});

// Bound concurrent in-memory multipart uploads before allocating their buffers.
let uploading = false;
@Injectable()
export class UploadBudget implements NestInterceptor {
  intercept(_ctx: ExecutionContext, next: CallHandler) {
    if (uploading) throw new ServiceUnavailableException({ code: 'EXTENSION_UPLOAD_BUSY' });
    uploading = true;
    return next.handle().pipe(finalize(() => { uploading = false; }));
  }
}

function archive(file?: Express.Multer.File): Buffer {
  if (!file?.buffer) invalid('file', 'MISSING');
  return file.buffer;
}

@ApiTags('admin/extensions')
@ApiBearerAuth('JWT')
@Controller('admin/extensions')
@UseGuards(AdminJwtAuthGuard, ExtensionPreviewGuard, RbacGuard)
@RequirePermission('settings', 'edit')
export class AdminExtensionsController {
  public constructor(private readonly registry: ExtensionRegistryService) {}

  @Get('limits')
  @Header('Cache-Control', 'private, no-store')
  public limits() {
    return this.registry.limits();
  }

  @Post('limits')
  @HttpCode(200)
  public setLimits(@CurrentAdmin() actor: CurrentAdminInterface, @Body() body: unknown) {
    return this.registry.setLimits(actor, body);
  }

  @Get('installations/:id/assets')
  @Header('Cache-Control', 'private, no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Cross-Origin-Resource-Policy', 'same-origin')
  public async asset(@Param('id', ParseUUIDPipe) id: string, @Query() query: unknown) {
    const file = await this.registry.adminAsset(id, query);
    return new StreamableFile(file.bytes, { type: file.mime, length: file.bytes.length });
  }

  @Get('developer-snapshot')
  @Header('Cache-Control', 'private, no-store')
  public snapshot90(@CurrentAdmin() actor: CurrentAdminInterface) {
    return this.registry.developerSnapshot(actor);
  }

  @Post('developer-snapshot')
  @Header('Cache-Control', 'private, no-store')
  public scope90(@CurrentAdmin() actor: CurrentAdminInterface, @Body() input: unknown) {
    return this.registry.developerSnapshot(actor,input);
  }

  @Get('diagnostics')
  @Header('Cache-Control', 'private, no-store')
  public diagnostics(@Query('panelVersion') panelVersion?: string) {
    return this.registry.diagnostics(panelVersion);
  }

  @Get('installations/:id/versions')
  @Header('Cache-Control', 'private, no-store')
  public versions(@Param('id', ParseUUIDPipe) id: string, @Query('offset') offset?: string) {
    return this.registry.versions(id, offset);
  }

  @Get('fullstack-bot-links')
  @Header('Cache-Control', 'private, no-store')
  public fullstackBotLinks() {
    return this.registry.botLinks60();
  }

  @Get('fullstack-launches')
  @Header('Cache-Control', 'private, no-store')
  public fullstackLaunches() {
    return this.registry.launches60();
  }

  @Get('installations')
  @Header('Cache-Control', 'no-store')
  public list() {
    return this.registry.list();
  }

  @Get('installations/:id')
  @Header('Cache-Control', 'no-store')
  public detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.registry.detail(id);
  }

  @Get('placements/:slot')
  @Header('Cache-Control', 'no-store')
  public placement(@Param('slot') slot: string, @CurrentAdmin() actor: CurrentAdminInterface) {
    return this.registry.placement(slot, undefined, actor);
  }

  @Get('installations/:id/report')
  @Header('Cache-Control', 'private, no-store')
  public report(@Param('id', ParseUUIDPipe) id: string) {
    return this.registry.tabReport(id);
  }

  @Post('installations/:id/events')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public event(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.registry.adminEvent(actor, id, body);
  }

  @Get('dashboard')
  @Header('Cache-Control', 'no-store')
  public dashboard() {
    return this.registry.dashboard();
  }

  @Post('installations/:id/try')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public previewCompute(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.registry.calculate(id, body, 'preview');
  }

  @Post('dashboard/:id/compute')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public dashboardCompute(@Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.registry.calculate(id, body, 'dashboard');
  }

  @Post('installations/:id/trial')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  @UseInterceptors(UploadBudget, FileInterceptor('file', {
    limits:{files:1,fields:3,parts:5,fieldSize:128,fieldNameSize:32,fileSize:MAX_PACKAGE33+1},
  }))
  public trial(@CurrentAdmin() actor:CurrentAdminInterface, @Param('id',ParseUUIDPipe) id:string,
    @Body() body:unknown, @UploadedFile() file?:Express.Multer.File) {
    return this.registry.trial(actor,id,body,file && archive(file));
  }

  @Post('inspect')
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(UploadBudget, Upload)
  public inspect(@CurrentAdmin() actor: CurrentAdminInterface, @UploadedFile() file?: Express.Multer.File) {
    return this.registry.inspect(actor, archive(file));
  }

  @Post('installations')
  @HttpCode(200)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(UploadBudget, Upload)
  public confirm(
    @CurrentAdmin() actor: CurrentAdminInterface,
    @Body() body: unknown,
    @UploadedFile() file?: Express.Multer.File,
  ) {
    return this.registry.confirm(actor, archive(file), body);
  }

  @Post('installations/:id/commands')
  @HttpCode(200)
  public command(
    @CurrentAdmin() actor: CurrentAdminInterface,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
  ) {
    return this.registry.command(actor, id, body);
  }
}

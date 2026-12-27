import {
  Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Post, Query, UseGuards,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentAdmin } from '../auth/decorators/current-admin.decorator';
import { RequireStepUp } from '../auth/decorators/require-step-up.decorator';
import { AdminJwtAuthGuard } from '../auth/guards/admin-jwt-auth.guard';
import { StepUpGuard } from '../auth/guards/step-up.guard';
import { CurrentAdminInterface } from '../auth/interfaces/current-admin.interface';
import { RequirePermission } from '../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../rbac/guards/rbac.guard';
import { ExtensionPreviewGuard } from './admin-extensions.controller';
import { validate } from './extension-package';
import { HOT_LIMIT } from './hot-package';
import { HotRegistry } from './hot-registry';

const archive = z.string().min(100).max(HOT_LIMIT * 4 / 3).regex(/^[A-Za-z0-9+/]+={0,2}$/)
  .refine(value => Buffer.from(value,'base64').toString('base64') === value);
const step = { confirmPassword: z.string().optional(), confirmCode: z.string().optional() };

@Controller('admin/extensions/hot')
@UseGuards(AdminJwtAuthGuard, ExtensionPreviewGuard, RbacGuard, StepUpGuard)
@RequirePermission('settings', 'edit')
export class HotController {
  constructor(private readonly hot: HotRegistry) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@CurrentAdmin() actor: CurrentAdminInterface) {
    return this.hot.available() ? { items: await this.hot.list(actor), recovery: this.hot.paused() } : null;
  }

  @Get(':id/versions')
  @Header('Cache-Control', 'private, no-store')
  versions(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string,
    @Query('offset') offset?: string) {
    return this.hot.versions(actor, id, offset);
  }

  @Post('inspect')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  inspect(@CurrentAdmin() actor: CurrentAdminInterface, @Body() input: unknown) {
    const { file } = validate(z.strictObject({ file: archive }), input, 'package');
    return this.hot.inspect(actor, Buffer.from(file,'base64'));
  }

  @Post('install')
  @HttpCode(200)
  @RequireStepUp()
  @Header('Cache-Control', 'private, no-store')
  install(@CurrentAdmin() actor: CurrentAdminInterface, @Body() input: unknown) {
    const { file, approval } = validate(z.strictObject({ file: archive, approval: z.unknown(), ...step }), input, 'package');
    return this.hot.install(actor, Buffer.from(file,'base64'), approval);
  }

  @Post(':id/command')
  @HttpCode(200)
  @RequireStepUp()
  @Header('Cache-Control', 'private, no-store')
  change(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string, @Body() input: unknown) {
    const { command } = validate(z.strictObject({ command:z.unknown(), ...step }), input, 'body');
    return this.hot.command(actor, id, command);
  }

  @Post(':id/read')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  read(@CurrentAdmin() actor: CurrentAdminInterface, @Param('id', ParseUUIDPipe) id: string, @Body() input: unknown) {
    return this.hot.read(actor, id, input);
  }
}

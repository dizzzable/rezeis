import { Body, Controller, Get, Header, Headers, HttpCode, Param, Post, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';

import { InternalAdminAuthGuard } from '../auth/guards/internal-admin-auth.guard';
import type { HeaderBag } from '../reiwa-peers/reiwa-client-headers';
import { ExtensionRegistryService } from './extension-registry.service';

@Controller('internal/extensions')
@UseGuards(InternalAdminAuthGuard)
@SkipThrottle()
export class InternalExtensionsController {
  public constructor(private readonly registry: ExtensionRegistryService) {}

  @Post('asset')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public asset(@Headers() headers: HeaderBag, @Body() body: unknown) {
    return this.registry.cabinetAsset(headers, body);
  }

  @Post('tabs')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public tabs(@Headers() headers: HeaderBag, @Body() body: unknown) {
    return this.registry.tabs(headers, body);
  }

  @Post('profile/compute')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public profileCompute(@Headers() headers: HeaderBag, @Body() body: unknown) {
    return this.registry.profileCompute(headers, body);
  }

  @Post('profile/flow')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public flow(@Headers() headers: HeaderBag, @Body() body: unknown) {
    return this.registry.flow(headers, body);
  }

  @Post('profile/points')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  public profilePoints(@Headers() headers: HeaderBag, @Body() body: unknown) {
    return this.registry.profilePoints(headers, body);
  }

  @Get('placements/:slot')
  @Header('Cache-Control', 'no-store')
  public placement(@Param('slot') slot: string, @Headers() headers: HeaderBag) {
    return this.registry.placement(slot, headers);
  }

  @Get('profile')
  @Header('Cache-Control', 'no-store')
  public profile(@Headers() headers: HeaderBag) {
    return this.registry.profile(headers);
  }
}

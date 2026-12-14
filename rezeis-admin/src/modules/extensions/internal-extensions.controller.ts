import { Controller, Get, Header, Headers, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';

import { InternalAdminAuthGuard } from '../auth/guards/internal-admin-auth.guard';
import type { HeaderBag } from '../reiwa-peers/reiwa-client-headers';
import { ExtensionRegistryService } from './extension-registry.service';

@Controller('internal/extensions')
@UseGuards(InternalAdminAuthGuard)
@SkipThrottle()
export class InternalExtensionsController {
  public constructor(private readonly registry: ExtensionRegistryService) {}

  @Get('profile')
  @Header('Cache-Control', 'no-store')
  public profile(@Headers() headers: HeaderBag) {
    return this.registry.profile(headers);
  }
}

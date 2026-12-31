import { Body, Controller, Header, Headers, HttpCode, Post, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { InternalAdminAuthGuard } from '../auth/guards/internal-admin-auth.guard';
import type { HeaderBag } from '../reiwa-peers/reiwa-client-headers';
import { Game35Service } from './game35.service';

@Controller('internal/extensions/profile')
@UseGuards(InternalAdminAuthGuard)
@SkipThrottle()
export class InternalGame35Controller {
  constructor(private readonly games: Game35Service) {}

  @Post('platform')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  platform(@Headers() headers: HeaderBag, @Body() body: unknown) {
    return this.games.platform(headers, body);
  }

  @Post('game')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  play(@Headers() headers: HeaderBag, @Body() body: unknown) {
    return this.games.play(headers, body);
  }
}

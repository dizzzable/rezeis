import { Controller, Get, UseGuards } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { InternalAdminAuthGuard } from '../../auth/guards/internal-admin-auth.guard';
import { AiConfigService } from '../services/ai-config.service';
import { AiInstructionService } from '../services/ai-instruction.service';

/**
 * NO CALLER TODAY (checked 06.12.2026). The cabinet declares a client for
 * both routes (`reiwa` `src/infrastructure/admin-client/namespaces/ai-config.ts`,
 * created in `admin-client.ts`) and nothing in `reiwa` calls it: the cabinet's
 * AI chat was retired, and neither the cabinet nor the bot shows instructions.
 * The instructions are read in-process by the ticket assistant
 * (`SupportAiResponderService`) and the panel's sandbox (`AiChatService`).
 * Kept, not removed, because the cabinet client still compiles against it; the
 * panel's «AI-Support» copy says plainly that customers never see this text
 * directly. Note what `settings` hands out — the DECRYPTED provider key — before
 * wiring a caller to it.
 */
@Controller('internal/ai-config')
@UseGuards(InternalAdminAuthGuard)
// NOT THROTTLED PER ADDRESS. Every call here comes from the cabinet’s
// backend — one address, on behalf of every customer at once — so the global
// 600/minute per-IP limit was 600 requests a minute for the whole customer
// base together, and past it the cabinet stopped working for everybody. The
// argument in full, including why a per-address limit protects nothing on a
// route behind `InternalAdminAuthGuard`, is on
// `src/modules/user-hints/controllers/internal-user-hints.controller.ts`.
@SkipThrottle()
export class InternalAiConfigController {
  public constructor(
    private readonly aiConfigService: AiConfigService,
    private readonly aiInstructionService: AiInstructionService,
  ) {}

  @Get('settings')
  async getSettings() {
    return this.aiConfigService.getSettings();
  }

  @Get('instructions')
  async getPublicInstructions() {
    return this.aiInstructionService.getPublicInstructions();
  }
}

import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { PrismaModule } from '../../common/prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { AiConfigService } from './services/ai-config.service';
import { AiInstructionService } from './services/ai-instruction.service';
import { AiLearningService } from './services/ai-learning.service';
import { AdminAiConfigController } from './controllers/admin-ai-config.controller';
import { AdminAiInstructionController } from './controllers/admin-ai-instruction.controller';

@Module({
  imports: [PrismaModule, AuthModule, HttpModule],
  providers: [AiConfigService, AiInstructionService, AiLearningService],
  // No `internal/*` controller: the cabinet's `internal/ai-config` reads had no
  // caller and handed the DECRYPTED provider key to any internal-token holder,
  // so they were deleted (`test/internal-ai-config-route-removed.spec.ts`).
  // The key and the instructions are read in-process by the ticket assistant
  // and the panel's sandbox; nothing outside the panel needs them.
  controllers: [AdminAiConfigController, AdminAiInstructionController],
  exports: [AiConfigService, AiInstructionService],
})
export class AiConfigModule {}

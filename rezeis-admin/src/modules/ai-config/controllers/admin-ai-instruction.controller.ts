import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
  Req,
} from '@nestjs/common';
import { Request } from 'express';
import { CurrentAdmin } from '../../auth/decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import type { CurrentAdminInterface } from '../../auth/interfaces/current-admin.interface';
import { extractRequestMetadata } from '../../auth/utils/request-metadata.util';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { AiInstructionService, type KnowledgeImportResult } from '../services/ai-instruction.service';
import { CreateAiInstructionDto, UpdateAiInstructionDto } from '../dto/ai-instruction.dto';

@Controller('admin/ai-instructions')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
@RequirePermission('settings', 'edit')
export class AdminAiInstructionController {
  public constructor(private readonly aiInstructionService: AiInstructionService) {}

  @Get()
  async listAll() {
    return this.aiInstructionService.listAll();
  }

  @Post()
  async create(@Body() dto: CreateAiInstructionDto) {
    return this.aiInstructionService.create(dto);
  }

  /**
   * «Импортировать недостающие»: the shipped `knowledge/` files whose slug is
   * not in the table, added as drafts. Existing entries — the operator's —
   * are never overwritten or deleted. Same gate as every route here (the
   * class's `settings:edit`), and an audit row per run.
   */
  @Post('import-missing')
  @HttpCode(HttpStatus.OK)
  async importMissing(
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() request: Request,
  ): Promise<KnowledgeImportResult> {
    return this.aiInstructionService.importMissing({
      currentAdmin,
      requestMetadata: extractRequestMetadata(request),
    });
  }

  @Patch(':id')
  async update(@Param('id') id: string, @Body() dto: UpdateAiInstructionDto) {
    return this.aiInstructionService.update(id, dto);
  }

  @Delete(':id')
  async delete(@Param('id') id: string) {
    await this.aiInstructionService.delete(id);
    return { success: true };
  }
}

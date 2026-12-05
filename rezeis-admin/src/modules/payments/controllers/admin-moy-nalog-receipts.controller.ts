import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import {
  MoyNalogQueueJobInterface,
  MoyNalogQueueService,
  MoyNalogQueueStateInterface,
} from '../services/moy-nalog-queue.service';

/** How many failed receipts the screen asks for at once. */
class MoyNalogQueueQueryDto {
  @IsOptional()
  @Type((): NumberConstructor => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  public limit?: number;
}

/**
 * «Платежи» → «Чеки»: the «Мой налог» receipt queue.
 *
 * Receipts are filed asynchronously and best-effort — the subscription is
 * delivered whether the tax service answers or not — so a failure used to be
 * one `logger` line inside a processor and a job retained in Redis. Nobody
 * learned that a shop was behind on receipts, which is a tax problem rather
 * than an inconvenience.
 *
 * `payments:view` reads, `payments:edit` re-runs: retrying changes nothing
 * about the money or the receipt that exists — it asks the tax service again
 * with the same payload, and the processor skips a receipt that is already
 * filed.
 */
@Controller('admin/payments/moy-nalog')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
export class AdminMoyNalogReceiptsController {
  public constructor(private readonly moyNalogQueueService: MoyNalogQueueService) {}

  @Get('queue')
  @RequirePermission('payments', 'view')
  public async readQueue(@Query() query: MoyNalogQueueQueryDto): Promise<MoyNalogQueueStateInterface> {
    return this.moyNalogQueueService.readState(query.limit);
  }

  @Post('queue/:jobId/retry')
  @RequirePermission('payments', 'edit')
  @HttpCode(HttpStatus.OK)
  public async retryJob(@Param('jobId') jobId: string): Promise<MoyNalogQueueJobInterface> {
    return this.moyNalogQueueService.retryFailed(jobId);
  }
}

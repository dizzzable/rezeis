import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';
import { Prisma } from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { QueueMaintenanceService } from '../../../common/queue/queue-maintenance.service';
import { CurrentAdmin } from '../../auth/decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { CurrentAdminInterface } from '../../auth/interfaces/current-admin.interface';
import { extractRequestMetadata } from '../../auth/utils/request-metadata.util';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import {
  MigrationsStatusService,
  type MigrationsStatusView,
} from '../services/migrations-status.service';

/**
 * Operational surfaces that had no route at all.
 *
 * Both actions already existed in code and were unreachable:
 *   - `QueueMaintenanceService.cleanAll` was documented "can be called from
 *     admin API" and no controller ever called it;
 *   - the Prisma migration ledger was read only by the container entrypoint's
 *     shell, so an operator diagnosing a refused boot used `docker logs`.
 *
 * Permissions reuse `system_logs`: this is exactly the audience that already
 * reads the panel's own process state (the log page lives beside these cards),
 * and a dedicated `system` resource would be a new grant nobody holds. Editing
 * the log floor (`system_logs:edit`) is the closest existing "may operate the
 * panel's runtime" action, and it is what the queue clean costs.
 */
@ApiTags('admin/system-maintenance')
@ApiBearerAuth('JWT')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
@Controller('admin/system-maintenance')
export class AdminSystemMaintenanceController {
  public constructor(
    private readonly queueMaintenance: QueueMaintenanceService,
    private readonly migrationsStatus: MigrationsStatusService,
    private readonly prismaService: PrismaService,
  ) {}

  /**
   * Remove finished/failed BullMQ jobs past retention, on demand.
   *
   * The same sweep already runs every six hours in the worker; this is the
   * manual trigger the service's comment promised and nobody could press.
   */
  @Post('queues/clean')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('system_logs', 'edit')
  @ApiOperation({ summary: 'Cleans completed/failed jobs of the maintenance queues now' })
  public async cleanQueues(
    @CurrentAdmin() admin: CurrentAdminInterface,
    @Req() request: Request,
  ): Promise<{
    queues: Record<string, { completed: number; failed: number }>;
    completedRemoved: number;
    failedRemoved: number;
  }> {
    const queues = await this.queueMaintenance.cleanAll();
    const totals = Object.values(queues).reduce(
      (sum, counts) => ({
        completedRemoved: sum.completedRemoved + counts.completed,
        failedRemoved: sum.failedRemoved + counts.failed,
      }),
      { completedRemoved: 0, failedRemoved: 0 },
    );
    await this.audit(admin, request, 'system.queues_cleaned', {
      queues,
      ...totals,
    });
    return { queues, ...totals };
  }

  /** The Prisma migration ledger: what ran, when, and what is unfinished. */
  @Get('migrations')
  @RequirePermission('system_logs', 'view')
  @ApiOperation({ summary: 'Lists applied and failed Prisma migrations from _prisma_migrations' })
  public getMigrations(): Promise<MigrationsStatusView> {
    return this.migrationsStatus.getStatus();
  }

  private async audit(
    admin: CurrentAdminInterface,
    request: Request,
    action: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    const requestMetadata = extractRequestMetadata(request);
    await this.prismaService.adminAuditLog.create({
      data: {
        action,
        ipAddress: requestMetadata.remoteAddress,
        userAgent: requestMetadata.userAgent,
        metadata: { requestId: requestMetadata.requestId, ...metadata } as Prisma.InputJsonObject,
        adminUser: { connect: { id: admin.id } },
      },
    });
  }
}

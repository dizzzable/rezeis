import { Module } from '@nestjs/common';

import { AdminSystemMaintenanceController } from './controllers/admin-system-maintenance.controller';
import { MigrationsStatusService } from './services/migrations-status.service';

/**
 * Operator surfaces over the panel's own runtime: on-demand queue cleanup
 * (`QueueMaintenanceService.cleanAll`) and the Prisma migration ledger.
 *
 * `PrismaService` comes from the global `PrismaModule`, and
 * `QueueMaintenanceService` from the global `QueueModule` — nothing is imported
 * here on purpose, so this module adds no wiring to the queue registrations.
 */
@Module({
  controllers: [AdminSystemMaintenanceController],
  providers: [MigrationsStatusService],
})
export class SystemMaintenanceModule {}

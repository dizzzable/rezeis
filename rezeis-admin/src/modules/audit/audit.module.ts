import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { AdminAuditController } from './controllers/admin-audit.controller';
import { AdminLoginAttemptsController } from './controllers/admin-login-attempts.controller';
import { AuditService } from './services/audit.service';

/**
 * Read-only admin audit log module.
 */
@Module({
  imports: [AuthModule],
  controllers: [AdminAuditController, AdminLoginAttemptsController],
  providers: [AuditService],
  exports: [AuditService],
})
export class AuditModule {}

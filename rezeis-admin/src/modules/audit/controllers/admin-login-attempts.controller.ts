import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';

import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import { ListLoginAttemptsQueryDto } from '../dto/list-login-attempts.dto';
import { AuditService, LoginAttemptListResult } from '../services/audit.service';

/**
 * Read-only sign-in attempts log for the «Входы» tab of the audit page.
 *
 * Gated on `audit:view`: the rows carry logins, source addresses and user
 * agents, i.e. the same class of data as the audit log itself. There is no
 * write route — the rows are produced by the sign-in paths, never by an
 * operator.
 */
@ApiTags('admin/login-attempts')
@ApiBearerAuth('JWT')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
@Controller('admin/login-attempts')
export class AdminLoginAttemptsController {
  public constructor(private readonly auditService: AuditService) {}

  @Get()
  @RequirePermission('audit', 'view')
  @ApiOperation({ summary: 'Lists admin sign-in attempts (successes and failures)' })
  @ApiOkResponse({ description: 'Cursor-paginated attempt rows' })
  public list(@Query() query: ListLoginAttemptsQueryDto): Promise<LoginAttemptListResult> {
    return this.auditService.listLoginAttempts(query);
  }
}

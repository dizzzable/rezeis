import {
  Body,
  Controller,
  Get,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean } from 'class-validator';
import { Request } from 'express';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { CurrentAdmin } from '../../auth/decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { CurrentAdminInterface } from '../../auth/interfaces/current-admin.interface';
import { extractRequestMetadata } from '../../auth/utils/request-metadata.util';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import { AdminSecurityPolicyService } from '../services/admin-security-policy.service';

export interface AdminSecurityPolicyResponse {
  readonly requireTwoFactor: boolean;
}

class UpdateAdminSecurityPolicyDto {
  @IsBoolean()
  public readonly requireTwoFactor!: boolean;
}

/**
 * Panel-wide authentication policy.
 *
 * `GET` is readable by every authenticated admin, deliberately: the "create
 * admin" dialog has to be able to say «политика требует 2FA» to the operator
 * who is about to mint an account, and that operator may hold only
 * `admins:create`. It leaks nothing — a boolean describing the panel's own
 * rules.
 *
 * `PUT` changes the security posture of every account, so it is gated on
 * `settings:edit` (the same resource the settings hub uses) and audited with
 * the acting login.
 */
@ApiTags('admin/security-policy')
@ApiBearerAuth('JWT')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
@Controller('admin/security-policy')
export class AdminSecurityPolicyController {
  public constructor(
    private readonly securityPolicyService: AdminSecurityPolicyService,
    private readonly prismaService: PrismaService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Reads the panel-wide admin authentication policy' })
  public async getPolicy(): Promise<AdminSecurityPolicyResponse> {
    return {
      requireTwoFactor: await this.securityPolicyService.isTwoFactorRequired(),
    };
  }

  @Put()
  @RequirePermission('settings', 'edit')
  @ApiOperation({ summary: 'Updates the panel-wide admin authentication policy' })
  public async updatePolicy(
    @Body() dto: UpdateAdminSecurityPolicyDto,
    @CurrentAdmin() currentAdmin: CurrentAdminInterface,
    @Req() request: Request,
  ): Promise<AdminSecurityPolicyResponse> {
    const requireTwoFactor = await this.securityPolicyService.setTwoFactorRequired(
      dto.requireTwoFactor,
    );
    const metadata = extractRequestMetadata(request);
    await this.prismaService.adminAuditLog.create({
      data: {
        action: 'admin.security_policy.updated',
        ipAddress: metadata.remoteAddress,
        userAgent: metadata.userAgent,
        metadata: {
          requestId: metadata.requestId,
          actorLogin: currentAdmin.login,
          requireTwoFactor,
        },
        adminUser: { connect: { id: currentAdmin.id } },
      },
    });
    return { requireTwoFactor };
  }
}

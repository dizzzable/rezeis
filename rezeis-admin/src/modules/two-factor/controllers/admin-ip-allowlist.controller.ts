import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Request } from 'express';

import { CurrentAdmin } from '../../auth/decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { CurrentAdminInterface } from '../../auth/interfaces/current-admin.interface';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import {
  CreateAllowlistEntryDto,
  UpdateAllowlistEntryDto,
} from '../dto/two-factor.dto';
import { extractClientIp } from '../guards/admin-ip-allowlist.guard';
import { AdminIpAllowlistService } from '../services/admin-ip-allowlist.service';

/** What the page needs to render the banner without guessing. */
interface AdminIpAllowlistListResponse {
  readonly items: Awaited<ReturnType<AdminIpAllowlistService['list']>>;
  readonly total: number;
  /**
   * The address this request came from.
   *
   * The first active entry turns the allowlist ON for every admin, so the
   * operator's own IP is the one value the form cannot be used safely without.
   * The page promised to highlight it in its banner and had no field to
   * highlight: the response carried only `{items, total}`.
   */
  readonly clientIp: string | null;
}

/**
 * Admin IP Allowlist controller.
 *
 * Permission model
 *   - Tied to the `admins` RBAC resource (closest existing match for
 *     "control panel access policy"). DEV admins always pass.
 */
@ApiTags('admin/ip-allowlist')
@ApiBearerAuth('JWT')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
@Controller('admin/ip-allowlist')
export class AdminIpAllowlistController {
  public constructor(private readonly allowlistService: AdminIpAllowlistService) {}

  @Get()
  @RequirePermission('admins', 'view')
  @ApiOperation({ summary: 'Lists allowlist entries together with the caller IP' })
  public async list(@Req() request: Request): Promise<AdminIpAllowlistListResponse> {
    const entries = await this.allowlistService.list();
    return {
      items: entries,
      total: entries.length,
      clientIp: extractClientIp(request),
    };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequirePermission('admins', 'edit')
  @ApiOperation({ summary: 'Adds an IP / CIDR to the allowlist' })
  public create(
    @Body() dto: CreateAllowlistEntryDto,
    @CurrentAdmin() admin: CurrentAdminInterface,
  ) {
    return this.allowlistService.create({
      address: dto.address,
      label: dto.label ?? '',
      isActive: dto.isActive ?? true,
      createdById: admin.id,
    });
  }

  @Patch(':id')
  @RequirePermission('admins', 'edit')
  @ApiOperation({ summary: 'Updates an allowlist entry' })
  public update(@Param('id') id: string, @Body() dto: UpdateAllowlistEntryDto) {
    return this.allowlistService.update(id, dto);
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('admins', 'delete')
  @ApiOperation({ summary: 'Removes an allowlist entry' })
  public delete(@Param('id') id: string) {
    return this.allowlistService.delete(id);
  }
}

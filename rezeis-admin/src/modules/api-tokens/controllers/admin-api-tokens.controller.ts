import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { CurrentAdmin } from '../../auth/decorators/current-admin.decorator';
import { RequireStepUp } from '../../auth/decorators/require-step-up.decorator';
import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { StepUpGuard } from '../../auth/guards/step-up.guard';
import { CurrentAdminInterface } from '../../auth/interfaces/current-admin.interface';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import {
  ApiTokenCreateResultInterface,
  ApiTokenListItemInterface,
  ApiTokensService,
} from '../services/api-tokens.service';

import { IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

import {
  API_TOKEN_TTL_DAYS_MAX,
  API_TOKEN_TTL_DAYS_MIN,
} from '../../auth/constants/api-token-auth.constants';

class CreateApiTokenDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  public name!: string;

  /**
   * Optional lifetime in days. Omitted means the historical 180; the server
   * clamps into `API_TOKEN_TTL_DAYS_MIN`..`API_TOKEN_TTL_DAYS_MAX` regardless,
   * so a hand-written request cannot ask for a 20-year credential.
   */
  @IsOptional()
  @IsInt()
  @Min(API_TOKEN_TTL_DAYS_MIN)
  @Max(API_TOKEN_TTL_DAYS_MAX)
  public expiresInDays?: number;

  /**
   * Step-up credential of the actor — see `StepUpGuard`. An API token is a
   * credential for every `/api/internal/*` route and outlives the session that
   * minted it, so it belongs to the same class as a password reset.
   */
  @IsOptional()
  @IsString()
  @MaxLength(200)
  public confirmPassword?: string;

  @IsOptional()
  @IsString()
  @MinLength(6)
  @MaxLength(20)
  public confirmCode?: string;
}

@ApiTags('admin/api-tokens')
@ApiBearerAuth('JWT')
@UseGuards(AdminJwtAuthGuard, RbacGuard, StepUpGuard)
@Controller('admin/api-tokens')
export class AdminApiTokensController {
  public constructor(private readonly apiTokensService: ApiTokensService) {}

  @Get()
  @RequirePermission('api_tokens', 'view')
  @ApiOperation({ summary: 'List all API tokens (without full token values)' })
  public list(): Promise<readonly ApiTokenListItemInterface[]> {
    return this.apiTokensService.list();
  }

  @Post()
  @RequirePermission('api_tokens', 'create')
  @RequireStepUp()
  @ApiOperation({ summary: 'Create a new named API token' })
  public create(
    @Body() dto: CreateApiTokenDto,
    @CurrentAdmin() admin: CurrentAdminInterface,
  ): Promise<ApiTokenCreateResultInterface> {
    return this.apiTokensService.create({
      name: dto.name,
      createdBy: admin.id,
      ttlDays: dto.expiresInDays,
      audit: { id: admin.id, login: admin.login },
    });
  }

  @Delete(':tokenId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('api_tokens', 'delete')
  @ApiOperation({ summary: 'Revoke (delete) an API token' })
  public async delete(
    @Param('tokenId') tokenId: string,
    @CurrentAdmin() admin: CurrentAdminInterface,
  ): Promise<void> {
    await this.apiTokensService.delete(tokenId, { id: admin.id, login: admin.login });
  }
}

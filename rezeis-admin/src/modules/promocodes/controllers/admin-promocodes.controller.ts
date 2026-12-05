import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { CurrentAdmin } from '../../auth/decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { CurrentAdminInterface } from '../../auth/interfaces/current-admin.interface';
import { buildUserReferenceWhere } from '../../internal-user/utils/user-reference.util';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import { ApplyPromocodeByCodeDto } from '../dto/apply-promocode-by-code.dto';
import { CreatePromocodeDto } from '../dto/create-promocode.dto';
import { ListPromocodeActivationsQueryDto } from '../dto/list-promocode-activations-query.dto';
import { UpdatePromocodeDto } from '../dto/update-promocode.dto';
import {
  PromocodeActivationInterface,
  PromocodeActivationResultInterface,
  PromocodeInterface,
} from '../interfaces/promocode.interface';
import { PromocodeLifecycleService } from '../services/promocode-lifecycle.service';
import { PromocodePortalService } from '../services/promocode-portal.service';

interface PromocodeActivationListResponse {
  readonly entries: readonly PromocodeActivationInterface[];
  readonly total: number;
}

@ApiTags('admin/promocodes')
@ApiBearerAuth('JWT')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
@RequirePermission('promocodes', 'view')
@Controller('admin/promocodes')
export class AdminPromocodesController {
  public constructor(
    private readonly lifecycleService: PromocodeLifecycleService,
    private readonly portalService: PromocodePortalService,
    private readonly prismaService: PrismaService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'List promocodes (newest first)' })
  public list(): Promise<readonly PromocodeInterface[]> {
    return this.lifecycleService.list();
  }

  @Get(':promocodeId')
  @ApiOperation({ summary: 'Get a promocode by id' })
  public getById(@Param('promocodeId') promocodeId: string): Promise<PromocodeInterface> {
    return this.lifecycleService.getById(promocodeId);
  }

  @Post()
  @RequirePermission('promocodes', 'create')
  @ApiOperation({ summary: 'Create a promocode' })
  public create(
    @Body() dto: CreatePromocodeDto,
    @CurrentAdmin() admin: CurrentAdminInterface,
  ): Promise<PromocodeInterface> {
    return this.lifecycleService.create(dto, admin.id);
  }

  @Patch(':promocodeId')
  @RequirePermission('promocodes', 'edit')
  @ApiOperation({ summary: 'Patch a promocode' })
  public update(
    @Param('promocodeId') promocodeId: string,
    @Body() dto: UpdatePromocodeDto,
  ): Promise<PromocodeInterface> {
    return this.lifecycleService.update(promocodeId, dto);
  }

  @Delete(':promocodeId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('promocodes', 'delete')
  @ApiOperation({ summary: 'Archive and deactivate a promocode' })
  public async delete(@Param('promocodeId') promocodeId: string): Promise<void> {
    await this.lifecycleService.delete(promocodeId);
  }

  @Post('generate-code')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('promocodes', 'edit')
  @ApiOperation({ summary: 'Generate a random unique promocode code' })
  public async generateCode(): Promise<{ readonly code: string }> {
    return this.lifecycleService.generateUniqueCode();
  }

  @Post('apply-by-code')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('promocodes', 'edit')
  @ApiOperation({
    summary: 'Redeem a promocode on behalf of a customer (operator card button)',
  })
  public async applyByCode(
    @Body() dto: ApplyPromocodeByCodeDto,
  ): Promise<PromocodeActivationResultInterface & { readonly rewardType: string | null }> {
    // ── THE ROUTE THE CARD HAS ALWAYS CALLED ──────────────────────────────
    //
    // `web/src/features/promocodes/promocodes-page.tsx` has posted
    // `{ code, telegramId }` here since the card was written; no controller
    // declared it, so every click answered 404 and the operator had no way to
    // apply a code from the panel at all. It runs the SAME pipeline the cabinet
    // runs (`PromocodePortalService.activate`), so the operator cannot grant
    // something the customer could not have redeemed, and the multi-step
    // branches (pick a subscription / confirm a new one) come back as `step`
    // instead of a made-up success.
    const reference = dto.userId?.trim() || dto.telegramId?.trim();
    if (reference === undefined || reference.length === 0) {
      throw new BadRequestException('A telegramId or userId is required');
    }
    const user = await this.prismaService.user.findUnique({
      where: buildUserReferenceWhere(reference),
      select: { id: true, telegramId: true },
    });
    if (user === null) {
      throw new NotFoundException(`User with reference=${reference} not found`);
    }
    const result = await this.portalService.activate({
      userId: user.id,
      userTelegramId: user.telegramId,
      dto: {
        code: dto.code,
        subscriptionId:
          typeof dto.subscriptionId === 'string' && dto.subscriptionId.length > 0
            ? dto.subscriptionId
            : undefined,
        confirmCreateNew: dto.confirmCreateNew === true ? true : undefined,
      },
    });
    return { ...result, rewardType: result.reward?.type ?? result.promocode?.rewardType ?? null };
  }

  @Get('activations/by-user')
  @ApiOperation({ summary: 'List user activations with pagination' })
  public async listUserActivations(
    @Query() query: ListPromocodeActivationsQueryDto,
  ): Promise<PromocodeActivationListResponse> {
    const limit = query.limit ?? 25;
    const offset = query.offset ?? 0;
    // Either a customer's history or a code's redemptions — the two questions
    // the page asks. At least one is required, so an argument-less call cannot
    // page through every activation in the database.
    if (query.userId === undefined && query.promocodeId === undefined) {
      throw new BadRequestException('Either userId or promocodeId is required');
    }
    return this.lifecycleService.listActivations({
      userId: query.userId,
      promocodeId: query.promocodeId,
      limit,
      offset,
    });
  }
}

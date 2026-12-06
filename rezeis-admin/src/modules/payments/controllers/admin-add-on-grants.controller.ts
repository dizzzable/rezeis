import { Body, Controller, Get, HttpCode, HttpStatus, NotFoundException, Param, Post, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Prisma } from '@prisma/client';
import { Request } from 'express';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { AddOnEligibilityResult, AddOnEligibilityService } from '../../add-ons/services/add-on-eligibility.service';
import { CurrentAdmin } from '../../auth/decorators/current-admin.decorator';
import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { CurrentAdminInterface } from '../../auth/interfaces/current-admin.interface';
import { extractRequestMetadata } from '../../auth/utils/request-metadata.util';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import { ReiwaPeerRegistry } from '../../reiwa-peers/reiwa-peer-registry.service';
import { AdminAddOnGrantDto } from '../dto/admin-add-on-grant.dto';
import { AddOnPurchaseService, OperatorAddOnGrantResult } from '../services/addon-purchase.service';

/** The audit action of a grant — one name, whichever screen performed it. */
export const ADD_ON_GRANT_AUDIT_ACTION = 'user.subscription.add_on_granted';

/**
 * AdminAddOnGrantsController
 * ══════════════════════════
 * «Выдать доп. услугу» in the subscription section of the user card
 * (completeness panel-commerce C3): the operator gives a subscriber an add-on
 * for free, through the same path a paid purchase is fulfilled by
 * (`AddOnPurchaseService.grantByOperator`).
 *
 *   GET  …/subscriptions/:id/add-on-grants/offer — what this subscription can
 *        take, exactly as the cabinet's listing answers it (the add-ons, their
 *        lifetime and, on two parts, which parts each can address);
 *   POST …/subscriptions/:id/add-on-grants — grant one.
 *
 * The permission is the one every other operator mutation of a subscription
 * uses (`subscriptions:edit`); reading the offer is `subscriptions:view`.
 *
 * The audience is the cabinet as the panel knows it (`ReiwaPeerRegistry.view`),
 * not the operator's browser: the subscriber is the one who will see the
 * add-on, so a «до сброса» add-on is offered and granted only where their
 * cabinet can show its end — and an unknown cabinet is the floor.
 */
@ApiTags('admin/users')
@Controller('admin/users')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
@RequirePermission('subscriptions', 'view')
export class AdminAddOnGrantsController {
  public constructor(
    private readonly prismaService: PrismaService,
    private readonly addOnPurchaseService: AddOnPurchaseService,
    private readonly addOnEligibilityService: AddOnEligibilityService,
    private readonly peers: ReiwaPeerRegistry,
  ) {}

  @Get('subscriptions/:subscriptionId/add-on-grants/offer')
  @ApiOperation({ summary: 'The add-ons this subscription can be granted, as the cabinet lists them' })
  public async offer(@Param('subscriptionId') subscriptionId: string): Promise<AddOnEligibilityResult> {
    const owner = await this.prismaService.subscription.findUnique({
      where: { id: subscriptionId },
      select: { userId: true },
    });
    if (owner === null) throw new NotFoundException('Subscription not found');
    return this.addOnEligibilityService.listForSubscription(
      subscriptionId,
      { userId: owner.userId },
      await this.peers.view('web'),
    );
  }

  @Post('subscriptions/:subscriptionId/add-on-grants')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('subscriptions', 'edit')
  @ApiOperation({ summary: 'Grant an add-on to the subscription for free (operator grant)' })
  public async grant(
    @Param('subscriptionId') subscriptionId: string,
    @Body() body: AdminAddOnGrantDto,
    @CurrentAdmin() admin: CurrentAdminInterface,
    @Req() req: Request,
  ): Promise<OperatorAddOnGrantResult> {
    const result = await this.addOnPurchaseService.grantByOperator({
      subscriptionId,
      addOnId: body.addOnId,
      targetPart: body.targetPart,
      idempotencyKey: body.idempotencyKey,
      adminId: admin.id,
      audience: await this.peers.view('web'),
    });
    // AFTER the grant, like every audited action of the user card: a row
    // written first would answer "who granted this" about a grant that threw.
    // A replay is not a second grant and writes no second row.
    if (!result.replayed) {
      const rm = extractRequestMetadata(req);
      await this.prismaService.adminAuditLog.create({
        data: {
          action: ADD_ON_GRANT_AUDIT_ACTION,
          ipAddress: rm.remoteAddress,
          userAgent: rm.userAgent,
          metadata: {
            requestId: rm.requestId,
            subscriptionId: result.subscriptionId,
            addOnId: result.addOnId,
            targetPart: result.targetPart,
            // The grant's row, so the audit page links to its card (payments B5).
            paymentId: result.paymentId,
          } as Prisma.InputJsonObject,
          adminUser: { connect: { id: admin.id } },
        },
      });
    }
    return result;
  }
}

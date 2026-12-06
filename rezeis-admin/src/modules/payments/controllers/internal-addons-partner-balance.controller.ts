import { Body, Controller, Headers, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';

import { InternalAdminAuthGuard } from '../../auth/guards/internal-admin-auth.guard';
import type { HeaderBag } from '../../reiwa-peers/reiwa-client-headers';
import { ReiwaPeerRegistry } from '../../reiwa-peers/reiwa-peer-registry.service';
import { InternalAddOnPartnerBalancePurchaseDto } from '../dto/internal-addon-partner-balance-purchase.dto';
import { InternalPaymentCheckoutInterface } from '../interfaces/internal-payment-checkout.interface';
import { PartnerBalancePaymentService } from '../services/partner-balance-payment.service';

/**
 * An add-on paid for with the partner balance, for the reiwa user edge.
 *
 * Next to the add-on checkout (`internal-addons-purchase.controller.ts`) and
 * under the same prefix, guard and throttle rule, but a controller of its own:
 * the checkout's controller is built by hand in several specs, and the balance
 * is a different payment — debited and delivered in one database transaction,
 * no provider and no redirect (`PartnerBalancePaymentService.payAddOn`).
 */
@ApiTags('internal/add-ons')
@UseGuards(InternalAdminAuthGuard)
@Controller('internal/add-ons')
// Not throttled per address, for the reason on the checkout's controller: every
// call comes from the cabinet's backend on behalf of every customer at once.
@SkipThrottle()
export class InternalAddOnsPartnerBalanceController {
  public constructor(
    private readonly partnerBalancePaymentService: PartnerBalancePaymentService,
    private readonly peers: ReiwaPeerRegistry,
  ) {}

  /** The audience is the caller, read from this very request, as on the checkout. */
  @Post('partner-balance/purchase')
  @ApiOperation({ summary: 'Buy an add-on with the partner balance (reiwa edge)' })
  public async purchaseWithPartnerBalance(
    @Body() input: InternalAddOnPartnerBalancePurchaseDto,
    @Headers() headers?: HeaderBag,
  ): Promise<InternalPaymentCheckoutInterface> {
    return this.partnerBalancePaymentService.payAddOn({
      userId: input.userId,
      telegramId: input.telegramId,
      addOnId: input.addOnId,
      subscriptionId: input.subscriptionId,
      idempotencyKey: input.idempotencyKey,
      expectedAddOnRevision: input.expectedAddOnRevision,
      contractVersion: input.contractVersion,
      targetPart: input.targetPart,
      channel: input.channel,
      audience: await this.peers.viewOfRequest(headers, 'api'),
    });
  }
}

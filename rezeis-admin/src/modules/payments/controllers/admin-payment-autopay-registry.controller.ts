import { Controller, Get, Query, UseGuards } from '@nestjs/common';

import { AdminJwtAuthGuard } from '../../auth/guards/admin-jwt-auth.guard';
import { RequirePermission } from '../../rbac/decorators/require-permission.decorator';
import { RbacGuard } from '../../rbac/guards/rbac.guard';
import { ListProviderSubscriptionsQueryDto } from '../dto/list-provider-subscriptions-query.dto';
import {
  ProviderSubscriptionRegistryItemInterface,
  ProviderSubscriptionService,
} from '../services/provider-subscription.service';

/**
 * «Платежи» → «Автоплатежи»: the operator's registry of automatic charges.
 *
 * Before it, the panel could say how many there were per gateway (the dialog's
 * three counters) and what one customer had (`admin/payments/autopay/users/
 * :userId`), and nothing in between: "who is on autopay, and whose last charge
 * failed" meant opening customer cards one at a time.
 *
 * Its own controller rather than a route on `AdminPaymentAutopayController`:
 * that one acts ON a customer's autopay (`users/:userId/…`) and is gated by
 * `payments:edit` in places, while this is a read across all customers, and
 * `payments:view` is the right gate for it.
 */
@Controller('admin/payments/autopay')
@UseGuards(AdminJwtAuthGuard, RbacGuard)
export class AdminPaymentAutopayRegistryController {
  public constructor(private readonly providerSubscriptionService: ProviderSubscriptionService) {}

  @Get('subscriptions')
  @RequirePermission('payments', 'view')
  public async listSubscriptions(
    @Query() query: ListProviderSubscriptionsQueryDto,
  ): Promise<{ readonly items: readonly ProviderSubscriptionRegistryItemInterface[]; readonly total: number }> {
    return this.providerSubscriptionService.listRegistry({
      ...(query.gatewayType === undefined ? {} : { gatewayType: query.gatewayType }),
      ...(query.status === undefined ? {} : { status: query.status }),
      ...(query.onOldPrice === undefined ? {} : { onOldPrice: query.onOldPrice }),
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.offset === undefined ? {} : { offset: query.offset }),
    });
  }
}

import { PaymentGatewayType } from '@prisma/client';
import { IsEnum, IsOptional } from 'class-validator';

/**
 * «Выставить счёт» from the panel.
 *
 * Only the payment system may be chosen: the customer, the plan, the term and
 * the purchase type are the source payment's own, read off its row
 * (`PaymentsCheckoutService.adminCheckout`). Without this field the source
 * payment's own gateway is used — the operator asking for a second link usually
 * wants the same one.
 */
export class AdminPaymentCheckoutDto {
  @IsOptional()
  @IsEnum(PaymentGatewayType)
  public gatewayType?: PaymentGatewayType;
}

import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { PaymentGatewayType, PurchaseChannel } from '@prisma/client';
import { z } from 'zod';
import type { PaymentGatewayRegistryService } from '../payments/services/payment-gateway-registry.service';
import type { PaymentsRenewalCheckoutService } from '../payments/services/payments-renewal-checkout.service';
import type { SubscriptionRenewalService } from '../subscriptions/services/subscription-renewal.service';
import { isGatewayAvailableForChannel } from '../plans/utils/purchase-gateway-policy.util';

const choice = {
  gateway: z.nativeEnum(PaymentGatewayType), days: z.number().int().positive().max(36500),
};
export const operation = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('logout') }),
  z.strictObject({ kind: z.literal('disconnect') }),
  z.strictObject({ kind: z.literal('quote'), ...choice }),
  z.strictObject({ kind: z.literal('checkout'), ...choice, amount: z.string().min(1).max(40),
    currency: z.string().min(1).max(10), planId: z.string().min(1).max(128) }),
]);

export class ConnectRenewal {
  constructor(private readonly gateways: Pick<PaymentGatewayRegistryService, 'listGateways'>,
    private readonly pricing: Pick<SubscriptionRenewalService, 'getRenewalOptions' | 'priceRenewalItems'>,
    private readonly payments: Pick<PaymentsRenewalCheckoutService, 'renewalCheckout'>) {}

  private async methods() {
    const rows = await this.gateways.listGateways(false);
    return rows.filter((g) => g.isActive && g.isConfigured &&
      g.type !== PaymentGatewayType.PARTNER_BALANCE && g.type !== PaymentGatewayType.OPERATOR_GRANT &&
      isGatewayAvailableForChannel(g.type, PurchaseChannel.WEB))
      .map((g) => ({ type: g.type, name: g.displayName?.trim() || g.type }));
  }

  async options(userId: string, subscriptionId: string) {
    const result = await this.pricing.getRenewalOptions({ identity: { userId }, subscriptionIds: [subscriptionId],
      channel: PurchaseChannel.WEB });
    const [item] = result.items;
    if (result.userId !== userId || result.items.length !== 1 || item.subscriptionId !== subscriptionId ||
        item.requiresPlanSelection || !item.renewable) return null;
    const days = [...new Set([item.durationDays, ...item.availableDurations.map((d) => d.days)]
      .filter((d): d is number => d !== null && d > 0))].sort((a, b) => a - b);
    const gateways = await this.methods();
    return days.length && gateways.length ? { days, gateways } : null;
  }

  async run(userId: string, subscriptionId: string, fingerprint: string, command: z.infer<typeof operation>,
    validUntil: number) {
    if (command.kind !== 'quote' && command.kind !== 'checkout') throw new ForbiddenException();
    const options = await this.options(userId, subscriptionId);
    if (!options?.days.includes(command.days) || !options.gateways.some((g) => g.type === command.gateway)) {
      throw new BadRequestException();
    }
    const input = {
      subscriptionIds: [subscriptionId], channel: PurchaseChannel.WEB, gatewayType: command.gateway,
      durations: new Map([[subscriptionId, command.days]]),
    };
    const price = await this.pricing.priceRenewalItems({ ...input, identity: { userId } });
    const [item] = price.items;
    if (price.userId !== userId || price.items.length !== 1 || item.subscriptionId !== subscriptionId ||
        item.durationDays !== command.days || !Number.isFinite(Number(price.total)) || Number(price.total) <= 0 ||
        Date.now() >= validUntil) throw new ConflictException();
    const quote = { amount: price.total, currency: price.currency, planId: item.planId, name: item.planName,
      gateway: command.gateway, days: command.days };
    if (command.kind === 'quote') return { quote };
    if (command.amount !== quote.amount || command.currency !== quote.currency || command.planId !== quote.planId) {
      throw new ConflictException();
    }
    // One external payment per short-lived session. No saved method, partner wallet or recurring agreement.
    const result = await this.payments.renewalCheckout({
      ...input, userId, expectedAmount: quote.amount, expectedCurrency: quote.currency,
      idempotencyKey: 'neix-' + fingerprint, savePaymentMethod: false, savePaymentMethodConsent: false,
    });
    if (result.transactionStatus !== 'PENDING' || !result.checkoutUrl || !URL.canParse(result.checkoutUrl)) throw new ConflictException();
    const url = new URL(result.checkoutUrl);
    if (url.protocol !== 'https:' || url.username || url.password) throw new ConflictException();
    return { checkoutUrl: result.checkoutUrl };
  }
}

import type { GatewayAmountLimits } from '../utils/gateway-checkout-policy.util';
import { Currency, PaymentGatewayType } from '@prisma/client';

import type { AntilopayAutopayMethod, AntilopayDelay } from '../utils/antilopay-recurrent.util';

/**
 * User-safe view of a payment gateway exposed via
 * `GET /api/internal/payments/gateways`.
 *
 * Stripped of operator-only fields:
 *   - `settings` (provider credentials),
 *   - `isUsedInPricing` / `activePlanDurationCount` (admin pricing tooling),
 *   - `updatedAt` (operator audit timestamp).
 *
 * Reiwa renders these as the "choose how to pay" list on the purchase
 * screen — only currency + provider + display order matter.
 */
export interface InternalPaymentGatewayInterface {
  readonly id: string;
  readonly type: PaymentGatewayType;
  readonly currency: Currency;
  readonly amountLimits?: GatewayAmountLimits;
  readonly orderIndex: number;
  /**
   * The operator's name for this gateway in the payment step («Карта или СБП»),
   * present only where one is set. The cabinet has read `displayName` since
   * long before the panel sent it, so an older cabinet shows the name too.
   */
  readonly displayName?: string;
  /**
   * Up to three lines under the name, in place of the currency code. Present
   * only where set; a cabinet older than 0.9.7.60 shows the currency code.
   */
  readonly displayDescription?: string;
  /**
   * The operator's SVG in place of the provider's logo, checked on save
   * (`gateway-presentation.util.ts`). The cabinet shows it ONLY as an image
   * (`<img>` with a `data:` URL), where an SVG runs nothing. Present only where
   * set; a cabinet older than 0.9.7.60 shows the provider's logo.
   */
  readonly displayIconSvg?: string;
  /**
   * The operator switched «Автоплатежи одобрены провайдером» on, and this build
   * can run the gateway's repeat charges. The cabinet then offers a second
   * option, «для автоматического списания». See `gateway-autopay.util.ts`.
   */
  readonly autopay: boolean;
  /**
   * The methods the operator approved for «для автоматического списания», on a
   * gateway that approves them one by one (Antilopay: a card and SBP, each with
   * its own switch). Present only there. `autopay` stays false on such a
   * gateway, whatever the switches say: a cabinet that knows only the boolean
   * offers its one option, and would offer a method nobody approved. So a
   * cabinet older than the list, or a panel older than the cabinet, shows no
   * automatic charging on Antilopay at all.
   */
  readonly autopayMethods?: readonly AntilopayAutopayMethod[];
  /**
   * Antilopay only, and only for a customer: the delay of the first charge of an
   * SBP subscription this customer is offered («Отсрочка первого списания по
   * СБП») — nothing is charged for `count` × `unit` and the plan is theirs
   * meanwhile. Absent when none is offered: not set, the cabinet cannot show it
   * (`web.autopay-first-charge-delay`), the customer already used it, or the
   * request named no customer. The cabinet writes the consent from it and sends it
   * back with the checkout (`autopayDelayCount`, `autopayDelayUnit`).
   */
  readonly autopayDelay?: AntilopayDelay;
}

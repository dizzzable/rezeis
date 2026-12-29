import {
  Currency,
  PaymentGatewayType,
  PurchaseChannel,
  PurchaseType,
  TransactionStatus,
} from '@prisma/client';

import type { WithheldConversionMark } from '../utils/trial-conversion.util';

export interface AdminPaymentTransactionInterface {
  readonly id: string;
  readonly paymentId: string;
  readonly userId: string;
  readonly userTelegramId: string | null;
  readonly userUsername: string | null;
  readonly userName: string | null;
  readonly userEmail: string | null;
  readonly subscriptionId: string | null;
  readonly status: TransactionStatus;
  readonly purchaseType: PurchaseType;
  readonly channel: PurchaseChannel;
  readonly gatewayType: PaymentGatewayType;
  readonly currency: Currency;
  readonly amount: string;
  readonly paymentAsset: string | null;
  readonly gatewayId: string | null;
  readonly planSnapshot: unknown;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * A refund that took the money back, as the list and the payment's details
 * read it off `gatewayData`.
 *
 * Written by the refund reversal (`PaymentReconciliationService`): a refund or
 * a chargeback from the provider, a refund recorded by the operator, and the
 * refund the panel issued itself all end here. `CANCELED` alone could not say
 * it: the row carried the same status as an abandoned checkout.
 */
export interface AdminPaymentRefundSummaryInterface {
  /** When the money went back (`gatewayData.refundReversedAt`). */
  readonly refundedAt: string;
  /** The running total of refunds, as recorded; null when no writer said. */
  readonly refundedTotal: string | null;
  /** One entry per refund the panel knows by the provider's own id, oldest first. */
  readonly refunds: readonly AdminPaymentRefundEntryInterface[];
  /**
   * When the refund was booked as declined (`gatewayData.refundDeclinedAt`):
   * a provider's notice of a declined refund, or Platega's silent decline that
   * the watch found (`PlategaRefundStatusService`). The money did not go back —
   * the purchase, though, may already be undone, and the card says so.
   */
  readonly declinedAt?: string | null;
  /** The provider's id of the refund that was declined. */
  readonly declinedRefundId?: string | null;
  /** The provider's own last answer about the payment, as the watch read it (`gatewayData.plategaRefundStatus`). */
  readonly providerStatus?: string | null;
  /** When the provider was last asked about the refund (`gatewayData.plategaRefundCheckedAt`). */
  readonly checkedAt?: string | null;
}

/** One issued refund: the provider's id, the sum, and when. */
export interface AdminPaymentRefundEntryInterface {
  readonly refundId: string;
  readonly amount: string;
  readonly at: string;
}

/**
 * Why the payment is on an operator's desk (`gatewayData.paymentNeedsManualReview`).
 *
 * The flag keeps the expiry sweep away from the row, so without it in the list
 * an operator could not tell such a payment from an ordinary pending one — the
 * only trace used to be a notification and one system event.
 */
export interface AdminPaymentManualReviewInterface {
  /**
   * `AMOUNT_MISMATCH` — the provider reported money received but not the sum
   * invoiced (or a frozen payment); `PROVIDER_NOT_CONFIRMED` — ЮKassa refused
   * to confirm a completion the notification claimed; `OTHER` — a hold with no
   * reason the panel can name.
   */
  readonly reason: 'AMOUNT_MISMATCH' | 'PROVIDER_NOT_CONFIRMED' | 'OTHER';
  /** When the mismatch was stamped (`amountMismatchAt`), or null. */
  readonly amountMismatchAt: string | null;
  /** What the provider said arrived, when its notification named it. */
  readonly notifiedAmount: string | null;
  /** The provider's own status word, as the last notification carried it. */
  readonly providerStatus: string | null;
  /** Why ЮKassa refused the completion (`providerVerificationReason`), or null. */
  readonly providerVerificationReason: string | null;
}

/**
 * A row of the admin payments list: the transaction plus what the payment
 * details sheet needs and a draft response has no use for.
 */
export interface AdminPaymentTransactionListItemInterface extends AdminPaymentTransactionInterface {
  /** When the purchase was provisioned; null until then, and for a payment that never is. */
  readonly fulfilledAt: string | null;
  /**
   * The subscriptions a COMBINED renewal pays for. Such a payment's own
   * `subscriptionId` is null — its targets live in `TransactionItem` rows — so
   * without this the list could not say which subscriptions it renewed.
   * Empty for every single-subscription payment.
   */
  readonly lineItemSubscriptionIds: readonly string[];
  /**
   * Set for a trial's conversion that was received after another payment had
   * converted the trial, and so applied to nothing: it is COMPLETED and
   * `fulfilledAt` is stamped, yet nothing was delivered, and its money is for
   * the operator to return (`payment.withheld`, «Отметить возврат»). Null for
   * every other payment.
   */
  readonly conversionWithheld: WithheldConversionMark | null;
  /**
   * Set for the plan an Antilopay SBP subscription granted for the delay of its
   * first charge («Отсрочка первого списания по СБП»): COMPLETED and delivered,
   * for 0, because no money moved — the first charge comes later as a payment
   * of its own. Null for every other payment.
   */
  readonly delayGrant: { readonly days: number; readonly originalAmount: string } | null;
  /**
   * Set once a refund or a chargeback took the money back, with the refunds the
   * panel knows of. Null for a payment nobody gave money back for — and for an
   * abandoned checkout, which shares the CANCELED status. Absent from a server
   * older than the mark.
   */
  readonly refund?: AdminPaymentRefundSummaryInterface | null;
  /**
   * Set while the payment waits for an operator (an underpaid or frozen
   * invoice, a completion the provider refused to confirm). Such a row is
   * exempt from the expiry sweep, so the list has to show it. Null otherwise.
   */
  readonly manualReview?: AdminPaymentManualReviewInterface | null;
  readonly invoice?: import('../utils/invoice-state.util').InvoiceState | null;
}

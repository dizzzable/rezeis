/**
 * Single user-facing notification event (created by admin tooling, the
 * auto-renew job, partners service, etc.). Reiwa renders these in the
 * dashboard's notifications panel and on the bot's `Activity` feed.
 */
export interface InternalUserNotificationInterface {
  readonly id: string;
  readonly type: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly readAt: string | null;
  readonly createdAt: string;
}

/**
 * One page of the subscriber's own notification feed.
 *
 * Same shape as `InternalUserTransactionsPageInterface`, for the same reason:
 * the feed used to end after fifty rows (`take: 50`) with nothing saying more
 * existed, so a customer past the fiftieth notification could not reach the
 * rest of their own history. `total` is what lets the cabinet offer «показать
 * ещё» and stop.
 */
export interface InternalUserNotificationsPageInterface {
  /** First page only; independent of feed pagination and ticket status. */
  readonly unreadSupportByTicket?: Readonly<Record<string, number>>;
  readonly notifications: readonly InternalUserNotificationInterface[];
  /** Rows behind the filter, all pages together. */
  readonly total: number;
  /** 1-based number of this page, echoed back. */
  readonly page: number;
  /** Rows per page actually applied after clamping. */
  readonly limit: number;
  /** A boundary for the next page, or null at the end of the filtered history. */
  readonly nextCursor: string | null;
}

/**
 * Single transaction (payment / subscription purchase / partner payout)
 * exposed to reiwa. Currency / amount are returned as strings to keep
 * decimal precision identical to what the upstream Prisma `Decimal` carries.
 */
export interface InternalUserTransactionInterface {
  readonly id: string;
  readonly paymentId: string;
  readonly status: string;
  readonly purchaseType: string;
  readonly channel: string;
  readonly gatewayType: string;
  readonly currency: string;
  readonly amount: string;
  /**
   * Human-readable title for the transaction, derived from `planSnapshot`:
   * the add-on receipt name (add-on top-ups) or the plan name (plan
   * purchases). `null` when neither is present — the client then falls back to
   * a purchase-type / gateway label. Fixes add-on transactions rendering as a
   * bare gateway name.
   */
  readonly title: string | null;
  /**
   * The provider checkout URL captured when the draft was created.
   *
   * A PENDING payment left in this list can be finished from it: the invoice is
   * still payable, and its URL lives only in `sessionStorage` on the tab that
   * started it — which is gone by the next visit. `null` for a payment that
   * never had a redirect (Telegram Stars), for a settled one the panel no
   * longer offers to reopen, and for a panel older than the field.
   */
  readonly checkoutUrl: string | null;
  /**
   * The «Мой налог» income receipt registered for this payment, from the
   * panel's own gateway data. `null` when the panel files no receipts for the
   * gateway, when registration has not happened yet, and when the receipt was
   * voided by a refund — a cancelled receipt is not a document about money the
   * customer still paid.
   */
  readonly receiptUuid: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * One page of the subscriber's own payment history.
 *
 * `total` is the number of rows behind the FILTER, so the cabinet can say
 * «показать ещё» and stop, instead of silently showing the first fifty of a
 * hundred (`take: 50` was the whole of pagination).
 */
export interface InternalUserTransactionsPageInterface {
  readonly transactions: readonly InternalUserTransactionInterface[];
  /** Rows matching the filter, all pages together. */
  readonly total: number;
  /** 1-based number of this page, echoed back. */
  readonly page: number;
  /** Rows per page actually applied after clamping. */
  readonly limit: number;
  /** A boundary for the next page, or null at the end of the filtered history. */
  readonly nextCursor: string | null;
}

/**
 * User-safe view of a durable add-on entitlement, shown in the cabinet's
 * "My add-ons" history. Internal machinery (correlation ids, version,
 * epoch/term ids, terminal reasons) is intentionally excluded.
 */
export interface InternalUserAddOnEntitlementInterface {
  readonly id: string;
  readonly subscriptionId: string;
  /** Catalog add-on id this entitlement was bought from (null for legacy rows).
   *  Lets the renewal re-offer match a previously-activated add-on to the
   *  current eligibility catalog by id. */
  readonly addOnId: string | null;
  readonly receiptName: string;
  readonly type: string;
  readonly valuePerUnit: number;
  readonly quantity: number;
  readonly lifetime: string;
  readonly state: string;
  readonly currency: string;
  readonly totalAmount: string;
  readonly purchasedAt: string;
  readonly activatedAt: string | null;
  readonly expiresAt: string | null;
  /**
   * Which bound `expiresAt` is: Remnawave's traffic reset, or the
   * subscription's end (`entitlementEndBound`); `null` for a row with no end.
   */
  readonly endsBound: 'reset' | 'subscription_end' | null;
  /**
   * For a reset-bound add-on, Remnawave's reset instant — the moment to show
   * («до сброса трафика 01.10 в 03:20»); `expiresAt` is half an hour later,
   * when the panel takes it off. `null` otherwise.
   */
  readonly resetAt: string | null;
  /**
   * The part of a subscription of two parts a traffic add-on was bought for
   * (`entitlementTargetPart`). Absent on a subscription of one part and on
   * devices: the key is not sent at all.
   */
  readonly targetPart?: 'primary' | 'secondary';
}

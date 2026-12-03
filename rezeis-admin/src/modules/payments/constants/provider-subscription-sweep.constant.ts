/**
 * HOW THE PROVIDER-SUBSCRIPTION SWEEP LOOKS FOR A CHARGE THAT IS DUE
 * (`providerSubscriptionSweepWhere` in `provider-subscription.service.ts`).
 *
 * A provider-managed autopay charges on the provider's own schedule, minutes
 * to an hour after the date it gave, and its callback does not always reach
 * the panel; the sweep is then the only way the charge arrives. It asks from
 * {@link DUE_CHARGE_FIRST_LOOK_MS} after that date, at most every
 * {@link DUE_CHARGE_RECHECK_MS}, for {@link DUE_CHARGE_EAGER_FOR_MS}; after
 * that only hourly.
 *
 * In a file of their own because the autopay grace keeps a customer's VPN on
 * for exactly that eager window (`autopay-grace.util.ts`): one number for
 * both, so the two can never disagree.
 */
export const DUE_CHARGE_FIRST_LOOK_MS = 2 * 60 * 1000;
export const DUE_CHARGE_RECHECK_MS = 5 * 60 * 1000;
export const DUE_CHARGE_EAGER_FOR_MS = 2 * 60 * 60 * 1000;

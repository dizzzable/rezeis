import { PaymentGatewayType, Prisma, TransactionStatus } from '@prisma/client';
import { CHECKOUT_LIFETIME_MS } from '../constants/checkout-lifetime.constant';

export interface InvoiceState {
  readonly recheckAt: string;
  readonly checkedAt: string | null;
  readonly latePaidAt: string | null;
  readonly authorizationHeld: boolean;
  readonly unverified: boolean;
}

/** Never expose the gateway payload to the browser. */
export function invoiceState(tx: {
  status: TransactionStatus; createdAt: Date; gatewayData: Prisma.JsonValue | null; gatewayType: PaymentGatewayType;
}): InvoiceState | null {
  const d = tx.gatewayData && !Array.isArray(tx.gatewayData) && typeof tx.gatewayData === 'object' ? tx.gatewayData : {};
  const time = (k: string): string | null => {
    const value = d[k];
    return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
  };
  const latePaidAt = time('lateSuccessAt');
  const checkedAt = time('polledAt');
  if (tx.status !== TransactionStatus.PENDING && !latePaidAt && !checkedAt) return null;
  return {
    recheckAt: new Date(tx.createdAt.getTime() + CHECKOUT_LIFETIME_MS).toISOString(),
    checkedAt,
    latePaidAt,
    authorizationHeld: tx.status === TransactionStatus.PENDING && tx.gatewayType === PaymentGatewayType.YOOKASSA &&
      d['providerStatus'] === 'waiting_for_capture' && d['paymentNeedsManualReview'] !== true && d['pollUnverified'] !== true,
    unverified: d['pollUnverified'] === true,
  };
}

export function asObject(input: unknown): Record<string, unknown> | null {
  return typeof input === 'object' && input !== null && !Array.isArray(input) ? input as Record<string, unknown> : null;
}

/** A local order reference, if present, must agree even when the external ID matches. */
export function matchesInvoice(data: Record<string, unknown>, row: {
  gatewayId: string | null; paymentId: string;
}): boolean {
  const metadata = asObject(data['metadata']);
  return !!row.gatewayId && data['id'] === row.gatewayId &&
    [metadata?.['paymentId'], metadata?.['payment_id']].every(value => value === undefined || value === row.paymentId);
}

export function matchesAmount(data: Record<string, unknown>, row: {
  amount: { toString(): string }; currency: string;
}): boolean {
  const amount = asObject(data['amount']);
  const value = amount?.['value'];
  return amount?.['currency'] === row.currency && typeof value === 'string' &&
    /^\d{1,15}(?:\.\d{1,2})?$/.test(value) && new Prisma.Decimal(value).equals(row.amount.toString());
}

/**
 * The fiscal receipt («чек») for a YooKassa payment.
 *
 * The gateway form has carried «Email клиента (для чека)» and «Код НДС» since
 * the YooKassa card existed, and nothing read either of them: the checkout sent
 * `amount`, `capture`, `description`, `metadata` and `confirmation` only, so a
 * merchant that must issue receipts issued none. This is the missing half.
 *
 * Both fields are needed, and neither is required by the schema (a merchant
 * that does not issue receipts from this panel must keep selling):
 *
 *   - `customer` — a STATIC e-mail the receipt is addressed to, not the buyer's
 *     own: the panel knows a buyer's address for some payments only, and a
 *     receipt the tax office cannot deliver is worse than one sent to the shop's
 *     own mailbox. A value that is not an e-mail is treated as "receipts off",
 *     not as a reason to refuse a sale — the field existed for months without
 *     being read, and refusing every checkout over a stale value would stop a
 *     working shop. The gateway card's hint says both fields must be filled.
 *   - `vatCode` — the merchant's own tax rate (1 = «без НДС»), the same code
 *     MulenPay's receipt uses.
 *
 * The shape is YooKassa's `receipt` object: one line, the whole payment, as a
 * service paid in full.
 */

/** Marks a receipt configuration the panel cannot send, for the caller's log line. */
export type YookassaReceiptProblem = 'EMAIL' | 'VAT_CODE' | 'AMOUNT';

export type YookassaReceiptVerdict =
  /** Both fields are usable: send this object with the payment. */
  | { readonly kind: 'send'; readonly receipt: Record<string, unknown> }
  /** The operator has not configured receipts: send nothing, as before. */
  | { readonly kind: 'off' }
  /** Something is configured but unusable: send nothing, and say what to fix. */
  | { readonly kind: 'misconfigured'; readonly problem: YookassaReceiptProblem };

/** `vat_code` values YooKassa accepts: 1–6 (the rates of 54-ФЗ) and 11–12. */
const VAT_CODES: ReadonlySet<number> = new Set([1, 2, 3, 4, 5, 6, 11, 12]);

/**
 * A deliberately small e-mail test: something@something.tld with no spaces.
 *
 * Not `IsEmail`-grade on purpose — this only decides whether the value can be
 * handed to a payment system, and an over-strict pattern would silently switch
 * a working receipt off.
 */
const EMAIL_LIKE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** An amount as YooKassa wants it in a receipt line, or null when it cannot be one. */
export function receiptAmountValue(amount: string): string | null {
  const trimmed = amount.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) return null;
  // YooKassa takes major units with at most two decimals. An amount carrying
  // more precision than the currency has cannot be stated in a receipt line
  // without rounding it away from the payment itself, and the two must add up.
  if (/\.\d{3,}$/.test(trimmed)) return null;
  return value.toFixed(2);
}

export function buildYookassaReceipt(input: {
  /** `settings.customer` — the static e-mail from the gateway card. */
  readonly email: string | null;
  /** `settings.vatCode` — the merchant's rate, verbatim. */
  readonly vatCode: string | null;
  /** The payment's own description, the one the payment carries. */
  readonly description: string;
  /** The payment's amount, as stored (`transaction.amount.toString()`). */
  readonly amount: string;
  /** The payment's currency, as `Currency` (`RUB`). */
  readonly currency: string;
}): YookassaReceiptVerdict {
  const email = input.email?.trim() ?? '';
  const vatCodeText = input.vatCode?.trim() ?? '';
  // Nothing configured: the panel does not issue receipts here (the default,
  // and what every YooKassa checkout did before this existed).
  if (email.length === 0 && vatCodeText.length === 0) return { kind: 'off' };
  if (email.length === 0 || !EMAIL_LIKE.test(email)) return { kind: 'misconfigured', problem: 'EMAIL' };
  const vatCode = Number(vatCodeText);
  if (!Number.isInteger(vatCode) || !VAT_CODES.has(vatCode)) {
    return { kind: 'misconfigured', problem: 'VAT_CODE' };
  }
  const value = receiptAmountValue(input.amount);
  if (value === null) return { kind: 'misconfigured', problem: 'AMOUNT' };
  return {
    kind: 'send',
    receipt: {
      customer: { email },
      items: [
        {
          // The same words the payment carries, cut to the receipt line's own
          // limit (128), so an accountant reads one purchase, not two.
          description: input.description.slice(0, 128),
          quantity: '1.00',
          amount: { value, currency: input.currency },
          vat_code: vatCode,
          // How this product sells: a subscription service, paid in full.
          payment_subject: 'service',
          payment_mode: 'full_payment',
        },
      ],
    },
  };
}

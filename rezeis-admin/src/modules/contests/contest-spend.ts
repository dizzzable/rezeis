import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  PaymentGatewayType,
  Prisma,
  PurchaseType,
  TransactionStatus,
  type Transaction,
} from '@prisma/client';
import { readRefundLedger } from '../payments/utils/payment-refund-ledger.util';
import { readStoredCasheraRefund } from '../payments/utils/cashera-refund.util';

export type SpendRules = {
  mode: 'TOTAL' | 'PAYMENT';
  entry: 0 | 1;
  purchases: PurchaseType[];
  /** Hundredths, e.g. 150 = ×1.5. Omitted kinds use ×1. */
  weights?: Partial<Record<PurchaseType, number>>;
  tiers: { from: number; priceMinor: number }[];
};
type Frozen = SpendRules & { currency: string; rates: Record<string, string> };
type Window = {
  startAt: Date;
  endAt: Date;
  ticketsPerReferral: number;
  maxTicketsPerUser: number | null;
  spendTickets: Prisma.JsonValue;
};
type Payment = Pick<
  Transaction,
  | 'id'
  | 'userId'
  | 'amount'
  | 'currency'
  | 'gatewayData'
  | 'fulfilledAt'
  | 'status'
  | 'gatewayType'
  | 'purchaseType'
>;
type History = { kind: PurchaseType; base: string; at: string; amount: string; returned: string; tickets: number; unpriced: boolean };
export type SpendProgress = SpendRules & {
  currency: string;
  total: string;
  count: number;
  spend: number;
  referrals: number;
  next: number | null;
  progress: number;
  history: History[];
  unpriced: boolean;
};

const LIMIT = 10_000;
function invalid(): never {
  throw new BadRequestException('INVALID_CONTEST_SPEND_RULES');
}

// Only operator-editable terms cross this boundary. Currency and rates are server-owned.
export function parseSpend(value: unknown): SpendRules {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const { mode, entry, tiers, purchases = Object.values(PurchaseType) } = value as SpendRules;
  if (
    (mode !== 'TOTAL' && mode !== 'PAYMENT') ||
    (entry !== 0 && entry !== 1) ||
    !Array.isArray(purchases) ||
    !purchases.length ||
    purchases.length > Object.keys(PurchaseType).length ||
    new Set(purchases).size !== purchases.length ||
    purchases.some((item) => !Object.values(PurchaseType).includes(item)) ||
    !Array.isArray(tiers) ||
    !tiers.length ||
    tiers.length > 10
  )
    invalid();
  const weights = (value as SpendRules).weights;
  if (weights !== undefined && (!weights || typeof weights !== 'object' || Array.isArray(weights) ||
      Object.entries(weights).some(([kind, factor]) => !purchases.includes(kind as PurchaseType) ||
        !Number.isSafeInteger(factor) || factor < 1 || factor > 10_000))) invalid();
  let last = 0;
  let previous = 0;
  return {
    mode,
    entry,
    purchases,
    ...(weights ? { weights } : {}),
    tiers: tiers.map((tier) => {
      if (!tier || typeof tier !== 'object') invalid();
      const { from, priceMinor } = tier;
      if (
        !Number.isSafeInteger(from) ||
        from <= last ||
        (!last && from !== 1) ||
        from > LIMIT ||
        !Number.isSafeInteger(priceMinor) ||
        priceMinor <= previous ||
        priceMinor > 1_000_000_000_000
      )
        invalid();
      last = from;
      previous = priceMinor;
      return { from, priceMinor };
    }),
  };
}

export async function freezeSpend(
  db: Prisma.TransactionClient,
  value: unknown,
  currency: string,
): Promise<Frozen> {
  const rules = parseSpend(value);
  const quotes = await db.fxRate.findMany({
    where: { base: currency, rate: { gt: 0 } },
    select: { quote: true, rate: true },
  });
  const rates: Record<string, string> = {};
  for (const q of quotes) rates[q.quote] = q.rate.toFixed();
  rates[currency] = '1';
  return { ...rules, currency, rates };
}

function frozen(value: Prisma.JsonValue): Frozen {
  const rules = parseSpend(value);
  const { currency, rates } = value as Frozen;
  if (!currency || rates?.[currency] !== '1') invalid();
  return { ...rules, currency, rates };
}

// Money stays decimal until conversion. Floor once per receipt; never round sub-cent
// fragments upwards when a buyer splits a payment. Nothing from gatewayData is exposed.
export function netPayment(p: Payment): Prisma.Decimal {
  const zero = new Prisma.Decimal(0);
  if (
    !p.fulfilledAt ||
    p.status !== TransactionStatus.COMPLETED ||
    p.gatewayType === PaymentGatewayType.PARTNER_BALANCE ||
    p.gatewayType === PaymentGatewayType.OPERATOR_GRANT ||
    !p.amount.isPositive()
  )
    return zero;
  const g = (p.gatewayData ?? {}) as Prisma.JsonObject;
  const pending = readStoredCasheraRefund(p.gatewayData);
  // A pending YooKassa or manual Platega request may still carry a zero total.
  // Its callback adds the operation to the shared ledger without clearing the request.
  const unresolved =
    /^(PENDING|MANUAL_CONTROL)$/i.test(String(g.refundProviderStatus ?? '')) &&
    !readRefundLedger(g).some((item) => item.refundId === g.refundId);
  if (
    unresolved ||
    (pending && !['DECLINED', 'SUPERSEDED'].includes(pending.phase)) ||
    g.refundReversedAt ||
    g.refundReversalClaimedAt ||
    g.refundPurchaseCanceledAt ||
    g.conversionWithheldAt ||
    g.addOnNotApplied ||
    g.paymentNeedsManualReview ||
    /^(CHARGEBACK(ED)?|DISPUTED|REVERSED|REFUNDED_PAYMENT|REFUND_PAID|REFUND_PROCESS)$/i.test(
      String(g.providerStatus ?? ''),
    )
  )
    return zero;
  const raw = g.refundedAmountTotal;
  const status = String(g.providerStatus ?? '').toUpperCase();
  if (status === 'REFUNDED' && !g.partialRefundAt) return zero;
  if (raw === undefined)
    return g.partialRefundAt || g.refundRequestedAt || status === 'PARTIALLY_REFUNDED'
      ? zero
      : p.amount;
  if ((typeof raw !== 'number' && typeof raw !== 'string') || !/^\d+(\.\d+)?$/.test(String(raw)))
    return zero;
  return Prisma.Decimal.max(zero, p.amount.minus(raw));
}

export function scorePayments(
  rules: Frozen,
  payments: readonly Payment[],
  friends: number,
  ceiling: number | null,
  history = false,
): SpendProgress {
  // No operator cap when null. Leave room to detect an Int overflow instead of silently truncating.
  const cap = ceiling ?? 2_147_483_648;
  const ledger: History[] = [];
  let total = 0n;
  let remainder = 0n;
  let earned = 0;
  let index = 0;
  let unpriced = false;
  const { entry, mode, tiers, currency } = rules;
  for (const payment of payments) {
    if (!rules.purchases.includes(payment.purchaseType)) continue;
    const rate = rules.rates[payment.currency];
    const net = netPayment(payment);
    const convert = (v: Prisma.Decimal): bigint =>
      rate ? BigInt(v.times(rate).times(100).floor().toFixed(0)) : 0n;
    const base = convert(net);
    const value = base * BigInt(rules.weights?.[payment.purchaseType] ?? 100) / 100n;
    if (!rate && net.gt(0)) unpriced = true;
    total += value;
    remainder += value;
    const before = earned;
    // In PAYMENT mode discard only the remainder, never restart the tiers.
    while (earned < cap - entry) {
      const price = BigInt(tiers[index]!.priceMinor);
      const boundary = Math.min(cap - entry, (tiers[index + 1]?.from ?? cap + 1) - 1);
      const take = Math.min(boundary - earned, Number(remainder / price));
      if (!take) break;
      remainder -= BigInt(take) * price;
      earned += take;
      if (earned === boundary && tiers[index + 1]) index++;
    }
    if (mode === 'PAYMENT') remainder = 0n;
    if (history && payment.fulfilledAt) {
      ledger.push({
        at: payment.fulfilledAt.toISOString(),
        kind: payment.purchaseType,
        base: String(base),
        amount: String(value),
        returned: String(convert(payment.amount) - base),
        tickets: earned - before,
        unpriced: !rate,
      });
      if (ledger.length > 30) ledger.shift();
    }
  }
  const count = Math.min(cap, entry + earned + friends);
  if (count > 2_147_483_647) throw new ConflictException('CONTEST_TICKET_OVERFLOW');
  const price = tiers[index]!.priceMinor;
  return {
    mode,
    entry,
    tiers,
    purchases: rules.purchases,
    ...(rules.weights ? { weights: rules.weights } : {}),
    currency,
    total: String(total),
    count,
    spend: earned,
    referrals: count - earned - entry,
    next: count === cap ? null : price - Number(remainder),
    progress: count === cap ? 100 : Math.floor((Number(remainder) * 100) / price),
    history: ledger.reverse(),
    unpriced,
  };
}

const select = {
  id: true,
  userId: true,
  currency: true,
  amount: true,
  gatewayData: true,
  fulfilledAt: true,
  status: true,
  gatewayType: true,
  purchaseType: true,
} as const;

// Acquire the same row locks refund writers need, before the final read. In a draw
// or a release the locks last until the award commits. Live views never lock.
async function lockReceipts(
  db: Prisma.TransactionClient,
  window: Window,
  users: string[],
): Promise<void> {
  await db.$queryRaw(Prisma.sql`SELECT id FROM transactions
    WHERE user_id IN (${Prisma.join(users)}) AND fulfilled_at >= ${window.startAt} AND fulfilled_at < ${window.endAt}
      AND status = 'COMPLETED' ORDER BY id FOR SHARE`);
}

// Use the very same qualifying payment for the operator's review and the draw.
export async function eligibleSpendReferrals(
  db: Prisma.TransactionClient,
  contest: Pick<Window, 'startAt' | 'endAt'>,
  users: string[],
  lock = false,
) {
  const window = { gte: contest.startAt, lt: contest.endAt };
  const friends = await db.referral.findMany({
    where: {
      referrerId: { in: users },
      qualifiedAt: window,
      level: 1,
      qualifiedTransactionId: { not: null },
    },
    select: { referrerId: true, referredId: true, qualifiedTransactionId: true },
  });
  const paid = new Map<string, string>();
  for (let start = 0; start < friends.length; start += 1000) {
    const batch = friends.slice(start, start + 1000).map((f) => f.qualifiedTransactionId!);
    if (lock)
      await db.$queryRaw(
        Prisma.sql`SELECT id FROM transactions WHERE id IN (${Prisma.join(batch)}) ORDER BY id FOR SHARE`,
      );
    const purchases = await db.transaction.findMany({ where: { id: { in: batch } }, select });
    for (const p of purchases) {
      if (
        p.fulfilledAt &&
        p.fulfilledAt >= contest.startAt &&
        p.fulfilledAt < contest.endAt &&
        netPayment(p).eq(p.amount) &&
        p.amount.gt(0)
      )
        paid.set(p.id, p.userId);
    }
  }

  return friends.filter(
    (f) => f.referrerId !== f.referredId && paid.get(f.qualifiedTransactionId!) === f.referredId,
  );
}

export async function spendBalances(
  db: Prisma.TransactionClient,
  contest: Window,
  ids: readonly string[],
  history = false,
  lock = false,
): Promise<Map<string, SpendProgress>> {
  const rules = frozen(contest.spendTickets);
  const result = new Map<string, SpendProgress>();
  const window = { gte: contest.startAt, lt: contest.endAt };
  for (let offset = 0; offset < ids.length; offset += 500) {
    const users = ids.slice(offset, offset + 500);
    if (lock) await lockReceipts(db, contest, users);
    const payments = await db.transaction.findMany({
      where: {
        userId: { in: users },
        fulfilledAt: window,
        amount: { gt: 0 },
        status: {
          in: history
            ? [TransactionStatus.COMPLETED, TransactionStatus.REFUNDED, TransactionStatus.CANCELED]
            : [TransactionStatus.COMPLETED],
        },
        purchaseType: { in: rules.purchases },
        gatewayType: {
          notIn: [PaymentGatewayType.PARTNER_BALANCE, PaymentGatewayType.OPERATOR_GRANT],
        },
      },
      select,
      orderBy: [{ fulfilledAt: 'asc' }, { id: 'asc' }],
    });
    const byUser = new Map<string, Payment[]>();
    for (const p of payments) {
      const list = byUser.get(p.userId) ?? [];
      list.push(p);
      byUser.set(p.userId, list);
    }
    const referrals = new Map<string, number>();
    if (contest.ticketsPerReferral) {
      const friends = await eligibleSpendReferrals(db, contest, users, lock);
      for (const f of friends) {
        referrals.set(
          f.referrerId,
          (referrals.get(f.referrerId) ?? 0) + contest.ticketsPerReferral,
        );
      }
    }
    for (const id of users)
      result.set(
        id,
        scorePayments(
          rules,
          byUser.get(id) ?? [],
          referrals.get(id) ?? 0,
          contest.maxTicketsPerUser,
          history,
        ),
      );
  }
  return result;
}

export const spendSelect = {
  spendTickets: true,
  startAt: true,
  endAt: true,
  maxTicketsPerUser: true,
  ticketsPerReferral: true,
} as const;

export async function reducedTickets(
  db: Prisma.TransactionClient,
  contest: Window,
  contestId: string,
  ids: string[],
  lock = false,
): Promise<Set<string>> {
  if (!contest.spendTickets || !ids.length) return new Set();
  const rows = await db.contestEntry.findMany({
    where: { contestId, userId: { in: ids } },
    select: { userId: true, tickets: true },
  });
  const drawn = new Map(rows.map((r) => [r.userId, r.tickets]));
  const live = await spendBalances(db, contest, ids, false, lock);
  return new Set(ids.filter((id) => !drawn.get(id) || (live.get(id)?.count ?? 0) < drawn.get(id)!));
}

export async function verifyPrize(
  db: Prisma.TransactionClient,
  contest: Window,
  contestId: string,
  userId: string,
): Promise<void> {
  if ((await reducedTickets(db, contest, contestId, [userId], true)).size)
    throw new ConflictException('CONTEST_TICKETS_REDUCED');
}

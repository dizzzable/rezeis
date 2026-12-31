import { assertGatewayAmount, type GatewayAmountLimits } from '../utils/gateway-checkout-policy.util';
import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { Readable } from 'node:stream';
import {
  PlanAvailability,
  Prisma,
  PurchaseChannel,
  PurchaseType,
  Subscription,
  SubscriptionStatus,
  Transaction,
  TransactionStatus,
  TrialClaimStatus,
} from '@prisma/client';

import { ExtensionRegistryService } from '../../extensions/extension-registry.service';
import { listWindow } from '../../../common/prisma/list-window';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { readTrialSettings, TrialSettings } from '../../plans/utils/trial-settings.util';
import {
  isConvertibleTrial,
  isPlanAvailabilityRefusal,
  SubscriptionQuoteService,
} from '../../subscriptions/services/subscription-quote.service';
import {
  countCommittedTrialClaimUnits,
  lockTrialClaimUser,
  findResumablePaidTrialClaim,
  reservePaidTrialClaim,
} from '../../subscriptions/services/trial-claim-ledger.util';
import { CreateTransactionDraftDto } from '../dto/create-transaction-draft.dto';
import { invoiceState } from '../utils/invoice-state.util';
import { ListTransactionsQueryDto } from '../dto/list-transactions-query.dto';
import {
  AdminPaymentManualReviewInterface,
  AdminPaymentRefundSummaryInterface,
  AdminPaymentTransactionInterface,
  AdminPaymentTransactionListItemInterface,
} from '../interfaces/admin-payment-transaction.interface';
import { readDelayGrant } from '../utils/antilopay-delay-grant.util';
import type { AntilopayDelay } from '../utils/antilopay-recurrent.util';
import { missingWebhookTransactionIdsSql } from '../utils/missing-webhook.util';
import { readRefundLedger } from '../utils/payment-refund-ledger.util';
import { CSV_BOM, csvLine } from '../utils/payments-csv.util';
import { stuckPendingCutoff } from '../utils/stuck-pending.util';
import {
  autopayNotAvailable,
  PROVIDER_SUBSCRIPTION_SNAPSHOT_KEY,
  ProviderSubscriptionTerms,
  renewsOntoAnotherPlan,
  resolveProviderSubscriptionTerms,
} from '../utils/provider-subscription-terms.util';
import { assertOffer60, hasOffer60 } from '../../extensions/checkout60';
import { SUBSCRIPTION_IS_LIFETIME_CODE, subscriptionIsLifetime } from '../utils/lifetime-renewal.util';
import { readWithheldConversion, TRIAL_CONVERSION_SNAPSHOT_KEY } from '../utils/trial-conversion.util';

/**
 * The namespaces the importers put in front of a donor platform's payment id,
 * so an imported row can never collide with a live checkout:
 *
 *   - `altshop-importer.service.ts`   → `altshop:${source.id}`
 *   - `bedolaga-importer.service.ts`  → `bedolaga:${donor.id}`
 *   - `remnashop-importer.service.ts` → `'remnashop:' + transaction.id`
 *
 * (The StealthNet importer keeps the donor's `order_id` as it was.) The cabinet
 * shows a subscriber such a payment's number WITHOUT the namespace — it would
 * name the platform they came from — so a number quoted to support is looked
 * up under each of these too. `payments-transactions-list-filters.spec.ts`
 * reads the importers and fails when this list no longer matches them.
 */
export const IMPORTED_PAYMENT_ID_PREFIXES = ['altshop', 'bedolaga', 'remnashop'] as const;

/**
 * The columns of `GET admin/payments/transactions/export.csv`, in the order an
 * accountant reads them: our reference, the provider's, what was paid and in
 * what, who paid, what it bought, and the two stamps that decide whether the
 * money stands (`refunded_at`) or waits for a person (`needs_review`).
 */
const TRANSACTIONS_CSV_HEADER = [
  'record_id',
  'payment_id',
  'gateway_id',
  'gateway',
  'status',
  'purchase_type',
  'channel',
  'currency',
  'amount',
  'payment_asset',
  'user_id',
  'user_telegram_id',
  'user_username',
  'user_name',
  'user_email',
  'subscription_id',
  'renewed_subscription_ids',
  'plan_name',
  'created_at',
  'fulfilled_at',
  'refunded_at',
  'refunded_total',
  'needs_review',
] as const;

/**
 * Upper bound of Postgres `int8`, which `users.telegram_id` is. A digit string
 * above it cannot be a Telegram id, and binding it anyway fails the whole
 * request in Postgres (`22003 value out of range for type bigint`, Prisma
 * P2020) — a 500 for what is only a search that matches nobody.
 */
const MAX_POSTGRES_BIGINT = 9223372036854775807n;

@Injectable()
export class PaymentsTransactionsService {
  public constructor(
    private readonly prismaService: PrismaService,
    private readonly subscriptionQuoteService: SubscriptionQuoteService,
    @Optional() private readonly extensions?: ExtensionRegistryService,
  ) {}

  public async listTransactions(
    query: ListTransactionsQueryDto,
  ): Promise<{ readonly items: readonly AdminPaymentTransactionListItemInterface[]; readonly total: number }> {
    const where = await this.buildTransactionWhere(query);
    if (where === null) {
      return { items: [], total: 0 };
    }

    const limit = query.limit ?? 50;
    const { boundary, direction, skip } = listWindow(query.cursor, query.offset ?? 0);

    const [transactions, total] = await Promise.all([
      this.prismaService.transaction.findMany({
        where: boundary ? { AND: [where, boundary] } : where,
        select: LIST_SELECT,
        orderBy: [{ createdAt: direction }, { id: direction }],
        take: limit,
        skip,
      }),
      this.prismaService.transaction.count({ where }),
    ]);

    if (direction === 'asc') transactions.reverse();
    return {
      items: transactions.map(mapAdminPaymentTransactionListItem),
      total,
    };
  }

  /**
   * The list as CSV — the same filter, no page (`payments:export`).
   *
   * Cursor-paged through Postgres by `id` so memory stays bounded whatever the
   * ledger's size and the answer starts flowing before the last row is read.
   * The same `buildTransactionWhere` decides what goes in, so the file cannot
   * disagree with the page the operator was looking at.
   *
   * The columns are the ones an accountant reconciles against a provider's
   * statement — our reference, the provider's, the sum in its currency, the
   * delivery and refund stamps — not a dump of every column.
   */
  public async streamTransactionsCsv(query: ListTransactionsQueryDto): Promise<Readable> {
    const where = await this.buildTransactionWhere(query);
    if (where === null) {
      return Readable.from([`${CSV_BOM}${csvLine(TRANSACTIONS_CSV_HEADER)}`]);
    }
    // Bound outside the generator: TypeScript's narrowing of `where` does not
    // cross into a nested function, and the generator needs the non-null type
    // to pick Prisma's `include` payload.
    const exportWhere: Prisma.TransactionWhereInput = where;
    const prisma = this.prismaService;
    async function* iterate(): AsyncGenerator<string> {
      yield `${CSV_BOM}${csvLine(TRANSACTIONS_CSV_HEADER)}`;
      const pageSize = 500;
      let cursor: string | null = null;
      while (true) {
        const rows: ListedTransaction[] = await prisma.transaction.findMany({
          where: exportWhere,
          select: LIST_SELECT,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: pageSize,
          ...(cursor === null ? {} : { cursor: { id: cursor }, skip: 1 }),
        });
        if (rows.length === 0) break;
        for (const row of rows) {
          const item = mapAdminPaymentTransactionListItem(row);
          yield csvLine([
            item.id,
            item.paymentId,
            item.gatewayId ?? '',
            item.gatewayType,
            item.status,
            item.purchaseType,
            item.channel,
            item.currency,
            item.amount,
            item.paymentAsset ?? '',
            item.userId,
            item.userTelegramId ?? '',
            item.userUsername ?? '',
            item.userName ?? '',
            item.userEmail ?? '',
            item.subscriptionId ?? '',
            item.lineItemSubscriptionIds.join(' '),
            planNameOf(item.planSnapshot) ?? '',
            item.createdAt,
            item.fulfilledAt ?? '',
            item.refund?.refundedAt ?? '',
            item.refund?.refundedTotal ?? '',
            item.manualReview?.reason ?? '',
          ]);
        }
        const last = rows[rows.length - 1];
        if (last === undefined || rows.length < pageSize) break;
        cursor = last.id;
      }
    }
    return Readable.from(iterate());
  }

  /**
   * The filter of the list, as one `where` — shared by the page, the payment's
   * details lookup and the CSV export, so the file an operator downloads is
   * exactly the list they are looking at.
   *
   * `null` means "nobody matches, and asking Postgres would either return
   * nothing anyway or fail the request": a user search that resolved to no
   * customer, or a Telegram id past `int8`.
   */
  private async buildTransactionWhere(
    query: ListTransactionsQueryDto,
  ): Promise<Prisma.TransactionWhereInput | null> {
    const where: Prisma.TransactionWhereInput = {};
    // Filters that are themselves a choice between columns. Collected apart and
    // joined under `AND`: written straight into `where.OR`, the second would
    // silently replace the first.
    const alternatives: Prisma.TransactionWhereInput[] = [];

    if (query.userId !== undefined) {
      where.userId = query.userId;
    }
    if (query.subscriptionId !== undefined) {
      // A combined renewal names no subscription of its own; each one it pays
      // for is a line item. Those payments are resolved FIRST, by the indexed
      // `transaction_items.subscription_id`, and joined in as plain ids: written
      // as `subscriptionId = X OR items: { some: … }` the second branch is a
      // subquery, Postgres cannot combine it with the first, and it scanned
      // every row of `transactions` (twice — page and count). As ids, the OR is
      // a BitmapOr of the `subscription_id` index and the primary key.
      const lineItems = await this.prismaService.transactionItem.findMany({
        where: { subscriptionId: query.subscriptionId },
        select: { transactionId: true },
      });
      const lineItemTransactionIds = [...new Set(lineItems.map((item) => item.transactionId))];
      alternatives.push({
        OR: [
          { subscriptionId: query.subscriptionId },
          ...(lineItemTransactionIds.length > 0 ? [{ id: { in: lineItemTransactionIds } }] : []),
        ],
      });
    }
    if (query.q !== undefined) {
      // Exact on all three, so each branch is an index lookup (`payment_id` is
      // unique, `gateway_id` indexed since 20260918120000, `id` the key).
      // Only a prefix normalization for a read filter. Never changes payment/provider IDs.
      const exactId = await this.extensions?.transactionSearch(query.q);
      alternatives.push(exactId ? { id: exactId } : {
        OR: [
          { paymentId: { in: paymentIdCandidates(query.q) } },
          { gatewayId: query.q },
          { id: query.q },
        ],
      });
    }
    if (query.status) {
      where.status = query.status;
    }
    if (query.gatewayType) {
      where.gatewayType = query.gatewayType;
    }
    if (query.purchaseType) {
      where.purchaseType = query.purchaseType;
    }
    if (query.dateFrom || query.dateTo) {
      where.createdAt = {};
      if (query.dateFrom) {
        where.createdAt.gte = new Date(query.dateFrom);
      }
      if (query.dateTo) {
        where.createdAt.lte = new Date(query.dateTo);
      }
    }
    if (query.refunded === true) {
      // See `ListTransactionsQueryDto.refunded`: the key is absent on a payment
      // nobody refunded, and `<> ''` is NULL — false — on an absent key.
      alternatives.push({ gatewayData: { path: ['refundReversedAt'], not: '' } });
    }
    if (query.needsReview === true) {
      // Strict JSON equality on the boolean the reconciler writes, so a truthy
      // leftover string can never put an ordinary payment into the queue.
      alternatives.push({ gatewayData: { path: ['paymentNeedsManualReview'], equals: true } });
    }
    if (query.stuckPending === true) {
      // The analytics counter's own rule (`stuck-pending.util.ts`): PENDING an
      // hour after the checkout started, for a sum above zero. As an alternative
      // under `AND`, so choosing the gateway from the counter's badge narrows
      // rather than replaces.
      alternatives.push({
        status: TransactionStatus.PENDING,
        amount: { gt: 0 },
        createdAt: { lt: stuckPendingCutoff(new Date()) },
      });
    }
    if (query.missingWebhook === true) {
      // The counter's rule over two tables that share no foreign key: fetch the
      // bounded ids it names and narrow by them. Empty means "nobody matches",
      // said without asking Postgres for the page.
      const missingWebhookIds = await this.findMissingWebhookTransactionIds();
      if (missingWebhookIds.length === 0) return null;
      alternatives.push({ id: { in: missingWebhookIds } });
    }
    // Universal user search: Telegram ID, email, username, or internal CUID
    if (query.userSearch) {
      const search = query.userSearch.trim();
      if (search.length > 0) {
        const isNumeric = /^\d+$/.test(search);
        if (isNumeric && BigInt(search) > MAX_POSTGRES_BIGINT) {
          // All digits and past `int8`: not a Telegram id, and the other three
          // things this searches (a cuid, an email, a username) are never all
          // digits. Nobody matches — said without asking Postgres, which would
          // fail the request instead (see MAX_POSTGRES_BIGINT).
          return null;
        }
        const matchingUsers = await this.prismaService.user.findMany({
          where: isNumeric
            ? { telegramId: BigInt(search) }
            : {
                OR: [
                  { id: search },
                  { email: { equals: search, mode: 'insensitive' } },
                  { username: { equals: search, mode: 'insensitive' } },
                ],
              },
          select: { id: true },
          take: 50,
        });
        if (matchingUsers.length === 0) {
          // No matching users — return empty result immediately
          return null;
        }
        const matchingUserIds = matchingUsers.map((u) => u.id);
        if (query.userId === undefined) {
          where.userId = { in: matchingUserIds };
        } else if (!matchingUserIds.includes(query.userId)) {
          // Both filters name a customer, and not the same one. This used to
          // overwrite `where.userId`, so the search box silently replaced the
          // client a `?userId=` link had opened the list on — showing another
          // customer's payments under the first one's filter.
          return null;
        }
      }
    }
    if (alternatives.length > 0) {
      where.AND = alternatives;
    }
    return where;
  }

  /**
   * The ids of the transactions no callback ever arrived for, newest first, as
   * the «Транзакции без вебхука» drill-down names them.
   *
   * One raw statement rather than two Prisma reads: the rule is a `NOT EXISTS`
   * across `transactions` and `payment_webhook_events`, which those tables'
   * string-joined `payment_id` cannot express as a relation filter, and reading
   * every row to compare them in Node would be the whole ledger.
   */
  private async findMissingWebhookTransactionIds(): Promise<string[]> {
    const rows = await this.prismaService.$queryRaw<readonly { readonly id: string }[]>(
      missingWebhookTransactionIdsSql(),
    );
    return rows.map((row) => row.id);
  }

  public async createDraft(
    input: CreateTransactionDraftDto,
  ): Promise<AdminPaymentTransactionInterface> {
    return this.createDraftInternal(input, false);
  }

  /**
   * Trusted checkout entry point. Unlike the admin draft endpoint it may
   * reserve a paid-trial quota slot because its callers proceed directly to a
   * provider charge or partner-balance debit.
   */
  public async createCheckoutDraft(
    input: CreateTransactionDraftDto,
    options: {
      /**
       * The buyer chose «для автоматического списания» on a gateway whose
       * provider runs the subscription. A separate option rather than a DTO
       * field so the admin draft endpoint can never create one.
       */
      readonly amountLimits?: GatewayAmountLimits;
      readonly storedMethod?: boolean;
      readonly providerSubscription?: boolean;
      /** Antilopay: CARD or SBP, the payer's choice for that subscription. */
      readonly autopayMethod?: unknown;
      /**
       * Antilopay SBP: the delay of the first charge this sign-up is made with,
       * settled with what the payer was shown (`settleDelayWithConsent`). It
       * goes into the terms, so a draft with a delay is never reused for one
       * without, nor the reverse.
       */
      readonly delay?: AntilopayDelay | null;
    } = {},
  ): Promise<AdminPaymentTransactionInterface> {
    return this.createDraftInternal(
      input,
      true,
      options.providerSubscription === true,
      options.autopayMethod,
      options.delay ?? null,
      options.amountLimits,
      options.storedMethod,
    );
  }

  private async createDraftInternal(
    input: CreateTransactionDraftDto,
    allowPaidTrialReservation: boolean,
    providerSubscription = false,
    autopayMethod: unknown = undefined,
    delay: AntilopayDelay | null = null,
    amountLimits?: GatewayAmountLimits,
    storedMethod = false,
  ): Promise<AdminPaymentTransactionInterface> {
    if ((input.purchaseType as unknown as string) === 'TRIAL') {
      throw new BadRequestException({
        code: 'PAYMENT_DRAFT_TRIAL_UNSUPPORTED',
        message: 'Trial purchases cannot be converted to transaction drafts.',
      });
    }
    const channel = input.channel ?? PurchaseChannel.WEB;

    // Idempotent checkout replay must be resolved before quote eligibility:
    // the draft's own unresolved RESERVED unit intentionally consumes the last
    // slot and would otherwise make its replay quote look ineligible.
    const replay = await this.findReusablePendingDraftByRequest(input, channel);
    const replayAvailability =
      replay === null ? null : readSnapshotAvailability(replay.planSnapshot);

    // Enforce the per-user subscription cap for purchases that CREATE a new
    // subscription (NEW / ADDITIONAL). Previously the cap lived only in the
    // action-policy (UI gating), so a direct checkout call — or the reiwa
    // edge racing the policy — could exceed `maxSubscriptions` and buy an
    // unlimited number of subscriptions even with multi-subscription
    // disabled. RENEW / UPGRADE operate on an existing subscription and never
    // increase the count, so they are exempt (renewing an expired sub must
    // stay possible at the cap). Add-on top-ups run through
    // `AddOnPurchaseService` (not this draft path) and never create a new sub.
    //
    // A buyer holding a trial is refused first, and with a code of its own: the
    // purchase converts that trial (UPGRADE), which takes no slot, so at the cap
    // too "upgrade your trial" is the answer and "limit reached" is not. See
    // `isConvertibleTrial`.
    if (
      input.purchaseType === PurchaseType.NEW ||
      input.purchaseType === PurchaseType.ADDITIONAL
    ) {
      const capacity = await this.subscriptionQuoteService.getSubscriptionCapacity(input.userId);
      if (capacity.convertibleTrialId !== null) {
        throw new BadRequestException({
          code: 'TRIAL_UPGRADE_REQUIRED',
          message:
            'The user holds a trial subscription; a purchase upgrades it instead of creating another subscription.',
        });
      }
      if (!capacity.capacityAvailable) {
        throw new BadRequestException({
          code: 'SUBSCRIPTION_LIMIT_REACHED',
          message: 'The user has reached the maximum number of active subscriptions.',
        });
      }
    }
    const quote = await this.subscriptionQuoteService.getQuote({
      userId: input.userId,
      purchaseType: input.purchaseType,
      subscriptionId: input.sourceSubscriptionId,
      planId: input.planId,
      durationDays: input.durationDays,
      channel,
      gatewayType: input.gatewayType,
      currencyOverride: input.currencyOverride,
      // `replayAvailability` is only non-null when `replay` is, so the added
      // `replay !== null` selects the same branch — it is there so the compiler
      // can see the link the reader already knows, instead of a bare `!`. Same
      // shape as the paid-trial guard below.
      ...(replay !== null && replayAvailability === PlanAvailability.TRIAL
        ? { excludeTrialTransactionId: replay.id }
        : {}),
    });
    if (
      !quote.isEligible ||
      quote.price === null ||
      quote.selectedPlan === null ||
      quote.selectedDuration === null
    ) {
      // A renewal or an upgrade of a subscription with no end date is refused
      // by name, for every door this draft serves — a gateway, the partner
      // balance, the admin draft, a Platega or RollyPay sign-up — so the
      // cabinet says why rather than "could not pay".
      if (quote.warnings.some((warning) => warning.code === SUBSCRIPTION_IS_LIFETIME_CODE)) {
        throw subscriptionIsLifetime(input.purchaseType === PurchaseType.UPGRADE ? 'UPGRADE' : 'RENEW');
      }
      // A plan or term no longer offered gets a code of its own. The safe
      // filter strips `warnings`, so under the shared code below a client
      // cannot tell a withdrawn plan from any other refusal — and the cabinet's
      // answer to a withdrawn plan (drop the stale list, choose again) is a
      // loop for everything else. Allowlisted in `AdminSafeExceptionFilter`.
      if (isPlanAvailabilityRefusal(quote.warnings)) {
        throw new BadRequestException({
          code: 'PAYMENT_DRAFT_PLAN_NOT_AVAILABLE',
          message: 'The selected plan or duration is no longer available.',
          warnings: quote.warnings,
        });
      }
      throw new BadRequestException({
        code: 'PAYMENT_DRAFT_QUOTE_NOT_ELIGIBLE',
        message: 'Quote is not eligible for transaction draft creation.',
        warnings: quote.warnings,
      });
    }
    // Bind the values the guard above just proved non-null. The paid-trial path
    // does its work inside a `$transaction` callback, and narrowing on a
    // property does not cross that function boundary — the compiler must be able
    // to see the proof at the point of use, not only where it was made.
    const selectedPlan = quote.selectedPlan;
    const price = quote.price;
    if ((providerSubscription || storedMethod) && hasOffer60(price)) throw autopayNotAvailable('PURCHASE_TYPE');
    assertGatewayAmount(amountLimits, price.price, price.currency);
    if (selectedPlan.availability === PlanAvailability.TRIAL && !allowPaidTrialReservation) {
      throw trialDraftRequiresCheckout();
    }
    // The subscription a RENEW or an UPGRADE acts on. The quote selects the
    // buyer's latest one when the request names none, and it does so for every
    // purchase type — which is why a purchase that CREATES a subscription (NEW,
    // ADDITIONAL) records none: its subscription does not exist until fulfilment
    // writes it. Recording the selected one pointed everything that reads the
    // payment before then at somebody else's subscription: a provider
    // subscription made from it renewed the OLD one while the new one lapsed,
    // or the sweep cancelled it as "moved to another plan".
    const sourceSubscriptionId = input.sourceSubscriptionId ?? quote.selectedSubscriptionId ?? null;
    const draftSubscriptionId = createsSubscription(input.purchaseType) ? null : sourceSubscriptionId;
    // Read for every UPGRADE: whether it converts the buyer's trial is marked on
    // the draft, and fulfilment refuses a second conversion of one trial
    // (`isTrialConversionSnapshot`). A RENEW needs it only to be a provider
    // subscription.
    const source =
      input.purchaseType === PurchaseType.UPGRADE ||
      (providerSubscription && input.purchaseType === PurchaseType.RENEW)
        ? await this.readSourceSubscription(input.userId, sourceSubscriptionId)
        : null;
    const convertsTrial =
      input.purchaseType === PurchaseType.UPGRADE && source !== null && isConvertibleTrial(source);
    let providerSubscriptionTerms: ProviderSubscriptionTerms | null = null;
    if (providerSubscription) {
      // The provider repeats the first charge's sum every period, and each
      // later charge is delivered as a RENEW of one subscription. So a purchase
      // may become one when its first charge buys what every later charge
      // will: the plan's full price for one whole term of it.
      //
      // A new subscription (NEW, ADDITIONAL) is created by its first charge and
      // renewed by the later ones; a RENEW renews the one it names. So is an
      // UPGRADE — «Сменить тариф», up or down, and what buying beside a trial
      // is (`isConvertibleTrial`). It is priced like a new purchase, the target
      // plan's full price (what the old plan had left is added as days, never
      // taken off the price), and its term starts at payment
      // (`UPGRADE_RESETS_EXPIRY`); the subscription it moves is the one the
      // later charges renew. Until its first charge lands that subscription is
      // still on the old plan — `strandedReason` knows (`planChangeOf`), and an
      // autopay left on the old plan is stopped by the sweep once it lands.
      // A paid trial is a one-off by definition.
      //
      // The subscription changed must be the buyer's own, and one they may
      // change: not a subscription the operator froze (the change would write
      // it ACTIVE — `isConvertibleTrial` keeps a frozen trial out for the same
      // reason) nor a deleted one. Every later charge renews it, so naming
      // anything else would renew somebody else's, or a frozen one, forever.
      if (
        input.purchaseType !== PurchaseType.NEW &&
        input.purchaseType !== PurchaseType.ADDITIONAL &&
        input.purchaseType !== PurchaseType.RENEW &&
        input.purchaseType !== PurchaseType.UPGRADE
      ) {
        throw autopayNotAvailable('PURCHASE_TYPE');
      }
      if (
        input.purchaseType === PurchaseType.UPGRADE &&
        (source === null ||
          source.status === SubscriptionStatus.DISABLED ||
          source.status === SubscriptionStatus.DELETED)
      ) {
        throw autopayNotAvailable('PURCHASE_TYPE');
      }
      if (selectedPlan.availability === PlanAvailability.TRIAL) {
        throw autopayNotAvailable('TRIAL');
      }
      // A renewal onto another plan — an archived plan's replacement, a plan
      // chosen at renewal — leaves the subscription on its old plan until the
      // new plan's term begins, which is the end of the current one when terms
      // are durable. The sweep would read that as a move and cancel the
      // sign-up, silently. Refused here instead, where the buyer is told.
      if (
        input.purchaseType === PurchaseType.RENEW &&
        source !== null &&
        renewsOntoAnotherPlan(source.planSnapshot, selectedPlan.id)
      ) {
        throw autopayNotAvailable('PLAN_CHANGE');
      }
      const resolved = resolveProviderSubscriptionTerms({
        gatewayType: input.gatewayType,
        currency: price.currency,
        amount: price.price,
        durationDays: quote.selectedDuration.days,
        discountSource: price.discountSource,
        planId: selectedPlan.id,
        // The subscription a plan change moves is named from the start: it is
        // the one the later charges renew, and the checkout refuses a second
        // live provider subscription on it. Until its first charge lands it is
        // still on the old plan — `strandedReason` knows (`trialConversion` for
        // a trial, `planChange` for any other).
        subscriptionId:
          input.purchaseType === PurchaseType.RENEW || input.purchaseType === PurchaseType.UPGRADE
            ? sourceSubscriptionId
            : null,
        method: autopayMethod,
        delay,
      });
      if ('refusal' in resolved) {
        throw autopayNotAvailable(resolved.refusal);
      }
      providerSubscriptionTerms = resolved.terms;
    }
    // The terms sit in the snapshot, so the pending-draft reuse below, which
    // compares snapshots, never hands an ordinary payment link to a buyer who
    // chose automatic charging, nor the reverse.
    const draftPlanSnapshot = buildTransactionDraftSnapshot({
      purchaseType: input.purchaseType,
      selectedPlan,
      selectedDurationDays: quote.selectedDuration.days,
      providerSubscription: providerSubscriptionTerms,
      convertsTrial,
    });
    const draftMatch = {
      userId: input.userId,
      subscriptionId: draftSubscriptionId,
      purchaseType: input.purchaseType,
      channel,
      gatewayType: input.gatewayType,
      currency: price.currency,
      amount: price.price,
      planSnapshot: draftPlanSnapshot,
    } as const;

    if (replay !== null && replayAvailability === PlanAvailability.TRIAL) {
      if (!matchesPendingDraft(replay, draftMatch)) {
        throw new BadRequestException({
          code: 'TRIAL_PENDING_CHECKOUT_STALE',
          message:
            'The pending paid-trial checkout no longer matches current terms and must be resolved before starting another.',
        });
      }
      await this.ensureExistingTrialReservation(replay, selectedPlan.trialSettings);
      return mapAdminPaymentTransaction(replay);
    }

    if (selectedPlan.availability === PlanAvailability.TRIAL) {
      const transaction = await this.prismaService.$transaction(async (tx) => {
        await lockTrialClaimUser(tx, input.userId);
        const existingPendingDraft = await this.findExistingPendingDraft(draftMatch, tx);
        if (existingPendingDraft !== null) {
          const existingClaim = await tx.trialClaim.findUnique({
            where: { transactionId: existingPendingDraft.id },
          });
          if (existingClaim === null || existingClaim.status === 'RELEASED') {
            const usedUnits = await countCommittedTrialClaimUnits(tx, input.userId);
            if (usedUnits >= selectedPlan.trialSettings.maxClaims) {
              throw trialClaimLimitReached();
            }
          }
          await reservePaidTrialClaim(tx, {
            userId: input.userId,
            planId: selectedPlan.id,
            transactionId: existingPendingDraft.id,
          });
          return existingPendingDraft;
        }
        const usedUnits = await countCommittedTrialClaimUnits(tx, input.userId);
        if (usedUnits >= selectedPlan.trialSettings.maxClaims) {
          // The draft could not be reused (different gateway, currency or
          // amount), so a second reservation would be required — which the
          // quota forbids. Name the real obstacle: if the block comes from the
          // buyer's own unfinished attempt, that attempt is resolvable.
          const resumable = await findResumablePaidTrialClaim(tx, input.userId);
          throw resumable === null ? trialClaimLimitReached() : trialPendingCheckoutBlocks();
        }
        const created = await tx.transaction.create({
          data: {
            userId: input.userId,
            subscriptionId: draftSubscriptionId,
            status: TransactionStatus.PENDING,
            purchaseType: input.purchaseType,
            channel,
            gatewayType: input.gatewayType,
            currency: price.currency,
            amount: price.price,
            planSnapshot: draftPlanSnapshot as Prisma.InputJsonValue,
            deviceTypes: input.deviceType ? [input.deviceType] : [],
          },
        });
        await reservePaidTrialClaim(tx, {
          userId: input.userId,
          planId: selectedPlan.id,
          transactionId: created.id,
        });
        return created;
      });
      return mapAdminPaymentTransaction(transaction);
    }

    // Read-then-create under the buyer's row lock.
    //
    // The lookup and the insert used to run as two statements with nothing
    // between them, and there is no unique index that could catch the second
    // one: `@@unique([userId, idempotencyKey])` skips NULL keys ("NULLs are
    // distinct in the unique index"), and the checkout DTO has no key at all.
    // A double click, or two tabs, therefore produced two PENDING rows for one
    // purchase — two provider invoices, both payable. The trial path above has
    // always done this under `lockTrialClaimUser`; a plain purchase creates a
    // subscription too, so it gets the same fence (the same `users` row lock,
    // which is also what serializes it against a trial in flight).
    const transaction = await this.prismaService.$transaction(async (tx) => {
      await assertOffer60(tx, input.userId, price);
      await lockPendingDraftUser(tx, input.userId);
      const existingPendingDraft = await this.findExistingPendingDraft(draftMatch, tx);
      if (existingPendingDraft !== null) {
        return existingPendingDraft;
      }
      return tx.transaction.create({
        data: {
          userId: input.userId,
          subscriptionId: draftSubscriptionId,
          status: TransactionStatus.PENDING,
          purchaseType: input.purchaseType,
          channel,
          gatewayType: input.gatewayType,
          currency: price.currency,
          amount: price.price,
          planSnapshot: draftPlanSnapshot as Prisma.InputJsonValue,
          deviceTypes: input.deviceType ? [input.deviceType] : [],
        },
      });
    });
    return mapAdminPaymentTransaction(transaction);
  }

  private async findExistingPendingDraft(input: {
    readonly userId: string;
    readonly subscriptionId: string | null;
    readonly purchaseType: PurchaseType;
    readonly channel: PurchaseChannel;
    readonly gatewayType: Transaction['gatewayType'];
    readonly currency: Transaction['currency'];
    readonly amount: string;
    readonly planSnapshot: Record<string, unknown>;
  }, client: Pick<Prisma.TransactionClient, 'transaction'> = this.prismaService): Promise<Transaction | null> {
    const pendingTransactions = await client.transaction.findMany({
      where: {
        userId: input.userId,
        subscriptionId: input.subscriptionId,
        status: TransactionStatus.PENDING,
        purchaseType: input.purchaseType,
        channel: input.channel,
        gatewayType: input.gatewayType,
        currency: input.currency,
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 10,
    });
    return pendingTransactions.find((transaction) => matchesPendingDraft(transaction, input)) ?? null;
  }

  private async findReusablePendingDraftByRequest(
    input: CreateTransactionDraftDto,
    channel: PurchaseChannel,
  ): Promise<Transaction | null> {
    const pending = await this.prismaService.transaction.findMany({
      where: {
        userId: input.userId,
        subscriptionId: input.sourceSubscriptionId ?? null,
        status: TransactionStatus.PENDING,
        purchaseType: input.purchaseType,
        channel,
        gatewayType: input.gatewayType,
        ...(input.currencyOverride === undefined ? {} : { currency: input.currencyOverride }),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 10,
    });
    return (
      pending.find((transaction) => {
        const snapshot = readSnapshotRecord(transaction.planSnapshot);
        return (
          snapshot?.['id'] === input.planId &&
          snapshot['selectedDurationDays'] === input.durationDays &&
          snapshot['purchaseType'] === input.purchaseType
        );
      }) ?? null
    );
  }

  /**
   * The subscription a RENEW or an UPGRADE names: whether it is a trial of this
   * buyer's the purchase converts — the rule the draft guard above and the
   * action policy use (`isConvertibleTrial`) — and which plan it is on now.
   * Read by id and owner.
   */
  private async readSourceSubscription(
    userId: string,
    subscriptionId: string | null,
  ): Promise<Pick<Subscription, 'isTrial' | 'status' | 'planSnapshot'> | null> {
    if (subscriptionId === null) return null;
    return this.prismaService.subscription.findFirst({
      where: { id: subscriptionId, userId },
      select: { isTrial: true, status: true, planSnapshot: true },
    });
  }

  private async ensureExistingTrialReservation(
    transaction: Transaction,
    settings: TrialSettings,
  ): Promise<void> {
    await this.prismaService.$transaction(async (tx) => {
      await lockTrialClaimUser(tx, transaction.userId);
      const existing = await tx.trialClaim.findUnique({
        where: { transactionId: transaction.id },
      });
      if (
        existing?.status === TrialClaimStatus.RESERVED ||
        existing?.status === TrialClaimStatus.CONSUMED
      ) {
        return;
      }
      const usedUnits = await countCommittedTrialClaimUnits(tx, transaction.userId);
      if (usedUnits >= settings.maxClaims) {
        throw trialClaimLimitReached();
      }
      await reservePaidTrialClaim(tx, {
        userId: transaction.userId,
        planId: readSnapshotPlanId(transaction.planSnapshot),
        transactionId: transaction.id,
      });
    });
  }
}

/** What the payments list says of a delay grant: the days given and the sum the first charge will be. */
function readDelayGrantMark(gatewayData: Prisma.JsonValue | null): { readonly days: number; readonly originalAmount: string } | null {
  const mark = readDelayGrant(gatewayData);
  return mark === null ? null : { days: mark.days, originalAmount: mark.originalAmount };
}

function mapAdminPaymentTransaction(
  transaction: Omit<ListedTransaction, 'user' | 'items'>,
  user?: { id: string; telegramId: bigint | null; username: string | null; name: string; email: string | null } | null,
): AdminPaymentTransactionInterface {
  return {
    id: transaction.id,
    paymentId: transaction.paymentId,
    userId: transaction.userId,
    userTelegramId: user?.telegramId?.toString() ?? null,
    userUsername: user?.username ?? null,
    userName: user?.name ?? null,
    userEmail: user?.email ?? null,
    subscriptionId: transaction.subscriptionId,
    status: transaction.status,
    purchaseType: transaction.purchaseType,
    channel: transaction.channel,
    gatewayType: transaction.gatewayType,
    currency: transaction.currency,
    amount: transaction.amount.toString(),
    paymentAsset: transaction.paymentAsset,
    gatewayId: transaction.gatewayId,
    planSnapshot: transaction.planSnapshot,
    createdAt: transaction.createdAt.toISOString(),
    updatedAt: transaction.updatedAt.toISOString(),
  };
}

/** A list row as `listTransactions` and the CSV export read it: the transaction, its customer, its line items. */
const LIST_SELECT = {
  id: true, paymentId: true, userId: true, subscriptionId: true, status: true,
  purchaseType: true, channel: true, gatewayType: true, currency: true, amount: true,
  paymentAsset: true, gatewayId: true, planSnapshot: true, createdAt: true, updatedAt: true,
  fulfilledAt: true, gatewayData: true,
  user: { select: { id: true, telegramId: true, username: true, name: true, email: true } },
  items: { select: { subscriptionId: true } },
} satisfies Prisma.TransactionSelect;

type ListedTransaction = Prisma.TransactionGetPayload<{ select: typeof LIST_SELECT }>;

function mapAdminPaymentTransactionListItem(
  transaction: ListedTransaction,
): AdminPaymentTransactionListItemInterface {
  return {
    ...mapAdminPaymentTransaction(transaction, transaction.user),
    fulfilledAt: transaction.fulfilledAt?.toISOString() ?? null,
    lineItemSubscriptionIds: [...new Set(transaction.items.map((item) => item.subscriptionId))],
    conversionWithheld: readWithheldConversion(transaction.gatewayData),
    delayGrant: readDelayGrantMark(transaction.gatewayData),
    refund: readRefundSummary(transaction.gatewayData),
    manualReview: readManualReview(transaction.gatewayData),
    invoice: invoiceState(transaction),
  };
}

/**
 * The refund mark off `gatewayData`, or null for a payment nobody gave money
 * back for.
 *
 * `refundReversedAt` is the reversal's own stamp and the only marker a refund
 * and a chargeback share: the ledger alone misses a refund issued in the
 * provider's dashboard, whose notice records the total without an entry.
 *
 * The decline (`refundDeclinedAt`) and the watch's last question ride along: a
 * payment shown as refunded with a `0.00` total, because the provider declined
 * the refund after the purchase was undone, is the state an operator has to be
 * able to see — and ask about again (`PlategaRefundStatusService`).
 */
function readRefundSummary(gatewayData: Prisma.JsonValue | null): AdminPaymentRefundSummaryInterface | null {
  const record = asJsonRecord(gatewayData);
  if (record === null) return null;
  const refundedAt = record['refundReversedAt'];
  if (typeof refundedAt !== 'string' || refundedAt.length === 0) return null;
  const text = (key: string): string | null => {
    const value = record[key];
    return typeof value === 'string' && value.length > 0 ? value : null;
  };
  const total = record['refundedAmountTotal'];
  return {
    refundedAt,
    refundedTotal: typeof total === 'string' ? total : typeof total === 'number' ? String(total) : null,
    refunds: readRefundLedger(gatewayData).map((entry) => ({
      refundId: entry.refundId,
      amount: entry.amount,
      at: entry.at,
    })),
    declinedAt: text('refundDeclinedAt'),
    declinedRefundId: text('refundDeclinedId'),
    providerStatus: text('plategaRefundStatus'),
    checkedAt: text('plategaRefundCheckedAt'),
  };
}

/**
 * Why the payment waits for an operator, off the same column — or null.
 *
 * Strict `=== true`, the same test the expiry sweep makes: the sweep's
 * exemption and this mark have to agree, or the list would show a row the
 * sweep cancels (or hide one it holds for ever).
 */
function readManualReview(gatewayData: Prisma.JsonValue | null): AdminPaymentManualReviewInterface | null {
  const record = asJsonRecord(gatewayData);
  if (record === null || record['paymentNeedsManualReview'] !== true) return null;
  const text = (key: string): string | null => {
    const value = record[key];
    return typeof value === 'string' && value.length > 0 ? value : null;
  };
  const amountMismatchAt = text('amountMismatchAt');
  const providerVerificationReason = text('providerVerificationReason');
  return {
    reason:
      amountMismatchAt !== null
        ? 'AMOUNT_MISMATCH'
        : providerVerificationReason !== null
          ? 'PROVIDER_NOT_CONFIRMED'
          : 'OTHER',
    amountMismatchAt,
    notifiedAmount: text('notifiedAmount'),
    providerStatus: text('providerStatus'),
    providerVerificationReason,
  };
}

function asJsonRecord(value: Prisma.JsonValue | null): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Serializes the "find my pending draft, else create one" of a plain purchase
 * on the buyer's own row, for the rest of the database transaction.
 *
 * The same `SELECT … FOR UPDATE` on `users` that `lockTrialClaimUser`
 * (`subscriptions/services/trial-claim-ledger.util.ts`) takes for trial quota:
 * one row, one order, so a purchase and a trial claim of one buyer cannot
 * interleave either. A user that does not exist cannot own a draft — refused
 * here rather than as a foreign-key failure inside the insert.
 */
async function lockPendingDraftUser(
  client: Pick<Prisma.TransactionClient, '$queryRaw'>,
  userId: string,
): Promise<void> {
  const rows = await client.$queryRaw<readonly { readonly id: string }[]>(Prisma.sql`
    SELECT "id"
    FROM "users"
    WHERE "id" = ${userId}
    FOR UPDATE
  `);
  if (rows.length !== 1) {
    throw new NotFoundException({
      code: 'PAYMENT_DRAFT_USER_NOT_FOUND',
      message: 'User not found.',
    });
  }
}

/** The plan's name off the draft snapshot, for the export's one human column. */
function planNameOf(snapshot: unknown): string | null {
  const name = readSnapshotRecord(snapshot as Prisma.JsonValue)?.['name'];
  return typeof name === 'string' && name.length > 0 ? name : null;
}

/**
 * Every `payment_id` a searched reference can name: itself, and — unless it
 * already carries one — the same number under each importer's namespace, the
 * form the cabinet shows an imported payment in (IMPORTED_PAYMENT_ID_PREFIXES).
 * All equalities on the unique `payment_id` index.
 */
function paymentIdCandidates(reference: string): string[] {
  const namespaced = IMPORTED_PAYMENT_ID_PREFIXES.some((prefix) => reference.startsWith(`${prefix}:`));
  return namespaced
    ? [reference]
    : [reference, ...IMPORTED_PAYMENT_ID_PREFIXES.map((prefix) => `${prefix}:${reference}`)];
}

/** A purchase whose fulfilment creates its subscription, rather than acting on one. */
function createsSubscription(purchaseType: PurchaseType): boolean {
  return purchaseType === PurchaseType.NEW || purchaseType === PurchaseType.ADDITIONAL;
}

function buildTransactionDraftSnapshot(input: {
  readonly purchaseType: PurchaseType;
  readonly selectedPlan: {
    readonly id: string;
    readonly name: string;
    readonly availability: PlanAvailability;
    readonly tag: string | null;
    readonly type: string;
    readonly trafficLimit: number | null;
    readonly deviceLimit: number;
    readonly trafficLimitStrategy: string;
    readonly trialSettings?: TrialSettings;
  };
  readonly selectedDurationDays: number;
  readonly providerSubscription?: ProviderSubscriptionTerms | null;
  /** The UPGRADE converts the buyer's trial — see `isTrialConversionSnapshot`. */
  readonly convertsTrial?: boolean;
}): Record<string, unknown> {
  return {
    ...(input.providerSubscription
      ? { [PROVIDER_SUBSCRIPTION_SNAPSHOT_KEY]: input.providerSubscription }
      : {}),
    ...(input.convertsTrial === true ? { [TRIAL_CONVERSION_SNAPSHOT_KEY]: true } : {}),
    id: input.selectedPlan.id,
    name: input.selectedPlan.name,
    availability: input.selectedPlan.availability,
    tag: input.selectedPlan.tag,
    type: input.selectedPlan.type,
    trafficLimit: input.selectedPlan.trafficLimit,
    deviceLimit: input.selectedPlan.deviceLimit,
    trafficLimitStrategy: input.selectedPlan.trafficLimitStrategy,
    ...(input.selectedPlan.availability === PlanAvailability.TRIAL
      ? { trialSettings: input.selectedPlan.trialSettings ?? readTrialSettings(null) }
      : {}),
    selectedDurationDays: input.selectedDurationDays,
    purchaseType: input.purchaseType,
    snapshotSource: 'ADMIN_TRANSACTION_DRAFT',
  };
}

function readSnapshotRecord(value: Prisma.JsonValue): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readSnapshotAvailability(value: Prisma.JsonValue): PlanAvailability | null {
  const availability = readSnapshotRecord(value)?.['availability'];
  return Object.values(PlanAvailability).includes(availability as PlanAvailability)
    ? (availability as PlanAvailability)
    : null;
}

function readSnapshotPlanId(value: Prisma.JsonValue): string | null {
  const id = readSnapshotRecord(value)?.['id'];
  return typeof id === 'string' && id.length > 0 ? id : null;
}

function trialDraftRequiresCheckout(): BadRequestException {
  return new BadRequestException({
    code: 'TRIAL_DRAFT_REQUIRES_CHECKOUT',
    message: 'Paid trial drafts must be created by a checkout that reserves trial capacity.',
  });
}

function trialClaimLimitReached(): BadRequestException {
  return new BadRequestException({
    code: 'TRIAL_ALREADY_USED',
    message: 'User has reached the trial claim limit',
  });
}

/**
 * The quota is full only because of the buyer's OWN unfinished attempt.
 *
 * Reported apart from `TRIAL_ALREADY_USED` because the two demand opposite
 * things of the buyer: one says the trial is spent and there is nothing to do,
 * the other says an attempt is still open and can be finished or abandoned.
 * Telling someone their trial is used up while it is sitting in their own
 * unpaid draft is how the original report started.
 */
function trialPendingCheckoutBlocks(): BadRequestException {
  return new BadRequestException({
    code: 'TRIAL_PENDING_CHECKOUT_STALE',
    message:
      'A paid-trial checkout is still pending for this user; finish or abandon it before starting another.',
  });
}

function matchesPendingDraft(
  transaction: Transaction,
  input: {
    readonly amount: string;
    readonly planSnapshot: Record<string, unknown>;
  },
): boolean {
  return (
    transaction.amount.toString() === input.amount &&
    stableJsonStringify(transaction.planSnapshot) === stableJsonStringify(input.planSnapshot)
  );
}

function stableJsonStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableJsonStringify(entry)).join(',')}]`;
  }
  const objectValue = value as Record<string, unknown>;
  const sortedKeys = Object.keys(objectValue).sort((left, right) => left.localeCompare(right));
  return `{${sortedKeys
    .map((key) => `${JSON.stringify(key)}:${stableJsonStringify(objectValue[key])}`)
    .join(',')}}`;
}

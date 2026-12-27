import { assertGatewayAmount, gatewayPolicy } from '../utils/gateway-checkout-policy.util';
import { Buffer } from 'node:buffer';
import { isIP } from 'node:net';
import { BadRequestException, Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException, Optional } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { Currency, PaymentGateway, PaymentGatewayType, ProviderSubscriptionStatus, Transaction } from '@prisma/client';
import { firstValueFrom } from 'rxjs';
import { HttpService } from '@nestjs/axios';

import { paymentsConfig } from '../../../common/config/payments.config';
import { EVENT_TYPES, SystemEventsService } from '../../../common/services/system-events.service';
import { appConfig } from '../../../common/config/app.config';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { readAdminBotToken, readEnvBotToken } from '../../../common/utils/admin-bot-token.util';
import {
  CHECKOUT_LIFETIME_MINUTES,
  CHECKOUT_LIFETIME_SECONDS,
  checkoutExpiresAt,
} from '../constants/checkout-lifetime.constant';
import { readGatewaySettings, resolvePlategaPaymentMethod } from '../utils/payment-gateway-settings.util';
import {
  ANTILOPAY_API,
  ANTILOPAY_BAD_RECURRENT_DATA,
  ANTILOPAY_METHOD_UNAVAILABLE,
  ANTILOPAY_NO_RECURRENT_PERMISSION,
  antilopayHeaders,
  signAntilopayBody,
  toAntilopayPrivateKeyPem,
} from '../utils/antilopay-api.util';
import {
  type AntilopayRecurrentRequest,
  buildAntilopayRecurrent,
  readAntilopayPaymentCount,
} from '../utils/antilopay-recurrent.util';
import { isAutopayApproved } from '../utils/gateway-autopay.util';
import { normalizePaymentProviderError, redactPaymentDiagnosticMessage } from '../utils/payment-provider-error.util';
import { buildYookassaReceipt } from '../utils/yookassa-receipt.util';
import { type PlategaBuyerMetadata, plategaBuyerMetadata } from '../utils/platega-buyer.util';
import { AURAPAY_API, aurapayHeaders, aurapaySubscriptionRef } from '../utils/aurapay-subscription.util';
import {
  CASHERA_API,
  CASHERA_CALL_TIMEOUT_MS,
  casheraHeaders,
  casheraIntervalFor,
  parseCasheraSubscription,
} from '../utils/cashera-api.util';
import { aurapayIntervalFor, PLATEGA_INTERVAL_CODE } from '../utils/provider-subscription-period.util';
import {
  autopayNotAvailable,
  autopayRefusedByGateway,
  type ProviderSubscriptionTerms,
  readProviderSubscriptionTerms,
} from '../utils/provider-subscription-terms.util';
import {
  parseRollypayPlans,
  pickRollypayPlan,
  readRollypayPlanIds,
  readRollypayTerminalId,
  ROLLYPAY_API,
  rollypayHeaders,
  rollypayKopecks,
  rollypayPayerId,
} from '../utils/rollypay-subscription.util';
import { ReiwaAdvertisingLinkConfigService } from '../../advertising/services/reiwa-advertising-link-config.service';
import {
  buildResultUrl,
  buildWebhookUrl,
  explicitUrl,
  md5,
  payerMailHost,
  type PayerFacingSite,
  sha1,
  readOptionalString,
  readRecord,
  requireSetting,
  requireYookassaSecretKey,
  truncate,
} from './payment-provider-execution.helpers';
import { PaymentWebhookPayloadRedactionService } from './payment-webhook-payload-redaction.service';

function isYookassaCanceled(providerStatus: string | null): boolean {
  const status = providerStatus?.trim().toLowerCase();
  return status === 'canceled' || status === 'cancelled';
}

/**
 * Version string stamped into gatewayData / metadata for autopay consent audit.
 * v1: the «Сохранить карту для автоплатежей» switch on the payment step.
 * v2 (19.09.2026): the customer picked the separate «для автоматического
 * списания» payment option, whose caption says the card is saved and charged.
 */
export const YOOKASSA_AUTOPAY_CONSENT_VERSION = 'yookassa-autopay-v2';

/** Platega's recurring SBP subscription, a method of its own on `/transaction/process`. */
export const PLATEGA_SUBSCRIPTION_PAYMENT_METHOD = 6;

/**
 * Resolves whether interactive YooKassa checkout should request
 * `save_payment_method`. Off-session charges never save again.
 *
 * Rules (in order):
 * 1. Off-session (`paymentMethodId` set) → never save
 * 2. Gateway autopay not approved (`savePaymentMethod` absent or false, see gateway-autopay.util.ts) → never save
 * 3. Request `savePaymentMethod: false` → never save
 * 4. Request `savePaymentMethod: true` requires `consent === true`
 * 5. Request omitted → no save (fail-closed for YooKassa informed-consent rules;
 *    cabinets send explicit true + consent when the customer picks the
 *    «для автоматического списания» option)
 */
export function resolveYookassaSavePaymentMethod(input: {
  readonly paymentMethodId: string | null;
  readonly gatewayAllows: boolean;
  readonly requestSave: boolean | null | undefined;
  readonly consent: boolean | null | undefined;
}): { readonly save: boolean; readonly consent: boolean; readonly reason: string } {
  if (input.paymentMethodId !== null) {
    return { save: false, consent: false, reason: 'off_session' };
  }
  if (!input.gatewayAllows) {
    return { save: false, consent: false, reason: 'gateway_disabled' };
  }
  if (input.requestSave === false) {
    return { save: false, consent: false, reason: 'request_opt_out' };
  }
  if (input.requestSave === true) {
    if (input.consent === true) {
      return { save: true, consent: true, reason: 'request_with_consent' };
    }
    // Explicit save without consent is rejected (YooKassa requires informed consent).
    return { save: false, consent: false, reason: 'consent_required' };
  }
  // Omitted fields: do not auto-bind (old clients no longer get silent save).
  return { save: false, consent: false, reason: 'consent_required_omit' };
}

/**
 * How often the operator is told a gateway refuses repeat charges: once per
 * gateway and error in this window. Every buyer who tries is refused and
 * logged, and only the first is a card.
 */
const OPERATOR_TOLD_EVERY_MS = 6 * 60 * 60 * 1000;

interface ProviderCheckoutResult {
  readonly gatewayId: string | null;
  readonly checkoutUrl: string | null;
  readonly providerMode: string;
  readonly providerStatus: string | null;
  readonly gatewayData: Record<string, unknown>;
  readonly yookassaPaymentPayload?: unknown;
}

@Injectable()
export class PaymentProviderExecutionService {
  private readonly logger = new Logger(PaymentProviderExecutionService.name);
  /** The panel-domain fallback of {@link payerFacingSite} has been announced. */
  private panelFallbackAnnounced = false;

  public constructor(
    private readonly httpService: HttpService,
    @Inject(paymentsConfig.KEY)
    private readonly configuration: ConfigType<typeof paymentsConfig>,
    private readonly paymentWebhookPayloadRedactionService: PaymentWebhookPayloadRedactionService,
    /**
     * Only Telegram Stars needs these, and only to find a bot token. See
     * {@link resolveTelegramBotToken}. Optional so every existing construction
     * of this service keeps working — a gateway that never asks for a token
     * cannot be affected by their absence.
     */
    private readonly prismaService?: PrismaService,
    @Optional()
    @Inject(appConfig.KEY)
    private readonly applicationConfiguration?: ConfigType<typeof appConfig>,
    /**
     * The one resolver of the cabinet's address (`ReiwaPublicLinksModule`),
     * which the ad links and the letters use too. Not `@Optional()`: without
     * it the app fails to boot, where an optional one would quietly send
     * every payer to the panel. Absent only in specs built with `new`, where
     * no cabinet address is known.
     */
    private readonly cabinetLinks?: ReiwaAdvertisingLinkConfigService,
    /**
     * The operator's card for a gateway that refuses repeat charges. Last and
     * optional: specs build this service positionally.
     */
    @Optional()
    private readonly systemEvents?: SystemEventsService,
  ) {}

  /** When the operator was last told a gateway refused repeat charges, by gateway and error code. */
  private readonly refusedAutopayTold = new Map<string, number>();

  /**
   * The bot token `createInvoiceLink` is signed with.
   *
   * Panel-managed first, environment second — the same chain
   * `SystemEventsService` follows, and for the same reason. This used to read
   * `paymentsConfig.botToken` alone, i.e. `process.env.BOT_TOKEN`, which the
   * panel does not have on the standard split deployment: rezeis-admin's own
   * `.env.example` has no such entry and its code says so out loud. So Telegram
   * Stars answered "bot token is not configured" on exactly the deployment
   * shape this product ships.
   */
  private async resolveTelegramBotToken(): Promise<string | null> {
    const settings = await this.prismaService?.settings
      .findFirst({ orderBy: { updatedAt: 'asc' }, select: { systemNotifications: true } })
      .catch(() => null);
    return (
      readAdminBotToken(
        settings?.systemNotifications,
        this.applicationConfiguration?.cryptKey,
      ) ??
      readEnvBotToken() ??
      this.configuration.botToken
    );
  }

  public async createCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    /** What the payer reads on the provider's side (`payer-facing-text.util.ts`); each gateway cuts it to its field. */
    readonly description: string;
    /**
     * A shorter line for a provider that shows a title of its own — Telegram
     * Stars, 1–32 characters. Without it the description is cut to fit.
     */
    readonly title?: string | null;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
    /**
     * Provider payment_method.id for off-session charge (YooKassa autopay).
     * When set, YooKassa is called with `payment_method_id` instead of redirect.
     */
    readonly paymentMethodId?: string | null;
    /** Local SavedPaymentMethod.id — stored in gatewayData for audit only. */
    readonly savedPaymentMethodId?: string | null;
    /**
     * Per-request bind-card intent for interactive YooKassa. See
     * {@link resolveYookassaSavePaymentMethod}.
     */
    readonly savePaymentMethod?: boolean | null;
    /** Explicit user consent to bind the card for future autopay. */
    readonly savePaymentMethodConsent?: boolean | null;
    /**
     * Payer identity for the providers that put a buyer on the invoice:
     * Antilopay (`customer` is mandatory and must carry an email or a phone —
     * error 11), SeverPay (`client_email` is required and signed over) and
     * Lava (the address is the invoice recipient).
     *
     * Still optional, because it still does not reach this layer. `Transaction`
     * carries `userId` but no email, this service has no Prisma access, and
     * none of the three callers holds the user row: `PaymentsCheckoutService`,
     * `PaymentsRenewalCheckoutService` and `AddOnPurchaseService` each resolve
     * an id and stop (`select: { id: true }`, and only on the Telegram branch —
     * a request that supplies `userId` reads no user at all). Filling this in
     * therefore costs one extra query per checkout in all three, on the hot
     * path, for a column that is nullable anyway; declared here so that can be
     * done later without reshaping the gateway methods. Until then all three
     * gateways fall back to a routable per-payment address — see
     * {@link resolveCustomerEmail} — and none of them invents an `ip`.
     */
    readonly customerEmail?: string | null;
    /** Buyer's request IP, forwarded verbatim to providers that ask for it. */
    readonly customerIp?: string | null;
    /**
     * Ends the request when it fires. An off-session charge with a saved
     * method is submitted under that method's lock, which lasts a bounded time
     * (`SavedPaymentMethodService.withActiveForCharge`): the POST has to end
     * before the lock does, and the HTTP client's own timeout is an idle one.
     * Only ЮKassa charges a saved method.
     */
    readonly signal?: AbortSignal;
  }): Promise<ProviderCheckoutResult> {
    assertGatewayAmount(gatewayPolicy(input.gateway.settings).limits, input.transaction.amount, input.transaction.currency);
    try {
      switch (input.gateway.type) {
        case PaymentGatewayType.YOOKASSA:
          return await this.createYookassaCheckout(input);
        case PaymentGatewayType.PLATEGA:
          return await this.createPlategaCheckout(input);
        case PaymentGatewayType.HELEKET:
          return await this.createHeleketCheckout(input);
        case PaymentGatewayType.CRYPTOMUS:
          return await this.createCryptomusCheckout(input);
        case PaymentGatewayType.MULENPAY:
          return await this.createMulenpayCheckout(input);
        case PaymentGatewayType.TELEGRAM_STARS:
          return await this.createTelegramStarsCheckout(input);
        case PaymentGatewayType.ANTILOPAY:
          return await this.createAntilopayCheckout(input);
        case PaymentGatewayType.OVERPAY:
          return await this.createOverpayCheckout(input);
        case PaymentGatewayType.PAYPALYCH:
          return await this.createPaypalychCheckout(input);
        case PaymentGatewayType.RIOPAY:
          return await this.createRiopayCheckout(input);
        case PaymentGatewayType.VALUTIX:
          return await this.createValutixCheckout(input);
        case PaymentGatewayType.CASHERA:
          return await this.createCasheraCheckout(input);
        case PaymentGatewayType.WATA:
          return await this.createWataCheckout(input);
        case PaymentGatewayType.AURAPAY:
          return await this.createAurapayCheckout(input);
        case PaymentGatewayType.ROLLYPAY:
          return await this.createRollypayCheckout(input);
        case PaymentGatewayType.SEVERPAY:
          return await this.createSeverpayCheckout(input);
        case PaymentGatewayType.LAVA:
          return await this.createLavaCheckout(input);
        case PaymentGatewayType.CRYPTOPAY:
          return await this.createCryptopayCheckout(input);
        default:
          throw new NotFoundException('Payment gateway not supported');
      }
    } catch (error: unknown) {
      if (error instanceof BadRequestException || error instanceof NotFoundException || error instanceof ServiceUnavailableException) {
        throw error;
      }
      throw new ServiceUnavailableException(normalizePaymentProviderError(error));
    }
  }

  private async createYookassaCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
    readonly paymentMethodId?: string | null;
    readonly savedPaymentMethodId?: string | null;
    readonly savePaymentMethod?: boolean | null;
    readonly savePaymentMethodConsent?: boolean | null;
    readonly signal?: AbortSignal;
  }): Promise<ProviderCheckoutResult> {
    const settings = readGatewaySettings(input.gateway.settings);
    const shopId = requireSetting(settings, 'shopId');
    const apiKey = requireYookassaSecretKey(settings);
    const paymentMethodId =
      typeof input.paymentMethodId === 'string' && input.paymentMethodId.trim().length > 0
        ? input.paymentMethodId.trim()
        : null;
    // Interactive bind: gateway allow + per-request intent + explicit consent.
    // Off-session charges never re-request save. See resolveYookassaSavePaymentMethod.
    const saveDecision = resolveYookassaSavePaymentMethod({
      paymentMethodId,
      gatewayAllows: isAutopayApproved(PaymentGatewayType.YOOKASSA, settings),
      requestSave: input.savePaymentMethod,
      consent: input.savePaymentMethodConsent,
    });
    const savePaymentMethod = saveDecision.save;

    const payload: Record<string, unknown> = {
      amount: {
        value: input.transaction.amount.toString(),
        currency: input.transaction.currency,
      },
      capture: true,
      description: input.description.slice(0, 128),
      metadata: {
        paymentId: input.transaction.paymentId,
        transactionId: input.transaction.id,
        userId: input.transaction.userId,
        ...(typeof input.savedPaymentMethodId === 'string' &&
        input.savedPaymentMethodId.length > 0
          ? { savedPaymentMethodId: input.savedPaymentMethodId }
          : {}),
        savePaymentMethod,
        ...(savePaymentMethod && saveDecision.consent
          ? {
              savePaymentMethodConsent: true,
              consentVersion: YOOKASSA_AUTOPAY_CONSENT_VERSION,
            }
          : {}),
      },
    };

    // The fiscal receipt the gateway card's «Email клиента (для чека)» and «Код
    // НДС» have always promised and never produced. Both fields are optional:
    // nothing configured keeps the old behaviour (no receipt), and something
    // configured that cannot be sent is reported once per checkout instead of
    // breaking the sale (`yookassa-receipt.util.ts` says why).
    const receipt = buildYookassaReceipt({
      email: readOptionalString(settings, ['customer']),
      vatCode: readOptionalString(settings, ['vatCode']),
      description: input.description,
      amount: input.transaction.amount.toString(),
      currency: input.transaction.currency,
    });
    if (receipt.kind === 'send') {
      payload.receipt = receipt.receipt;
    } else if (receipt.kind === 'misconfigured') {
      this.logger.warn(
        `YooKassa receipt NOT sent for payment ${input.transaction.paymentId}: gateway ${input.gateway.id} ` +
          `has a receipt setting that cannot be used (${receipt.problem}). Fix it on the YooKassa card: ` +
          'both «Email клиента (для чека)» and «Код НДС» are needed, and the e-mail must be a real one.',
      );
    }

    if (paymentMethodId !== null) {
      // Merchant-initiated charge with a previously saved instrument.
      payload.payment_method_id = paymentMethodId;
    } else {
      const resultUrl = await this.resolveSuccessUrl(input.transaction.paymentId, input.successUrl);
      payload.confirmation = {
        type: 'redirect',
        return_url: resultUrl,
      };
      if (savePaymentMethod) {
        payload.save_payment_method = true;
      }
    }

    const response = await firstValueFrom(
      this.httpService.post('https://api.yookassa.ru/v3/payments', payload, {
        auth: {
          username: shopId,
          password: apiKey,
        },
        headers: {
          'Idempotence-Key': input.transaction.paymentId,
        },
        validateStatus: () => true,
        // A saved method's charge ends by its lock's deadline (`withActiveForCharge`).
        ...(input.signal === undefined ? {} : { signal: input.signal }),
      }),
    );
    if (response.status < 200 || response.status >= 300) {
      throw new ServiceUnavailableException(
        `YooKassa create payment failed: HTTP ${response.status} ${JSON.stringify(response.data).slice(0, 300)}`,
      );
    }
    const data = response.data as Record<string, unknown>;
    const confirmation = readRecord(data.confirmation);
    const responseCheckoutUrl = readOptionalString(confirmation, ['confirmation_url']);
    const providerStatus = readOptionalString(data, ['status']);
    const isCanceled = isYookassaCanceled(providerStatus);
    const checkoutUrl = isCanceled ? null : responseCheckoutUrl;
    const gatewayId = readOptionalString(data, ['id']);
    if (gatewayId === null) {
      throw new ServiceUnavailableException('YooKassa create payment: missing payment id');
    }
    // Interactive checkout must always return a redirect URL. Off-session
    // charges often complete without confirmation (or only with 3DS).
    if (paymentMethodId === null && checkoutUrl === null && !isCanceled) {
      throw new ServiceUnavailableException('YooKassa create payment: missing confirmation_url');
    }
    const providerMode = checkoutUrl !== null ? 'REDIRECT' : 'IMMEDIATE';
    return {
      gatewayId,
      checkoutUrl,
      providerMode,
      providerStatus,
      yookassaPaymentPayload: data,
      gatewayData: {
        provider: 'YOOKASSA',
        providerStatus,
        providerResponse: this.redactProviderResponse(data),
        ...(isCanceled ? { cancellation_details: this.redactProviderResponse(readRecord(data['cancellation_details'])) } : {}),
        checkoutUrl,
        providerMode,
        savePaymentMethod,
        savePaymentMethodConsent: saveDecision.consent,
        // Only stamp consent audit when the user explicitly consented
        // (not for legacy gateway-default saves without a client checkbox).
        consentVersion: saveDecision.consent ? YOOKASSA_AUTOPAY_CONSENT_VERSION : null,
        consentAt: saveDecision.consent ? new Date().toISOString() : null,
        savePaymentMethodReason: saveDecision.reason,
        paymentMethodId,
        savedPaymentMethodId:
          typeof input.savedPaymentMethodId === 'string' && input.savedPaymentMethodId.length > 0
            ? input.savedPaymentMethodId
            : null,
      },
    };
  }

  private async createPlategaCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const settings = readGatewaySettings(input.gateway.settings);
    const merchantId = requireSetting(settings, 'merchantId');
    const secret = requireSetting(settings, 'secret');
    const methodChoice = resolvePlategaPaymentMethod(settings);
    const isProviderChoice = methodChoice.kind === 'PROVIDER_CHOICE';
    const successResultUrl = await this.resolveSuccessUrl(input.transaction.paymentId, input.successUrl);
    const failResultUrl = await this.resolveFailUrl(input.transaction.paymentId, input.failUrl, input.successUrl);
    const subscriptionTerms = readProviderSubscriptionTerms(input.transaction.planSnapshot);
    if (subscriptionTerms !== null) {
      // Re-checked here, not only when the draft was made: a draft outlives the
      // operator's switch, and nothing may sign a payer up the shop is not
      // approved for.
      if (!isAutopayApproved(PaymentGatewayType.PLATEGA, settings)) {
        throw autopayNotAvailable('NOT_APPROVED');
      }
      const metadata = await this.plategaMetadata(input.transaction);
      // A subscription is its own method (SBP only, `paymentMethod: 6`) on the
      // v1 endpoint, whatever rail the operator chose for one-off payments. The
      // payer confirms it in the bank, and the first charge is taken then.
      const response = await firstValueFrom(
        this.httpService.post(
          'https://app.platega.io/transaction/process',
          {
            paymentMethod: PLATEGA_SUBSCRIPTION_PAYMENT_METHOD,
            paymentDetails: {
              amount: subscriptionTerms.amount,
              currency: input.transaction.currency,
              interval: PLATEGA_INTERVAL_CODE[subscriptionTerms.unit],
              intervalCount: subscriptionTerms.count,
            },
            description: input.description.slice(0, 64),
            payload: input.transaction.paymentId,
            return: successResultUrl,
            failedUrl: failResultUrl,
            metadata,
          },
          { headers: { 'X-MerchantId': merchantId, 'X-Secret': secret } },
        ),
      );
      const data = response.data as Record<string, unknown>;
      // `transactionId` in this response IS the subscription's id: every later
      // look and the cancel go by it, so a response without one is a refusal.
      const providerSubscriptionId = readOptionalString(data, ['transactionId', 'subscriptionId', 'id']);
      const checkoutUrl = readOptionalString(data, ['redirect', 'paymentUrl', 'url']);
      if (providerSubscriptionId === null || checkoutUrl === null) {
        throw new ServiceUnavailableException('Platega create subscription: missing id or checkout url');
      }
      return {
        gatewayId: providerSubscriptionId,
        checkoutUrl,
        providerMode: 'REDIRECT',
        providerStatus: readOptionalString(data, ['status']),
        gatewayData: {
          provider: 'PLATEGA',
          providerStatus: readOptionalString(data, ['status']),
          providerResponse: this.redactProviderResponse(data),
          checkoutUrl,
          providerSubscriptionId,
        },
      };
    }
    const commonPayload = {
      paymentDetails: {
        amount: Number(input.transaction.amount.toString()),
        currency: input.transaction.currency,
      },
      description: input.description.slice(0, 64),
      payload: input.transaction.paymentId,
      return: successResultUrl,
      failedUrl: failResultUrl,
      metadata: await this.plategaMetadata(input.transaction),
    };
    // Two endpoints, and the difference is the whole point of the setting:
    // `/transaction/process` REQUIRES `paymentMethod` and pins the rail;
    // `/v2/transaction/process` documents no such field and lets the payer pick
    // on Platega's hosted page. Sending `paymentMethod` to v2 — or omitting it
    // from v1 — is a 400 from the provider, so the endpoint and the body are
    // chosen together and never independently.
    const payload = isProviderChoice
      ? commonPayload
      : { paymentMethod: methodChoice.paymentMethod, ...commonPayload };
    const response = await firstValueFrom(
      this.httpService.post(
        isProviderChoice
          ? 'https://app.platega.io/v2/transaction/process'
          : 'https://app.platega.io/transaction/process',
        payload,
        {
          headers: {
            'X-MerchantId': merchantId,
            'X-Secret': secret,
          },
        },
      ),
    );
    const data = response.data as Record<string, unknown>;
    // The two responses name the link differently — v1 returns `redirect`, v2
    // returns `url` — so each path reads its own documented field FIRST. The
    // remaining spellings stay as tolerated fallbacks (they cost nothing and
    // predate this change), but the documented one wins, so a provider that
    // echoes both cannot hand v2 a v1 link or the reverse.
    const checkoutUrl = isProviderChoice
      ? readOptionalString(data, ['url', 'redirect', 'paymentUrl'])
      : readOptionalString(data, ['redirect', 'paymentUrl', 'url']);
    // A create response with no link is a provider refusal, not a checkout.
    // Returning `checkoutUrl: null` under `providerMode: 'REDIRECT'` handed the
    // client a dead checkout and left the row PENDING until the 30-minute sweep
    // cancelled it as a LOCAL TIMEOUT — which is the wrong cause, and it is the
    // trial-claim quota ledger that pays for the lie. The YooKassa path above
    // has always thrown here; Platega now does the same, on both endpoints.
    if (checkoutUrl === null) {
      throw new ServiceUnavailableException('Platega create payment: missing checkout url');
    }
    return {
      gatewayId: readOptionalString(data, ['transactionId', 'id']),
      checkoutUrl,
      providerMode: 'REDIRECT',
      providerStatus: readOptionalString(data, ['status']),
      gatewayData: {
        provider: 'PLATEGA',
        providerStatus: readOptionalString(data, ['status']),
        providerResponse: this.redactProviderResponse(data),
        checkoutUrl,
      },
    };
  }

  /**
   * Platega's mandatory `metadata`: who pays (`platega-buyer.util.ts`). Read
   * from the buyer's row here, by the payment's own `userId`, because no caller
   * of `createCheckout` holds the row (see `customerEmail`). A failed read
   * fails the checkout rather than inventing another address for this buyer:
   * one buyer must carry one address on every payment.
   *
   * Without Prisma — specs built with `new` — only our id is known.
   */
  private async plategaMetadata(transaction: Transaction): Promise<PlategaBuyerMetadata> {
    const user = await this.prismaService?.user.findUnique({
      where: { id: transaction.userId },
      select: { id: true, telegramId: true, email: true, webAccount: { select: { email: true } } },
    });
    return plategaBuyerMetadata({
      id: transaction.userId,
      telegramId: user?.telegramId ?? null,
      email: user?.email ?? null,
      webAccountEmail: user?.webAccount?.email ?? null,
    });
  }

  private async createHeleketCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const settings = readGatewaySettings(input.gateway.settings);
    const merchantId = requireSetting(settings, 'merchantId');
    const apiKey = requireSetting(settings, 'apiKey');
    const resultUrl = await this.resolveSuccessUrl(input.transaction.paymentId, input.successUrl);
    const payload = {
      amount: input.transaction.amount.toString(),
      currency: input.transaction.currency === Currency.XTR ? Currency.USD : input.transaction.currency,
      order_id: input.transaction.paymentId,
      description: input.description.slice(0, 255),
      // Was unset, so the invoice took Heleket's 1-hour default and outlived
      // our 30-minute sweep. Heleket accepts 300–43200 seconds.
      lifetime: CHECKOUT_LIFETIME_SECONDS,
      url_success: resultUrl,
      url_return: resultUrl,
      // Heleket sends webhooks to this per-invoice address; a merchant-level
      // fallback is not documented. Cryptomus already received one — omitting
      // it here meant Heleket had no address to notify at all, and it also
      // disables `/v1/payment/resend`, the manual replay for a lost webhook.
      url_callback: this.buildWebhookUrl(PaymentGatewayType.HELEKET),
    };
    const serializedPayload = Buffer.from(JSON.stringify(payload), 'utf8');
    const sign = md5(`${serializedPayload.toString('base64')}${apiKey}`);
    const response = await firstValueFrom(
      this.httpService.post('https://api.heleket.com/v1/payment', payload, {
        headers: {
          merchant: merchantId,
          sign,
          'Content-Type': 'application/json',
        },
      }),
    );
    const data = response.data as Record<string, unknown>;
    const result = readRecord(data.result);
    const checkoutUrl = readOptionalString(result, ['url', 'payment_url', 'paymentUrl', 'invoice_url']);
    return {
      gatewayId: readOptionalString(result, ['uuid', 'id']),
      checkoutUrl,
      providerMode: 'REDIRECT',
      providerStatus: readOptionalString(result, ['status']),
      gatewayData: {
        provider: 'HELEKET',
        providerStatus: readOptionalString(result, ['status']),
        providerResponse: this.redactProviderResponse(data),
        checkoutUrl,
      },
    };
  }

  private async createCryptomusCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const settings = readGatewaySettings(input.gateway.settings);
    const merchantId = requireSetting(settings, 'merchantId');
    const apiKey = requireSetting(settings, 'apiKey');
    const resultUrl = await this.resolveSuccessUrl(input.transaction.paymentId, input.successUrl);
    const webhookUrl = this.buildWebhookUrl(input.gateway.type);
    const payload = {
      amount: input.transaction.amount.toString(),
      currency: input.transaction.currency === Currency.XTR ? Currency.USD : input.transaction.currency,
      order_id: input.transaction.paymentId,
      description: input.description.slice(0, 255),
      url_return: resultUrl,
      url_success: resultUrl,
      is_payment_multiple: false,
      // Was the provider default (3600). Aligned with our own pending sweep so
      // the invoice cannot outlive the draft we cancel. Cryptomus accepts
      // 300–43200 seconds.
      lifetime: CHECKOUT_LIFETIME_SECONDS,
      url_callback: webhookUrl,
    };
    const serializedPayload = Buffer.from(JSON.stringify(payload), 'utf8');
    const sign = md5(`${serializedPayload.toString('base64')}${apiKey}`);
    const response = await firstValueFrom(
      this.httpService.post('https://api.cryptomus.com/v1/payment', payload, {
        headers: {
          merchant: merchantId,
          sign,
          'Content-Type': 'application/json',
        },
      }),
    );
    const data = response.data as Record<string, unknown>;
    const result = readRecord(data.result);
    const checkoutUrl =
      readOptionalString(result, ['url', 'payment_url', 'address_qr_code']);
    return {
      gatewayId: readOptionalString(result, ['uuid', 'payment_uuid']),
      checkoutUrl,
      providerMode: 'REDIRECT',
      providerStatus: readOptionalString(result, ['status']),
      gatewayData: {
        provider: 'CRYPTOMUS',
        providerStatus: readOptionalString(result, ['status']),
        providerResponse: this.redactProviderResponse(data),
        checkoutUrl,
      },
    };
  }

  private async createCryptopayCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const settings = readGatewaySettings(input.gateway.settings);
    const apiToken = requireSetting(settings, 'apiToken');
    const isTestnet = settings['isTestnet'] === true;
    const baseUrl = isTestnet ? 'https://testnet-pay.crypt.bot/api' : 'https://pay.crypt.bot/api';
    const resultUrl = await this.resolveSuccessUrl(input.transaction.paymentId, input.successUrl);
    // Our gateway currency is already a CryptoPay-supported crypto asset (the
    // supported-currencies catalog enforces this). USD is mapped to USDT
    // defensively in case an operator left a stale fiat currency on the row.
    const asset = input.transaction.currency === Currency.USD ? 'USDT' : input.transaction.currency;
    const payload: Record<string, unknown> = {
      currency_type: 'crypto',
      asset,
      amount: input.transaction.amount.toString(),
      description: input.description.slice(0, 1024),
      payload: input.transaction.paymentId,
      // Crypto Pay leaves the default undocumented when this is omitted, so an
      // invoice could stay payable indefinitely. Accepts 1–2678400 seconds.
      expires_in: CHECKOUT_LIFETIME_SECONDS,
    };
    // `paid_btn_url` must be an absolute http(s) URL; only attach the
    // post-payment "Return" button when we actually resolved one.
    if (typeof resultUrl === 'string' && /^https?:\/\//i.test(resultUrl)) {
      payload['paid_btn_name'] = 'callback';
      payload['paid_btn_url'] = resultUrl;
    }
    const response = await firstValueFrom(
      this.httpService.post(`${baseUrl}/createInvoice`, payload, {
        headers: {
          'Crypto-Pay-API-Token': apiToken,
          'Content-Type': 'application/json',
        },
      }),
    );
    const data = response.data as Record<string, unknown>;
    if (data['ok'] !== true) {
      throw new ServiceUnavailableException('CryptoPay createInvoice failed');
    }
    const result = readRecord(data['result']);
    const checkoutUrl = readOptionalString(result, ['bot_invoice_url', 'mini_app_invoice_url', 'web_app_invoice_url']);
    const invoiceId = readOptionalString(result, ['invoice_id']);
    return {
      gatewayId: invoiceId,
      checkoutUrl,
      providerMode: 'REDIRECT',
      providerStatus: readOptionalString(result, ['status']),
      gatewayData: {
        provider: 'CRYPTOPAY',
        providerStatus: readOptionalString(result, ['status']),
        providerResponse: this.redactProviderResponse(data),
        checkoutUrl,
      },
    };
  }

  private async createMulenpayCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const settings = readGatewaySettings(input.gateway.settings);
    const apiKey = requireSetting(settings, 'apiKey');
    const shopId = requireSetting(settings, 'shopId');
    const secretKey = requireSetting(settings, 'secretKey');
    // MulenPay accepts roubles only — `currency` is an enum of exactly
    // `['rub']`, lower-case — which is why the literal below is not derived
    // from the transaction. That makes a non-RUB transaction a *silent*
    // mispricing rather than a rejected request: a $5 plan books
    // `amount = 5.00, currency = USD`, we would post `{currency: 'rub',
    // amount: '5'}`, and the buyer pays 5 ₽ while the row still records USD.
    // `GATEWAY_SUPPORTED_CURRENCIES.MULENPAY` now lists RUB alone, but a row
    // seeded before that still carries its old currency and nothing
    // re-validates it at checkout time, so refuse here as well: a ~100×
    // under-charge is far worse than a visible failure.
    if (input.transaction.currency !== Currency.RUB) {
      throw new BadRequestException('PAYMENT_GATEWAY_CURRENCY_UNSUPPORTED');
    }
    // Amount as a decimal string in major units.
    const amount = input.transaction.amount.toString();
    const receiptDescription = input.description.slice(0, 128);
    const payload = {
      currency: 'rub',
      amount,
      // Our own id. It comes back in the webhook as `uuid`, and is the only way
      // to match a notification to a transaction — the previous `orderId` was
      // not a documented field, so nothing we sent survived the round trip.
      uuid: input.transaction.paymentId,
      shopId,
      description: input.description.slice(0, 255),
      // `sign` = sha1(currency + amount + shopId + secretKey). Note it covers
      // neither `uuid` nor `items`, so it authenticates the caller and the sum,
      // not the basket.
      sign: sha1(`rub${amount}${shopId}${secretKey}`),
      // Fiscal receipt is required by the schema. Codes come from gateway
      // settings because they follow the merchant's tax regime; the fallbacks
      // are MulenPay's own «без НДС» (1), «услуга» (4) and «полный расчёт» (4),
      // which match how this product sells subscriptions.
      items: [
        {
          description: receiptDescription,
          price: amount,
          quantity: 1,
          vat_code: Number(readOptionalString(settings, ['vatCode']) ?? '1'),
          payment_subject: Number(readOptionalString(settings, ['paymentSubject']) ?? '4'),
          payment_mode: Number(readOptionalString(settings, ['paymentMode']) ?? '4'),
        },
      ],
      language: 'ru',
    };
    const response = await firstValueFrom(
      // Base URL is `https://mulenpay.ru/api`; the previous path omitted `/api`
      // entirely. Auth is a bearer token, not the `api-key` headers we sent.
      this.httpService.post('https://mulenpay.ru/api/v2/payments', payload, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
      }),
    );
    const data = response.data as Record<string, unknown>;
    const checkoutUrl = readOptionalString(data, ['paymentUrl', 'url']);
    return {
      gatewayId: readOptionalString(data, ['uuid', 'id']),
      checkoutUrl,
      providerMode: 'REDIRECT',
      providerStatus: readOptionalString(data, ['status']),
      gatewayData: {
        provider: 'MULENPAY',
        providerStatus: readOptionalString(data, ['status']),
        providerResponse: this.redactProviderResponse(data),
        checkoutUrl,
      },
    };
  }

  private async createTelegramStarsCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly title?: string | null;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const botToken = await this.resolveTelegramBotToken();
    if (botToken === null) {
      throw new ServiceUnavailableException('Telegram bot token is not configured');
    }
    if (input.transaction.currency !== Currency.XTR) {
      throw new ServiceUnavailableException('Telegram Stars payments require XTR pricing');
    }
    const rawStars = Number(input.transaction.amount.toString());
    if (!Number.isInteger(rawStars) || rawStars <= 0) {
      throw new ServiceUnavailableException(
        `Telegram Stars needs a whole positive number of Stars; this plan is priced at ` +
          `${input.transaction.amount.toString()} XTR. Fix the plan price.`,
      );
    }
    const starsAmount = rawStars;
    const payload = {
      // ── STARS ARE WHOLE, AND A FRACTION IS AN OPERATOR MISTAKE ──────────
      //
      // `prices[].amount` for XTR is a COUNT of Stars, not a minor unit — there
      // is no such thing as half a Star. The amount arrives from a plan price
      // an operator typed, as a `Decimal` with two places like every other
      // currency, and it was handed to `Number()` and sent as-is. Telegram then
      // answered a generic `400 BAD_REQUEST`, which surfaces here as
      // "Telegram Stars invoice creation failed" — a message that names the
      // integration and not the price, so the operator has nothing to act on
      // and the customer just sees a checkout that will not open.
      //
      // Refused BEFORE the call, naming the actual number. Rounding would be
      // the wrong kindness: it silently charges something other than the price
      // on the plan, in either direction.
      // 1–32 characters. The caller's title is fitted to that already; the
      // description cut to it is the fallback for a caller that sends none.
      title: truncate(input.title?.trim() || input.description, 32),
      description: truncate(input.description, 255),
      payload: input.transaction.paymentId,
      currency: 'XTR',
      prices: [
        {
          label: 'Telegram Stars',
          amount: starsAmount,
        },
      ],
    };
    const response = await firstValueFrom(
      this.httpService.post(
        `https://api.telegram.org/bot${botToken}/createInvoiceLink`,
        payload,
      ),
    );
    const data = response.data as Record<string, unknown>;
    if (data.ok !== true || typeof data.result !== 'string') {
      throw new ServiceUnavailableException('Telegram Stars invoice creation failed');
    }
    return {
      gatewayId: input.transaction.paymentId,
      checkoutUrl: data.result,
      providerMode: 'TELEGRAM_INVOICE',
      providerStatus: 'invoice_created',
      gatewayData: {
        provider: 'TELEGRAM_STARS',
        providerStatus: 'invoice_created',
        providerResponse: this.redactProviderResponse(data),
        checkoutUrl: data.result,
      },
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  ANTILOPAY — https://lk.antilopay.com/api/v1/payment/create
  //  Auth: SHA256WithRSA signature in X-Apay-Sign header
  // ═══════════════════════════════════════════════════════════════════════════

  private async createAntilopayCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
    readonly customerEmail?: string | null;
    readonly customerIp?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const settings = readGatewaySettings(input.gateway.settings);
    const projectIdentificator = requireSetting(settings, 'projectIdentificator');
    const secretId = requireSetting(settings, 'secretId');
    const privateKeyPem = toAntilopayPrivateKeyPem(requireSetting(settings, 'privateKey'));
    const vat = this.readAntilopayVat(settings);
    const customerIp = this.readAntilopayCustomerIp(input.customerIp);

    const successUrl = await this.resolveSuccessUrl(input.transaction.paymentId, input.successUrl);
    const failUrl = await this.resolveFailUrl(input.transaction.paymentId, input.failUrl, input.successUrl);
    const recurrent = this.buildAntilopayRecurrentRequest(input.transaction, settings);

    const payload = {
      project_identificator: projectIdentificator,
      amount: Number(input.transaction.amount),
      order_id: input.transaction.paymentId,
      // Upper-case: the field is an enum of `RUB` («Валюта. Только RUB»), and
      // the documentation's own lower-case example is refused on a live project
      // with code 15 «Invalid request param: currency - validator.enum» — every
      // checkout failed with it before this (checked against a real project on
      // 30.09.2026).
      currency: 'RUB',
      product_name: input.description.slice(0, 128),
      product_type: 'services',
      // Left out entirely unless the operator configured a rate — see
      // `antilopayVatSetting`. Sending nothing is correct for УСН/НПД; for a
      // merchant on ОСНО an absent rate is error 17 on every single checkout.
      ...(vat === null ? {} : { vat }),
      description: input.description.slice(0, 255),
      success_url: successUrl,
      fail_url: failUrl,
      // «для автоматического списания»: this payment is the start of a
      // subscription Antilopay then charges on its own schedule. `prefer_methods`
      // keeps the form on the method the category works with (cards for
      // PAYMENT_TEMPLATE, SBP for SUBSCRIPTION).
      ...(recurrent === null
        ? {}
        : { recurrent: recurrent.recurrent, prefer_methods: [...recurrent.preferMethods] }),
      customer: {
        // `customer` is mandatory here and must carry an email or a phone —
        // error 11. The callback echoes the block straight back to us, so this
        // is also the only handle tying a payer to a dispute; the single shared
        // literal that stood here («customer@rezeis.local») threw that away and
        // was a plausible error 12 («Данные Покупателя содержат ошибку») besides.
        email: await this.resolveCustomerEmail(input),
        // Documented as optional, yet error 32 («Данные Покупателя должны
        // содержать ip») exists — some project configurations reject a buyer
        // block without it. Sent when the caller knows the address; never
        // invented, since a wrong IP is a worse answer than none.
        ...(customerIp === null ? {} : { ip: customerIp }),
      },
    };

    const bodyString = JSON.stringify(payload);
    const signature = signAntilopayBody(bodyString, privateKeyPem);

    const response = await firstValueFrom(
      this.httpService.post(`${ANTILOPAY_API}/payment/create`, bodyString, {
        headers: antilopayHeaders(secretId, signature),
        // Antilopay's refusals are JSON bodies with a `code`, whichever HTTP
        // status carries them: without this a code on a non-2xx never reached
        // the branches below, and error 30 read as a bare `PAYMENT_PROVIDER_ERROR`.
        validateStatus: () => true,
      }),
    );

    const data = readRecord(response.data);
    if (data.code !== 0) {
      if (recurrent !== null && data.code === ANTILOPAY_NO_RECURRENT_PERMISSION) {
        // «Нет разрешения на создание рекуррентных платежей»: Antilopay has not
        // enabled repeat charges for this project. It is the operator's to fix,
        // so it reaches the operator as a card, and the payer is only told
        // automatic charging is unavailable (the cabinet offers the ordinary
        // payment).
        this.tellRecurrentRefused(
          ANTILOPAY_NO_RECURRENT_PERMISSION,
          'Antilopay не разрешила автоплатежи для проекта: покупатели уходят на обычную оплату',
          'Antilopay отвечает ошибкой 30 («Нет разрешения на создание рекуррентных платежей»): для вашего ' +
            'проекта не включены рекуррентные платежи. Попросите Antilopay включить их. Пока этого нет, откройте ' +
            '«Платёжные шлюзы» → Antilopay → «Открыть настройки» и выключите «Автосписание картой одобрено ' +
            'провайдером» и «Автосписание по СБП одобрено провайдером»: тогда пункты «для автоматического ' +
            'списания» перестанут предлагаться покупателям.',
        );
        throw autopayRefusedByGateway('ANTILOPAY_RECURRENT_NOT_PERMITTED');
      }
      if (recurrent !== null && data.code === ANTILOPAY_BAD_RECURRENT_DATA) {
        // «Ошибки в данных для рекуррентного платежа»: the only recurrent field
        // the operator chooses is the number of charges.
        this.tellRecurrentRefused(
          ANTILOPAY_BAD_RECURRENT_DATA,
          'Antilopay отклонила данные автоплатежа: покупатели уходят на обычную оплату',
          'Antilopay отвечает ошибкой 29 («Ошибки в данных для рекуррентного платежа»). Проверьте «Число списаний ' +
            '(вместе с первым)» в настройках шлюза Antilopay («Платёжные шлюзы» → Antilopay → «Открыть настройки»): ' +
            'там нужно целое число не меньше 2 или пустое поле. Если поле пустое или число верное, сообщите код ' +
            'ошибки Antilopay. Пока это не решено, выключите «Автосписание картой одобрено провайдером» и ' +
            '«Автосписание по СБП одобрено провайдером».',
        );
        throw autopayRefusedByGateway('ANTILOPAY_RECURRENT_DATA_REFUSED');
      }
      if (recurrent !== null && data.code === ANTILOPAY_METHOD_UNAVAILABLE) {
        // Недоступный метод оплаты: the sign-up asks for one method (a card for
        // PAYMENT_TEMPLATE, SBP for SUBSCRIPTION), and the project has not got
        // it. Told per method, so an SBP refusal does not silence a card one.
        const method = readProviderSubscriptionTerms(input.transaction.planSnapshot)?.method;
        const named = method === 'SBP' ? 'по СБП' : 'картой';
        const switchLabel =
          method === 'SBP' ? 'Автосписание по СБП одобрено провайдером' : 'Автосписание картой одобрено провайдером';
        this.tellRecurrentRefused(
          ANTILOPAY_METHOD_UNAVAILABLE,
          `Antilopay отклонила автосписание ${named}: покупатели уходят на обычную оплату`,
          `Antilopay отвечает ошибкой 25 (недоступный метод оплаты) на автосписание ${named}: для вашего проекта ` +
            'этот способ не подключён. Попросите Antilopay включить его. Пока этого нет, откройте «Платёжные шлюзы» → ' +
            `Antilopay → «Открыть настройки» и выключите «${switchLabel}»: тогда пункт «для автоматического ` +
            'списания» этим способом перестанет предлагаться покупателям.',
          method ?? null,
        );
        throw autopayRefusedByGateway('ANTILOPAY_METHOD_UNAVAILABLE');
      }
      const providerError = redactPaymentDiagnosticMessage(String(data.error ?? 'unknown'), 120) ?? 'unknown';
      const reported = typeof data.code === 'number' ? String(data.code) : `HTTP ${response.status ?? '?'}`;
      throw new BadRequestException(`Antilopay error ${reported}: ${providerError}`);
    }

    return {
      gatewayId: readOptionalString(data, ['payment_id']),
      checkoutUrl: readOptionalString(data, ['payment_url']),
      providerMode: 'REDIRECT',
      providerStatus: 'PENDING',
      gatewayData: { provider: 'ANTILOPAY', providerResponse: this.redactProviderResponse(data), checkoutUrl: readOptionalString(data, ['payment_url']) },
    };
  }

  /**
   * Tells the operator a gateway refused a repeat charge — once per gateway and
   * error per six hours (`payment.autopay_attention`, operator-only), so it is
   * one card that says what to switch and where, not one per buyer who tried.
   * Also in the log, every time: that is the trail of who was refused.
   */
  private tellRecurrentRefused(code: number, title: string, note: string, method: string | null = null): void {
    this.logger.error(`Antilopay refused a recurrent payment with error ${code}: ${note}`);
    // Per method where the error is about one (25): a refused SBP sign-up must
    // not spare the operator the card one.
    const key = `${PaymentGatewayType.ANTILOPAY}:${code}${method === null ? '' : `:${method}`}`;
    const now = Date.now();
    const last = this.refusedAutopayTold.get(key);
    if (last !== undefined && now - last < OPERATOR_TOLD_EVERY_MS) return;
    this.refusedAutopayTold.set(key, now);
    this.systemEvents?.warn(EVENT_TYPES.PAYMENT_AUTOPAY_ATTENTION, 'PAYMENT', title, {
      gatewayType: PaymentGatewayType.ANTILOPAY,
      reason: `ANTILOPAY_ERROR_${code}`,
      ...(method === null ? {} : { method }),
      note,
    });
  }

  /**
   * The `recurrent` object of a sign-up, or null for an ordinary payment.
   * Re-checked here, not only when the draft was made: a draft outlives the
   * operator's switch, and nothing may sign a payer up the project is not
   * approved for.
   */
  private buildAntilopayRecurrentRequest(
    transaction: Transaction,
    settings: Record<string, unknown>,
  ): AntilopayRecurrentRequest | null {
    const terms = readProviderSubscriptionTerms(transaction.planSnapshot);
    if (terms === null) return null;
    if (terms.method === undefined) {
      throw autopayNotAvailable('METHOD');
    }
    // A card and SBP are approved apart («Автосписание картой одобрено
    // провайдером», «Автосписание по СБП одобрено провайдером»): only the
    // payer's own method is asked about.
    if (!isAutopayApproved(PaymentGatewayType.ANTILOPAY, settings, terms.method)) {
      throw autopayNotAvailable('NOT_APPROVED');
    }
    const request = buildAntilopayRecurrent({
      period: { unit: terms.unit, count: terms.count },
      method: terms.method,
      paymentCount: readAntilopayPaymentCount(settings),
      // The delay the payer agreed to, fixed in the terms when the draft was made
      // (`antilopay-delay-policy.util.ts`): the operator changing the setting
      // since must not change what this payer was told. A card has none.
      delay: terms.method === 'SBP' ? (terms.delay ?? null) : null,
    });
    if (request === null) {
      throw autopayNotAvailable('DURATION');
    }
    return request;
  }

  /**
   * VAT rate for the invoice — «Поле обязательное, если сно Мерчанта - ОСНО»
   * (Antilopay API, p.14), and its absence is error 17 for such a merchant.
   * Settings normalization stores a number, but a hand-edited row can hold the
   * numeric string an admin form posts. Anything else is treated as unset:
   * the enum is enforced at save time, so a stray value here is a legacy row,
   * and УСН/НПД merchants must send no rate at all.
   */
  private readAntilopayVat(settings: Record<string, unknown>): number | null {
    const raw = settings.vat;
    if (raw === 10 || raw === 22) {
      return raw;
    }
    if (typeof raw === 'string' && (raw.trim() === '10' || raw.trim() === '22')) {
      return Number(raw.trim());
    }
    return null;
  }

  /**
   * Normalizes a buyer IP for `customer.ip`. Dual-stack Node hands out the
   * IPv4-mapped form (`::ffff:203.0.113.7`) for an ordinary IPv4 client, which
   * is not what a provider expects to store, so it is unwrapped. Anything that
   * is not a valid address is dropped rather than forwarded — a malformed one
   * risks error 12 on a field that is documented as optional.
   */
  private readAntilopayCustomerIp(rawIp: string | null | undefined): string | null {
    const candidate = rawIp?.trim() ?? '';
    if (candidate.length === 0) {
      return null;
    }
    const unwrapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(candidate)?.[1] ?? candidate;
    return isIP(unwrapped) === 0 ? null : unwrapped;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  OVERPAY — https://checkout.overpay.io/ctp/api/checkouts
  //  Auth: Basic (shopId:secretKey)
  // ═══════════════════════════════════════════════════════════════════════════

  private async createOverpayCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const settings = readGatewaySettings(input.gateway.settings);
    const shopId = requireSetting(settings, 'shopId');
    const secretKey = requireSetting(settings, 'secretKey');

    const successUrl = await this.resolveSuccessUrl(input.transaction.paymentId, input.successUrl);
    const failUrl = await this.resolveFailUrl(input.transaction.paymentId, input.failUrl, input.successUrl);
    const webhookUrl = this.buildWebhookUrl(PaymentGatewayType.OVERPAY);

    const payload = {
      checkout: {
        test: false,
        transaction_type: 'payment',
        order: {
          amount: Math.round(Number(input.transaction.amount) * 100),
          currency: 'RUB',
          description: input.description.slice(0, 255),
          tracking_id: input.transaction.paymentId,
          // ISO-8601 timestamp. Overpay's default is 24 hours; this brings the
          // token's life down to our own sweep window.
          expired_at: checkoutExpiresAt(),
        },
        settings: {
          success_url: successUrl,
          decline_url: failUrl,
          fail_url: failUrl,
          notification_url: webhookUrl,
          language: 'ru',
          auto_return: 3,
        },
      },
    };

    const response = await firstValueFrom(
      this.httpService.post('https://checkout.overpay.io/ctp/api/checkouts', payload, {
        auth: { username: shopId, password: secretKey },
        headers: {
          'Content-Type': 'application/json',
          // Both are documented as required; the version header in particular
          // is not optional — the checkout contract differs between versions.
          Accept: 'application/json',
          'X-API-Version': '2',
        },
      }),
    );

    const data = response.data as Record<string, unknown>;
    const checkout = readRecord(data.checkout);

    return {
      gatewayId: readOptionalString(checkout, ['token']),
      checkoutUrl: readOptionalString(checkout, ['redirect_url']),
      providerMode: 'REDIRECT',
      providerStatus: 'PENDING',
      gatewayData: { provider: 'OVERPAY', providerResponse: this.redactProviderResponse(data), checkoutUrl: readOptionalString(checkout, ['redirect_url']) },
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  PAYPALYCH — https://paypalych.com/api/v1/bill/create
  //  Auth: Bearer token
  // ═══════════════════════════════════════════════════════════════════════════

  private async createPaypalychCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const settings = readGatewaySettings(input.gateway.settings);
    const shopId = requireSetting(settings, 'shopId');
    const apiKey = requireSetting(settings, 'apiKey');

    const successUrl = await this.resolveSuccessUrl(input.transaction.paymentId, input.successUrl);
    const failUrl = await this.resolveFailUrl(input.transaction.paymentId, input.failUrl, input.successUrl);
    const webhookUrl = this.buildWebhookUrl(PaymentGatewayType.PAYPALYCH);

    const payload = {
      amount: Number(input.transaction.amount),
      order_id: input.transaction.paymentId,
      description: input.description.slice(0, 255),
      type: 'normal',
      // Seconds — not minutes, unlike AuraPay's and SeverPay's `lifetime`.
      // Pally's own reference states it outright, in both the Bill model and
      // the `bill/create` request table: «Время жизни счета на оплату в
      // секундах», integer, with 600 as the illustrated value. Worth stating
      // because reading it as minutes would make this a 30-HOUR bill, which is
      // precisely the case the checkout-lifetime invariant exists to prevent.
      // No minimum or maximum is documented, so an unset value left the bill's
      // life entirely up to the provider.
      ttl: CHECKOUT_LIFETIME_SECONDS,
      shop_id: shopId,
      currency_in: 'RUB',
      success_url: successUrl,
      fail_url: failUrl,
      webhook_url: webhookUrl,
    };

    const response = await firstValueFrom(
      // `paypalych.com` no longer resolves; the current documentation knows
      // only `pal24.pro`. Pally / PayPalych / Pal24 are one service.
      this.httpService.post('https://pal24.pro/api/v1/bill/create', payload, {
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      }),
    );

    const data = response.data as Record<string, unknown>;
    return {
      gatewayId: readOptionalString(data, ['bill_id', 'id']),
      checkoutUrl: readOptionalString(data, ['link_page_url', 'pay_url', 'link_url']),
      providerMode: 'REDIRECT',
      providerStatus: 'PENDING',
      gatewayData: { provider: 'PAYPALYCH', providerResponse: this.redactProviderResponse(data), checkoutUrl: readOptionalString(data, ['link_page_url', 'pay_url', 'link_url']) },
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  RIOPAY — https://api.riopay.online/v1/orders
  //  Auth: X-Api-Token header
  // ═══════════════════════════════════════════════════════════════════════════

  private async createRiopayCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const settings = readGatewaySettings(input.gateway.settings);
    const apiToken = requireSetting(settings, 'apiToken');
    const serviceId = this.readRiopayEngineServiceId(settings);

    const successUrl = await this.resolveSuccessUrl(input.transaction.paymentId, input.successUrl);
    const failUrl = await this.resolveFailUrl(input.transaction.paymentId, input.failUrl, input.successUrl);
    const webhookUrl = this.buildWebhookUrl(PaymentGatewayType.RIOPAY);

    const payload = {
      amount: input.transaction.amount.toString(),
      externalId: input.transaction.paymentId,
      purpose: input.description.slice(0, 255),
      successUrl,
      failUrl,
      callbackUrl: webhookUrl,
      ...(serviceId === null ? {} : { serviceId }),
    };

    const response = await firstValueFrom(
      this.httpService.post('https://api.riopay.online/v1/orders', payload, {
        headers: { 'Content-Type': 'application/json', 'X-Api-Token': apiToken },
      }),
    );

    const data = response.data as Record<string, unknown>;
    return {
      gatewayId: readOptionalString(data, ['id']),
      checkoutUrl: readOptionalString(data, ['paymentLink']),
      providerMode: 'REDIRECT',
      providerStatus: readOptionalString(data, ['status']) ?? 'PENDING',
      gatewayData: { provider: 'RIOPAY', providerResponse: this.redactProviderResponse(data), checkoutUrl: readOptionalString(data, ['paymentLink']) },
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  VALUTIX — https://api.panel.valutix.kz/v1/orders
  //  Same platform engine as RIOPAY. Auth: X-Api-Token header.
  //  Body mirrors RIOPAY but also carries externalUserId.
  // ═══════════════════════════════════════════════════════════════════════════

  private async createValutixCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const settings = readGatewaySettings(input.gateway.settings);
    const apiToken = requireSetting(settings, 'apiToken');
    const serviceId = this.readRiopayEngineServiceId(settings);

    const successUrl = await this.resolveSuccessUrl(input.transaction.paymentId, input.successUrl);
    const failUrl = await this.resolveFailUrl(input.transaction.paymentId, input.failUrl, input.successUrl);
    const webhookUrl = this.buildWebhookUrl(PaymentGatewayType.VALUTIX);

    const payload = {
      amount: input.transaction.amount.toString(),
      externalId: input.transaction.paymentId,
      externalUserId: input.transaction.userId,
      purpose: input.description.slice(0, 255),
      successUrl,
      failUrl,
      callbackUrl: webhookUrl,
      ...(serviceId === null ? {} : { serviceId }),
    };

    const response = await firstValueFrom(
      this.httpService.post('https://api.panel.valutix.kz/v1/orders', payload, {
        headers: { 'Content-Type': 'application/json', 'X-Api-Token': apiToken },
      }),
    );

    const data = response.data as Record<string, unknown>;
    return {
      gatewayId: readOptionalString(data, ['id']),
      checkoutUrl: readOptionalString(data, ['paymentLink']),
      providerMode: 'REDIRECT',
      providerStatus: readOptionalString(data, ['status']) ?? 'PENDING',
      gatewayData: { provider: 'VALUTIX', providerResponse: this.redactProviderResponse(data), checkoutUrl: readOptionalString(data, ['paymentLink']) },
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  CASHERA — https://api.cashera.cash/api/v1/integration/transactions
  //  Auth: X-Api-Key. No payment_method: the common form lets the buyer choose.
  // ═══════════════════════════════════════════════════════════════════════════

  private async createCasheraCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const settings = readGatewaySettings(input.gateway.settings);
    const apiKey = requireSetting(settings, 'apiKey');
    const subscriptionTerms = readProviderSubscriptionTerms(input.transaction.planSnapshot);
    if (subscriptionTerms !== null) {
      return this.createCasheraSubscription({
        transaction: input.transaction,
        description: input.description,
        settings,
        terms: subscriptionTerms,
      });
    }
    const successUrl = await this.resolveSuccessUrl(input.transaction.paymentId, input.successUrl);
    const failUrl = await this.resolveFailUrl(input.transaction.paymentId, input.failUrl, input.successUrl);

    const payload = {
      amount: Math.round(Number(input.transaction.amount.toString()) * 100),
      currency: 'RUB',
      external_id: input.transaction.paymentId,
      description: input.description.slice(0, 255),
      callback_url: this.buildWebhookUrl(PaymentGatewayType.CASHERA),
      success_url: successUrl,
      fail_url: failUrl,
      metadata: { userId: input.transaction.userId },
    };

    const response = await firstValueFrom(
      this.httpService.post('https://api.cashera.cash/api/v1/integration/transactions', payload, {
        headers: { 'Content-Type': 'application/json', 'X-Api-Key': apiKey },
      }),
    );

    const data = response.data as Record<string, unknown>;
    const checkoutUrl = readOptionalString(data, ['payment_url']);
    return {
      gatewayId: readOptionalString(data, ['uuid']),
      checkoutUrl,
      providerMode: 'REDIRECT',
      providerStatus: readOptionalString(data, ['status']) ?? 'pending',
      gatewayData: { provider: 'CASHERA', providerResponse: this.redactProviderResponse(data), checkoutUrl },
    };
  }

  /**
   * A Cashera recurring SBP subscription (`POST /integration/subscriptions`,
   * method `sbp_recurring`, roubles only), under OUR payment id as its
   * `external_id`, so a retried request returns the same subscription. The
   * payer is sent to its `confirmation_url` and confirms it at the provider;
   * nothing is delivered for that: the checkout is completed by the first PAID
   * charge, which `ProviderSubscriptionService` reads with our own key.
   *
   * `agreement_mode: hosted` — the provider's own confirmation page, which needs
   * no email. `h2h` demands the payer's address, and most customers come from
   * Telegram with none: a made-up one would be refused as incorrect or reach
   * nobody, and a real one is personal data the page does not need.
   *
   * Cashera takes no return address for a subscription, so none is sent (an
   * unknown field is a 422): the cabinet's payment page is already open behind
   * the redirect and follows the checkout.
   */
  private async createCasheraSubscription(input: {
    readonly transaction: Transaction;
    readonly description: string;
    readonly settings: Record<string, unknown>;
    readonly terms: ProviderSubscriptionTerms;
  }): Promise<ProviderCheckoutResult> {
    // Re-checked here, not only when the draft was made: a draft outlives the
    // operator's switch, and nothing may sign a payer up the merchant is not
    // approved for.
    if (!isAutopayApproved(PaymentGatewayType.CASHERA, input.settings)) {
      throw autopayNotAvailable('NOT_APPROVED');
    }
    const period = casheraIntervalFor(input.terms);
    if (period === null) {
      throw autopayNotAvailable('DURATION');
    }
    const amount = input.terms.amount * 100;
    const response = await firstValueFrom(
      this.httpService.post(
        `${CASHERA_API}/integration/subscriptions`,
        {
          agreement_mode: 'hosted',
          amount,
          external_id: input.transaction.paymentId,
          interval: period.interval,
          interval_count: period.count,
          description: input.description.slice(0, 255),
          callback_url: this.buildWebhookUrl(PaymentGatewayType.CASHERA),
        },
        {
          headers: { ...casheraHeaders(input.settings), 'Content-Type': 'application/json' },
          timeout: 30_000,
          // Cashera's refusals are bodies with a `message`: read here, not thrown as a bare HTTP error.
          validateStatus: () => true,
        },
      ),
    );
    const status = typeof response.status === 'number' ? response.status : 0;
    const data = readRecord(response.data);
    if (status === 400 || status === 403 || status === 422) {
      // 403 «не может создавать подписки», 422 «неверная конфигурация метода» —
      // `sbp_recurring` is not switched on for this merchant — or 400, the
      // provider refusing the sign-up. The payer is offered the ordinary
      // payment, and the operator is told once what to do meanwhile.
      const providerError = redactPaymentDiagnosticMessage(String(data['message'] ?? 'unknown'), 160) ?? 'unknown';
      this.tellCasheraSubscriptionRefused(`CASHERA_SUBSCRIPTION_REFUSED_${status}`, providerError);
      throw autopayRefusedByGateway(`CASHERA_SUBSCRIPTION_REFUSED_${status}`);
    }
    if (status < 200 || status >= 300) {
      // A 5xx does not prove the subscription was not made («ответ 5xx не
      // означает, что подписка не создана»): it waits unconfirmed, with no link
      // the payer has, and charges nobody.
      throw new ServiceUnavailableException(`Cashera create subscription: HTTP ${status}`);
    }
    const created = parseCasheraSubscription(data);
    if (created.uuid === null) {
      throw new ServiceUnavailableException('Cashera create subscription: missing uuid');
    }
    if (created.status === ProviderSubscriptionStatus.FAILED || created.status === ProviderSubscriptionStatus.CANCELLED) {
      this.tellCasheraSubscriptionRefused('CASHERA_SUBSCRIPTION_FAILED', created.providerStatus ?? 'failed');
      throw autopayRefusedByGateway('CASHERA_SUBSCRIPTION_FAILED');
    }
    // What each charge takes is Cashera's to say (`gross_amount`). A commission
    // put on the payer makes it more than the price the cabinet showed, and the
    // payer would be agreeing to a sum nobody told them: such a sign-up is
    // cancelled before anyone confirms it, as RollyPay's is.
    if (
      (created.amountMinor !== null && created.amountMinor !== amount) ||
      (created.grossAmountMinor !== null && created.grossAmountMinor !== amount) ||
      (created.currency !== null && created.currency !== 'RUB')
    ) {
      await this.cancelCasheraSignUpQuietly(created.uuid, input.settings);
      this.tellCasheraSubscriptionRefused(
        'CASHERA_SUBSCRIPTION_SUM_DIFFERS',
        `${created.grossAmountMinor ?? created.amountMinor ?? '?'} ${created.currency ?? ''} instead of ${amount} RUB`,
      );
      throw autopayRefusedByGateway('CASHERA_SUBSCRIPTION_SUM_DIFFERS');
    }
    if (created.confirmationUrl === null) {
      // «all_providers_unavailable», or a link not obtained yet: nothing to send
      // the payer to. Not a refusal of automatic charging — the provider is down.
      throw new ServiceUnavailableException('Cashera create subscription: no confirmation url');
    }
    return {
      gatewayId: created.uuid,
      checkoutUrl: created.confirmationUrl,
      providerMode: 'REDIRECT',
      providerStatus: created.providerStatus,
      gatewayData: {
        provider: 'CASHERA',
        providerStatus: created.providerStatus,
        providerResponse: this.redactProviderResponse(data),
        checkoutUrl: created.confirmationUrl,
        providerSubscriptionId: created.uuid,
        agreementMode: 'hosted',
      },
    };
  }

  /** Cancels a sign-up nobody has confirmed, best effort: unconfirmed and unshown, it cannot charge anyone. */
  private async cancelCasheraSignUpQuietly(uuid: string, settings: Record<string, unknown>): Promise<void> {
    try {
      await firstValueFrom(
        this.httpService.post(`${CASHERA_API}/integration/subscriptions/${encodeURIComponent(uuid)}/cancel`, undefined, {
          headers: casheraHeaders(settings),
          timeout: CASHERA_CALL_TIMEOUT_MS,
          validateStatus: () => true,
        }),
      );
    } catch (error: unknown) {
      this.logger.warn(`Could not cancel the unconfirmed Cashera sign-up ${uuid}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /**
   * Tells the operator Cashera refused a subscription — once per cause per six
   * hours (`payment.autopay_attention`), as AuraPay's and Antilopay's refusals
   * are told. Every buyer refused is logged.
   */
  private tellCasheraSubscriptionRefused(cause: string, providerError: string): void {
    this.logger.error(`Cashera refused a subscription (${cause}): ${providerError}`);
    const key = `${PaymentGatewayType.CASHERA}:${cause}`;
    const now = Date.now();
    const last = this.refusedAutopayTold.get(key);
    if (last !== undefined && now - last < OPERATOR_TOLD_EVERY_MS) return;
    this.refusedAutopayTold.set(key, now);
    const switchOff =
      'Пока этого нет, откройте «Платёжные шлюзы» → Cashera → «Открыть настройки» и выключите «Автоплатежи одобрены ' +
      'провайдером»: тогда пункт «для автоматического списания» перестанет предлагаться покупателям.';
    this.systemEvents?.warn(
      EVENT_TYPES.PAYMENT_AUTOPAY_ATTENTION,
      'PAYMENT',
      'Cashera отклонила автосписание: покупатели уходят на обычную оплату',
      {
        gatewayType: PaymentGatewayType.CASHERA,
        reason: cause,
        providerError,
        note:
          cause === 'CASHERA_SUBSCRIPTION_SUM_DIFFERS'
            ? `Cashera списывала бы с плательщика не цену тарифа (${providerError}): в настройках мерчанта комиссия ` +
              'возложена на плательщика. Панель такую подписку не оформляет, чтобы клиент не соглашался на сумму, ' +
              'которую ему не показали. Переложите комиссию на мерчанта в кабинете Cashera. ' + switchOff
            : `Cashera не создала подписку (${cause}): «${providerError}». Чаще всего это значит, что метод ` +
              'sbp_recurring не подключён вашему мерчанту в Cashera. Попросите Cashera подключить рекуррентные ' +
              'платежи по СБП. ' + switchOff,
      },
    );
  }

  /**
   * RioPay/Valutix route each order through a `serviceId` — «сервис, через
   * который провести платёж». Newer accounts require it; legacy single-service
   * ones have nothing to pick, so an unset value is left out of the body
   * entirely rather than sent as null. Settings normalization stores a number,
   * but a hand-edited row can hold the numeric string an admin form posts.
   */
  private readRiopayEngineServiceId(settings: Record<string, unknown>): number | null {
    const raw = settings.serviceId;
    if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0) {
      return raw;
    }
    if (typeof raw === 'string' && /^[1-9]\d*$/.test(raw.trim())) {
      return Number(raw.trim());
    }
    return null;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  WATA — https://api.wata.pro/api/h2h/links
  //  Auth: Bearer JWT API key
  //  Docs: https://wata.pro/api
  // ═══════════════════════════════════════════════════════════════════════════

  private async createWataCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const settings = readGatewaySettings(input.gateway.settings);
    const apiKey = requireSetting(settings, 'apiKey');

    const successUrl = await this.resolveSuccessUrl(input.transaction.paymentId, input.successUrl);
    const failUrl = await this.resolveFailUrl(input.transaction.paymentId, input.failUrl, input.successUrl);

    const payload = {
      amount: Number(input.transaction.amount),
      currency: input.transaction.currency === Currency.RUB ? 'RUB' : 'USD',
      orderId: input.transaction.paymentId,
      description: input.description.slice(0, 255),
      successRedirectUrl: successUrl,
      failRedirectUrl: failUrl,
      // An absolute timestamp here, not a duration. Wata's default is THREE
      // DAYS — by far the widest gap between a link we consider dead and one
      // the buyer can still pay. Accepts 10 minutes to 30 days.
      expirationDateTime: checkoutExpiresAt(),
    };

    const response = await firstValueFrom(
      this.httpService.post('https://api.wata.pro/api/h2h/links', payload, {
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      }),
    );

    const data = response.data as Record<string, unknown>;
    return {
      gatewayId: readOptionalString(data, ['id']),
      checkoutUrl: readOptionalString(data, ['url', 'paymentUrl']),
      providerMode: 'REDIRECT',
      providerStatus: readOptionalString(data, ['status']) ?? 'PENDING',
      gatewayData: { provider: 'WATA', providerResponse: this.redactProviderResponse(data), checkoutUrl: readOptionalString(data, ['url', 'paymentUrl']) },
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  AURAPAY — https://app.aurapay.tech/invoice/create
  //  Auth: X-ApiKey + X-ShopId headers
  //  Docs: https://docs.aurapay.tech/
  // ═══════════════════════════════════════════════════════════════════════════

  private async createAurapayCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const settings = readGatewaySettings(input.gateway.settings);
    const apiKey = requireSetting(settings, 'apiKey');
    const shopId = requireSetting(settings, 'shopId');

    const successUrl = await this.resolveSuccessUrl(input.transaction.paymentId, input.successUrl);
    const failUrl = await this.resolveFailUrl(input.transaction.paymentId, input.failUrl, input.successUrl);
    const callbackUrl = this.buildWebhookUrl(PaymentGatewayType.AURAPAY);

    const subscriptionTerms = readProviderSubscriptionTerms(input.transaction.planSnapshot);
    if (subscriptionTerms !== null) {
      return this.createAurapaySubscription({
        transaction: input.transaction,
        description: input.description,
        settings,
        terms: subscriptionTerms,
        successUrl,
        failUrl,
        callbackUrl,
      });
    }

    const payload = {
      amount: Number(input.transaction.amount),
      order_id: input.transaction.paymentId,
      success_url: successUrl,
      fail_url: failUrl,
      callback_url: callbackUrl,
      comment: input.description.slice(0, 255),
      // Minutes here, not seconds. Was the provider default (60); AuraPay
      // accepts 1–43200.
      lifetime: CHECKOUT_LIFETIME_MINUTES,
    };

    const response = await firstValueFrom(
      this.httpService.post('https://app.aurapay.tech/invoice/create', payload, {
        headers: { 'Content-Type': 'application/json', 'X-ApiKey': apiKey, 'X-ShopId': shopId },
      }),
    );

    const data = response.data as Record<string, unknown>;
    const paymentData = readRecord(data.payment_data);
    const checkoutUrl = readOptionalString(paymentData, ['url']);
    return {
      gatewayId: readOptionalString(data, ['id']),
      checkoutUrl,
      providerMode: 'REDIRECT',
      providerStatus: readOptionalString(data, ['status']) ?? 'PENDING',
      gatewayData: { provider: 'AURAPAY', providerResponse: this.redactProviderResponse(data), checkoutUrl },
    };
  }

  /**
   * A card subscription AuraPay runs (`POST /subscription/create`, API 1.2.1):
   * the payer pays its first invoice on AuraPay's form, and AuraPay charges the
   * same sum every period after that. Our `subscription_id` is chosen here
   * (`aurapaySubscriptionRef`) and is the checkout's `gatewayId`, so the row
   * `ProviderSubscriptionService` records, every callback and the cancel all
   * go by it. The first invoice carries OUR order, and its callback completes
   * the checkout down the ordinary pipeline.
   *
   * AuraPay asks for the payer's email or a contact id. The panel sends the
   * same per-payment address Antilopay gets (`resolveCustomerEmail`): no
   * customer's address or Telegram id is handed to the provider.
   */
  private async createAurapaySubscription(input: {
    readonly transaction: Transaction;
    readonly description: string;
    readonly settings: Record<string, unknown>;
    readonly terms: ProviderSubscriptionTerms;
    readonly successUrl: string;
    readonly failUrl: string;
    readonly callbackUrl: string;
  }): Promise<ProviderCheckoutResult> {
    // Re-checked here, not only when the draft was made: a draft outlives the
    // operator's switch, and nothing may sign a payer up the shop is not
    // approved for.
    if (!isAutopayApproved(PaymentGatewayType.AURAPAY, input.settings)) {
      throw autopayNotAvailable('NOT_APPROVED');
    }
    const interval = aurapayIntervalFor(input.terms);
    if (interval === null) {
      throw autopayNotAvailable('DURATION');
    }
    const subscriptionRef = aurapaySubscriptionRef(input.transaction.paymentId);
    const response = await firstValueFrom(
      this.httpService.post(
        `${AURAPAY_API}/subscription/create`,
        {
          subscription_id: subscriptionRef,
          order_id: input.transaction.paymentId,
          amount: input.terms.amount,
          period: input.terms.count,
          interval,
          description: input.description.slice(0, 300),
          service: 'card',
          email: await this.resolveCustomerEmail({ transaction: input.transaction }),
          success_url: input.successUrl,
          fail_url: input.failUrl,
          callback_url: input.callbackUrl,
          comment: input.description.slice(0, 500),
          // Minutes, as for an invoice: the first payment's link lives as long
          // as the checkout does.
          lifetime: CHECKOUT_LIFETIME_MINUTES,
        },
        // AuraPay's refusals (400, 422) are bodies with an `error`: read here,
        // not thrown as a bare HTTP error.
        { headers: aurapayHeaders(input.settings), validateStatus: () => true },
      ),
    );
    const data = readRecord(response.data);
    const status = typeof response.status === 'number' ? response.status : 0;
    if (status >= 400 && status < 500) {
      // A shop without subscriptions switched on at AuraPay, or terms it will
      // not take: the payer is offered the ordinary payment, and the operator
      // is told once what to switch off meanwhile.
      const providerError = redactPaymentDiagnosticMessage(String(data.error ?? 'unknown'), 120) ?? 'unknown';
      this.tellAurapaySubscriptionRefused(status, providerError);
      throw autopayRefusedByGateway(`AURAPAY_SUBSCRIPTION_REFUSED_${status}`);
    }
    if (status < 200 || status >= 300) {
      throw new ServiceUnavailableException(`AuraPay create subscription: HTTP ${status}`);
    }
    const checkoutUrl = readOptionalString(readRecord(data.payment_data), ['url']);
    if (checkoutUrl === null) {
      throw new ServiceUnavailableException('AuraPay create subscription: missing checkout url');
    }
    return {
      gatewayId: subscriptionRef,
      checkoutUrl,
      providerMode: 'REDIRECT',
      providerStatus: readOptionalString(data, ['status']) ?? 'PENDING',
      gatewayData: {
        provider: 'AURAPAY',
        providerResponse: this.redactProviderResponse(data),
        checkoutUrl,
        providerSubscriptionId: subscriptionRef,
        invoiceId: readOptionalString(data, ['id']),
      },
    };
  }

  /**
   * Tells the operator AuraPay refused a subscription — once per HTTP status per
   * six hours (`payment.autopay_attention`), as Antilopay's refusals are told.
   */
  private tellAurapaySubscriptionRefused(status: number, providerError: string): void {
    this.logger.error(`AuraPay refused a subscription with HTTP ${status}: ${providerError}`);
    const key = `${PaymentGatewayType.AURAPAY}:${status}`;
    const now = Date.now();
    const last = this.refusedAutopayTold.get(key);
    if (last !== undefined && now - last < OPERATOR_TOLD_EVERY_MS) return;
    this.refusedAutopayTold.set(key, now);
    this.systemEvents?.warn(
      EVENT_TYPES.PAYMENT_AUTOPAY_ATTENTION,
      'PAYMENT',
      'AuraPay отклонила автосписание: покупатели уходят на обычную оплату',
      {
        gatewayType: PaymentGatewayType.AURAPAY,
        reason: `AURAPAY_SUBSCRIPTION_REFUSED_${status}`,
        providerError,
        note:
          `AuraPay ответила HTTP ${status} на создание подписки: «${providerError}». Чаще всего это значит, что ` +
          'подписки для вашей кассы в AuraPay не включены. Попросите AuraPay их включить. Пока этого нет, откройте ' +
          '«Платёжные шлюзы» → AuraPay → «Открыть настройки» и выключите «Автоплатежи одобрены провайдером»: ' +
          'тогда пункт «для автоматического списания» перестанет предлагаться покупателям.',
      },
    );
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  ROLLYPAY — https://rollypay.io/api/v1/payments
  //  Auth: X-API-Key + X-Nonce per request
  //  Docs: https://docs.rollypay.io/api/payments
  // ═══════════════════════════════════════════════════════════════════════════

  private async createRollypayCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const crypto = await import('crypto');
    const settings = readGatewaySettings(input.gateway.settings);
    const apiKey = requireSetting(settings, 'apiKey');
    const subscriptionTerms = readProviderSubscriptionTerms(input.transaction.planSnapshot);
    if (subscriptionTerms !== null) {
      return this.createRollypaySubscription(input.transaction, settings, apiKey, subscriptionTerms);
    }

    const successUrl = await this.resolveSuccessUrl(input.transaction.paymentId, input.successUrl);
    const failUrl = await this.resolveFailUrl(input.transaction.paymentId, input.failUrl, input.successUrl);

    const payload = {
      amount: input.transaction.amount.toString(),
      payment_currency: 'RUB',
      order_id: input.transaction.paymentId,
      description: input.description.slice(0, 255),
      success_redirect_url: successUrl,
      fail_redirect_url: failUrl,
    };

    const response = await firstValueFrom(
      this.httpService.post('https://rollypay.io/api/v1/payments', payload, {
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': apiKey,
          'X-Nonce': crypto.randomUUID(),
        },
      }),
    );

    const data = response.data as Record<string, unknown>;
    return {
      gatewayId: readOptionalString(data, ['payment_id']),
      checkoutUrl: readOptionalString(data, ['pay_url']),
      providerMode: 'REDIRECT',
      providerStatus: readOptionalString(data, ['status']) ?? 'PENDING',
      gatewayData: { provider: 'ROLLYPAY', providerResponse: this.redactProviderResponse(data), checkoutUrl: readOptionalString(data, ['pay_url']) },
    };
  }

  /**
   * A recurring SBP subscription on one of the tariffs RollyPay set up for the
   * kassa (docs.rollypay.io/api/recurring). The payer confirms it in the bank
   * from `pay_url`; each paid cycle is then read back by
   * `ProviderSubscriptionService`, never taken from this response.
   */
  private async createRollypaySubscription(
    transaction: Transaction,
    settings: Record<string, unknown>,
    apiKey: string,
    terms: ProviderSubscriptionTerms,
  ): Promise<ProviderCheckoutResult> {
    // Re-checked here, not only when the draft was made: a draft outlives the
    // operator's switch, and nothing may sign a payer up the shop is not
    // approved for.
    if (!isAutopayApproved(PaymentGatewayType.ROLLYPAY, settings)) {
      throw autopayNotAvailable('NOT_APPROVED');
    }
    const terminalId = readRollypayTerminalId(settings) as string;
    const plansResponse = await firstValueFrom(
      this.httpService.get(`${ROLLYPAY_API}/subscription-plans`, {
        params: { terminal_id: terminalId },
        headers: rollypayHeaders(apiKey),
      }),
    );
    const plan = pickRollypayPlan(
      parseRollypayPlans(plansResponse.data),
      readRollypayPlanIds(settings),
      terms,
      terms.amount,
    );
    if (plan === null) {
      throw autopayNotAvailable('PLAN');
    }
    // A fixed tariff takes its own sum and refuses `amount`; a tariff with a
    // cap takes the sum instead of a payer id. The payer id is stable per
    // customer, and the key makes a retried request return the same
    // subscription instead of a second one.
    const body =
      plan.capKopecks === null
        ? {
            terminal_id: terminalId,
            plan_id: plan.id,
            payer_id: rollypayPayerId(transaction.userId),
            merchant_subscription_ref: transaction.paymentId,
          }
        : {
            terminal_id: terminalId,
            plan_id: plan.id,
            amount: `${terms.amount}.00`,
            merchant_subscription_ref: transaction.paymentId,
          };
    const response = await firstValueFrom(
      this.httpService.post(`${ROLLYPAY_API}/subscriptions`, body, {
        headers: {
          ...rollypayHeaders(apiKey),
          'Content-Type': 'application/json',
          'Idempotency-Key': `rezeis-${transaction.id}`,
        },
      }),
    );
    const data = (response.data ?? {}) as Record<string, unknown>;
    const providerSubscriptionId = readOptionalString(data, ['id']);
    // `redirect_url` instead of `pay_url` on a kassa with H2H switched on.
    const checkoutUrl = readOptionalString(data, ['pay_url', 'redirect_url']);
    if (providerSubscriptionId === null || checkoutUrl === null) {
      throw new ServiceUnavailableException('RollyPay create subscription: missing id or checkout url');
    }
    // The sum each charge will take is RollyPay's to say. A commission put on
    // the payer would make it more than the price the cabinet showed, and the
    // payer would be agreeing to a sum nobody told them: such a sign-up is
    // stopped before anyone confirms it.
    const payerKopecks = rollypayKopecks(data['payer_amount_rub']);
    if (payerKopecks !== null && payerKopecks !== terms.amount * 100) {
      try {
        await firstValueFrom(
          this.httpService.post(
            `${ROLLYPAY_API}/subscriptions/${encodeURIComponent(providerSubscriptionId)}/stop`,
            {},
            { headers: rollypayHeaders(apiKey) },
          ),
        );
      } catch {
        // Unconfirmed and unshown: it cannot charge anyone.
      }
      throw autopayNotAvailable('PLAN');
    }
    return {
      gatewayId: providerSubscriptionId,
      checkoutUrl,
      providerMode: 'REDIRECT',
      providerStatus: readOptionalString(data, ['billing_status', 'state']),
      gatewayData: {
        provider: 'ROLLYPAY',
        providerResponse: this.redactProviderResponse(data),
        checkoutUrl,
        providerSubscriptionId,
        rollypayPlanId: plan.id,
      },
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  SEVERPAY — https://severpay.io/api/merchant/payin/create
  //  Auth: HMAC-SHA256 sign in body (mid + salt + payload, sorted keys)
  //  Docs: https://docs.severpay.io/en/payin/create
  // ═══════════════════════════════════════════════════════════════════════════

  private async createSeverpayCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
    readonly customerEmail?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const crypto = await import('crypto');
    const settings = readGatewaySettings(input.gateway.settings);
    const mid = requireSetting(settings, 'mid');
    const secretToken = requireSetting(settings, 'secretToken');

    const successUrl = await this.resolveSuccessUrl(input.transaction.paymentId, input.successUrl);
    // `client_email` is required and is covered by the signature, so it cannot
    // simply be dropped. SeverPay itself sanctions a synthetic address — the
    // docs tell Telegram-authenticated services to derive one from the Telegram
    // identity — but the domain still has to exist, and `${userId}@rezeis.local`
    // did not. What the provider does with the address beyond identifying the
    // buyer is not documented either way, so this stays routable on principle.
    const customerEmail = await this.resolveCustomerEmail(input);
    const salt = crypto.randomBytes(8).toString('hex');

    const baseBody: Record<string, unknown> = {
      mid: Number(mid),
      salt,
      order_id: input.transaction.paymentId,
      amount: Number(input.transaction.amount),
      currency: input.transaction.currency === Currency.RUB ? 'RUB' : 'USD',
      client_email: customerEmail,
      client_id: input.transaction.userId ?? input.transaction.paymentId,
      url_return: successUrl,
      // Minutes. Was the provider default (1440 = 24h); SeverPay accepts
      // 30–4320, so 30 is its floor — we cannot go below the sweep window here.
      lifetime: CHECKOUT_LIFETIME_MINUTES,
    };

    // SeverPay требует ksort + HMAC-SHA256(JSON, secretToken)
    const sorted: Record<string, unknown> = Object.fromEntries(
      Object.entries(baseBody).sort(([a], [b]) => a.localeCompare(b)),
    );
    const sign = crypto
      .createHmac('sha256', secretToken)
      .update(JSON.stringify(sorted))
      .digest('hex');
    const signedBody = { ...sorted, sign };

    const response = await firstValueFrom(
      this.httpService.post('https://severpay.io/api/merchant/payin/create', signedBody, {
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const data = response.data as Record<string, unknown>;
    const dataObj = readRecord(data.data);
    const checkoutUrl = readOptionalString(dataObj, ['url']);

    return {
      gatewayId: readOptionalString(dataObj, ['uid', 'id']),
      checkoutUrl,
      providerMode: 'REDIRECT',
      providerStatus: data.status === true ? 'PENDING' : 'FAILED',
      gatewayData: { provider: 'SEVERPAY', providerResponse: this.redactProviderResponse(data), checkoutUrl },
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  LAVA.TOP — https://gate.lava.top/api/v2/invoice
  //  Auth: X-Api-Key
  //  Docs: https://gate.lava.top/docs
  // ═══════════════════════════════════════════════════════════════════════════

  private async createLavaCheckout(input: {
    readonly gateway: PaymentGateway;
    readonly transaction: Transaction;
    readonly description: string;
    readonly successUrl?: string | null;
    readonly failUrl?: string | null;
    readonly customerEmail?: string | null;
  }): Promise<ProviderCheckoutResult> {
    const settings = readGatewaySettings(input.gateway.settings);
    const apiKey = requireSetting(settings, 'apiKey');
    const offerId = requireSetting(settings, 'offerId');

    // The one gateway here where the address is not bookkeeping: Lava treats
    // it as the buyer's own, and it is the invoice recipient. Sending
    // `${userId}@rezeis.local` therefore did not merely look wrong — `.local`
    // is non-routable, so no Lava buyer could ever receive their invoice, for
    // every payment, silently. Failing when there is no domain at all, neither
    // the cabinet's nor the panel's (the fallback's only failure mode on this
    // gateway), is the better answer than posting another address that
    // provably goes nowhere.
    const customerEmail = await this.resolveCustomerEmail(input);

    const payload = {
      email: customerEmail,
      offerId,
      currency: input.transaction.currency === Currency.RUB ? 'RUB' : 'USD',
      periodicity: 'ONE_TIME',
      // Without this Lava charges the offer's own price. `offerId` is a single
      // per-gateway setting, so every plan would have been billed at one fixed
      // amount while we recorded the real one — a systematic mismatch, not an
      // edge case. Only honoured for products published with "Price on request
      // via API"; for the rest Lava ignores it and the offer price still wins.
      amount: Number(input.transaction.amount),
    };

    const response = await firstValueFrom(
      // v3 is the current route; v1 and v2 are marked `deprecated` in the spec.
      this.httpService.post('https://gate.lava.top/api/v3/invoice', payload, {
        headers: { 'Content-Type': 'application/json', 'X-Api-Key': apiKey },
      }),
    );

    const data = response.data as Record<string, unknown>;
    const checkoutUrl = readOptionalString(data, ['paymentUrl']);
    return {
      gatewayId: readOptionalString(data, ['id']),
      checkoutUrl,
      providerMode: 'REDIRECT',
      providerStatus: readOptionalString(data, ['status']) ?? 'PENDING',
      gatewayData: { provider: 'LAVA', providerResponse: this.redactProviderResponse(data), checkoutUrl },
    };
  }

  // ── Payer identity ──────────────────────────────────────────────────────
  // Antilopay, SeverPay and Lava each demand a buyer email on the invoice, so
  // the rule for producing one lives here rather than three times over.

  /**
   * The payer address to put on the invoice: the caller's when it has one,
   * otherwise a per-payment address under the payer-facing site's host
   * ({@link payerFacingSite}: the cabinet's, or the panel's without it).
   *
   * The real account address does not reach this layer yet (see
   * `createCheckout`), so the fallback carries the whole burden, and the one
   * thing it must be is **routable**. What it replaced on all three gateways
   * was a `@rezeis.local` literal — `.local` is reserved for multicast DNS
   * (RFC 6762 §3) and resolves nowhere outside a LAN, so mail a provider sends
   * there fails by construction, not by bad luck. Keyed on the payment rather
   * than the user because a provider that echoes the buyer block back to us
   * (Antilopay's callback does) then names one payment, not just an account.
   */
  private async resolveCustomerEmail(input: {
    readonly transaction: Transaction;
    readonly customerEmail?: string | null;
  }): Promise<string> {
    const providedEmail = input.customerEmail?.trim();
    if (providedEmail !== undefined && providedEmail.length > 0) {
      return providedEmail;
    }
    return `${input.transaction.paymentId}@${payerMailHost(await this.payerFacingSite())}`;
  }

  /**
   * Where a payer-facing address the caller did not supply is built — the
   * return page, the buyer address on an invoice. Asked only when one is
   * needed, so a checkout whose caller named its page asks nothing.
   *
   * The cabinet, when its address is known — from the one resolver the ad
   * links and the letters use (`ReiwaPublicLinksModule`: what the cabinet
   * publishes, then `REIWA_WEB_BASE_URL`, then `MINIAPP_CUSTOM_URL`). The
   * panel's own domain there handed every payer the address of the admin
   * panel.
   *
   * Without it, exactly what these addresses always were: the panel's
   * `REZEIS_DOMAIN`. The address is optional — both variables ship commented
   * out — and refusing instead would stop every Antilopay, SeverPay and Lava
   * payment on such an install; a resolver that fails counts as not knowing.
   * The fallback is said once, at warn level, the first time it is taken; the
   * service is a singleton, so once per process.
   */
  private async payerFacingSite(): Promise<PayerFacingSite> {
    const cabinet = this.cabinetLinks === undefined
      ? null
      : await this.cabinetLinks.resolveCabinetWebBaseUrl().catch(() => null);
    if (cabinet !== null) {
      return { kind: 'CABINET', baseUrl: cabinet };
    }
    if (!this.panelFallbackAnnounced) {
      this.panelFallbackAnnounced = true;
      this.logger.warn(
        "The cabinet's address is not known (the cabinet publishes none; REIWA_WEB_BASE_URL and " +
          "MINIAPP_CUSTOM_URL are unset): payer-facing payment addresses use the panel's domain (REZEIS_DOMAIN) — " +
          'the return page when the cabinet names none, and the payment-…@<host> buyer address on Antilopay, ' +
          "SeverPay and Lava invoices. Set REIWA_WEB_BASE_URL to the cabinet's address so payers are not shown " +
          "the admin panel's.",
      );
    }
    return { kind: 'PANEL', domain: this.configuration.domain };
  }

  // ── URL-resolution thin wrappers ────────────────────────────────────────
  // These delegate to the helpers in `payment-provider-execution.helpers.ts`
  // while keeping the call sites inside the per-gateway methods readable
  // (`await this.resolveSuccessUrl(...)`). Where the payer RETURNS is the
  // payer-facing site; where the provider calls BACK stays the panel
  // (`buildWebhookUrl`).

  private async resolveSuccessUrl(paymentId: string, override?: string | null): Promise<string> {
    return explicitUrl(override) ?? buildResultUrl(await this.payerFacingSite(), paymentId);
  }

  /** The failure page: the caller's, else the success page as it resolves. */
  private async resolveFailUrl(
    paymentId: string,
    failOverride?: string | null,
    successOverride?: string | null,
  ): Promise<string> {
    return explicitUrl(failOverride) ?? (await this.resolveSuccessUrl(paymentId, successOverride));
  }

  private buildWebhookUrl(gatewayType: PaymentGatewayType): string {
    return buildWebhookUrl(this.configuration.domain, gatewayType);
  }

  private redactProviderResponse(value: Record<string, unknown>): unknown {
    return this.paymentWebhookPayloadRedactionService.redact(value);
  }
}

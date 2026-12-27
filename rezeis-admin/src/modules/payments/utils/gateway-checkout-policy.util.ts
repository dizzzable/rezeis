import { BadRequestException } from '@nestjs/common';
import { Currency, Prisma } from '@prisma/client';

// A sibling of the provider settings, never part of a provider request or
// editable through its free-form settings payload.
export const CHECKOUT_POLICY_KEY = '_rezeisCheckout';
export type GatewayAmountLimits = { min: string | null; max: string | null; currency: Currency };
type Policy = { limits?: GatewayAmountLimits; confirmedWebhookUrl?: string };

function invalid(code = 'GATEWAY_LIMITS_INVALID'): never {
  throw new BadRequestException({ code, message: code });
}

function amount(value: unknown, currency: Currency): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^\d{1,12}(?:\.\d{1,8})?$/.test(value)) invalid();
  const decimal = new Prisma.Decimal(value);
  const precision = currency === 'XTR' ? 0 : ['RUB', 'USD'].includes(currency) ? 2 : 8;
  if (decimal.lte(0) || decimal.decimalPlaces() > precision) invalid();
  return decimal.toFixed();
}

export function parseLimits(input: unknown, currency: Currency): GatewayAmountLimits | undefined {
  if (input === null) return undefined;
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  const record = input as Record<string, unknown>;
  if (
    Object.keys(record).some((key) => !['min', 'max', 'currency'].includes(key)) ||
    record.currency !== currency
  )
    invalid();
  const min = amount(record.min, currency);
  const max = amount(record.max, currency);
  if (min && max && new Prisma.Decimal(min).gt(max)) invalid();
  return min || max ? { min, max, currency } : undefined;
}

export function gatewayPolicy(settings: Prisma.JsonValue): Policy {
  const value =
    settings && typeof settings === 'object' && !Array.isArray(settings)
      ? settings[CHECKOUT_POLICY_KEY]
      : undefined;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const limits = value.limits;
  const policy: Policy = {};
  if (
    limits &&
    typeof limits === 'object' &&
    !Array.isArray(limits) &&
    typeof limits.currency === 'string' &&
    Object.values(Currency).includes(limits.currency as Currency)
  ) {
    policy.limits = parseLimits(limits, limits.currency as Currency);
  }
  if (typeof value.confirmedWebhookUrl === 'string') policy.confirmedWebhookUrl = value.confirmedWebhookUrl;
  return policy;
}

export function applyGatewayPolicy(
  stored: Prisma.JsonValue,
  normalized: unknown,
  currency: Currency,
  input: { amountLimits?: unknown; confirmWebhookUrl?: string | null },
  webhookUrl: string,
  typeChanged: boolean,
): Prisma.InputJsonObject | undefined {
  const policy = gatewayPolicy(stored);
  if (typeChanged) delete policy.confirmedWebhookUrl;
  if (input.amountLimits !== undefined) policy.limits = parseLimits(input.amountLimits, currency);
  if (
    policy.limits &&
    (policy.limits.currency !== currency || (typeChanged && input.amountLimits === undefined))
  ) {
    invalid('GATEWAY_LIMITS_CURRENCY_CHANGED');
  }
  if (input.confirmWebhookUrl !== undefined) {
    if (input.confirmWebhookUrl === null) delete policy.confirmedWebhookUrl;
    else if (!webhookUrl.startsWith('https://') || input.confirmWebhookUrl !== webhookUrl) {
      invalid('GATEWAY_CALLBACK_CHANGED');
    } else policy.confirmedWebhookUrl = webhookUrl;
  }
  if (
    normalized === undefined &&
    input.amountLimits === undefined &&
    input.confirmWebhookUrl === undefined &&
    !(typeChanged && gatewayPolicy(stored).confirmedWebhookUrl)
  )
    return undefined;
  const previous = normalized === undefined ? stored : normalized;
  const json = previous && typeof previous === 'object' && !Array.isArray(previous) ? { ...previous } : {};
  const clean = json as Record<string, unknown>;
  delete clean[CHECKOUT_POLICY_KEY];
  if (policy.limits || policy.confirmedWebhookUrl)
    clean[CHECKOUT_POLICY_KEY] = {
      ...(policy.limits ? { limits: policy.limits } : {}),
      ...(policy.confirmedWebhookUrl ? { confirmedWebhookUrl: policy.confirmedWebhookUrl } : {}),
    };
  return clean as Prisma.InputJsonObject;
}

// Authoritative amounts are decimal strings in gateway currency, never minor
// units. Zero is fulfilled locally and never sent to the payment provider.
export function assertGatewayAmount(
  limits: GatewayAmountLimits | undefined,
  price: Prisma.Decimal.Value,
  currency: string,
): void {
  if (!limits) return;
  const total = new Prisma.Decimal(price);
  if (total.isZero()) return;
  const code =
    currency !== limits.currency
      ? 'GATEWAY_LIMITS_CURRENCY_CHANGED'
      : limits.min && total.lt(limits.min)
        ? 'GATEWAY_AMOUNT_BELOW_MIN'
        : limits.max && total.gt(limits.max)
          ? 'GATEWAY_AMOUNT_ABOVE_MAX'
          : null;
  if (code) throw new BadRequestException({ code, message: code });
}

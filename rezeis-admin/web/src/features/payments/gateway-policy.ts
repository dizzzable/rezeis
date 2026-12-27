export type GatewayPolicy = {
  amountLimits?: { min: string | null; max: string | null; currency: string };
  webhookReview?: 'UNCONFIRMED' | 'CHANGED' | 'CONFIRMED' | 'NO_HTTPS';
};

export function initialPolicy(gateway: GatewayPolicy) {
  return { min: gateway.amountLimits?.min ?? '', max: gateway.amountLimits?.max ?? '', confirm: false };
}
export type Form = ReturnType<typeof initialPolicy>;
export function limitPatch(previous: GatewayPolicy, policy: Form, currency: string) {
  const min = policy.min.trim().replace(',', '.') || null;
  const max = policy.max.trim().replace(',', '.') || null;
  const was = previous.amountLimits;
  if (min === (was?.min ?? null) && max === (was?.max ?? null) && (!was || currency === was.currency))
    return {};
  return { amountLimits: min || max ? { currency, min, max } : null };
}

/** The server's limits (`gateway-presentation.util.ts`), for the counters and the file check. */
export const GATEWAY_DISPLAY_NAME_MAX = 40
export const GATEWAY_DISPLAY_DESCRIPTION_MAX = 160
export const GATEWAY_ICON_SVG_MAX_BYTES = 32 * 1024

/** What the form holds: empty strings for «the provider's own». */
export interface GatewayPresentationValues {
  readonly name: string
  readonly description: string
  readonly iconSvg: string
}

/** The stored presentation as the form holds it. */
export function presentationOf(gateway: {
  readonly displayName?: string | null
  readonly displayDescription?: string | null
  readonly displayIconSvg?: string | null
}): GatewayPresentationValues {
  return {
    name: gateway.displayName ?? '',
    description: gateway.displayDescription ?? '',
    iconSvg: gateway.displayIconSvg ?? '',
  }
}

/** What the save sends: `null` for an empty field, which the server reads as «the provider's own». */
export function presentationPatch(values: GatewayPresentationValues): {
  readonly displayName: string | null
  readonly displayDescription: string | null
  readonly displayIconSvg: string | null
} {
  const orNull = (value: string): string | null => (value.trim() === '' ? null : value)
  return {
    displayName: orNull(values.name),
    displayDescription: orNull(values.description),
    displayIconSvg: orNull(values.iconSvg),
  }
}

export function samePresentation(left: GatewayPresentationValues, right: GatewayPresentationValues): boolean {
  return left.name === right.name && left.description === right.description && left.iconSvg === right.iconSvg
}

/**
 * The server's refusals of what the customer is to see, and the sentence each
 * has. A `Map`, not an object: a code that arrives is looked up, and an object
 * would answer «constructor».
 */
export const PRESENTATION_REFUSAL_MESSAGES: ReadonlyMap<string, string> = new Map([
  ['PAYMENT_GATEWAY_DISPLAY_NAME_INVALID', 'paymentGateways.presentation.refusals.nameInvalid'],
  ['PAYMENT_GATEWAY_DISPLAY_DESCRIPTION_INVALID', 'paymentGateways.presentation.refusals.descriptionInvalid'],
  ['PAYMENT_GATEWAY_ICON_INVALID', 'paymentGateways.presentation.refusals.iconInvalid'],
  ['PAYMENT_GATEWAY_ICON_TOO_LARGE', 'paymentGateways.presentation.refusals.iconTooLarge'],
  ['PAYMENT_GATEWAY_ICON_UNSAFE', 'paymentGateways.presentation.refusals.iconUnsafe'],
])

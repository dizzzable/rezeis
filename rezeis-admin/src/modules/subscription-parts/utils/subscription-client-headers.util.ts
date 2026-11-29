/**
 * What a VPN app says about itself when it asks for its subscription - and what
 * the merged link has to repeat, word for word, to both Remnawave profiles.
 *
 * Remnawave's HWID device limit takes the device from the headers of the
 * subscription request: `x-hwid` (the only required one), `x-device-os`,
 * `x-ver-os`, `x-device-model` and `user-agent`
 * (https://docs.rw/docs/features/hwid-device-limit; the same five are read in
 * remnawave/backend `src/common/utils/extract-hwid-headers`). On the merged
 * link the app never talks to Remnawave: it asks the cabinet, the cabinet asks
 * the panel, the panel asks Remnawave. While only the User-Agent made that
 * trip, a Remnawave with the limit on saw a request with no device in it and
 * answered "HWID not supported" - no servers, no device registered.
 *
 * An allow-list rather than "whatever the app sent": these go out to a third
 * party under the panel's own name, so nothing travels that Remnawave does not
 * document. The values are only checked for shape (printable ASCII, at most
 * 256 characters). Whether an `x-hwid` is a good one is Remnawave's question:
 * 3.x drops one that fails its own pattern, 2.x has no pattern, and a second
 * copy of that rule here would be wrong for one of them.
 *
 * NOT relayed: the app's address. Remnawave does keep the address a
 * subscription was asked from (`requestIp`, beside the device and in the
 * request history), but it decides nothing by it and takes it from its reverse
 * proxy (`x-remnawave-real-ip`, then the forwarding chain), never from the app.
 * Passing `x-forwarded-for` along would let anyone who holds a link write any
 * address into that history, so both profiles record the panel's address.
 */
export const SUBSCRIPTION_CLIENT_HEADERS = ['user-agent', 'x-hwid', 'x-device-os', 'x-ver-os', 'x-device-model'] as const;

export type SubscriptionClientHeader = (typeof SUBSCRIPTION_CLIENT_HEADERS)[number];
export type SubscriptionClientHeaders = Readonly<Partial<Record<SubscriptionClientHeader, string>>>;

/** The cabinet sends each one as `x-client-<name>`: its own `user-agent` and the rest are the cabinet's, not the app's. */
export const CLIENT_HEADER_PREFIX = 'x-client-';
export const CLIENT_HEADER_MAX_LENGTH = 256;

const PRINTABLE_ASCII = /^[\x20-\x7E]+$/;

/**
 * The allow-listed headers out of `source`, each read as `<prefix><name>`.
 * A value that is not a single printable line of a sane length is left out:
 * the request then goes on without that header, as if the app had not sent it.
 */
export function readSubscriptionClientHeaders(
  source: Readonly<Record<string, unknown>>,
  prefix = '',
): SubscriptionClientHeaders {
  const headers: Partial<Record<SubscriptionClientHeader, string>> = {};
  for (const name of SUBSCRIPTION_CLIENT_HEADERS) {
    const value = source[`${prefix}${name}`];
    if (isRelayable(value)) headers[name] = value;
  }
  return headers;
}

function isRelayable(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= CLIENT_HEADER_MAX_LENGTH &&
    value.trim() !== '' &&
    PRINTABLE_ASCII.test(value)
  );
}

import { mergeClashConfigs } from './merge-clash-configs.util';
import { mergeSingBoxConfigs } from './merge-singbox-configs.util';
import { mergeSubscriptionLists } from './merge-subscription-lists.util';
import { mergeXrayJsonConfigs } from './merge-xray-json-configs.util';

/**
 * One subscription body out of the two parts' bodies, in whichever format
 * Remnawave answered the customer's app:
 *
 *   - a list of links, plain or base64 (Happ, INCY, v2rayTun, most apps);
 *   - a Clash config in YAML (Mihomo, Clash, Stash);
 *   - a sing-box config in JSON (SFA, SFI, Karing);
 *   - an Xray JSON subscription, an array of whole configs (Happ, v2rayN,
 *     V2Box when the operator serves JSON).
 *
 * Both parts are asked with the same User-Agent, so both normally come back in
 * one format. When they do not - or a body is something else altogether, such
 * as an answer Remnawave encrypted for the app - there is nothing to merge and
 * the answer is `null`: the caller serves the first part alone.
 *
 * THE BODY DECIDES THE FORMAT, not `Content-Type`. Remnawave says
 * `application/json` for sing-box and for Xray JSON alike, and `text/plain`
 * for a list, for an empty answer and for an encrypted one, so the header
 * cannot tell them apart; a body that opens with `[`, with `{` or carries a
 * `proxies:` key can. The first characters only choose which reader is tried:
 * that reader then parses the body and refuses what it does not recognise.
 */
export type SubscriptionFormat = 'uri-list' | 'clash' | 'sing-box' | 'xray-json';

/**
 * A body longer than this is not parsed, and the first part is served alone.
 *
 * Parsing and writing a config is synchronous work on the panel's one thread,
 * done on an answer that came from another server. Measured on a developer's
 * machine, a pair of Clash configs of 4 MB each takes about a quarter of a
 * second, against 13 ms for a pair of ordinary ones (40 KB) - so the limit is
 * also roughly the longest one request can hold the panel up. Real configs
 * are tens to hundreds of kilobytes.
 */
export const MAX_MERGEABLE_BODY_LENGTH = 4 * 1024 * 1024;

const CLASH_PROXIES_KEY = /^proxies\s*:/m;

type Merger = (input: {
  readonly primary: string;
  readonly secondary: string;
  readonly secondaryLabel: string;
}) => string | null;

const MERGERS: Readonly<Record<SubscriptionFormat, Merger>> = {
  'uri-list': mergeSubscriptionLists,
  clash: mergeClashConfigs,
  'sing-box': mergeSingBoxConfigs,
  'xray-json': mergeXrayJsonConfigs,
};

/**
 * Which reader a body is for, by how it opens. A guess that costs nothing:
 * `uri-list` is also the answer for an empty body (a list of no servers, as
 * the list reader has always taken it) and for anything unrecognised, which
 * the list reader then refuses.
 */
export function sniffSubscriptionFormat(body: string): SubscriptionFormat {
  const text = body.trimStart();
  if (text.startsWith('[')) return 'xray-json';
  if (text.startsWith('{')) return 'sing-box';
  if (CLASH_PROXIES_KEY.test(text)) return 'clash';
  return 'uri-list';
}

export function mergeSubscriptionBodies(input: {
  readonly primary: string;
  readonly secondary: string;
  readonly secondaryLabel: string;
}): string | null {
  if (input.primary.length > MAX_MERGEABLE_BODY_LENGTH || input.secondary.length > MAX_MERGEABLE_BODY_LENGTH) return null;
  const format = sniffSubscriptionFormat(input.primary);
  // Two formats are not one body, and saying so here spares parsing either.
  if (sniffSubscriptionFormat(input.secondary) !== format) return null;
  try {
    return MERGERS[format](input);
  } catch {
    // The readers answer `null` for what they cannot read and are not expected
    // to throw. Should one, the customer still gets the first part's servers
    // rather than an error where the subscription was.
    return null;
  }
}

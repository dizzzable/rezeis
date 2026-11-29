import { claimName, labelPartServer } from './part-server-name.util';

/**
 * The two parts of a plan as ONE sing-box config - what Remnawave answers to
 * sing-box apps (SFA, SFI, Karing and the like): a JSON object whose
 * `outbounds` hold the servers, the groups (`selector`, `urltest`) and the
 * plumbing (`direct`, `block`, `dns`) side by side, each under a `tag`.
 *
 * The first part's config is the config: its `route`, `dns`, `inbounds`,
 * `experimental` and every outbound stay as they are. From the second part
 * come its servers only, tagged with the part's label («Обход · Москва»),
 * appended after the first part's outbounds and offered in every `selector`
 * that lists first-part servers - where a customer picks by hand.
 *
 * NEVER in a `urltest`. That one picks by itself, and the second part is the
 * part with the traffic limit: an app must not spend it without being asked.
 * A selector's `default` is the first part's own and is not touched, so
 * nothing starts on a second-part server either.
 *
 * Anything this cannot do safely is answered with `null`, and the caller then
 * serves the first part alone.
 */

type JsonMap = Record<string, unknown>;
type Tagged = JsonMap & { tag: string; type: string };

export interface SingBoxConfig extends JsonMap {
  readonly outbounds: readonly unknown[];
}

// Outbounds that are not a server: the two kinds of group, and the ones a
// config has for its own plumbing. Everything else is a protocol.
const NOT_A_SERVER: ReadonlySet<string> = new Set(['selector', 'urltest', 'direct', 'block', 'dns']);
const DETOUR = 'detour';

export function readSingBoxConfig(body: string): SingBoxConfig | null {
  let document: unknown;
  try {
    document = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isMap(document) || !Array.isArray(document['outbounds'])) return null;
  // An Xray config has `outbounds` as well; there an outbound names its
  // `protocol`, here its `type`.
  const outbounds: readonly unknown[] = document['outbounds'];
  if (!outbounds.every((outbound) => isMap(outbound) && typeof outbound['type'] === 'string')) return null;
  return document as SingBoxConfig;
}

export function mergeSingBoxConfigs(input: {
  readonly primary: string;
  readonly secondary: string;
  readonly secondaryLabel: string;
}): string | null {
  const primary = readSingBoxConfig(input.primary);
  const secondary = readSingBoxConfig(input.secondary);
  if (primary === null || secondary === null) return null;

  const firstPart = new Set(primary.outbounds.filter(isServer).map((outbound) => outbound.tag));
  // Endpoints (WireGuard, Tailscale) answer to a tag in the same namespace.
  const endpoints: readonly unknown[] = Array.isArray(primary['endpoints']) ? primary['endpoints'] : [];
  const taken = new Set<string>([...tagsOf(primary.outbounds), ...tagsOf(endpoints)]);
  const added = signServers(secondary.outbounds, input.secondaryLabel, taken);
  if (added.length === 0) return input.primary;

  const addedTags = added.map((outbound) => outbound.tag);
  const outbounds = [...primary.outbounds.map((outbound) => offerInSelector(outbound, firstPart, addedTags)), ...added];
  // One line, as Remnawave writes it.
  return JSON.stringify({ ...primary, outbounds });
}

/**
 * The second part's servers under their signed tags, each tag unique in the
 * merged config.
 *
 * `detour` sends a server's own connection through another outbound by tag.
 * It is kept when it names another server of the second part (and follows
 * that server to its new tag). A server detoured through anything else is
 * left out: the second part's groups are not imported, and the tag would
 * point at nothing - which makes sing-box refuse the whole config - or at
 * the first part's outbound of the same tag, a different route.
 */
function signServers(outbounds: readonly unknown[], label: string, taken: Set<string>): Tagged[] {
  const kept = withResolvableDetour(outbounds.filter(isServer));
  const renamed = new Map<string, string>();
  const signed = kept.map((outbound) => {
    const tag = claimName(labelPartServer(outbound.tag, label), taken);
    if (!renamed.has(outbound.tag)) renamed.set(outbound.tag, tag);
    return { ...outbound, tag };
  });
  return signed.map((outbound) => {
    const detour = detourOf(outbound);
    return detour === null ? outbound : { ...outbound, [DETOUR]: renamed.get(detour) ?? detour };
  });
}

function withResolvableDetour(outbounds: readonly Tagged[]): Tagged[] {
  let kept = [...outbounds];
  // Until nothing changes: dropping a server takes those detoured through it.
  for (;;) {
    const tags = new Set(kept.map((outbound) => outbound.tag));
    const next = kept.filter((outbound) => {
      const detour = detourOf(outbound);
      return detour === null || tags.has(detour);
    });
    if (next.length === kept.length) return kept;
    kept = next;
  }
}

function offerInSelector(outbound: unknown, firstPart: ReadonlySet<string>, added: readonly string[]): unknown {
  if (!isMap(outbound) || outbound['type'] !== 'selector' || !Array.isArray(outbound['outbounds'])) return outbound;
  const listed: readonly unknown[] = outbound['outbounds'];
  if (!listed.some((tag) => typeof tag === 'string' && firstPart.has(tag))) return outbound;
  return { ...outbound, outbounds: [...listed, ...added] };
}

function detourOf(outbound: JsonMap): string | null {
  const detour = outbound[DETOUR];
  return typeof detour === 'string' && detour !== '' ? detour : null;
}

function tagsOf(entries: readonly unknown[]): string[] {
  return entries.filter(isTagged).map((entry) => entry.tag);
}

function isServer(value: unknown): value is Tagged {
  return isTagged(value) && !NOT_A_SERVER.has(value.type);
}

function isTagged(value: unknown): value is Tagged {
  return isMap(value) && typeof value['type'] === 'string' && typeof value['tag'] === 'string' && value['tag'].trim() !== '';
}

function isMap(value: unknown): value is JsonMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

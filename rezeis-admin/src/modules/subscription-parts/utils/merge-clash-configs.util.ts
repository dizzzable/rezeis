import { dump, load } from 'js-yaml';

import { claimName, labelPartServer } from './part-server-name.util';

/**
 * The two parts of a plan as ONE Clash config - what Remnawave answers to
 * Mihomo, Clash and Stash apps: a YAML document with `proxies` (the servers)
 * and `proxy-groups` (what the app lets the customer pick, or picks itself).
 *
 * The first part's config is the config. From the second part come its
 * servers only, each signed with the part's label («Обход · Москва»), and they
 * are added to the first part's `proxies` and to every `select` group that
 * lists first-part servers - the lists a customer picks from by hand.
 *
 * NEVER to `url-test`, `fallback`, `load-balance` or `relay`. Those pick a
 * server without asking, and the second part is the one with the traffic
 * limit: an app that put it into «Авто» would spend the limit on its own. The
 * second part's servers are reached by hand, or not at all. Only `select` is
 * extended, so a group type this file has never heard of is left alone too.
 *
 * The second part's groups, rules, DNS and everything else are not imported.
 * Both answers come from the same Remnawave, as a rule from one template, and
 * two sets of groups under the same names is not a config an app will load.
 *
 * Anything this cannot do safely is answered with `null`, and the caller then
 * serves the first part alone.
 */

type YamlMap = Record<string, unknown>;

export interface ClashConfig extends YamlMap {
  readonly proxies: readonly unknown[];
}

const DIALER = 'dialer-proxy';
// Names an app answers to without anything in the config carrying them.
const BUILT_IN_NAMES = ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', 'COMPATIBLE', 'GLOBAL'] as const;
// Written back without anchors and without folding: one name, one line.
const DUMP_OPTIONS = { lineWidth: -1, noRefs: true } as const;
const MAX_WRITTEN_NODES = 500_000;
const MAX_WRITTEN_DEPTH = 120;

export function readClashConfig(body: string): ClashConfig | null {
  let document: unknown;
  try {
    document = load(body);
  } catch {
    return null;
  }
  if (!isMap(document) || !Array.isArray(document['proxies'])) return null;
  return document as ClashConfig;
}

export function mergeClashConfigs(input: {
  readonly primary: string;
  readonly secondary: string;
  readonly secondaryLabel: string;
}): string | null {
  const primary = readClashConfig(input.primary);
  const secondary = readClashConfig(input.secondary);
  if (primary === null || secondary === null) return null;
  const groups: readonly unknown[] = Array.isArray(primary['proxy-groups']) ? primary['proxy-groups'] : [];
  // A group that takes every proxy of the config by itself (`include-all`)
  // would take the second part's as well, and nothing written into the group
  // can keep them out in every app. An «Авто» built that way cannot be kept to
  // the first part, so the two are not merged: the first part alone.
  if (groups.some((group) => isMap(group) && group['type'] !== 'select' && takesEveryProxy(group))) return null;

  const firstPart = new Set(namesOf(primary.proxies));
  const taken = new Set<string>([...firstPart, ...namesOf(groups), ...BUILT_IN_NAMES]);
  const added = signProxies(secondary.proxies, input.secondaryLabel, taken);
  if (added.length === 0) return input.primary;

  const addedNames = added.map((proxy) => String(proxy['name']));
  const merged: YamlMap = { ...primary, proxies: [...primary.proxies, ...added] };
  if (Array.isArray(primary['proxy-groups'])) {
    merged['proxy-groups'] = groups.map((group) => offerInSelect(group, firstPart, addedNames));
  }
  // `noRefs` writes an aliased node out in full every time it is referred to.
  // A document of a few kilobytes can alias its way to gigabytes, so what is
  // about to be written is counted first.
  if (!fitsWriteBudget(merged)) return null;
  return dump(merged, DUMP_OPTIONS);
}

/**
 * The second part's servers under their signed names, each name unique in the
 * merged config.
 *
 * `dialer-proxy` chains a server through another one by name. It is kept when
 * it names another server of the second part (and follows that server to its
 * new name). A server chained through a GROUP is left out: the second part's
 * groups are not imported, the name would either point at nothing - and one
 * dangling name makes an app refuse the whole config - or at the first part's
 * group of the same name, which is a different route from the one configured.
 */
function signProxies(proxies: readonly unknown[], label: string, taken: Set<string>): YamlMap[] {
  const kept = withResolvableDialer(proxies.filter(isNamed));
  const renamed = new Map<string, string>();
  const signed = kept.map((proxy) => {
    const name = claimName(labelPartServer(proxy['name'], label), taken);
    if (!renamed.has(proxy['name'])) renamed.set(proxy['name'], name);
    return { ...proxy, name };
  });
  return signed.map((proxy) => {
    const dialer = dialerOf(proxy);
    return dialer === null ? proxy : { ...proxy, [DIALER]: renamed.get(dialer) ?? dialer };
  });
}

function withResolvableDialer(proxies: ReadonlyArray<YamlMap & { name: string }>): Array<YamlMap & { name: string }> {
  let kept = [...proxies];
  // Until nothing changes: dropping a server takes those chained through it.
  for (;;) {
    const names = new Set(kept.map((proxy) => proxy['name']));
    const next = kept.filter((proxy) => {
      const dialer = dialerOf(proxy);
      return dialer === null || names.has(dialer);
    });
    if (next.length === kept.length) return kept;
    kept = next;
  }
}

function offerInSelect(group: unknown, firstPart: ReadonlySet<string>, added: readonly string[]): unknown {
  if (!isMap(group) || group['type'] !== 'select' || !Array.isArray(group['proxies'])) return group;
  // A `select` that takes every proxy by itself already offers the new ones.
  if (takesEveryProxy(group)) return group;
  const listed: readonly unknown[] = group['proxies'];
  if (!listed.some((name) => typeof name === 'string' && firstPart.has(name))) return group;
  return { ...group, proxies: [...listed, ...added] };
}

function takesEveryProxy(group: YamlMap): boolean {
  return group['include-all'] === true || group['include-all-proxies'] === true;
}

function dialerOf(proxy: YamlMap): string | null {
  const dialer = proxy[DIALER];
  return typeof dialer === 'string' && dialer !== '' ? dialer : null;
}

function namesOf(entries: readonly unknown[]): string[] {
  return entries.filter(isNamed).map((entry) => entry['name']);
}

function isNamed(value: unknown): value is YamlMap & { name: string } {
  return isMap(value) && typeof value['name'] === 'string' && value['name'].trim() !== '';
}

function isMap(value: unknown): value is YamlMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fitsWriteBudget(document: unknown): boolean {
  let left = MAX_WRITTEN_NODES;
  const visit = (node: unknown, depth: number): boolean => {
    left -= 1;
    if (left < 0 || depth > MAX_WRITTEN_DEPTH) return false;
    if (Array.isArray(node)) return node.every((item) => visit(item, depth + 1));
    if (isMap(node)) return Object.values(node).every((item) => visit(item, depth + 1));
    return true;
  };
  return visit(document, 0);
}

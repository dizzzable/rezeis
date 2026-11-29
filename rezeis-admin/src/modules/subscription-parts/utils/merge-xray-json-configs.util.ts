import { labelPartServer } from './part-server-name.util';

/**
 * The two parts of a plan as ONE Xray JSON subscription - what Remnawave
 * answers to Happ, v2rayN, V2Box, Streisand and the like when it serves JSON:
 * an array of whole Xray configs, one per server, each carrying its own
 * `remarks` - the name the app lists it under.
 *
 * The first part's configs, then the second part's, each of those signed with
 * the part's label («Обход · Москва»). Nothing refers from one config to
 * another, so there is no group to keep the second part out of: a balancer
 * inside a first-part config balances over that config's own outbounds, and
 * the second part's configs are only ever picked from the list by hand.
 * `remarks` are shown, not referred to, so two servers may share one.
 *
 * Anything this cannot read is answered with `null`, and the caller then
 * serves the first part alone.
 */

type JsonMap = Record<string, unknown>;

export function readXrayJsonConfigs(body: string): readonly JsonMap[] | null {
  let document: unknown;
  try {
    document = JSON.parse(body);
  } catch {
    return null;
  }
  if (!Array.isArray(document)) return null;
  const configs: readonly unknown[] = document;
  return configs.every(isXrayConfig) ? configs : null;
}

export function mergeXrayJsonConfigs(input: {
  readonly primary: string;
  readonly secondary: string;
  readonly secondaryLabel: string;
}): string | null {
  const primary = readXrayJsonConfigs(input.primary);
  const secondary = readXrayJsonConfigs(input.secondary);
  if (primary === null || secondary === null) return null;
  if (secondary.length === 0) return input.primary;
  const signed = secondary.map((config) => ({
    ...config,
    remarks: labelPartServer(typeof config['remarks'] === 'string' ? config['remarks'] : '', input.secondaryLabel),
  }));
  // One line, as Remnawave writes it.
  return JSON.stringify([...primary, ...signed]);
}

function isXrayConfig(value: unknown): value is JsonMap {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Array.isArray((value as JsonMap)['outbounds']);
}

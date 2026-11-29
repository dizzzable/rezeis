import { labelPartServer } from './part-server-name.util';

const URI_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const BASE64_TEXT = /^[A-Za-z0-9+/_-]+={0,2}$/;

export interface SubscriptionList {
  readonly encoding: 'base64' | 'plain';
  readonly lines: readonly string[];
}

export type SubscriptionPartShownInApp = 'primary' | 'secondary';

export function readSubscriptionList(body: string): SubscriptionList | null {
  const text = body.trim();
  if (text === '') return { encoding: 'plain', lines: [] };
  if (URI_SCHEME.test(text)) return { encoding: 'plain', lines: splitLines(text) };
  const decoded = decodeBase64(text);
  if (decoded !== null && URI_SCHEME.test(decoded.trim())) return { encoding: 'base64', lines: splitLines(decoded) };
  return null;
}

export function labelServer(uri: string, label: string): string {
  const prefix = label.trim();
  if (prefix === '') return uri;
  if (/^vmess:\/\//i.test(uri)) return labelVmess(uri, prefix);
  const hash = uri.indexOf('#');
  const base = hash < 0 ? uri : uri.slice(0, hash);
  const name = hash < 0 ? '' : safeDecode(uri.slice(hash + 1)).trim();
  return `${base}#${encodeURIComponent(labelPartServer(name, prefix))}`;
}

export function mergeSubscriptionLists(input: {
  readonly primary: string;
  readonly secondary: string;
  readonly secondaryLabel: string;
}): string | null {
  const primary = readSubscriptionList(input.primary);
  const secondary = readSubscriptionList(input.secondary);
  if (primary === null || secondary === null) return null;
  const lines = [...primary.lines, ...secondary.lines.map((line) => labelServer(line, input.secondaryLabel))];
  const text = lines.join('\n');
  return primary.encoding === 'base64' ? Buffer.from(text, 'utf8').toString('base64') : text;
}

export function mergeSubscriptionHeaders(input: {
  readonly primary: Readonly<Record<string, string>>;
  readonly secondary: Readonly<Record<string, string>>;
  readonly shownInApp: SubscriptionPartShownInApp;
}): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const [name, value] of Object.entries(input.primary)) merged[name.toLowerCase()] = value;
  const shown = input.shownInApp === 'secondary' ? input.secondary : input.primary;
  const userinfo = Object.entries(shown).find(([name]) => name.toLowerCase() === 'subscription-userinfo')?.[1];
  if (userinfo === undefined) delete merged['subscription-userinfo'];
  else merged['subscription-userinfo'] = userinfo;
  return merged;
}

function splitLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function decodeBase64(text: string): string | null {
  const compact = text.replace(/\s+/g, '');
  if (!BASE64_TEXT.test(compact)) return null;
  const decoded = Buffer.from(compact.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
  return decoded.includes('\uFFFD') ? null : decoded;
}

function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function labelVmess(uri: string, prefix: string): string {
  const payload = decodeBase64(uri.slice('vmess://'.length));
  if (payload === null) return uri;
  try {
    const config = JSON.parse(payload) as Record<string, unknown>;
    const name = typeof config['ps'] === 'string' ? config['ps'].trim() : '';
    config['ps'] = labelPartServer(name, prefix);
    return `vmess://${Buffer.from(JSON.stringify(config), 'utf8').toString('base64')}`;
  } catch {
    return uri;
  }
}

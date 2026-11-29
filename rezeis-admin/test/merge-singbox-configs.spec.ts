import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { mergeSingBoxConfigs, readSingBoxConfig } from '../src/modules/subscription-parts/utils/merge-singbox-configs.util';

type Outbound = Record<string, unknown> & { tag: string; type: string };
type Config = Record<string, unknown> & { outbounds: Outbound[] };

// Remnawave's default sing-box template (remnawave/backend `default-templates.ts`,
// shortened where the merge has nothing to do) plus the group operators add
// most often, an «Авто» of type `urltest`.
const TEMPLATE = {
  dns: {
    rules: [{ server: 'remote', query_type: ['A', 'AAAA'] }],
    servers: [
      { tag: 'local', type: 'udp', server: '1.1.1.1' },
      { tag: 'remote', type: 'fakeip', inet4_range: '198.18.0.0/15', inet6_range: 'fc00::/18' },
    ],
    independent_cache: true,
  },
  log: { level: 'debug', disabled: true, timestamp: true },
  route: {
    rules: [{ action: 'sniff' }, { action: 'hijack-dns', protocol: 'dns' }, { outbound: 'direct', ip_is_private: true }],
    auto_detect_interface: true,
    default_domain_resolver: 'local',
  },
  inbounds: [{ mtu: 9000, tag: 'tun-in', type: 'tun', stack: 'mixed', address: ['172.19.0.1/30'], auto_route: true }],
  outbounds: [
    { tag: '→ Remnawave', type: 'selector', outbounds: null, interrupt_exist_connections: true },
    { tag: '⚡ Авто', type: 'urltest', outbounds: null, url: 'https://www.gstatic.com/generate_204', interval: '3m' },
    { tag: 'direct', type: 'direct' },
  ],
  experimental: { cache_file: { path: 'remnawave.db', enabled: true, cache_id: 'remnawave', store_fakeip: true } },
};

const SERVER_TYPES = new Set(['hysteria2', 'shadowsocks', 'trojan', 'vless']);

// The same steps as `renderConfig` in remnawave/backend `singbox.generator.service.ts`:
// the template's outbounds, then the user's servers; a `urltest` lists the
// servers, a `selector` lists the servers and the urltests; one line of JSON.
function render(servers: readonly Outbound[], template: { outbounds: ReadonlyArray<Record<string, unknown>> } = TEMPLATE): string {
  const all = [...(template.outbounds as Outbound[]), ...servers];
  const urltestTags = all.filter((outbound) => SERVER_TYPES.has(outbound.type)).map((outbound) => outbound.tag);
  const selectorTags = all.filter((outbound) => SERVER_TYPES.has(outbound.type) || outbound.type === 'urltest').map((outbound) => outbound.tag);
  const outbounds = all.map((outbound) => {
    if (outbound.type === 'urltest') return { ...outbound, outbounds: urltestTags };
    if (outbound.type === 'selector') return { ...outbound, outbounds: selectorTags };
    return outbound;
  });
  return JSON.stringify({ ...template, outbounds }, null, 0);
}

function vless(tag: string, server: string): Outbound {
  return {
    type: 'vless',
    tag,
    server,
    server_port: 443,
    uuid: '11111111-1111-1111-1111-111111111111',
    flow: 'xtls-rprx-vision',
    tls: {
      enabled: true,
      server_name: 'www.microsoft.com',
      utls: { enabled: true, fingerprint: 'chrome' },
      reality: { enabled: true, public_key: 'SbVKOEMjK0sIlbwg4akyBg5mL5KZwwB-ed4eEE7YnRc', short_id: '0123abcd' },
    },
  };
}

const TROJAN_SPB: Outbound = {
  type: 'trojan',
  tag: 'Санкт-Петербург',
  server: 'spb.example.com',
  server_port: 443,
  password: 'secret',
  transport: { type: 'ws', path: '/ws', headers: { Host: 'spb.example.com' } },
  tls: { enabled: true, server_name: 'spb.example.com' },
};

const MAIN = render([vless('🇳🇱 Нидерланды', 'nl.example.com'), vless('🇩🇪 Германия', 'de.example.com')]);
const BYPASS = render([vless('Москва', 'msk.example.com'), TROJAN_SPB]);

const parse = (body: string | null): Config => JSON.parse(body ?? 'null') as Config;
const merge = (primary: string, secondary: string): string | null =>
  mergeSingBoxConfigs({ primary, secondary, secondaryLabel: 'Обход' });
const outbound = (config: Config, tag: string): Outbound | undefined => config.outbounds.find((entry) => entry.tag === tag);
const listed = (config: Config, tag: string): unknown => outbound(config, tag)?.['outbounds'];

describe('reading a sing-box config', () => {
  it('reads what Remnawave answers a sing-box app', () => {
    assert.equal(readSingBoxConfig(MAIN)?.outbounds.length, 5);
  });

  it('leaves an Xray config, an Xray JSON subscription, a list and a Clash config to someone else', () => {
    assert.equal(readSingBoxConfig('{"outbounds":[{"tag":"proxy","protocol":"vless"}]}'), null);
    assert.equal(readSingBoxConfig('[{"remarks":"NL","outbounds":[]}]'), null);
    assert.equal(readSingBoxConfig('vless://u@h:443#NL'), null);
    assert.equal(readSingBoxConfig('proxies: []'), null);
    assert.equal(readSingBoxConfig('{"route":{}}'), null);
    assert.equal(readSingBoxConfig('{"outbounds":'), null);
    assert.equal(readSingBoxConfig(''), null);
  });
});

describe('merging the two parts into one sing-box config', () => {
  it('appends the second part\'s servers, tagged with its label, after everything the first part has', () => {
    const merged = parse(merge(MAIN, BYPASS));
    assert.deepEqual(
      merged.outbounds.map((entry) => entry.tag),
      ['→ Remnawave', '⚡ Авто', 'direct', '🇳🇱 Нидерланды', '🇩🇪 Германия', 'Обход · Москва', 'Обход · Санкт-Петербург'],
    );
  });

  it('offers the second part in the selector and keeps it out of the urltest', () => {
    const merged = parse(merge(MAIN, BYPASS));
    assert.deepEqual(listed(merged, '→ Remnawave'), ['⚡ Авто', '🇳🇱 Нидерланды', '🇩🇪 Германия', 'Обход · Москва', 'Обход · Санкт-Петербург']);
    assert.deepEqual(listed(merged, '⚡ Авто'), ['🇳🇱 Нидерланды', '🇩🇪 Германия']);
  });

  it('keeps the first part\'s route, dns, inbounds and experimental, and a selector\'s own default', () => {
    const template = {
      ...TEMPLATE,
      outbounds: [{ ...TEMPLATE.outbounds[0], default: '⚡ Авто' }, ...TEMPLATE.outbounds.slice(1)],
    };
    const first = render([vless('NL', 'nl.example.com')], template);
    const merged = parse(merge(first, BYPASS));
    const { outbounds: _merged, ...rest } = merged;
    const { outbounds: _first, ...original } = parse(first);
    assert.deepEqual(rest, original);
    assert.deepEqual(Object.keys(merged), Object.keys(parse(first)));
    assert.equal(outbound(merged, '→ Remnawave')?.['default'], '⚡ Авто');
    assert.equal(outbound(merged, '→ Remnawave')?.['interrupt_exist_connections'], true);
  });

  it('carries a server of the second part over whole and answers one line of JSON', () => {
    const body = merge(MAIN, BYPASS) ?? '';
    const merged = parse(body);
    const { tag: _tag, ...moscow } = outbound(merged, 'Обход · Москва') ?? {};
    const { tag: _own, ...original } = vless('Москва', 'msk.example.com');
    assert.deepEqual(moscow, original);
    assert.deepEqual(outbound(merged, 'Обход · Санкт-Петербург')?.['transport'], TROJAN_SPB['transport']);
    assert.doesNotMatch(body, /\n/);
  });

  it('imports no group and no plumbing of the second part', () => {
    const second = render([vless('Москва', 'msk.example.com')], {
      outbounds: [...TEMPLATE.outbounds, { tag: 'block', type: 'block' }, { tag: 'dns-out', type: 'dns' }],
    });
    const merged = parse(merge(MAIN, second));
    assert.deepEqual(merged.outbounds.map((entry) => entry.tag).slice(5), ['Обход · Москва']);
  });

  it('never adds to a selector that lists no server of its own', () => {
    // What Remnawave writes for a selector the template marks `remnawave.includeProxies: false`:
    // its own list, no servers appended.
    const config = parse(render([vless('NL', 'nl.example.com')]));
    config.outbounds.push({ tag: 'Финал', type: 'selector', outbounds: ['→ Remnawave', 'direct'] });
    const merged = parse(merge(JSON.stringify(config), BYPASS));
    assert.deepEqual(listed(merged, 'Финал'), ['→ Remnawave', 'direct']);
    assert.deepEqual(listed(merged, '→ Remnawave'), ['⚡ Авто', 'NL', 'Обход · Москва', 'Обход · Санкт-Петербург']);
  });

  it('gives a second-part server a tag nothing else in the config has, an endpoint included', () => {
    const first = JSON.stringify({ ...parse(render([vless('Обход · Москва', 'x.example.com')])), endpoints: [{ type: 'wireguard', tag: 'Обход · WG' }] });
    const second = render([vless('Москва', 'msk1.example.com'), vless('Москва', 'msk2.example.com'), vless('WG', 'wg.example.com'), vless('direct', 'd.example.com')]);
    const merged = parse(merge(first, second));
    const tags = merged.outbounds.map((entry) => entry.tag);
    assert.deepEqual(tags.slice(4), ['Обход · Москва (2)', 'Обход · Москва (3)', 'Обход · WG (2)', 'Обход · direct']);
    assert.equal(new Set(tags).size, tags.length);
  });

  it('signs Remnawave\'s placeholder of a spent part, so the app says which part ran out', () => {
    const merged = parse(merge(MAIN, render([vless('🚨 Трафик закончился', '0.0.0.0')])));
    assert.deepEqual((listed(merged, '→ Remnawave') as string[]).slice(-1), ['Обход · 🚨 Трафик закончился']);
  });

  it('follows a detour to the renamed server and leaves out a server detoured through a group', () => {
    const second = render([
      vless('Вход', 'in.example.com'),
      { ...vless('Выход', 'out.example.com'), detour: 'Вход' },
      { ...vless('Через-группу', 'g.example.com'), detour: '→ Remnawave' },
      { ...vless('За-ним', 'after.example.com'), detour: 'Через-группу' },
    ]);
    const merged = parse(merge(MAIN, second));
    assert.deepEqual(
      merged.outbounds.slice(5).map((entry) => [entry.tag, entry['detour']]),
      [
        ['Обход · Вход', undefined],
        ['Обход · Выход', 'Обход · Вход'],
      ],
    );
  });
});

describe('what the sing-box merge refuses, leaving the first part alone', () => {
  it('refuses a part that is not a sing-box config', () => {
    assert.equal(merge(MAIN, 'vless://u@h:443#Moscow'), null);
    assert.equal(merge(MAIN, '[{"remarks":"Moscow","outbounds":[]}]'), null);
    assert.equal(merge(MAIN, ''), null);
    assert.equal(merge('{"outbounds":', BYPASS), null);
  });

  it('answers the first part untouched, byte for byte, when the second has no server to add', () => {
    assert.equal(merge(MAIN, render([])), MAIN);
  });
});

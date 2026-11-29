import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { load } from 'js-yaml';

import { mergeClashConfigs, readClashConfig } from '../src/modules/subscription-parts/utils/merge-clash-configs.util';

// The bodies below are what Remnawave 3.4 answers a Mihomo app
// (remnawave/backend `mihomo.generator.service.ts`): the operator's template
// with every server appended to `proxies` and every server NAME appended to
// each group, written by js-yaml with its defaults. The template here is the
// default one (`default-templates.ts`: one `select` group «→ Remnawave») plus
// the group operators add most often, an «Авто» of type `url-test`.
const HEAD = `mixed-port: 7890
allow-lan: true
mode: rule
log-level: info
dns:
  enable: true
  enhanced-mode: fake-ip
  nameserver:
    - 1.1.1.1
    - 8.8.8.8
`;
const RULES = `rules:
  - GEOIP,LAN,DIRECT
  - MATCH,→ Remnawave
`;

function vless(name: string, server: string, shortId = '0123abcd'): string {
  return `  - name: ${name}
    type: vless
    server: ${server}
    port: 443
    network: tcp
    udp: true
    uuid: 11111111-1111-1111-1111-111111111111
    packet-encoding: xudp
    flow: xtls-rprx-vision
    tls: true
    servername: www.microsoft.com
    reality-opts:
      public-key: SbVKOEMjK0sIlbwg4akyBg5mL5KZwwB-ed4eEE7YnRc
      short-id: ${shortId}
    client-fingerprint: chrome
`;
}

const TROJAN_SPB = `  - name: Санкт-Петербург
    type: trojan
    server: spb.example.com
    port: 443
    network: ws
    udp: true
    password: secret
    tls: true
    sni: spb.example.com
    ws-opts:
      path: /ws
      headers:
        Host: spb.example.com
    client-fingerprint: chrome
`;

function groups(names: readonly string[]): string {
  const listed = names.map((name) => `      - ${name}\n`).join('');
  return `proxy-groups:
  - name: → Remnawave
    type: select
    proxies:
      - ⚡ Авто
${listed}  - name: ⚡ Авто
    type: url-test
    url: https://www.gstatic.com/generate_204
    interval: 300
    tolerance: 50
    proxies:
${listed}`;
}

const MAIN = `${HEAD}proxies:\n${vless('🇳🇱 Нидерланды', 'nl.example.com')}${vless('🇩🇪 Германия', 'de.example.com')}${groups(['🇳🇱 Нидерланды', '🇩🇪 Германия'])}${RULES}`;
const BYPASS = `${HEAD}proxies:\n${vless('Москва', 'msk.example.com', "'12345678'")}${TROJAN_SPB}${groups(['Москва', 'Санкт-Петербург'])}${RULES}`;

type Doc = {
  proxies: Array<Record<string, unknown>>;
  'proxy-groups': Array<{ name: string; type: string; proxies?: string[] }>;
} & Record<string, unknown>;
const parse = (body: string | null): Doc => load(body ?? '') as Doc;
const merge = (primary: string, secondary: string): string | null =>
  mergeClashConfigs({ primary, secondary, secondaryLabel: 'Обход' });
const group = (doc: Doc, name: string): string[] => doc['proxy-groups'].find((entry) => entry.name === name)?.proxies ?? [];

describe('reading a Clash config', () => {
  it('reads what Remnawave answers Mihomo, Clash and Stash', () => {
    assert.equal(readClashConfig(MAIN)?.proxies.length, 2);
    assert.equal(readClashConfig(`${HEAD}proxies: []\n`)?.proxies.length, 0);
  });

  it('leaves a list of links, a sing-box config, a page and a broken document to someone else', () => {
    assert.equal(readClashConfig('vless://u@h:443#NL'), null);
    assert.equal(readClashConfig('dmxlc3M6Ly91QGg6NDQzI05M'), null);
    assert.equal(readClashConfig('{"outbounds":[]}'), null);
    assert.equal(readClashConfig('<!doctype html><html></html>'), null);
    assert.equal(readClashConfig('proxies: [unclosed'), null);
    assert.equal(readClashConfig('proxies:\nproxy-groups: []\n'), null);
    assert.equal(readClashConfig(''), null);
  });
});

describe('merging the two parts into one Clash config', () => {
  it('lists the first part\'s servers, then the second part\'s signed with its label', () => {
    const merged = parse(merge(MAIN, BYPASS));
    assert.deepEqual(
      merged.proxies.map((proxy) => proxy['name']),
      ['🇳🇱 Нидерланды', '🇩🇪 Германия', 'Обход · Москва', 'Обход · Санкт-Петербург'],
    );
  });

  it('offers the second part where the customer picks by hand and keeps it out of «Авто»', () => {
    const merged = parse(merge(MAIN, BYPASS));
    assert.deepEqual(group(merged, '→ Remnawave'), [
      '⚡ Авто',
      '🇳🇱 Нидерланды',
      '🇩🇪 Германия',
      'Обход · Москва',
      'Обход · Санкт-Петербург',
    ]);
    assert.deepEqual(group(merged, '⚡ Авто'), ['🇳🇱 Нидерланды', '🇩🇪 Германия']);
  });

  it('keeps everything else as the first part has it and imports none of the second part\'s groups', () => {
    const first = parse(MAIN);
    const merged = parse(merge(MAIN, BYPASS));
    assert.deepEqual(Object.keys(merged), Object.keys(first));
    for (const key of ['mixed-port', 'allow-lan', 'mode', 'log-level', 'dns', 'rules']) {
      assert.deepEqual(merged[key], first[key], key);
    }
    assert.deepEqual(merged['proxy-groups'].map((entry) => entry.name), ['→ Remnawave', '⚡ Авто']);
    assert.deepEqual(merged.proxies.slice(0, 2), first.proxies);
  });

  it('carries a server of the second part over whole - a short-id of digits stays text', () => {
    const body = merge(MAIN, BYPASS) ?? '';
    const merged = parse(body);
    const { name: _name, ...moscow } = merged.proxies[2] ?? {};
    const { name: _own, ...original } = parse(BYPASS).proxies[0] ?? {};
    assert.deepEqual(moscow, original);
    assert.match(body, /short-id: '12345678'/);
    assert.deepEqual((merged.proxies[3] ?? {})['ws-opts'], { path: '/ws', headers: { Host: 'spb.example.com' } });
  });

  it('never adds to fallback, load-balance or relay, nor to a select that lists no server of its own', () => {
    const auto = (name: string, type: string): string => `  - name: ${name}
    type: ${type}
    proxies:
      - 🇳🇱 Нидерланды
      - 🇩🇪 Германия
`;
    const extra = `${auto('Резерв', 'fallback')}${auto('Баланс', 'load-balance')}${auto('Цепочка', 'relay')}  - name: Финал
    type: select
    proxies:
      - → Remnawave
      - DIRECT
`;
    const merged = parse(merge(MAIN.replace(RULES, `${extra}${RULES}`), BYPASS));
    for (const name of ['⚡ Авто', 'Резерв', 'Баланс', 'Цепочка']) {
      assert.deepEqual(group(merged, name), ['🇳🇱 Нидерланды', '🇩🇪 Германия'], name);
    }
    assert.deepEqual(group(merged, 'Финал'), ['→ Remnawave', 'DIRECT']);
    assert.equal(group(merged, '→ Remnawave').length, 5);
  });

  it('gives a second-part server a name nothing else in the config has', () => {
    const first = MAIN.replaceAll('🇩🇪 Германия', 'Обход · Москва');
    const second = `${HEAD}proxies:\n${vless('Москва', 'msk1.example.com')}${vless('Москва', 'msk2.example.com')}${vless('⚡ Авто', 'auto.example.com')}`;
    const merged = parse(merge(first, second));
    const names = merged.proxies.map((proxy) => proxy['name']);
    assert.deepEqual(names, ['🇳🇱 Нидерланды', 'Обход · Москва', 'Обход · Москва (2)', 'Обход · Москва (3)', 'Обход · ⚡ Авто']);
    assert.equal(new Set([...names, ...merged['proxy-groups'].map((entry) => entry.name)]).size, names.length + 2);
    assert.deepEqual(group(merged, '→ Remnawave').slice(-3), ['Обход · Москва (2)', 'Обход · Москва (3)', 'Обход · ⚡ Авто']);
  });

  it('signs Remnawave\'s placeholder of a spent part, so the app says which part ran out', () => {
    const spent = `${HEAD}proxies:\n${vless('🚨 Трафик закончился', '0.0.0.0')}${groups(['🚨 Трафик закончился'])}${RULES}`;
    const merged = parse(merge(MAIN, spent));
    assert.equal(merged.proxies[2]?.['name'], 'Обход · 🚨 Трафик закончился');
    assert.deepEqual(group(merged, '→ Remnawave').slice(-1), ['Обход · 🚨 Трафик закончился']);
  });

  it('follows a chain to the renamed server and leaves out a server chained through a group', () => {
    const chained = (name: string, through: string): string =>
      `${vless(name, `${name}.example.com`)}    dialer-proxy: ${through}\n`;
    const second = `${HEAD}proxies:\n${vless('Вход', 'in.example.com')}${chained('Выход', 'Вход')}${chained('Через-группу', '→ Remnawave')}${chained('За-ним', 'Через-группу')}`;
    const merged = parse(merge(MAIN, second));
    assert.deepEqual(
      merged.proxies.slice(2).map((proxy) => [proxy['name'], proxy['dialer-proxy']]),
      [
        ['Обход · Вход', undefined],
        ['Обход · Выход', 'Обход · Вход'],
      ],
    );
  });

  it('reads a document Remnawave wrote with anchors and writes none back', () => {
    // A proxy-provider that carries the servers (`remnawave.include-proxies`)
    // shares them with `proxies`, and js-yaml writes the second mention as an alias.
    const anchored = (name: string): string => `${HEAD}proxies:
  - &ref_0
    name: ${name}
    type: trojan
    server: example.com
    port: 443
    password: secret
proxy-providers:
  all:
    type: inline
    payload:
      - *ref_0
`;
    const body = merge(anchored('NL'), anchored('Москва')) ?? '';
    assert.doesNotMatch(body, /[&*]ref_/);
    const merged = parse(body);
    assert.deepEqual(merged.proxies.map((proxy) => proxy['name']), ['NL', 'Обход · Москва']);
    assert.deepEqual(merged['proxy-providers'], { all: { type: 'inline', payload: [merged.proxies[0]] } });
  });

  it('works on the Stash template, where the groups come before the servers', () => {
    const stash = (name: string): string => `proxy-groups:
  - name: → Remnawave
    type: select
    proxies:
      - ${name}
proxies:
${vless(name, 'example.com')}rules:
  - SCRIPT,quic,REJECT
  - MATCH,→ Remnawave
script:
  shortcuts:
    quic: network == 'udp' and dst_port == 443
mode: rule
`;
    const merged = parse(merge(stash('NL'), stash('Москва')));
    assert.deepEqual(Object.keys(merged), ['proxy-groups', 'proxies', 'rules', 'script', 'mode']);
    assert.deepEqual(group(merged, '→ Remnawave'), ['NL', 'Обход · Москва']);
    assert.deepEqual(merged['script'], { shortcuts: { quic: "network == 'udp' and dst_port == 443" } });
  });
});

describe('what the Clash merge refuses, leaving the first part alone', () => {
  it('refuses when «Авто» takes every proxy of the config by itself', () => {
    for (const flag of ['include-all', 'include-all-proxies']) {
      const first = MAIN.replace('    tolerance: 50\n', `    tolerance: 50\n    ${flag}: true\n`);
      assert.equal(merge(first, BYPASS), null, flag);
    }
  });

  it('lets a select that takes every proxy by itself be: it offers the new servers already', () => {
    const first = MAIN.replace('    type: select\n', '    type: select\n    include-all: true\n');
    const merged = parse(merge(first, BYPASS));
    assert.equal(merged.proxies.length, 4);
    assert.deepEqual(group(merged, '→ Remnawave'), ['⚡ Авто', '🇳🇱 Нидерланды', '🇩🇪 Германия']);
  });

  it('refuses a part that is not a Clash config', () => {
    assert.equal(merge(MAIN, 'vless://u@h:443#Moscow'), null);
    assert.equal(merge(MAIN, '{"outbounds":[]}'), null);
    assert.equal(merge(MAIN, ''), null);
    assert.equal(merge('proxies: [unclosed', BYPASS), null);
  });

  it('answers the first part untouched, byte for byte, when the second has no server to add', () => {
    assert.equal(merge(MAIN, `${HEAD}proxies: []\n${RULES}`), MAIN);
  });

  it('refuses a document whose aliases would be written out as gigabytes', () => {
    // Nine levels of ten references each: 1 KB on the wire, a billion nodes once written without anchors.
    const levels = Array.from({ length: 9 }, (_, level) => {
      const references = Array.from({ length: 10 }, () => `*l${level}`).join(', ');
      return `  l${level + 1}: &l${level + 1} [${references}]`;
    });
    const bomb = `${HEAD}bomb:\n  l0: &l0 [x]\n${levels.join('\n')}\nproxies:\n${vless('NL', 'nl.example.com')}`;
    assert.ok(bomb.length < 4096);
    const started = Date.now();
    assert.equal(merge(bomb, BYPASS), null);
    assert.ok(Date.now() - started < 2000);
  });
});

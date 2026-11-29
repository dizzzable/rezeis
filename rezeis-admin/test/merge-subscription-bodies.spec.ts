import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { load } from 'js-yaml';

import {
  MAX_MERGEABLE_BODY_LENGTH,
  mergeSubscriptionBodies,
  sniffSubscriptionFormat,
} from '../src/modules/subscription-parts/utils/merge-subscription-bodies.util';

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
const unb64 = (text: string): string => Buffer.from(text, 'base64').toString('utf8');

// One server of each part in each of the four formats Remnawave answers in.
// The mergers' own specs carry the full bodies; these are the same shapes cut
// down to what tells one format from another.
const link = (host: string, name: string): string => `vless://11111111-1111-1111-1111-111111111111@${host}:443?security=reality#${name}`;
const clash = (name: string): string => `mode: rule
proxies:
  - name: ${name}
    type: trojan
    server: example.com
    port: 443
    password: secret
proxy-groups:
  - name: → Remnawave
    type: select
    proxies:
      - ${name}
rules:
  - MATCH,→ Remnawave
`;
const singBox = (tag: string): string =>
  JSON.stringify({
    outbounds: [
      { tag: '→ Remnawave', type: 'selector', outbounds: [tag] },
      { tag: 'direct', type: 'direct' },
      { type: 'trojan', tag, server: 'example.com', server_port: 443, password: 'secret' },
    ],
  });
const xrayJson = (remarks: string): string =>
  JSON.stringify([{ outbounds: [{ tag: 'proxy', protocol: 'trojan' }, { tag: 'direct', protocol: 'freedom' }], remarks }]);

const FIRST = { list: b64(link('nl.example.com', 'NL')), clash: clash('NL'), singBox: singBox('NL'), xrayJson: xrayJson('NL') };
const SECOND = { list: b64(link('msk.example.com', 'Moscow')), clash: clash('Moscow'), singBox: singBox('Moscow'), xrayJson: xrayJson('Moscow') };
// What else Remnawave can answer with: the page it shows a browser, and a body
// encrypted for the app (age armor, sent as text/plain).
const PAGE = '<!doctype html><html><head><title>Subscription</title></head><body></body></html>';
const ENCRYPTED = '-----BEGIN AGE ENCRYPTED FILE-----\nYWdlLWVuY3J5cHRpb24ub3JnL3YxCi0+IFgyNTUxOSBhYmNkZWZnaGlqa2xtbm9w\n-----END AGE ENCRYPTED FILE-----\n';

const merge = (primary: string, secondary: string): string | null =>
  mergeSubscriptionBodies({ primary, secondary, secondaryLabel: 'Обход' });

describe('telling the format of a subscription from its body', () => {
  it('knows each of the four by how the body opens', () => {
    assert.equal(sniffSubscriptionFormat(FIRST.list), 'uri-list');
    assert.equal(sniffSubscriptionFormat(link('nl.example.com', 'NL')), 'uri-list');
    assert.equal(sniffSubscriptionFormat(FIRST.clash), 'clash');
    assert.equal(sniffSubscriptionFormat(FIRST.singBox), 'sing-box');
    assert.equal(sniffSubscriptionFormat(FIRST.xrayJson), 'xray-json');
    assert.equal(sniffSubscriptionFormat(`\n  ${FIRST.xrayJson}`), 'xray-json');
  });

  it('hands an empty body and anything unrecognised to the list reader, which refuses what is not a list', () => {
    for (const body of ['', PAGE, ENCRYPTED]) assert.equal(sniffSubscriptionFormat(body), 'uri-list');
    assert.equal(merge(PAGE, SECOND.list), null);
    assert.equal(merge(ENCRYPTED, ENCRYPTED), null);
  });
});

describe('merging the two parts in whichever format the app was answered', () => {
  it('merges a list of links, in the first part\'s encoding', () => {
    const lines = unb64(merge(FIRST.list, SECOND.list) ?? '').split('\n');
    assert.equal(lines[0], link('nl.example.com', 'NL'));
    assert.equal(decodeURIComponent(lines[1]?.split('#')[1] ?? ''), 'Обход · Moscow');
  });

  it('merges a Clash config', () => {
    const merged = load(merge(FIRST.clash, SECOND.clash) ?? '') as { proxies: Array<{ name: string }> };
    assert.deepEqual(merged.proxies.map((proxy) => proxy.name), ['NL', 'Обход · Moscow']);
  });

  it('merges a sing-box config', () => {
    const merged = JSON.parse(merge(FIRST.singBox, SECOND.singBox) ?? 'null') as { outbounds: Array<{ tag: string }> };
    assert.deepEqual(merged.outbounds.map((outbound) => outbound.tag), ['→ Remnawave', 'direct', 'NL', 'Обход · Moscow']);
  });

  it('merges an Xray JSON subscription', () => {
    const merged = JSON.parse(merge(FIRST.xrayJson, SECOND.xrayJson) ?? 'null') as Array<{ remarks: string }>;
    assert.deepEqual(merged.map((config) => config.remarks), ['NL', 'Обход · Moscow']);
  });
});

describe('what cannot be one body, leaving the first part alone', () => {
  it('refuses two parts answered in different formats, every pair of them', () => {
    const formats = ['list', 'clash', 'singBox', 'xrayJson'] as const;
    for (const first of formats) {
      for (const second of formats) {
        if (first === second) continue;
        assert.equal(merge(FIRST[first], SECOND[second]), null, `${first} + ${second}`);
      }
    }
  });

  it('refuses a config beside an empty answer, and still takes an empty answer beside a list', () => {
    // An empty body is what a part answers when Remnawave turns the device
    // away with nothing to show. Beside a list it is a list of no servers.
    for (const config of [FIRST.clash, FIRST.singBox, FIRST.xrayJson]) {
      assert.equal(merge(config, ''), null);
      assert.equal(merge('', config), null);
    }
    assert.equal(unb64(merge(FIRST.list, '') ?? ''), link('nl.example.com', 'NL'));
    assert.equal(decodeURIComponent((merge('', SECOND.list) ?? '').split('#')[1] ?? ''), 'Обход · Moscow');
  });

  it('refuses a broken body of the right kind', () => {
    assert.equal(merge(FIRST.clash, 'proxies: [unclosed'), null);
    assert.equal(merge(FIRST.singBox, '{"outbounds":'), null);
    assert.equal(merge(FIRST.xrayJson, '[{"outbounds":'), null);
  });

  it('does not parse a body over the size limit, whichever part it is', () => {
    const sized = (length: number): string => `vless://u@h:443#${'a'.repeat(length - 'vless://u@h:443#'.length)}`;
    const small = link('nl.example.com', 'NL');
    assert.notEqual(merge(small, sized(MAX_MERGEABLE_BODY_LENGTH)), null);
    assert.equal(merge(small, sized(MAX_MERGEABLE_BODY_LENGTH + 1)), null);
    assert.equal(merge(sized(MAX_MERGEABLE_BODY_LENGTH + 1), small), null);
  });

  it('turns away a config that is whole and mergeable but too large to parse on the panel\'s thread', () => {
    const rules = Array.from({ length: 140_000 }, (_, index) => `  - DOMAIN-SUFFIX,site${index}.example.com,→ Remnawave\n`).join('');
    const huge = `${FIRST.clash}${rules}`;
    assert.ok(huge.length > MAX_MERGEABLE_BODY_LENGTH);
    assert.equal(merge(huge, SECOND.clash), null);
    assert.equal(merge(FIRST.clash, huge), null);
  });
});

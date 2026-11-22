import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  labelServer,
  mergeSubscriptionHeaders,
  mergeSubscriptionLists,
  readSubscriptionList,
} from '../src/modules/subscription-parts/utils/merge-subscription-lists.util';

const VLESS_NL = 'vless://11111111-1111-1111-1111-111111111111@nl.example.com:443?security=reality#%F0%9F%87%B3%F0%9F%87%B1%20%D0%9D%D0%B8%D0%B4%D0%B5%D1%80%D0%BB%D0%B0%D0%BD%D0%B4%D1%8B';
const VLESS_MSK = 'vless://22222222-2222-2222-2222-222222222222@msk.example.com:443?security=reality#%D0%9C%D0%BE%D1%81%D0%BA%D0%B2%D0%B0';
const TROJAN_SPB = 'trojan://secret@spb.example.com:443#%D0%A1%D0%B0%D0%BD%D0%BA%D1%82-%D0%9F%D0%B5%D1%82%D0%B5%D1%80%D0%B1%D1%83%D1%80%D0%B3';
const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
const unb64 = (text: string): string => Buffer.from(text, 'base64').toString('utf8');
const nameOf = (uri: string): string => decodeURIComponent(uri.slice(uri.indexOf('#') + 1));

describe('reading a subscription list', () => {
  it('reads the base64 list most apps are sent and a plain one alike', () => {
    assert.deepEqual(readSubscriptionList(b64(`${VLESS_NL}\n${VLESS_MSK}\n`)), { encoding: 'base64', lines: [VLESS_NL, VLESS_MSK] });
    assert.deepEqual(readSubscriptionList(`${VLESS_NL}\r\n${VLESS_MSK}`), { encoding: 'plain', lines: [VLESS_NL, VLESS_MSK] });
  });

  it('leaves a Clash or sing-box config to another merger', () => {
    assert.equal(readSubscriptionList('proxies:\n  - name: nl\n'), null);
    assert.equal(readSubscriptionList('{"outbounds":[]}'), null);
  });
});

describe('signing a server of the second part', () => {
  it('puts the part label before the server name', () => {
    assert.equal(nameOf(labelServer(VLESS_MSK, 'Обход')), 'Обход · Москва');
    assert.equal(nameOf(labelServer(TROJAN_SPB, ' Обход ')), 'Обход · Санкт-Петербург');
    assert.equal(nameOf(labelServer('vless://u@h:1', 'Обход')), 'Обход');
  });

  it('signs a vmess link inside its JSON name', () => {
    const vmess = `vmess://${b64(JSON.stringify({ v: '2', ps: 'Москва', add: 'msk.example.com' }))}`;
    const labelled = labelServer(vmess, 'Обход');
    assert.equal(JSON.parse(unb64(labelled.slice('vmess://'.length))).ps, 'Обход · Москва');
  });

  it('leaves the link alone without a label', () => {
    assert.equal(labelServer(VLESS_MSK, ''), VLESS_MSK);
  });
});

describe('merging the two parts into one list', () => {
  it('lists the first part, then the second part signed, in the first part\'s encoding', () => {
    const merged = mergeSubscriptionLists({ primary: b64(VLESS_NL), secondary: b64(`${VLESS_MSK}\n${TROJAN_SPB}`), secondaryLabel: 'Обход' });
    assert.ok(merged !== null);
    const lines = unb64(merged).split('\n');
    assert.equal(lines.length, 3);
    assert.equal(lines[0], VLESS_NL);
    assert.deepEqual(lines.slice(1).map(nameOf), ['Обход · Москва', 'Обход · Санкт-Петербург']);
  });

  it('keeps Remnawave\'s placeholder of a spent part, signed, so the app says which part ran out', () => {
    const placeholder = 'vless://00000000-0000-0000-0000-000000000000@0.0.0.0:1#%D0%A2%D1%80%D0%B0%D1%84%D0%B8%D0%BA%20%D0%B7%D0%B0%D0%BA%D0%BE%D0%BD%D1%87%D0%B8%D0%BB%D1%81%D1%8F';
    const merged = mergeSubscriptionLists({ primary: VLESS_NL, secondary: placeholder, secondaryLabel: 'Обход' });
    assert.equal(nameOf((merged ?? '').split('\n')[1] ?? ''), 'Обход · Трафик закончился');
  });

  it('refuses to merge formats it does not read', () => {
    assert.equal(mergeSubscriptionLists({ primary: 'proxies: []', secondary: VLESS_MSK, secondaryLabel: 'Обход' }), null);
  });
});

describe('the headers of the merged subscription', () => {
  it('carries the first part\'s headers and the usage line of the part shown in the app', () => {
    const primary = { 'Profile-Title': 'base64:VW5saW1pdGVk', 'subscription-userinfo': 'upload=1; download=2; total=0; expire=0' };
    const secondary = { 'subscription-userinfo': 'upload=3; download=4; total=107374182400; expire=0' };
    assert.deepEqual(mergeSubscriptionHeaders({ primary, secondary, shownInApp: 'secondary' }), {
      'profile-title': 'base64:VW5saW1pdGVk',
      'subscription-userinfo': 'upload=3; download=4; total=107374182400; expire=0',
    });
    assert.equal(
      mergeSubscriptionHeaders({ primary, secondary, shownInApp: 'primary' })['subscription-userinfo'],
      'upload=1; download=2; total=0; expire=0',
    );
  });
});

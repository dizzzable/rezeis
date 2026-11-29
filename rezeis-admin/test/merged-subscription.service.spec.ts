import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';

import { NotFoundException } from '@nestjs/common';
import { SubscriptionStatus } from '@prisma/client';
import { load } from 'js-yaml';

import {
  MERGED_SUBSCRIPTION_HEADERS,
  MergedSubscriptionService,
} from '../src/modules/subscription-parts/services/merged-subscription.service';

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
const MAIN = 'vless://11111111-1111-1111-1111-111111111111@nl.example.com:443#NL';
const BYPASS = 'vless://22222222-2222-2222-2222-222222222222@msk.example.com:443#Moscow';
const seenAgents: Array<string | undefined> = [];
const seenHeaders: http.IncomingHttpHeaders[] = [];

// Remnawave picks the format by the app's User-Agent (its default response
// rules: Mihomo/Clash apps get YAML, sing-box apps JSON; v2rayN and Happ get
// the Xray JSON array when the operator serves JSON) and types each as below.
const clash = (name: string): string =>
  `mode: rule\nproxies:\n  - name: ${name}\n    type: trojan\n    server: example.com\n    port: 443\n    password: secret\n` +
  `proxy-groups:\n  - name: → Remnawave\n    type: select\n    proxies:\n      - ⚡ Авто\n      - ${name}\n` +
  `  - name: ⚡ Авто\n    type: url-test\n    proxies:\n      - ${name}\nrules:\n  - MATCH,→ Remnawave\n`;
const singBox = (tag: string): string =>
  JSON.stringify({
    route: { auto_detect_interface: true },
    outbounds: [
      { tag: '→ Remnawave', type: 'selector', outbounds: ['⚡ Авто', tag] },
      { tag: '⚡ Авто', type: 'urltest', outbounds: [tag] },
      { tag: 'direct', type: 'direct' },
      { type: 'trojan', tag, server: 'example.com', server_port: 443, password: 'secret' },
    ],
  });
const xrayJson = (remarks: string): string =>
  JSON.stringify([{ outbounds: [{ tag: 'proxy', protocol: 'trojan' }, { tag: 'direct', protocol: 'freedom' }], remarks }]);

function answerFor(userAgent: string | undefined, name: string, link: string): { type: string; body: string } {
  if (/^(clash|mihomo|flclash)/i.test(userAgent ?? '')) return { type: 'text/yaml; charset=utf-8', body: clash(name) };
  if (/^(sfa|sfi|karing)/i.test(userAgent ?? '')) return { type: 'application/json; charset=utf-8', body: singBox(name) };
  if (/^v2rayN/.test(userAgent ?? '')) return { type: 'application/json; charset=utf-8', body: xrayJson(name) };
  return { type: 'text/plain', body: b64(link) };
}

let server: http.Server;
let origin = '';

before(async () => {
  server = http.createServer((req, res) => {
    seenAgents.push(req.headers['user-agent']);
    seenHeaders.push(req.headers);
    if (req.url === '/main') {
      const answer = answerFor(req.headers['user-agent'], 'NL', MAIN);
      res.writeHead(200, { 'content-type': answer.type, 'subscription-userinfo': 'upload=0; download=5; total=0; expire=0', 'profile-title': 'Unlimited' });
      res.end(answer.body);
      return;
    }
    if (req.url === '/bypass') {
      const answer = answerFor(req.headers['user-agent'], 'Moscow', BYPASS);
      res.writeHead(200, { 'content-type': answer.type, 'subscription-userinfo': 'upload=0; download=12; total=100; expire=0' });
      res.end(answer.body);
      return;
    }
    // A whole answer as it arrives through a reverse proxy: compressed, with a
    // length, and with everything Remnawave and the proxy say besides what an
    // app reads - the operator's response headers among them.
    if (req.url === '/main-noisy' || req.url === '/bypass-noisy') {
      const first = req.url === '/main-noisy';
      const compressed = gzipSync(b64(first ? MAIN : BYPASS));
      res.writeHead(200, {
        'content-type': 'text/plain; charset=utf-8',
        'content-encoding': 'gzip',
        'content-length': String(compressed.length),
        'content-disposition': `attachment; filename=${first ? 'user' : 'user_2'}`,
        'subscription-userinfo': `upload=0; download=${first ? 5 : 12}; total=${first ? 0 : 100}; expire=0`,
        'profile-title': 'base64:VW5saW1pdGVk',
        'profile-update-interval': '12',
        'profile-web-page-url': 'https://cabinet.example.com',
        'support-url': 'https://t.me/support',
        announce: 'base64:0J/RgNC40LLQtdGC',
        routing: 'happ://routing/add/eyJOYW1lIjoiUlUifQ',
        'x-hwid-active': 'true',
        ...(first ? {} : { 'x-hwid-limit': 'true', 'x-hwid-max-devices-reached': 'true' }),
        'set-cookie': 'rw=1; Path=/',
        etag: 'W/"2a-abc"',
        'cache-control': 'public, max-age=60',
        'x-powered-by': 'Express',
        'access-control-allow-origin': '*',
        'subscription-refill-date': '1767225600',
      });
      res.end(compressed);
      return;
    }
    // A device over the HWID limit, as Remnawave turns it away: no servers,
    // and the headers an app explains it by (subscription.service.ts).
    if (req.url === '/turned-away') {
      res.writeHead(200, {
        'content-type': 'text/plain; charset=utf-8',
        'subscription-userinfo': 'upload=0; download=5; total=0; expire=0',
        announce: 'base64:0JvQuNC80LjRgiDRg9GB0YLRgNC+0LnRgdGC0LI=',
        'x-hwid-active': 'true',
        'x-hwid-max-devices-reached': 'true',
        'x-hwid-limit': 'true',
      });
      res.end('');
      return;
    }
    // A second profile that answers every app with a list of links.
    if (req.url === '/bypass-list') {
      res.writeHead(200, { 'content-type': 'text/plain', 'subscription-userinfo': 'upload=0; download=12; total=100; expire=0' });
      res.end(b64(BYPASS));
      return;
    }
    res.writeHead(502);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

function service(row: Record<string, unknown> | null): MergedSubscriptionService {
  return new MergedSubscriptionService({ subscription: { findUnique: async () => row } } as never);
}

const PART = { internalSquads: ['squad-bypass'], trafficLimit: 100, primaryLabel: 'Обычные', serverLabel: 'Обход', shownInApp: 'secondary' };

function twoParts(): MergedSubscriptionService {
  return service({
    status: SubscriptionStatus.ACTIVE,
    configUrl: `${origin}/main`,
    secondConfigUrl: `${origin}/bypass`,
    secondPart: PART,
  });
}

describe('the merged subscription link', () => {
  it('asks both profiles as the customer\'s app and answers one list, second part signed, its usage shown', async () => {
    const answer = await service({
      status: SubscriptionStatus.ACTIVE,
      configUrl: `${origin}/main`,
      secondConfigUrl: `${origin}/bypass`,
      secondPart: PART,
    }).read('token', { 'user-agent': 'Happ/3.1' });
    const lines = Buffer.from(answer.body, 'base64').toString('utf8').split('\n');
    assert.equal(lines[0], MAIN);
    assert.equal(decodeURIComponent(lines[1]?.split('#')[1] ?? ''), 'Обход · Moscow');
    assert.equal(answer.headers['subscription-userinfo'], 'upload=0; download=12; total=100; expire=0');
    assert.equal(answer.headers['profile-title'], 'Unlimited');
    assert.deepEqual(seenAgents.slice(-2), ['Happ/3.1', 'Happ/3.1']);
  });

  it('still answers the first part when the second cannot be read', async () => {
    const answer = await service({
      status: SubscriptionStatus.ACTIVE,
      configUrl: `${origin}/main`,
      secondConfigUrl: `${origin}/gone`,
      secondPart: PART,
    }).read('token');
    assert.equal(Buffer.from(answer.body, 'base64').toString('utf8'), MAIN);
  });

  it('shows both profiles the device the app named, so Remnawave\'s HWID limit counts it on each', async () => {
    const device = {
      'user-agent': 'Happ/3.1.0/ios',
      'x-hwid': 'UE42LJXu4DbiCaBv',
      'x-device-os': 'iOS',
      'x-ver-os': '18.3',
      'x-device-model': 'Iphone 14 Pro Max',
    };
    await service({
      status: SubscriptionStatus.ACTIVE,
      configUrl: `${origin}/main`,
      secondConfigUrl: `${origin}/bypass`,
      secondPart: PART,
    }).read('token', device);
    for (const seen of seenHeaders.slice(-2)) {
      assert.deepEqual(Object.fromEntries(Object.keys(device).map((name) => [name, seen[name]])), device);
    }
  });

  it('passes Remnawave nothing but the documented device headers, and none that is not one clean line', async () => {
    await service({
      status: SubscriptionStatus.ACTIVE,
      configUrl: `${origin}/main`,
      secondConfigUrl: `${origin}/bypass`,
      secondPart: PART,
    }).read('token', {
      'user-agent': 'Happ/3.1',
      'x-hwid': 'UE42LJXu4DbiCaBv\r\nx-injected: 1',
      'x-device-model': 'Телефон',
      'x-forwarded-for': '203.0.113.7',
      cookie: 'session=1',
    } as never);
    for (const seen of seenHeaders.slice(-2)) {
      assert.equal(seen['user-agent'], 'Happ/3.1');
      for (const name of ['x-hwid', 'x-device-model', 'x-forwarded-for', 'x-injected', 'cookie']) {
        assert.equal(seen[name], undefined, name);
      }
    }
  });

  it('answers a Mihomo app one Clash config: the second part offered by hand, never in «Авто»', async () => {
    const answer = await twoParts().read('token', { 'user-agent': 'clash-verge/v2.0.3' });
    const config = load(answer.body) as { proxies: Array<{ name: string }>; 'proxy-groups': Array<{ name: string; proxies: string[] }> };
    assert.deepEqual(config.proxies.map((proxy) => proxy.name), ['NL', 'Обход · Moscow']);
    assert.deepEqual(config['proxy-groups'].map((group) => group.proxies), [['⚡ Авто', 'NL', 'Обход · Moscow'], ['NL']]);
    assert.equal(answer.headers['content-type'], 'text/yaml; charset=utf-8');
    assert.equal(answer.headers['subscription-userinfo'], 'upload=0; download=12; total=100; expire=0');
  });

  it('answers a sing-box app one sing-box config: the second part in the selector, never in the urltest', async () => {
    const answer = await twoParts().read('token', { 'user-agent': 'SFA/1.11.9' });
    const config = JSON.parse(answer.body) as { route: unknown; outbounds: Array<{ tag: string; outbounds?: string[] }> };
    assert.deepEqual(config.outbounds.map((outbound) => outbound.tag), ['→ Remnawave', '⚡ Авто', 'direct', 'NL', 'Обход · Moscow']);
    assert.deepEqual(config.outbounds[0]?.outbounds, ['⚡ Авто', 'NL', 'Обход · Moscow']);
    assert.deepEqual(config.outbounds[1]?.outbounds, ['NL']);
    assert.deepEqual(config.route, { auto_detect_interface: true });
    assert.equal(answer.headers['content-type'], 'application/json; charset=utf-8');
  });

  it('answers an app that reads Xray JSON one array of configs, the second part\'s signed', async () => {
    const answer = await twoParts().read('token', { 'user-agent': 'v2rayN/7.10.5' });
    const configs = JSON.parse(answer.body) as Array<{ remarks: string }>;
    assert.deepEqual(configs.map((config) => config.remarks), ['NL', 'Обход · Moscow']);
    assert.equal(answer.headers['content-type'], 'application/json; charset=utf-8');
  });

  it('answers the first part alone, under its own headers, when the two parts come in different formats', async () => {
    const answer = await service({
      status: SubscriptionStatus.ACTIVE,
      configUrl: `${origin}/main`,
      secondConfigUrl: `${origin}/bypass-list`,
      secondPart: PART,
    }).read('token', { 'user-agent': 'clash-verge/v2.0.3' });
    assert.equal(answer.body, clash('NL'));
    assert.equal(answer.headers['content-type'], 'text/yaml; charset=utf-8');
    assert.equal(answer.headers['subscription-userinfo'], 'upload=0; download=5; total=0; expire=0');
  });

  it('is a 404 for a token nobody holds or a deleted subscription', async () => {
    await assert.rejects(service(null).read('nope'), NotFoundException);
    await assert.rejects(
      service({ status: SubscriptionStatus.DELETED, configUrl: `${origin}/main`, secondConfigUrl: null, secondPart: null }).read('t'),
      NotFoundException,
    );
  });
});

describe('the headers of the merged subscription link', () => {
  const READ_BY_AN_APP = [
    'announce',
    'content-disposition',
    'content-type',
    'profile-title',
    'profile-update-interval',
    'profile-web-page-url',
    'routing',
    'subscription-userinfo',
    'support-url',
    'x-hwid-active',
  ];

  it('never names a header that describes the bytes Remnawave sent', () => {
    const relayed: readonly string[] = MERGED_SUBSCRIPTION_HEADERS;
    for (const name of ['content-length', 'transfer-encoding', 'content-encoding', 'etag', 'set-cookie', 'cache-control']) {
      assert.equal(relayed.includes(name), false, name);
    }
  });

  it('carries what an app reads a subscription by and nothing else of the answer, for one part', async () => {
    const answer = await service({
      status: SubscriptionStatus.ACTIVE,
      configUrl: `${origin}/main-noisy`,
      secondConfigUrl: null,
      secondPart: null,
    }).read('token', { 'user-agent': 'Happ/3.1' });
    // The body is already decompressed: the encoding and the length of what
    // travelled would both be wrong for it.
    assert.equal(Buffer.from(answer.body, 'base64').toString('utf8'), MAIN);
    assert.deepEqual(Object.keys(answer.headers).sort(), READ_BY_AN_APP);
    assert.equal(answer.headers['content-type'], 'text/plain; charset=utf-8');
  });

  it('carries the same set for two parts: the first part\'s, with the usage line of the part shown in the app', async () => {
    const answer = await service({
      status: SubscriptionStatus.ACTIVE,
      configUrl: `${origin}/main-noisy`,
      secondConfigUrl: `${origin}/bypass-noisy`,
      secondPart: PART,
    }).read('token', { 'user-agent': 'Happ/3.1' });
    assert.equal(Buffer.from(answer.body, 'base64').toString('utf8').split('\n').length, 2);
    // `x-hwid-limit` was the second part's word only, and is not taken.
    assert.deepEqual(Object.keys(answer.headers).sort(), READ_BY_AN_APP);
    assert.equal(answer.headers['content-type'], 'text/plain; charset=utf-8');
    assert.equal(answer.headers['content-disposition'], 'attachment; filename=user');
    assert.equal(answer.headers['profile-title'], 'base64:VW5saW1pdGVk');
    assert.equal(answer.headers['subscription-userinfo'], 'upload=0; download=12; total=100; expire=0');
  });

  it('tells the app the device was turned away, in Remnawave\'s own headers', async () => {
    const answer = await service({
      status: SubscriptionStatus.ACTIVE,
      configUrl: `${origin}/turned-away`,
      secondConfigUrl: `${origin}/turned-away`,
      secondPart: PART,
    }).read('token', { 'user-agent': 'v2raytun/ios 5.2.1', 'x-hwid': 'UE42LJXu4DbiCaBv' });
    assert.equal(answer.body, '');
    assert.equal(answer.headers['x-hwid-active'], 'true');
    assert.equal(answer.headers['x-hwid-max-devices-reached'], 'true');
    assert.equal(answer.headers['x-hwid-limit'], 'true');
    assert.equal(answer.headers['announce'], 'base64:0JvQuNC80LjRgiDRg9GB0YLRgNC+0LnRgdGC0LI=');
  });
});

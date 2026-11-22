import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';

import { NotFoundException } from '@nestjs/common';
import { SubscriptionStatus } from '@prisma/client';

import { MergedSubscriptionService } from '../src/modules/subscription-parts/services/merged-subscription.service';

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
const MAIN = 'vless://11111111-1111-1111-1111-111111111111@nl.example.com:443#NL';
const BYPASS = 'vless://22222222-2222-2222-2222-222222222222@msk.example.com:443#Moscow';
const seenAgents: Array<string | undefined> = [];

let server: http.Server;
let origin = '';

before(async () => {
  server = http.createServer((req, res) => {
    seenAgents.push(req.headers['user-agent']);
    if (req.url === '/main') {
      res.writeHead(200, { 'content-type': 'text/plain', 'subscription-userinfo': 'upload=0; download=5; total=0; expire=0', 'profile-title': 'Unlimited' });
      res.end(b64(MAIN));
      return;
    }
    if (req.url === '/bypass') {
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

describe('the merged subscription link', () => {
  it('asks both profiles as the customer\'s app and answers one list, second part signed, its usage shown', async () => {
    const answer = await service({
      status: SubscriptionStatus.ACTIVE,
      configUrl: `${origin}/main`,
      secondConfigUrl: `${origin}/bypass`,
      secondPart: PART,
    }).read('token', 'Happ/3.1');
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
    }).read('token', null);
    assert.equal(Buffer.from(answer.body, 'base64').toString('utf8'), MAIN);
  });

  it('is a 404 for a token nobody holds or a deleted subscription', async () => {
    await assert.rejects(service(null).read('nope', null), NotFoundException);
    await assert.rejects(
      service({ status: SubscriptionStatus.DELETED, configUrl: `${origin}/main`, secondConfigUrl: null, secondPart: null }).read('t', null),
      NotFoundException,
    );
  });
});

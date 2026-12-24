import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import test from 'node:test';
import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { connectConfig, type EventSettings } from '../src/modules/reiwa-peers/neix-connect-config';
import { verifiedChange } from '../src/modules/reiwa-peers/neix-connect-hooks';

const now = Date.parse('2027-01-08T10:01:00Z');
const current = 'whsec_' + randomBytes(32).toString('base64');
const old = 'whsec_' + randomBytes(32).toString('base64');
const config: EventSettings = { project: 'demo', webhookSecret: current, reminders: true, leadHours: 48,
  previous: { secret: old, until: new Date(now + 1000).toISOString() } };
const data = { deliveryId: 'delivery_1', type: 'event.read', bindingId: 'bind_demo', generation: 1, scopeVersion: 1,
  subscriberRef: 'person_1', subscriptionRef: 'sub_1', eventId: 'evt_1', occurredAt: new Date(now).toISOString() };
const bytes = Buffer.from(JSON.stringify(data, null, 2));
function headers(key: string, id = data.deliveryId, at = now) {
  const timestamp = String(Math.floor(at / 1000));
  const signature = createHmac('sha256', Buffer.from(key.slice(6), 'base64'))
    .update(id + '.' + timestamp + '.').update(bytes).digest('base64');
  return { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': 'v2,unknown v1,' + signature };
}

test('verifies exact bytes, independent delivery id, five minute window and bounded key rotation', () => {
  assert.deepEqual(verifiedChange(bytes, headers(current), config, now), data);
  assert.deepEqual(verifiedChange(bytes, headers(old), config, now), data);
  assert.throws(() => verifiedChange(bytes, headers(old), config, now + 1000), UnauthorizedException);
  assert.throws(() => verifiedChange(bytes, headers(current, 'another_id'), config, now), BadRequestException);
  assert.throws(() => verifiedChange(Buffer.from(JSON.stringify(data)), headers(current), config, now), UnauthorizedException);
  for (const delta of [-301000, 301000]) {
    assert.throws(() => verifiedChange(bytes, headers(current, data.deliveryId, now + delta), config, now), UnauthorizedException);
  }
  assert.throws(() => verifiedChange(undefined, {}, config, now), UnauthorizedException);
});

test('server composition uses an explicit project, HTTPS endpoints and a separate valid webhook secret', () => {
  const valid = { project: 'demo', issuer: 'https://api.example.test', apiOrigin: 'https://api.example.test',
    projectKey: 'stand', webhookSecret: current, loopbackPath: '/connect/return' };
  assert.equal(connectConfig.parse(valid).reminders, false);
  for (const bad of [{ issuer: 'http://example.test' }, { apiOrigin: 'https://user@example.test' },
    { webhookSecret: 'bad' }, { project: '' }, { leadHours: 0 }, { loopbackPath: undefined }]) {
    assert.ok(!connectConfig.safeParse({ ...valid, ...bad }).success);
  }
});

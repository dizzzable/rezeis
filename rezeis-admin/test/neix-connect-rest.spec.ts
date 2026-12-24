import assert from 'node:assert/strict';
import test from 'node:test';
import { callbackLocation, NeixConnectFailure, type NeixConfirmation } from '../src/modules/reiwa-peers/neix-connect-attempt';
import { neixRestClient } from '../src/modules/reiwa-peers/neix-connect-rest';

const issuer = 'https://api.neix.example';
const policy = { issuer, httpsRedirects: ['https://client.neix.example/return'], loopbackPath: '/connect/return' };
const request: NeixConfirmation = {
  attemptId: 'demo_attempt_00000000000001B', subscriberRef: 'person_demo_7',
  subscriptionRefs: ['sub_demo_2', 'sub_demo_3'], grants: ['inbox', 'renew', 'cabinet'],
};
const callback = () => ({
  redirectUri: policy.httpsRedirects[0], state: 'demo_state_00000000000000001', issuer,
  code: 'demo_callback_native_0000001', codeExpiresIn: 60, expiresAt: new Date(Date.now() + 55_000).toISOString(),
});

test('native-confirm uses POST, only scoped bearer and the Connect v1 body, returns registered location once', async () => {
  const calls: Request[] = [];
  const client = neixRestClient(issuer, 'stand', async (url, init) => {
    calls.push(new Request(url, init));
    return Response.json(callback());
  });
  const result = new URL(await client.confirm(request, policy));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, issuer + '/sdk/v1/connect/bindings/confirm');
  assert.equal(calls[0].redirect, 'error');
  assert.equal(calls[0].cache, 'no-store');
  assert.equal(calls[0].headers.get('authorization'), 'Bearer stand');
  assert.deepEqual(await calls[0].json(), request);
  assert.deepEqual(Object.fromEntries(result.searchParams), {
    code: callback().code, state: callback().state, issuer,
  });
  assert.equal(result.origin + result.pathname, policy.httpsRedirects[0]);
});

test('only registered callbacks within the validity window may leave the server', () => {
  const good = callback();
  const now = Date.now();
  for (const redirectUri of ['http://localhost:5000/connect/return', 'http://127.0.0.1:5000/other',
    'https://client.neix.example/return?code=other', 'https://client.neix.example/return#extra',
    'https://client.neix.example.evil.example/return', 'http://127.0.0.1:0/connect/return']) {
    assert.throws(() => callbackLocation({ ...good, redirectUri }, policy, now), NeixConnectFailure);
  }
  for (const change of [{ issuer: 'https://other.example' }, { state: '' }, { codeExpiresIn: 61 },
    { expiresAt: new Date(now).toISOString() }, { expiresAt: new Date(now + 61_000).toISOString() }]) {
    assert.throws(() => callbackLocation({ ...good, ...change }, policy, now), NeixConnectFailure);
  }
});

test('timeout and 409 used do not automatically repeat confirmation', async () => {
  let count = 0;
  const client = neixRestClient(issuer, 'stand', async () => {
    if (++count === 1) throw new Error('transport');
    return Response.json({ code: 'used', requestId: 'demo' }, { status: 409 });
  });
  await assert.rejects(client.confirm(request, policy), { status: 503, code: 'unavailable' });
  assert.equal(count, 1);
  await assert.rejects(client.confirm(request, policy), { status: 409, code: 'used' });
  assert.equal(count, 2);
});

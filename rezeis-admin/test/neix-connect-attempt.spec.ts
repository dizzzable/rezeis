import assert from 'node:assert/strict';
import test from 'node:test';
import {
  NeixConnectAttemptClient,
  NeixConnectFailure,
  type NeixConnectRequest,
  type NeixConnectResponse,
} from '../src/modules/reiwa-peers/neix-connect-attempt';

const attemptId = 'demo_attempt_00000000000001';
const pending = {
  attemptId,
  status: 'pending',
  comparisonCode: '041285',
  expiresAt: '2027-01-08T10:05:00Z',
  intentId: 'demo_intent_00000000000001',
  installationLabel: 'Demo Desktop',
};
const activated = { attemptId, status: 'activated', bindingId: 'bind_demo_1', generation: 1 };
const binding = {
  bindingId: 'bind_demo_1', generation: 1, scopeVersion: 1, subscriberRef: 'person_demo_7',
  subscriptionRefs: ['sub_demo_2', 'sub_demo_3'], grants: ['inbox', 'renew', 'cabinet'], status: 'active',
};

function fake(...responses: NeixConnectResponse[]) {
  const requests: NeixConnectRequest[] = [];
  const client = new NeixConnectAttemptClient(async (request) => {
    requests.push(request);
    const response = responses.shift();
    assert.ok(response, 'unexpected transport call');
    return response;
  });
  return { client, requests };
}

test('lookup-cabinet-pending uses only the minimal permission and preserves leading zeroes', async () => {
  const { client, requests } = fake({ status: 200, body: pending });
  assert.deepEqual(await client.lookup(attemptId), pending);
  assert.deepEqual(requests, [{
    method: 'POST', path: '/sdk/v1/connect/bindings/attempts/lookup',
    permission: 'bindings:attempts:read', body: { attemptId }, cache: 'no-store',
  }]);
});

test('confirmed does not expose a comparison code and activated requires an online binding check', async () => {
  const { client, requests } = fake(
    { status: 200, body: { attemptId, status: 'confirmed', expiresAt: '2027-01-08T10:01:00Z' } },
    { status: 200, body: activated },
    { status: 200, body: binding },
  );
  const confirmed = await client.lookup(attemptId);
  assert.equal(confirmed.status, 'confirmed');
  assert.equal('comparisonCode' in confirmed, false);
  const result = await client.lookup(attemptId);
  assert.equal(result.status, 'activated');
  if (result.status !== 'activated') throw new Error('fixture mismatch');
  assert.deepEqual(await client.activeBinding(result), binding);
  assert.deepEqual(requests[2], {
    method: 'GET', path: '/sdk/v1/connect/bindings/bind_demo_1',
    permission: 'bindings:read', cache: 'no-store',
  });
});

test('expired and foreign attempts do not trigger a second request or a binding check', async () => {
  for (const [status, code] of [[410, 'expired'], [404, 'not_found'], [403, 'forbidden']] as const) {
    const { client, requests } = fake({ status, body: { code, requestId: 'req_lookup' } });
    await assert.rejects(client.lookup(attemptId), (error: unknown) =>
      error instanceof NeixConnectFailure && error.status === status && error.code === code);
    assert.equal(requests.length, 1);
  }
});

test('rejects mismatched, malformed and secret-bearing attempt results', async () => {
  for (const result of [
    { ...pending, attemptId: 'other_attempt_00000000000001' },
    { ...pending, comparisonCode: 41285 },
    { ...pending, activationCode: 'do-not-expose' },
    { ...activated, generation: 0 },
  ]) {
    const { client } = fake({ status: 200, body: result });
    await assert.rejects(client.lookup(attemptId), (error: unknown) =>
      error instanceof NeixConnectFailure && error.code === 'invalid_response');
  }
});

test('historical revocation is not an active binding', async () => {
  const { client, requests } = fake({ status: 200, body: {
    ...activated, status: 'revoked', revokedAt: '2027-01-08T10:01:00Z', purgeAt: '2027-02-07T10:01:00Z',
  } });
  const attempt = await client.lookup(attemptId);
  assert.equal(attempt.status, 'revoked');
  assert.equal(requests.length, 1);
});

test('activeBinding fails closed for a revoked, mismatched or widened binding', async () => {
  for (const result of [
    { ...binding, status: 'revoked' },
    { ...binding, generation: 2 },
    { ...binding, bindingId: 'bind_other' },
    { ...binding, subscriptionRefs: ['sub_demo_2', 'sub_demo_2'] },
  ]) {
    const { client } = fake({ status: 200, body: result });
    await assert.rejects(client.activeBinding(activated as typeof activated & { status: 'activated' }),
      (error: unknown) => error instanceof NeixConnectFailure &&
        ['inactive_binding', 'invalid_response'].includes(error.code));
  }
});

test('invalid local attempt ID never reaches the transport', async () => {
  const { client, requests } = fake();
  await assert.rejects(client.lookup('041285'));
  assert.equal(requests.length, 0);
});

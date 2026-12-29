import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { of, throwError } from 'rxjs';
import { PaymentPendingExpiryService } from '../src/modules/payments/services/payment-pending-expiry.service';

const held = {
  status: 'waiting_for_capture', id: 'yk-1', paid: true,
  amount: { value: '10.00', currency: 'RUB' }, metadata: { paymentId: 'pay-1' },
};
const canceled = { ...held, status: 'canceled', paid: false };
type Result = Record<string, unknown>;
function fixture() {
  const calls: string[] = [];
  const releases: string[] = [];
  const audits: Result[] = [];
  const state = {
    read: held as Result, confirm: canceled as Result, changed: false, timedOut: false,
    row: {
      id: 'tx-1', paymentId: 'pay-1', gatewayId: 'yk-1', status: 'PENDING', amount: '10.00', currency: 'RUB',
      gatewayType: 'YOOKASSA', gatewayData: { providerStatus: 'waiting_for_capture' } as Result,
      updatedAt: new Date(), planSnapshot: {},
    },
  };
  const transaction = {
    findUnique: async () => state.row,
    findUniqueOrThrow: async () => state.row,
    findFirst: async () => state.changed ? null : state.row,
    updateMany: async ({ where }: { where: { status: string; gatewayId: string; gatewayData: { equals: Result } } }) => {
      assert.equal(where.gatewayId, 'yk-1');
      assert.deepEqual(where.gatewayData.equals, state.row.gatewayData);
      if (state.row.status !== where.status) return { count: 0 };
      state.row.status = 'CANCELED';
      return { count: 1 };
    },
  };
  const db = {
    transaction,
    paymentGateway: { findUnique: async () => ({ settings: { shopId: 'demo', apiKey: 'fixture' } }) },
    adminAuditLog: {
      create: async ({ data }: { data: { adminUserId: string; metadata: Result } }) => {
        assert.equal(data.adminUserId, 'operator');
        audits.push(data.metadata);
      },
    },
    $transaction: async (run: (client: unknown) => Promise<unknown>) => run({
      transaction,
      trialClaim: { updateMany: async ({ data }: { data: { releaseReason: string } }) => {
        releases.push(data.releaseReason);
        return { count: 1 };
      } },
    }),
  };
  const base = 'https://api.yookassa.ru/v3/payments/yk-1';
  const api = {
    get: (url: string, options: { maxRedirects: number }) => {
      assert.equal(url, base);
      assert.equal(options.maxRedirects, 0);
      return of({ status: 200, data: state.read });
    },
    post: (url: string, body: unknown, options: { headers: Record<string, string> }) => {
      assert.equal(url, base + '/cancel');
      assert.deepEqual(body, {});
      calls.push(options.headers['Idempotence-Key']);
      return state.timedOut ? throwError(() => new Error('timeout')) : of({ status: 200, data: state.confirm });
    },
  };
  const service = new PaymentPendingExpiryService(db as never, {} as never, api as never, {} as never, {} as never, {} as never);
  const release = () => service.recordOperation('tx-1', 'operator', 'releaseHold', () => service.releaseAuthorization('tx-1'));
  return { release, state, calls, releases, audits };
}

describe('YooKassa release of a two-stage authorization', () => {
  it('never cancels an ordinary pending payment or one bound to another order', async () => {
    for (const changes of [{ status: 'pending' }, { status: 'succeeded' }, { paid: false },
      { id: 'other' }, { amount: { value: '1', currency: 'RUB' } }, { metadata: { paymentId: 'other' } }]) {
      const h = fixture();
      h.state.read = { ...held, ...changes };
      await assert.rejects(h.release);
      assert.deepEqual(h.calls, []);
      assert.equal(h.state.row.status, 'PENDING');
    }
  });
  it('rejects a dispute or changed checkout without a write to the provider', async () => {
    const h = fixture();
    h.state.row.gatewayData['paymentNeedsManualReview'] = true;
    await assert.rejects(h.release);
    h.state.row.gatewayData['paymentNeedsManualReview'] = false;
    h.state.changed = true;
    await assert.rejects(h.release);
    assert.deepEqual(h.calls, []);
  });
  it('uses the same idempotence key after a timeout, releases once, records safe results', async () => {
    const h = fixture();
    h.state.timedOut = true;
    await assert.rejects(h.release);
    assert.equal(h.state.row.status, 'PENDING');
    h.state.timedOut = false;
    assert.equal((await h.release()).canceled, true);
    assert.equal((await h.release()).canceled, false);
    assert.equal(h.calls.length, 2);
    assert.equal(h.calls[0], h.calls[1]);
    assert.match(h.calls[0], /^[a-f0-9]{64}$/);
    assert.deepEqual(h.releases, ['PROVIDER_TERMINAL_OPERATOR']);
    assert.deepEqual(h.audits.map(x => x['result']), ['REQUESTED', 'CHECK_REQUIRED', 'REQUESTED', 'CANCELED', 'REQUESTED', 'CANCELED']);
    assert.ok(!JSON.stringify(h.audits).includes('fixture'));
  });
  it('does not trust an ambiguous or unrelated cancellation response', async () => {
    for (const response of [held, { ...canceled, id: 'other' }, { ...canceled, amount: null }]) {
      const h = fixture();
      h.state.confirm = response;
      await assert.rejects(h.release);
      assert.equal(h.state.row.status, 'PENDING');
      assert.deepEqual(h.releases, []);
    }
  });
  it('recovers a lost reply if the provider already says cancelled', async () => {
    const h = fixture();
    h.state.read = canceled;
    assert.equal((await h.release()).canceled, true);
    assert.deepEqual(h.calls, []);
  });
});

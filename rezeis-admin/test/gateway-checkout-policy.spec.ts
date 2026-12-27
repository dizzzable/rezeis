import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Currency, Prisma } from '@prisma/client';
import { of } from 'rxjs';
import {
  parseLimits,
  assertGatewayAmount,
  applyGatewayPolicy,
} from '../src/modules/payments/utils/gateway-checkout-policy.util';
import { probeGateway } from '../src/modules/payments/utils/gateway-connection-probe.util';
import { PaymentWebhookOpsService } from '../src/modules/payments/services/payment-webhook-ops.service';

describe('gateway amount policy', () => {
  it('checks decimal bounds including free, edge cases and currency', () => {
    const rub = parseLimits({ min: '100.00', max: '19000', currency: 'RUB' }, Currency.RUB);
    assert.deepEqual(rub, { min: '100', max: '19000', currency: 'RUB' });
    for (const n of ['0', '100', '19000']) assertGatewayAmount(rub, n, 'RUB');
    for (const n of ['25', '99.99']) assert.throws(() => assertGatewayAmount(rub, n, 'RUB'), /BELOW_MIN/);
    assert.throws(() => assertGatewayAmount(rub, '19000.01', 'RUB'), /ABOVE_MAX/);
    assert.throws(() => assertGatewayAmount(rub, '100', 'USD'), /CURRENCY_CHANGED/);
    const btc = parseLimits({ max: '0.00000001', currency: 'BTC' }, Currency.BTC);
    assertGatewayAmount(btc, new Prisma.Decimal('0.00000001'), 'BTC');
    assert.throws(() => assertGatewayAmount(btc, '0.00000002', 'BTC'), /ABOVE_MAX/);
  });
  it('rejects unsafe and reversed ranges or implicit currency conversion', () => {
    for (const min of ['3.001', '1e3', '1.2.3', '-1', '0', 'NaN', 12, '3']) {
      assert.throws(() => parseLimits({ currency: 'RUB', min, max: '2' }, Currency.RUB), /INVALID/);
    }
    assert.throws(() => parseLimits({ currency: 'XTR', min: '0.5' }, Currency.XTR), /INVALID/);
    assert.throws(
      () =>
        applyGatewayPolicy(
          { _rezeisCheckout: { limits: { min: '1', currency: 'RUB' } } },
          undefined,
          Currency.USD,
          {},
          '',
          false,
        ),
      /CURRENCY_CHANGED/,
    );
  });
  it('accepts a read-only API check only after matching the account', async () => {
    const gateway = { type: 'YOOKASSA' as const, settings: { shopId: '999', apiKey: 'mock' } };
    for (const [status, id, verdict] of [
      [200, '999', 'AUTHORIZED'],
      [200, 'unexpected', 'UNAVAILABLE'],
      [401, '999', 'DENIED'],
      [302, '999', 'UNAVAILABLE'],
    ] as const) {
      const fake = {
        get: (url: string, options: { maxRedirects: number }) => {
          assert.equal(url, 'https://api.yookassa.ru/v3/me');
          assert.equal(options.maxRedirects, 0);
          return of({ status, data: { account_id: id, unrelated: 'private' } });
        },
      };
      assert.deepEqual(await probeGateway(fake as never, gateway, null), { status: verdict });
    }
    const platega = { type: 'PLATEGA' as const, settings: { merchantId: 'merchant', secret: 'mock' } };
    assert.deepEqual(await probeGateway({} as never, platega, '../invalid'), { status: 'NO_REFERENCE' });
    const ref = '501f218a-dcf8-41f2-9222-e5067ff63b1b';
    assert.deepEqual(
      await probeGateway({ get: () => of({ status: 200, data: { id: ref } }) } as never, platega, ref),
      { status: 'AUTHORIZED' },
    );
  });
  it('limits webhook health to verified external delivery, separates last failure from last success', async () => {
    const received = new Date('2026-09-10T12:00:00Z');
    const processed = new Date('2026-09-09T12:00:00Z');
    const prisma = {
      paymentWebhookEvent: {
        findFirst: async ({
          where,
        }: {
          where: { status?: string; gatewayType: string; normalizedPayload: unknown };
        }) => {
          assert.equal(where.gatewayType, 'PLATEGA');
          assert.deepEqual(where.normalizedPayload, { path: ['source'], equals: 'PUBLIC_CALLBACK' });
          return where.status === 'PROCESSED'
            ? { processedAt: processed }
            : { receivedAt: received, status: 'FAILED' };
        },
      },
    };
    const service = new PaymentWebhookOpsService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    assert.deepEqual(await service.delivery('PLATEGA'), {
      receivedAt: received.toISOString(),
      processedAt: processed.toISOString(),
      status: 'FAILED',
    });
  });
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { ConnectRenewal } from '../src/modules/reiwa-peers/neix-connect-renewal';
import { connectEnvironment } from '../src/modules/reiwa-peers/neix-connect-operator';

test('integration defaults off and requires signed HTTP and separately configured project secrets', () => {
  assert.equal(connectEnvironment({}), null);
  const vars = { NEIX_CONNECT_ENABLED: 'true', NEIX_CONNECT_PROJECT: 'demo', NEIX_CONNECT_ISSUER: 'https://api.example.test',
    NEIX_CONNECT_PROJECT_KEY: 'demo', NEIX_CONNECT_WEBHOOK_SECRET: 'whsec_' + Buffer.alloc(32).toString('base64') };
  assert.throws(() => connectEnvironment(vars), /signed internal/);
  const signed = { ...vars, REZEIS_INTERNAL_SHARED_SECRET: 'x'.repeat(32), REZEIS_INTERNAL_SIGNATURE_MODE: 'require' };
  assert.equal(connectEnvironment(signed)?.project, 'demo');
  assert.throws(() => connectEnvironment({ ...signed, NEIX_CONNECT_ISSUER: 'http://example.test' }));
});

test('one-subscription quote, changed price, disallowed payment methods, safe checkout and replay identity', async () => {
  const calls: Record<string, unknown>[] = [];
  const item = { subscriptionId: 'A', renewable: true, requiresPlanSelection: false, durationDays: 30,
    availableDurations: [{ days: 30 }], planId: 'plan1', planName: 'Test' };
  const flow = new ConnectRenewal({
    listGateways: async () => ['PLATEGA','TELEGRAM_STARS','OPERATOR_GRANT','PARTNER_BALANCE'].map(
      type => ({ type, isActive: true, isConfigured: true })) as never,
  }, {
    getRenewalOptions: async () => ({ userId: 'owner', items: [item] }) as never,
    priceRenewalItems: async (input) => {
      assert.deepEqual(input.subscriptionIds, ['A']);
      return { userId: 'owner', currency: 'RUB', total: '120', items: [item] } as never;
    },
  }, {
    renewalCheckout: async (input) => {
      calls.push({ ...input });
      return { transactionStatus: 'PENDING', checkoutUrl: 'https://checkout.example.test/pay' } as never;
    },
  });
  assert.deepEqual((await flow.options('owner', 'A'))?.gateways, [{ type: 'PLATEGA', name: 'PLATEGA' }]);
  const command = { kind: 'quote', days: 30, gateway: 'PLATEGA' } as const;
  const run = (cmd: Parameters<typeof flow.run>[3]) => flow.run('owner', 'A', 'fingerprint', cmd, Date.now() + 10000);
  const quote = await run(command);
  assert.equal(quote.quote?.amount, '120');
  await assert.rejects(run({ ...command, gateway: 'PARTNER_BALANCE' }), BadRequestException);
  await assert.rejects(run({ ...command, days: 90 }), BadRequestException);
  const confirm = { ...command, kind: 'checkout', amount: '120', currency: 'RUB', planId: 'plan1' } as const;
  await assert.rejects(run({ ...confirm, amount: '1' }), ConflictException);
  await assert.rejects(run({ ...confirm, planId: 'other' }), ConflictException);
  assert.equal(calls.length, 0);
  assert.equal((await run(confirm)).checkoutUrl, 'https://checkout.example.test/pay');
  await run(confirm);
  assert.equal(calls[0].idempotencyKey, calls[1].idempotencyKey);
  assert.deepEqual(calls[0].subscriptionIds, ['A']);
  assert.equal(calls[0].savePaymentMethodConsent, false);
  assert.equal(calls[0].expectedAmount, '120');
});

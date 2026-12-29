import 'reflect-metadata';

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { Prisma } from '@prisma/client';
import { refundStatus35 } from '../src/modules/extensions/refunds35';
import { ConflictException } from '@nestjs/common';

import { Economy35Service } from '../src/modules/extensions/economy35.service';
import { PromocodeLifecycleService } from '../src/modules/promocodes/services/promocode-lifecycle.service';
import { PromocodeValidationService } from '../src/modules/promocodes/services/promocode-validation.service';

const economy = new Economy35Service();
const input = { userId: 'player', referenceKey: 'move', subscriptionId: null };

it('rejects unknown actions, inherited property names and out-of-policy quantities before any database access', async () => {
  for (const [operation, amount] of [
    ['toString', 1], ['constructor', 1], ['points.credit', 0], ['points.debit', -1],
    ['points.credit', 1_000_001], ['subscription.extend', 1.5], ['subscription.traffic.add', 10_001],
    ['subscription.devices.add', 101], ['discount.grant', 91], ['promocode.issue', 366],
    ['notification.send.self', 2], ['points.credit', Number.NaN],
  ] as const) {
    await assert.rejects(economy.apply({} as never, { ...input, operation, amount }), ConflictException);
  }
  assert.equal((await economy.reverse({} as never, { ...input, receipt: {} })).manual, true);
});

it('limits messages to the cabinet inbox, using a fixed title and the account language', async () => {
  const events: unknown[] = [];
  const tx = {
    $queryRaw: async () => [],
    user: { findUnique: async () => ({ language: 'EN', isBlocked: false }) },
    userNotificationEvent: { create: async (e: { data: unknown }) => { events.push(e.data); return { id: 'notice' }; } },
  };
  const request = { ...input, operation: 'notification.send.self', amount: 1 };
  await assert.rejects(economy.apply(tx as never, { ...request, message: { en: '<img>', ru: 'Текст' } }), ConflictException);
  await economy.apply(tx as never, { ...request, message: { en: 'Done', ru: 'Готово' } });
  assert.deepEqual(events, [{
    type: 'PLUGIN_REWARD', userId: 'player', payload: { title: 'Extension message', text: 'Done' },
  }]);
});

it('keeps owner-bound codes private even for an account without Telegram', async () => {
  const code = {
    id: 'private', code: 'PRIVATE', ownerUserId: 'player', isActive: true, availability: 'ALLOWED',
    allowedTelegramIds: [], reward: 7, rewardType: 'DURATION', allowedPlanIds: [], maxActivations: 1,
    lifetime: 30, expiresAt: null, archivedAt: null, createdAt: new Date(), updatedAt: new Date(),
  };
  const db = { promocode: { findFirst: async () => code }, promocodeActivation: { count: async () => 0 } };
  const validation = new PromocodeValidationService(db as never);
  const lifecycle = new PromocodeLifecycleService(db as never, validation, {} as never, {} as never, {} as never);
  const validate = (userId: string) => validation.validate(code.code, {
    userId, userTelegramId: null, hasActiveSubscriptions: true, isInvitedUser: false,
  });
  assert.equal(await lifecycle.getByCode(code.code, 'other'), null);
  assert.equal(await lifecycle.getByCode(code.code), null);
  assert.equal((await validate('other')).success, false);
  assert.equal((await validate('player')).success, true);
  code.availability = 'ALL';
  assert.equal((await validate('player')).success, false);
});

it('distinguishes confirmed reversals, unresolved partial refunds and unrelated transactions', () => {
  const payment = { amount: new Prisma.Decimal(100), status: 'COMPLETED', fulfilledAt: new Date() };
  const status = (gatewayData: unknown, state = 'COMPLETED') => refundStatus35({ ...payment, status: state, gatewayData });
  assert.equal(status({ refundRequestedAt: new Date().toISOString() }), null);
  assert.equal(status({ refundedAmountTotal: '0.00' }), null);
  assert.equal(status({ refundedAmountTotal: '0.00000001' }), 'manual');
  assert.equal(status({ providerStatus: 'DISPUTED' }), 'manual');
  assert.equal(status({ providerStatus: 'CHARGEBACK' }), 'full');
  assert.equal(status({ providerStatus: 'REFUNDED', refundedAmountTotal: 7 }), 'manual');
  assert.equal(status({ partialRefundAt: 'previous', refundedAmountTotal: '100.00' }, 'REFUNDED'), 'full');
  assert.equal(status({ refundReversedAt: new Date().toISOString() }), 'full');
  assert.equal(status({}, 'CANCELED'), 'full');
  assert.equal(status({}, 'REFUNDED'), 'full');
});

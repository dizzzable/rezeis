import 'reflect-metadata';

import assert from 'node:assert/strict';
import { it } from 'node:test';
import { Prisma, type ExtensionPlayer } from '@prisma/client';
import { refundStatus35 } from '../src/modules/extensions/refunds35';
import { ConflictException } from '@nestjs/common';

import { Economy35Service } from '../src/modules/extensions/economy35.service';
import { perform35, schedule35 } from '../src/modules/extensions/game35-ledger';
import { principal35, type Active35 } from '../src/modules/extensions/game35-shared';
import { activateGame35 } from '../src/modules/extensions/policy35';
import { PromocodeLifecycleService } from '../src/modules/promocodes/services/promocode-lifecycle.service';
import { PromocodeValidationService } from '../src/modules/promocodes/services/promocode-validation.service';

const economy = new Economy35Service();
const input = { userId: 'player', referenceKey: 'move', subscriptionId: null };

it('waits the operator interval even when a delayed scheduled event straddles an hourly boundary', async () => {
  const player = { installationId: 'game', userId: 'player', joinedAt: new Date(0) } as ExtensionPlayer;
  const previous = new Date('2026-01-31T23:59:30Z');
  const db = { extensionGameEntry: { findFirst: async ({ where }: {
    where: { installationId: string; event: string; principal: string; createdAt: { gt: Date } };
  }) => {
    assert.equal(where.installationId, player.installationId);
    assert.equal(where.principal, principal35(player.installationId, player.userId));
    assert.equal(where.event, 'schedule');
    return previous > where.createdAt.gt ? { id: 'prior' } : null;
  } } };
  assert.equal(await schedule35(db as never, player, 1, new Date('2026-02-01T00:00:30Z')), null);
  const next = new Date('2026-02-01T00:59:30Z');
  assert.equal(await schedule35(db as never, player, 1, next), 'schedule:' + Math.floor(next.getTime() / 3_600_000));
  assert.equal(await schedule35({} as never, { ...player, joinedAt: previous }, 2, next), null);
});

it('rejects mismatched player scopes and unbound payment events before accessing the ledger', async () => {
  const game = { row: { id: 'game', generation: 3 }, spec: { schema: 1, events: ['renewal', 'referral'] } } as unknown as Active35;
  const player = { installationId: 'game', userId: 'player', generation: 3, schemaId: 1 } as ExtensionPlayer;
  const event = { event: 'renewal' as const, move: 0, token: 'renewal:payment', sourceId: 'payment' };
  for (const change of [{ installationId: 'other' }, { schemaId: 2 }, { generation: 2 }]) {
    assert.equal(await perform35({} as never, game, { ...player, ...change }, event), 'stale');
  }
  for (const change of [{ sourceId: undefined }, { token: 'renewal:retry' }, { event: 'referral' as const, token: 'referral:payment' }]) {
    assert.equal(await perform35({} as never, game, player, { ...event, ...change }), 'stale');
  }
});

it('checks refund holds after acquiring the installation lock during activation', async () => {
  let locked = false;
  const tx = {
    $queryRaw: async () => { locked = true; return [{ id: 'game' }]; },
    extensionGame: { findUnique: async () => ({ generation: 2, activatedAt: null }) },
    extensionGameEntry: { count: async () => { assert.equal(locked, true); return 1; } },
  };
  await assert.rejects(activateGame35(tx as never, { id: 'game', generation: 2 } as never, {} as never), ConflictException);
});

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

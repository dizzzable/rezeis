import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  Currency,
  PaymentGatewayType,
  PurchaseChannel,
  PurchaseType,
  TransactionStatus,
} from '@prisma/client';

import { InternalUserEdgeService } from '../src/modules/internal-user/services/internal-user-edge.service';

/**
 * Stub the SettingsService + AccessModeGuard dependencies the constructor
 * gained for the access-mode gate. These tests only exercise the activity
 * feed, which never hits the gate path.
 */
const STUB_SETTINGS_SERVICE = {
  getInternalPlatformPolicy: async () => ({ accessMode: 'PUBLIC' as const }),
  // The operator's «Часовой пояс», which «Мои опции» sends with its dates.
  getPlatformBranding: async () => ({ timezone: 'Europe/Moscow' }),
};
const STUB_ACCESS_MODE_GUARD = { evaluate: () => null };

function buildService(prisma: unknown): InternalUserEdgeService {
  return new InternalUserEdgeService(
    prisma as never,
    STUB_SETTINGS_SERVICE as never,
    STUB_ACCESS_MODE_GUARD as never,
    { info: () => undefined } as never,
    { attachReferrerManually: async () => undefined } as never,
  );
}

describe('InternalUserEdgeService activity feed', () => {
  it('lists recent notifications for the resolved Telegram user', async () => {
    // `unreadCount` is also what the double's `count()` answers, and the feed
    // now reports `total` from that same count.
    const state = createState({ userId: 'user-1', unreadCount: 1 });
    const service = buildService(createPrismaDouble(state));

    const result = await service.listNotifications({ reference: '12345' });

    assert.deepStrictEqual(state.userFindCalls, [{ where: { telegramId: BigInt(12345) }, select: { id: true } }]);
    assert.deepStrictEqual(state.notificationFindManyCalls, [
      { where: { userId: 'user-1' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: 0, take: 51 },
    ]);
    assert.deepStrictEqual(state.supportCountUsers, ['user-1']);
    assert.deepStrictEqual(state.notificationCountCalls, [{ where: { userId: 'user-1' } }]);
    assert.deepStrictEqual(result, {
      unreadSupportByTicket: { closed: 2, open: 1 },
      notifications: [
        {
          id: 'notification-1',
          type: 'PAYMENT_COMPLETED',
          payload: { paymentId: 'payment-1' },
          readAt: null,
          createdAt: '2026-04-20T00:00:00.000Z',
        },
      ],
      nextCursor: null,
      total: 1,
      page: 1,
      limit: 50,
    });
  });

  it('pages the notification feed instead of stopping after fifty rows', async () => {
    const state = createState({ userId: 'user-1', unreadCount: 120 });
    const service = buildService(createPrismaDouble(state));

    const result = await service.listNotifications({ reference: '12345', page: 3, limit: 20 });

    assert.deepStrictEqual(state.notificationFindManyCalls, [
      { where: { userId: 'user-1' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: 40, take: 21 },
    ]);
    assert.deepEqual(state.supportCountUsers, []);
    assert.equal(result.total, 120);
    assert.equal(result.page, 3);
    assert.equal(result.limit, 20);
  });

  it('clamps a page size the cabinet should not have asked for', async () => {
    const state = createState({ userId: 'user-1' });
    const service = buildService(createPrismaDouble(state));

    const result = await service.listNotifications({ reference: '12345', limit: 100_000 });

    assert.equal(result.limit, 100);
    assert.equal(
      (state.notificationFindManyCalls[0] as { take?: number } | undefined)?.take,
      101,
    );
  });

  it('returns unread counts and marks all unread notifications read', async () => {
    const state = createState({ userId: 'user-1', unreadCount: 7, updateManyCount: 3 });
    const service = buildService(createPrismaDouble(state));

    assert.deepStrictEqual(await service.getUnreadCount('cmphfcr6i007v01jg0lcu653h'), { unread: 7 });
    const readAll = await service.markAllRead('cmphfcr6i007v01jg0lcu653h');

    assert.deepStrictEqual(readAll, { updated: 3 });
    assert.deepStrictEqual(state.notificationCountCalls, [
      { where: { userId: 'user-1', readAt: null } },
    ]);
    assert.equal(state.notificationUpdateManyCalls.length, 1);
    assert.deepStrictEqual(state.notificationUpdateManyCalls[0]?.where, {
      userId: 'user-1',
      readAt: null,
    });
    assert.ok(state.notificationUpdateManyCalls[0]?.data.readAt instanceof Date);
  });

  it('marks one notification read only when it belongs to the resolved user', async () => {
    const state = createState({ userId: 'user-1' });
    const service = buildService(createPrismaDouble(state));

    assert.deepStrictEqual(await service.markOneRead('12345', 'notification-1'), { ok: true });

    assert.deepStrictEqual(state.notificationFindUniqueCalls, [
      { where: { id: 'notification-1' }, select: { id: true, userId: true } },
    ]);
    assert.equal(state.notificationUpdateManyCalls.length, 1);
    assert.deepStrictEqual(state.notificationUpdateManyCalls[0]?.where, {
      id: 'notification-1', userId: 'user-1', readAt: null,
    });
    assert.ok(state.notificationUpdateManyCalls[0]?.data.readAt instanceof Date);
  });

  it('rejects attempts to mark another user notification as read', async () => {
    const state = createState({ userId: 'user-1', notificationOwnerId: 'other-user' });
    const service = buildService(createPrismaDouble(state));

    await assert.rejects(
      () => service.markOneRead('12345', 'notification-1'),
      /Notification not found/,
    );
    assert.deepStrictEqual(state.notificationUpdateCalls, []);
    assert.deepStrictEqual(state.notificationUpdateManyCalls, []);
  });

  it('lists recent transactions for the resolved user, one page at a time', async () => {
    const state = createState({ userId: 'user-1' });
    const service = buildService(createPrismaDouble(state));

    const result = await service.listTransactions({ reference: '12345' });

    // No page asked for is page one of the size this endpoint always answered
    // with, and `total` says whether another page exists.
    assert.deepStrictEqual(state.transactionFindManyCalls, [
      { where: { userId: 'user-1' }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: 0, take: 51 },
    ]);
    assert.deepStrictEqual(result, {
      transactions: [
        {
          id: 'tx-1',
          paymentId: 'payment-1',
          status: TransactionStatus.COMPLETED,
          purchaseType: PurchaseType.NEW,
          channel: PurchaseChannel.WEB,
          gatewayType: PaymentGatewayType.YOOKASSA,
          currency: Currency.USD,
          amount: '8.00',
          title: 'Plan X',
          checkoutUrl: null,
          receiptUuid: null,
          createdAt: '2026-04-20T00:00:00.000Z',
          updatedAt: '2026-04-20T00:00:00.000Z',
        },
      ],
      nextCursor: null,
      total: 1,
      page: 1,
      limit: 50,
    });
  });

  it('lists the user add-on entitlement history (own subscriptions only)', async () => {
    const state = createState({ userId: 'user-1' });
    const service = buildService(createPrismaDouble(state));

    const result = await service.listAddOnEntitlements('12345');

    assert.deepStrictEqual(state.subscriptionFindManyCalls, [
      { where: { userId: 'user-1' }, select: { id: true, secondPart: true } },
    ]);
    const include = { expiryEpoch: { select: { plannedEndsAt: true } } };
    assert.deepStrictEqual(state.entitlementFindManyCalls, [
      {
        where: {
          subscriptionId: { in: ['sub-1'] },
          state: { in: ['ACTIVE', 'EXPIRING'] },
        },
        include,
        orderBy: { purchasedAt: 'desc' },
      },
      {
        where: {
          subscriptionId: { in: ['sub-1'] },
          state: { notIn: ['ACTIVE', 'EXPIRING'] },
        },
        include,
        orderBy: { purchasedAt: 'desc' },
        take: 99,
      },
    ]);
    assert.deepStrictEqual(result, {
      entitlements: [
        {
          id: 'ent-1',
          subscriptionId: 'sub-1',
          addOnId: 'addon-50gb',
          receiptName: 'Extra 50GB',
          type: 'EXTRA_TRAFFIC',
          valuePerUnit: 50,
          quantity: 1,
          lifetime: 'UNTIL_SUBSCRIPTION_END',
          state: 'ACTIVE',
          currency: Currency.USD,
          totalAmount: '2.50',
          purchasedAt: '2026-04-20T00:00:00.000Z',
          activatedAt: '2026-04-20T00:00:00.000Z',
          expiresAt: null,
          endsBound: null,
          resetAt: null,
        },
      ],
      displayTimeZone: 'Europe/Moscow',
    });
  });

  it('says which bound ends each add-on, and names the reset a reset-bound one runs up to', async () => {
    const reset = new Date('2026-10-01T00:20:00.000Z');
    const state = createState({
      liveEntitlements: [
        {
          ...createEntitlement(),
          id: 'ent-reset',
          lifetime: 'UNTIL_NEXT_RESET',
          expiresAt: new Date('2026-10-01T00:50:00.000Z'),
          expiryEpoch: { plannedEndsAt: reset },
        },
        {
          // Cut short by the subscription's end, before the reset.
          ...createEntitlement(),
          id: 'ent-capped',
          lifetime: 'UNTIL_NEXT_RESET',
          expiresAt: new Date('2026-09-28T12:00:00.000Z'),
          expiryEpoch: { plannedEndsAt: reset },
        },
        {
          // The subscription ends ten minutes after the reset: before the
          // half hour at which a reset add-on is taken off, so its end is
          // the subscription's, not the reset's.
          ...createEntitlement(),
          id: 'ent-capped-after-reset',
          lifetime: 'UNTIL_NEXT_RESET',
          expiresAt: new Date('2026-10-01T00:30:00.000Z'),
          expiryEpoch: { plannedEndsAt: reset },
        },
        {
          ...createEntitlement(),
          id: 'ent-term',
          lifetime: 'UNTIL_SUBSCRIPTION_END',
          expiresAt: new Date('2026-11-01T00:00:00.000Z'),
          expiryEpoch: null,
        },
      ],
    });
    const service = buildService(createPrismaDouble(state));

    const result = await service.listAddOnEntitlements('12345');

    const byId = new Map(result.entitlements.map((row) => [row.id, row]));
    assert.equal(byId.get('ent-reset')?.endsBound, 'reset');
    assert.equal(byId.get('ent-reset')?.resetAt, '2026-10-01T00:20:00.000Z');
    assert.equal(byId.get('ent-capped')?.endsBound, 'subscription_end');
    assert.equal(byId.get('ent-capped')?.resetAt, null);
    assert.equal(byId.get('ent-capped-after-reset')?.endsBound, 'subscription_end');
    assert.equal(byId.get('ent-term')?.endsBound, 'subscription_end');
    assert.equal(byId.get('ent-term')?.resetAt, null);
  });

  it('names the part a traffic add-on was bought for on a subscription of two parts — and sends no such key for one part', async () => {
    const rows = [
      { ...createEntitlement(), id: 'ent-second', applicabilitySnapshot: { targetPart: 'secondary' } },
      { ...createEntitlement(), id: 'ent-first', applicabilitySnapshot: { targetPart: 'primary' } },
      // Bought before the parts were told apart: it raised the first part.
      { ...createEntitlement(), id: 'ent-before', applicabilitySnapshot: {} },
      { ...createEntitlement(), id: 'ent-devices', type: 'EXTRA_DEVICES', applicabilitySnapshot: {} },
    ];
    const twoParts = createState({
      liveEntitlements: rows,
      secondPart: { internalSquads: ['squad-bypass'], trafficLimit: 50, primaryLabel: 'Обычные', serverLabel: 'Обход', shownInApp: 'secondary' },
    });

    const result = await buildService(createPrismaDouble(twoParts)).listAddOnEntitlements('12345');

    const byId = new Map(result.entitlements.map((row) => [row.id, row]));
    assert.equal(byId.get('ent-second')?.targetPart, 'secondary');
    assert.equal(byId.get('ent-first')?.targetPart, 'primary');
    assert.equal(byId.get('ent-before')?.targetPart, 'primary');
    assert.equal('targetPart' in (byId.get('ent-devices') ?? {}), false, 'devices are for the whole subscription');

    const onePart = await buildService(createPrismaDouble(createState({ liveEntitlements: rows }))).listAddOnEntitlements('12345');
    for (const row of onePart.entitlements) assert.equal('targetPart' in row, false, row.id);
  });

  it('keeps an older live entitlement when more than 100 newer terminal rows exist', async () => {
    const live = {
      ...createEntitlement(),
      id: 'ent-live-old',
      purchasedAt: new Date('2025-01-01T00:00:00.000Z'),
    };
    const terminal = Array.from({ length: 100 }, (_, index) => ({
      ...createEntitlement(),
      id: `ent-expired-${index}`,
      state: 'EXPIRED',
      purchasedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
    }));
    const state = createState({ liveEntitlements: [live], terminalEntitlements: terminal });
    const service = buildService(createPrismaDouble(state));

    const result = await service.listAddOnEntitlements('12345');

    assert.equal(result.entitlements.length, 100);
    assert.equal(result.entitlements.some((entitlement) => entitlement.id === 'ent-live-old'), true);
    assert.equal(
      result.entitlements.filter((entitlement) => entitlement.state === 'EXPIRED').length,
      99,
    );
  });
});

function createPrismaDouble(state: ReturnType<typeof createState>) {
  return {
    user: {
      findUnique: async (args: unknown) => {
        state.userFindCalls.push(args);
        return state.userId === null ? null : { id: state.userId };
      },
    },
    $queryRaw: async (_query: TemplateStringsArray, userId: string) => {
      state.supportCountUsers.push(userId);
      return [{ ticket: 'closed', count: 2 }, { ticket: 'open', count: 1 }];
    },
    userNotificationEvent: {
      findMany: async (args: unknown) => {
        state.notificationFindManyCalls.push(args);
        return [
          {
            id: 'notification-1',
            type: 'PAYMENT_COMPLETED',
            payload: { paymentId: 'payment-1' },
            readAt: null,
            createdAt: new Date('2026-04-20T00:00:00.000Z'),
          },
        ];
      },
      count: async (args: unknown) => {
        state.notificationCountCalls.push(args);
        return state.unreadCount;
      },
      updateMany: async (args: { readonly where: unknown; readonly data: { readonly readAt: Date } }) => {
        state.notificationUpdateManyCalls.push(args);
        return { count: state.updateManyCount };
      },
      findUnique: async (args: unknown) => {
        state.notificationFindUniqueCalls.push(args);
        return { id: 'notification-1', userId: state.notificationOwnerId };
      },
      update: async (args: { readonly where: unknown; readonly data: { readonly readAt: Date } }) => {
        state.notificationUpdateCalls.push(args);
        return { id: 'notification-1' };
      },
    },
    transaction: {
      findMany: async (args: unknown) => {
        state.transactionFindManyCalls.push(args);
        return [createTransaction()];
      },
      // The page's `total`: the payment history pages now, so the ledger is
      // counted under the SAME filter as the page it answers.
      count: async () => 1,
    },
    subscription: {
      findMany: async (args: unknown) => {
        state.subscriptionFindManyCalls.push(args);
        return [{ id: 'sub-1', secondPart: state.secondPart }];
      },
    },
    addOnEntitlement: {
      findMany: async (args: unknown) => {
        state.entitlementFindManyCalls.push(args);
        const query = args as {
          where?: { state?: { in?: string[]; notIn?: string[] } };
          take?: number;
        };
        const rows = query.where?.state?.notIn
          ? state.terminalEntitlements
          : state.liveEntitlements;
        return query.take === undefined ? rows : rows.slice(0, query.take);
      },
    },
  };
}

function createState(input: {
  readonly userId?: string | null;
  readonly notificationOwnerId?: string;
  readonly unreadCount?: number;
  readonly updateManyCount?: number;
  readonly liveEntitlements?: ReturnType<typeof createEntitlement>[];
  readonly terminalEntitlements?: ReturnType<typeof createEntitlement>[];
  /** `Subscription.secondPart` of the one subscription; unset = a subscription of one part. */
  readonly secondPart?: Record<string, unknown>;
} = {}) {
  return {
    secondPart: input.secondPart ?? null,
    userId: input.userId ?? 'user-1',
    notificationOwnerId: input.notificationOwnerId ?? input.userId ?? 'user-1',
    unreadCount: input.unreadCount ?? 0,
    updateManyCount: input.updateManyCount ?? 0,
    liveEntitlements: input.liveEntitlements ?? [createEntitlement()],
    terminalEntitlements: input.terminalEntitlements ?? [],
    userFindCalls: [] as unknown[],
    notificationFindManyCalls: [] as unknown[],
    supportCountUsers: [] as string[],
    notificationCountCalls: [] as unknown[],
    notificationUpdateManyCalls: [] as Array<{ readonly where: unknown; readonly data: { readonly readAt: Date } }>,
    notificationFindUniqueCalls: [] as unknown[],
    notificationUpdateCalls: [] as Array<{ readonly where: unknown; readonly data: { readonly readAt: Date } }>,
    transactionFindManyCalls: [] as unknown[],
    subscriptionFindManyCalls: [] as unknown[],
    entitlementFindManyCalls: [] as unknown[],
  };
}

function createEntitlement() {
  return {
    id: 'ent-1',
    subscriptionId: 'sub-1',
    addOnId: 'addon-50gb',
    receiptName: 'Extra 50GB',
    type: 'EXTRA_TRAFFIC',
    valuePerUnit: 50,
    quantity: 1,
    lifetime: 'UNTIL_SUBSCRIPTION_END' as 'UNTIL_SUBSCRIPTION_END' | 'UNTIL_NEXT_RESET',
    state: 'ACTIVE',
    currency: Currency.USD,
    totalAmount: { toString: (): string => '2.50' },
    purchasedAt: new Date('2026-04-20T00:00:00.000Z'),
    activatedAt: new Date('2026-04-20T00:00:00.000Z'),
    expiresAt: null as Date | null,
    expiryEpoch: null as { plannedEndsAt: Date } | null,
    applicabilitySnapshot: {} as Record<string, unknown>,
  };
}

function createTransaction() {
  return {
    id: 'tx-1',
    paymentId: 'payment-1',
    status: TransactionStatus.COMPLETED,
    purchaseType: PurchaseType.NEW,
    channel: PurchaseChannel.WEB,
    gatewayType: PaymentGatewayType.YOOKASSA,
    currency: Currency.USD,
    amount: { toString: (): string => '8.00' },
    planSnapshot: { name: 'Plan X' },
    // Settled and receiptless: no invoice left to reopen, no «Мой налог» filed.
    checkoutUrl: null,
    gatewayData: null,
    createdAt: new Date('2026-04-20T00:00:00.000Z'),
    updatedAt: new Date('2026-04-20T00:00:00.000Z'),
  };
}

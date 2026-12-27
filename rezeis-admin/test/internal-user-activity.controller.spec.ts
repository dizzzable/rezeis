import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { TransactionStatus } from '@prisma/client';

import { InternalNotificationListQueryDto } from '../src/modules/internal-user/dto/internal-notification-list-query.dto';
import { InternalTransactionListQueryDto } from '../src/modules/internal-user/dto/internal-transaction-list-query.dto';
import { InternalUserController } from '../src/modules/internal-user/controllers/internal-user.controller';

describe('InternalUserController activity endpoints', () => {
  it('keeps the current activity feed on the internal user controller', () => {
    assert.equal(Reflect.getMetadata(PATH_METADATA, InternalUserController), 'internal/user');
    assert.equal(Reflect.getMetadata(PATH_METADATA, InternalUserController.prototype.listNotifications), 'notifications');
    assert.equal(Reflect.getMetadata(METHOD_METADATA, InternalUserController.prototype.listNotifications), RequestMethod.GET);
    assert.equal(Reflect.getMetadata(PATH_METADATA, InternalUserController.prototype.unreadCount), 'notifications/unread-count');
    assert.equal(Reflect.getMetadata(METHOD_METADATA, InternalUserController.prototype.unreadCount), RequestMethod.GET);
    assert.equal(Reflect.getMetadata(PATH_METADATA, InternalUserController.prototype.readOne), 'notifications/:notificationId/read');
    assert.equal(Reflect.getMetadata(METHOD_METADATA, InternalUserController.prototype.readOne), RequestMethod.POST);
    assert.equal(Reflect.getMetadata(PATH_METADATA, InternalUserController.prototype.readAll), 'notifications/read-all');
    assert.equal(Reflect.getMetadata(METHOD_METADATA, InternalUserController.prototype.readAll), RequestMethod.POST);
    assert.equal(Reflect.getMetadata(PATH_METADATA, InternalUserController.prototype.listTransactions), 'transactions');
    assert.equal(Reflect.getMetadata(METHOD_METADATA, InternalUserController.prototype.listTransactions), RequestMethod.GET);
  });

  it('keeps the existing offset bound, allowing deep pages only with a bounded cursor', () => {
    for (const Query of [InternalNotificationListQueryDto, InternalTransactionListQueryDto]) {
      const cursor = 'next|2026-10-01T10:00:00.000Z|row';
      assert.equal(validateSync(plainToInstance(Query, { page: '201', cursor })).length, 0);
      assert.ok(validateSync(plainToInstance(Query, { page: '201' })).length > 0);
      assert.ok(validateSync(plainToInstance(Query, { page: '201', cursor: ['a', 'b'] })).length > 0);
      assert.ok(validateSync(plainToInstance(Query, { limit: '101', cursor })).length > 0);
      assert.ok(validateSync(plainToInstance(Query, { cursor: 'x'.repeat(321) })).length > 0);
    }
  });

  it('delegates activity calls with the resolved user reference', async () => {
    const calls: unknown[] = [];
    const controller = new InternalUserController(
      {} as never,
      {
        listNotifications: async (input: { readonly reference: string; readonly cursor?: string }) => {
          calls.push(['notifications', input.reference, input.cursor]);
          return { notifications: [], total: 0, page: 1, limit: 50 };
        },
        getUnreadCount: async (reference: string) => {
          calls.push(['unread', reference]);
          return { unread: 0 };
        },
        markOneRead: async (reference: string, notificationId: string) => {
          calls.push(['read-one', { reference, notificationId }]);
          return { ok: true };
        },
        markAllRead: async (reference: string) => {
          calls.push(['read-all', reference]);
          return { updated: 1 };
        },
        listTransactions: async (input: {
          readonly reference: string;
          readonly page?: number;
          readonly limit?: number;
          readonly status?: string;
        }) => {
          calls.push(['transactions', input]);
          return { transactions: [], total: 0, page: 1, limit: 50 };
        },
      } as never,
      {} as never,
      { report: async () => undefined } as never, // DeviceIntelligenceService
    );

    const cursor = 'next|2026-10-01T10:00:00.000Z|row';
    await controller.listNotifications({ userId: 'cmphfcr6i007v01jg0lcu653h', cursor });
    await controller.unreadCount({ telegramId: '123456789' });
    await controller.readOne('notification-1', { telegramId: '123456789' });
    await controller.readAll({ userId: 'cmphfcr6i007v01jg0lcu653h' });
    await controller.listTransactions({ telegramId: '123456789' });
    // The page and the state filter are the cabinet's, and they reach the
    // service — this endpoint answered its first fifty rows and nothing else.
    await controller.listTransactions({
      telegramId: '123456789',
      page: 2,
      limit: 20,
      cursor,
      status: TransactionStatus.REFUNDED,
    });

    assert.deepStrictEqual(calls, [
      ['notifications', 'cmphfcr6i007v01jg0lcu653h', cursor],
      ['unread', '123456789'],
      ['read-one', { reference: '123456789', notificationId: 'notification-1' }],
      ['read-all', 'cmphfcr6i007v01jg0lcu653h'],
      ['transactions', { reference: '123456789' }],
      [
        'transactions',
        { reference: '123456789', page: 2, limit: 20, cursor, status: TransactionStatus.REFUNDED },
      ],
    ]);
  });
});

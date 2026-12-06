import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BroadcastStatus, UserRole } from '@prisma/client';

import { AdminBroadcastController } from '../src/modules/broadcast/controllers/admin-broadcast.controller';
import { BroadcastDeliveryService } from '../src/modules/broadcast/services/broadcast-delivery.service';

/**
 * «Кому отправить тест».
 *
 * The test preview had exactly one recipient: the bot's `BOT_DEV_ID` and every
 * DEV-role user's cabinet. So an operator who wanted to check a post on their
 * own phone had no way to do it at all — only somebody who could change a
 * role could. An explicit Telegram id is the address an operator already has.
 *
 * Two halves are pinned here: the endpoint passes the address through and says
 * whether the send was addressed, and the delivery sends to that id instead of
 * the DEV fanout.
 */

const admin = {
  id: 'admin-1',
  login: 'admin',
  email: 'admin@example.com',
  name: 'Admin',
  role: UserRole.ADMIN,
  isActive: true,
  tokenVersion: 1,
  createdAt: new Date(),
  lastLoginAt: null,
  lastLoginIp: null,
  rbacRoleId: null,
  mustChangePassword: false,
};

/** What `extractRequestMetadata` reads off a request; the audit row is written from it. */
const REQ = { headers: {}, socket: {} } as never;

describe('POST :broadcastId/test — an explicit Telegram recipient', () => {
  function buildController() {
    const testCalls: Array<{ readonly telegramId?: string } | undefined> = [];
    const controller = new AdminBroadcastController(
      {
        getBroadcast: async (broadcastId: string) => ({
          id: broadcastId,
          status: BroadcastStatus.DRAFT,
        }),
        deleteBroadcast: async () => undefined,
        // The preview writes its one audit row (`broadcast.test_sent`).
        recordAdminAction: async () => undefined,
      } as never,
      {} as never,
      {} as never,
      {
        sendTestToDev: async (_id: string, options?: { readonly telegramId?: string }) => {
          testCalls.push(options);
          return { ok: true };
        },
      } as never,
      { hasPermission: async () => false } as never,
    );
    return { controller, testCalls };
  }

  it('passes the address through and reports the send as addressed', async () => {
    const { controller, testCalls } = buildController();
    const result = await controller.sendTestBroadcast('draft-1', { telegramId: ' 123456789 ' }, admin, REQ);
    assert.deepEqual(testCalls, [{ telegramId: '123456789' }]);
    assert.equal(result.addressed, true);
    assert.equal(result.message, 'Test preview sent to the given Telegram account');
    assert.equal(result.draftRemoved, false);
  });

  it('keeps the developer default when no address is given', async () => {
    const { controller, testCalls } = buildController();
    const result = await controller.sendTestBroadcast('draft-1', {}, admin, REQ);
    assert.deepEqual(testCalls, [{}]);
    assert.equal(result.addressed, false);
    assert.equal(result.message, 'Test preview sent to developer');
  });
});

describe('sendTestToDev — an addressed preview skips the DEV fanout', () => {
  it('sends to the given Telegram id only', async () => {
    const relayCalls: Array<Record<string, unknown>> = [];
    const devLookups: unknown[] = [];

    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) =>
            args.select?.payload
              ? {
                  id: 'broadcast-1',
                  payload: { title: 'Hi', text: 'Hello', mediaType: 'none' },
                  promoCode: null,
                }
              : { status: BroadcastStatus.DRAFT },
        },
        user: {
          findMany: async (args: unknown) => {
            devLookups.push(args);
            return [{ id: 'dev-1' }];
          },
          findFirst: async () => null,
        },
      } as never,
      { get: () => null } as never,
      { info: () => undefined, warn: () => undefined } as never,
      { create: async () => 'evt' } as never,
      { getDecryptedBotToken: async () => null } as never,
      {
        isEnabled: true,
        notifyUser: async (input: Record<string, unknown>) => {
          relayCalls.push(input);
          return { status: 'confirmed', messageId: 5, detail: null };
        },
      } as never,
      { enqueue: async () => undefined } as never,
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
      undefined,
      undefined,
    );

    const result = await service.sendTestToDev('broadcast-1', { telegramId: '123456789' });

    assert.deepEqual(result, { ok: true });
    assert.equal(relayCalls.length, 1);
    assert.equal(relayCalls[0]?.['telegramId'], '123456789');
    assert.equal(relayCalls[0]?.['parseMode'], 'HTML');
    assert.deepEqual(devLookups, [], 'an addressed test must not fan out to every DEV user');
  });
});

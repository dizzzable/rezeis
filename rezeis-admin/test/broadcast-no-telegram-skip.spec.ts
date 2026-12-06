import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BroadcastMessageStatus, BroadcastStatus } from '@prisma/client';

import {
  BROADCAST_BLOCKED_REASON,
  BROADCAST_NO_TELEGRAM_LEGACY_REASON,
  BROADCAST_NO_TELEGRAM_REASON,
  BROADCAST_TERMINAL_FAILURE_REASONS,
} from '../src/modules/broadcast/broadcast.constants';
import { BroadcastDeliveryService } from '../src/modules/broadcast/services/broadcast-delivery.service';
import { BroadcastQueueService } from '../src/modules/broadcast/services/broadcast-queue.service';

/**
 * B10: a media broadcast whose media has no address outside Telegram (a bare
 * file_id) cannot reach a recipient with no Telegram account. Those rows were
 * FAILED with a free-text reason, «Повторить для N недоставленных» offered them
 * for ever, and the count never moved. Now they carry a terminal reason the
 * retry leaves out and the list counts apart.
 */

function makeDelivery(user: Record<string, unknown>, payload: Record<string, unknown>) {
  const failures: Array<Record<string, unknown>> = [];
  const service = new BroadcastDeliveryService(
    {
      broadcast: {
        findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) =>
          args.select?.payload
            ? { id: 'b1', status: BroadcastStatus.PROCESSING, payload, promoCode: null }
            : { status: BroadcastStatus.PROCESSING },
        update: async () => undefined,
      },
      broadcastMessage: {
        findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
        findMany: async () => [{ id: 'm1', userId: 'u1' }],
        updateMany: async (args: { readonly data: Record<string, unknown> }) => {
          failures.push(args.data);
          return { count: 1 };
        },
        update: async () => undefined,
        count: async () => 0,
      },
      userNotificationEvent: { findMany: async () => [] },
      user: { findUnique: async () => user, findMany: async () => [] },
    } as never,
    { get: () => null } as never,
    { info: () => undefined, warn: () => undefined, error: () => undefined } as never,
    { create: async () => 'evt-1' } as never,
    { getDecryptedBotToken: async () => 'BOT' } as never,
    { isEnabled: true, notifyUser: async () => ({ status: 'confirmed', messageId: 1, detail: null }) } as never,
    { enqueue: async () => undefined } as never,
    { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
  );
  return { service, failures };
}

describe('a recipient with no Telegram account on a Telegram-only media post', () => {
  it('is recorded under the terminal «skipped: no Telegram» reason', async () => {
    const { service, failures } = makeDelivery(
      { telegramId: null, notificationPrefs: null, webAccount: null },
      { text: 'Caption', mediaType: 'photo', mediaFileId: 'AgACAgIAAxk' },
    );
    const result = await service.deliverBatch('b1', ['m1']);
    assert.equal(result.failed, 1);
    const written = failures.find((data) => data['status'] === BroadcastMessageStatus.FAILED);
    assert.equal(written?.['errorMessage'], BROADCAST_NO_TELEGRAM_REASON);
  });

  it('a missing bot token stays a retryable failure — configuring it fixes the send', async () => {
    const { service, failures } = makeDelivery(
      { telegramId: 77n, notificationPrefs: null, webAccount: null },
      { text: 'Caption', mediaType: 'photo', mediaFileId: 'AgACAgIAAxk' },
    );
    // Rebuild with no token: the settings stub answers null.
    (service as unknown as { getBotToken: () => Promise<null> }).getBotToken = async () => null;
    await service.deliverBatch('b1', ['m1']);
    const written = failures.find((data) => data['status'] === BroadcastMessageStatus.FAILED);
    assert.equal(written?.['errorMessage'], 'BOT_TOKEN not configured for media delivery');
    assert.equal(BROADCAST_TERMINAL_FAILURE_REASONS.includes(String(written?.['errorMessage'])), false);
  });
});

describe('retry leaves the terminal reasons out', () => {
  it('asks for FAILED rows whose reason is null or not terminal', async () => {
    let where: unknown = null;
    const queue = new BroadcastQueueService(
      {} as never,
      {
        broadcastMessage: {
          findMany: async (args: { readonly where: unknown }) => {
            where = args.where;
            return [{ id: 'm2' }];
          },
        },
      } as never,
    );
    assert.deepEqual(await queue.getFailedMessageIds('b1'), ['m2']);
    assert.deepEqual(where, {
      broadcastId: 'b1',
      status: 'FAILED',
      OR: [
        { errorMessage: null },
        {
          errorMessage: {
            notIn: [BROADCAST_BLOCKED_REASON, BROADCAST_NO_TELEGRAM_REASON, BROADCAST_NO_TELEGRAM_LEGACY_REASON],
          },
        },
      ],
    });
  });
});

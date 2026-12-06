import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BadRequestException } from '@nestjs/common';
import { BroadcastAudience, BroadcastStatus, UserRole } from '@prisma/client';

import type { CurrentAdminInterface } from '../src/modules/auth/interfaces/current-admin.interface';
import { AdminBroadcastController } from '../src/modules/broadcast/controllers/admin-broadcast.controller';
import { BroadcastService } from '../src/modules/broadcast/services/broadcast.service';
import {
  BROADCAST_AUDIT_ACTIONS,
  changedBroadcastFields,
  changedSentBroadcastFields,
} from '../src/modules/broadcast/utils/broadcast-audit.util';

/**
 * Every broadcast mutation leaves ONE row in «Журнал аудита».
 *
 * Pause and resume wrote a row (D4); creating, sending, scheduling,
 * test-sending, editing, cancelling, recalling, retrying and deleting a
 * broadcast wrote nothing, so «кто отправил эту рассылку всем» had no answer
 * anywhere in the panel. Each handler below must write exactly one row, about
 * the calling admin and this broadcast, with small numbers — and never the
 * message text — and a refused request must write none.
 */

const ORIGINAL_TEXT = 'Скидка 50% только сегодня — секретный текст рассылки';
const CORRECTED_TEXT = 'Скидка 40% только сегодня — исправленный текст';
const REQ = { headers: { 'x-request-id': 'req-1', 'user-agent': 'spec' }, socket: {} } as never;

function admin(): CurrentAdminInterface {
  return {
    id: 'admin-7',
    login: 'operator',
    email: null,
    name: null,
    role: UserRole.ADMIN,
    isActive: true,
    tokenVersion: 1,
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
    lastLoginAt: null,
    lastLoginIp: null,
    rbacRoleId: null,
    mustChangePassword: false,
  };
}

interface AuditCall {
  readonly actorId: string;
  readonly requestId: string | null;
  readonly action: string;
  readonly broadcastId: string;
  readonly metadata: Record<string, unknown>;
}

function broadcastRow(id: string, status: BroadcastStatus, overrides: Record<string, unknown> = {}) {
  return {
    id,
    status,
    pausedAt: null,
    audience: BroadcastAudience.ALL,
    audiencePlanId: null,
    audienceFilter: null,
    promoCode: null,
    payload: { text: ORIGINAL_TEXT, parseMode: 'HTML', mediaType: null, mediaFileId: null },
    totalCount: 120,
    ...overrides,
  };
}

function build(options: { readonly status: BroadcastStatus; readonly afterUpdate?: Record<string, unknown> }) {
  const audits: AuditCall[] = [];
  const controller = new AdminBroadcastController(
    {
      getBroadcast: async (id: string) => broadcastRow(id, options.status),
      createDraft: async () => broadcastRow('b-new', BroadcastStatus.DRAFT),
      updateDraft: async ({ broadcastId }: { broadcastId: string }) =>
        broadcastRow(broadcastId, options.status, options.afterUpdate ?? {}),
      assertPromoCodeDispatchable: async () => undefined,
      recordSchedule: async () => true,
      updateStatus: async () => undefined,
      updateBroadcastContent: async () => undefined,
      deleteBroadcast: async () => undefined,
      deleteBroadcastFeedRows: async () => 40,
      beginRetry: async () => BroadcastStatus.FAILED,
      markForRetry: async () => 2,
      abortRetry: async () => undefined,
      recordAdminAction: async (
        actor: CurrentAdminInterface,
        meta: { requestId: string | null },
        action: string,
        broadcastId: string,
        metadata: Record<string, unknown>,
      ) => {
        audits.push({ actorId: actor.id, requestId: meta.requestId, action, broadcastId, metadata });
      },
    } as never,
    {} as never,
    {
      enqueueStart: async () => 'job-1',
      dropPendingStart: async () => false,
      cancelBroadcast: async () => 7,
      getSentMessageIds: async () => ['m1', 'm2', 'm3'],
      enqueueEdit: async () => 1,
      enqueueDelete: async () => 1,
      getFailedMessageIds: async () => ['f1', 'f2'],
      enqueueRetry: async () => 1,
    } as never,
    {
      sendTestToDev: async () => ({ ok: true }),
      syncChannelPost: async () => 'edited',
      deleteChannelPost: async () => 'deleted',
      channelPostState: async () => 'addressable',
    } as never,
    { hasPermission: async () => true } as never,
  );
  return { controller, audits };
}

function assertOneRow(audits: readonly AuditCall[], action: string, broadcastId: string): AuditCall {
  assert.equal(audits.length, 1, `expected exactly one audit row, got ${JSON.stringify(audits)}`);
  const [row] = audits;
  assert.ok(row);
  assert.equal(row.action, action);
  assert.equal(row.broadcastId, broadcastId);
  assert.equal(row.actorId, 'admin-7');
  assert.equal(row.requestId, 'req-1');
  const serialized = JSON.stringify(row.metadata);
  assert.ok(!serialized.includes(ORIGINAL_TEXT), `${action} carried the message text`);
  assert.ok(!serialized.includes(CORRECTED_TEXT), `${action} carried the corrected text`);
  return row;
}

describe('the broadcast audit trail — one row per mutation', () => {
  it('create a draft → broadcast.created', async () => {
    const { controller, audits } = build({ status: BroadcastStatus.DRAFT });
    await controller.createDraft({ audience: BroadcastAudience.ALL }, admin(), REQ);
    const row = assertOneRow(audits, BROADCAST_AUDIT_ACTIONS.CREATED, 'b-new');
    assert.deepEqual(row.metadata, { audience: 'ALL', audienceFiltered: false, statusAfter: 'DRAFT' });
  });

  it('save a draft that changed → broadcast.draft_updated naming the fields, not the text', async () => {
    const { controller, audits } = build({
      status: BroadcastStatus.DRAFT,
      afterUpdate: {
        audience: BroadcastAudience.ACTIVE_SUBSCRIBERS,
        payload: { text: CORRECTED_TEXT, parseMode: 'HTML', mediaType: null, mediaFileId: null },
      },
    });
    await controller.updateDraft('b1', { payload: { text: CORRECTED_TEXT } }, admin(), REQ);
    const row = assertOneRow(audits, BROADCAST_AUDIT_ACTIONS.DRAFT_UPDATED, 'b1');
    assert.deepEqual(row.metadata, { changedFields: ['audience', 'payload.text'], status: 'DRAFT' });
  });

  it('save a draft that changed nothing → no row (the panel re-saves before every count)', async () => {
    const { controller, audits } = build({ status: BroadcastStatus.DRAFT });
    await controller.updateDraft('b1', { payload: { text: ORIGINAL_TEXT } }, admin(), REQ);
    assert.deepEqual(audits, []);
  });

  it('send now → broadcast.sent', async () => {
    const { controller, audits } = build({ status: BroadcastStatus.DRAFT });
    await controller.sendBroadcast('b1', {}, admin(), REQ);
    const row = assertOneRow(audits, BROADCAST_AUDIT_ACTIONS.SENT, 'b1');
    assert.deepEqual(row.metadata, {
      statusBefore: 'DRAFT',
      scheduledFor: null,
      audience: 'ALL',
      audienceFiltered: false,
    });
  });

  it('send later → broadcast.scheduled with the time', async () => {
    const { controller, audits } = build({ status: BroadcastStatus.DRAFT });
    const result = await controller.sendBroadcast('b1', { delayMinutes: 30 }, admin(), REQ);
    const row = assertOneRow(audits, BROADCAST_AUDIT_ACTIONS.SCHEDULED, 'b1');
    assert.equal(row.metadata['scheduledFor'], result.scheduledFor);
  });

  it('test-send → broadcast.test_sent, the shell cleanup inside it rather than a second row', async () => {
    const { controller, audits } = build({ status: BroadcastStatus.DRAFT });
    await controller.sendTestBroadcast('b1', {}, admin(), REQ);
    const row = assertOneRow(audits, BROADCAST_AUDIT_ACTIONS.TEST_SENT, 'b1');
    assert.deepEqual(row.metadata, { status: 'DRAFT', addressed: false, draftRemoved: true });
  });

  it('cancel → broadcast.canceled with status before/after and the audience size', async () => {
    const { controller, audits } = build({ status: BroadcastStatus.PROCESSING });
    await controller.cancelBroadcast('b1', admin(), REQ);
    const row = assertOneRow(audits, BROADCAST_AUDIT_ACTIONS.CANCELED, 'b1');
    assert.deepEqual(row.metadata, {
      statusBefore: 'PROCESSING',
      statusAfter: 'CANCELED',
      audienceSize: 120,
      canceledMessages: 7,
    });
  });

  it('edit a sent broadcast → broadcast.edited naming the fields, never the text', async () => {
    const { controller, audits } = build({ status: BroadcastStatus.COMPLETED });
    await controller.editBroadcast('b1', { text: CORRECTED_TEXT, parseMode: 'none' }, admin(), REQ);
    const row = assertOneRow(audits, BROADCAST_AUDIT_ACTIONS.EDITED, 'b1');
    assert.deepEqual(row.metadata, {
      status: 'COMPLETED',
      changedFields: ['text', 'parseMode'],
      audienceSize: 120,
      telegramMessages: 3,
      editBatches: 1,
      channel: 'edited',
    });
  });

  it('recall from chats and the cabinet feed → broadcast.recalled', async () => {
    const { controller, audits } = build({ status: BroadcastStatus.COMPLETED });
    await controller.deleteBroadcastMessages('b1', admin(), REQ);
    const row = assertOneRow(audits, BROADCAST_AUDIT_ACTIONS.RECALLED, 'b1');
    assert.deepEqual(row.metadata, {
      status: 'COMPLETED',
      audienceSize: 120,
      telegramMessages: 3,
      recallBatches: 1,
      feedRowsRemoved: 40,
      channel: 'deleted',
    });
  });

  it('retry the failed → broadcast.retried', async () => {
    const { controller, audits } = build({ status: BroadcastStatus.FAILED });
    await controller.retryFailed('b1', admin(), REQ);
    const row = assertOneRow(audits, BROADCAST_AUDIT_ACTIONS.RETRIED, 'b1');
    assert.deepEqual(row.metadata, {
      statusBefore: 'FAILED',
      statusAfter: 'PROCESSING',
      failedMessages: 2,
      retryBatches: 1,
    });
  });

  it('delete → broadcast.deleted, with what the row was before it went', async () => {
    const { controller, audits } = build({ status: BroadcastStatus.COMPLETED });
    await controller.deleteBroadcast('b1', admin(), REQ);
    const row = assertOneRow(audits, BROADCAST_AUDIT_ACTIONS.DELETED, 'b1');
    assert.deepEqual(row.metadata, { statusBefore: 'COMPLETED', audienceSize: 120 });
  });

  it('a refused mutation writes no row', async () => {
    const { controller, audits } = build({ status: BroadcastStatus.COMPLETED });
    await assert.rejects(controller.cancelBroadcast('b1', admin(), REQ), BadRequestException);
    await assert.rejects(controller.sendBroadcast('b1', {}, admin(), REQ), BadRequestException);
    await assert.rejects(controller.sendTestBroadcast('b1', {}, admin(), REQ), BadRequestException);
    assert.deepEqual(audits, []);
  });
});

describe('BroadcastService.recordAdminAction and pause/resume', () => {
  function service(created: unknown[], updated: number) {
    return new BroadcastService(
      {
        adminAuditLog: {
          create: async (args: unknown) => {
            created.push(args);
            return {};
          },
        },
        broadcast: {
          updateMany: async () => ({ count: updated }),
          findUnique: async () => ({ id: 'b1' }),
        },
      } as never,
      {} as never,
    );
  }
  const META = { requestId: 'req-9', remoteAddress: '10.0.0.1', userAgent: 'ua' };

  it('files the row under the broadcast as its target, with the actor connected', async () => {
    const created: unknown[] = [];
    await service(created, 1).recordAdminAction(admin(), META, BROADCAST_AUDIT_ACTIONS.DELETED, 'b1', {
      statusBefore: 'DRAFT',
    });
    assert.deepEqual(created, [
      {
        data: {
          action: 'broadcast.deleted',
          ipAddress: '10.0.0.1',
          userAgent: 'ua',
          metadata: {
            requestId: 'req-9',
            targetType: 'broadcast',
            targetId: 'b1',
            broadcastId: 'b1',
            statusBefore: 'DRAFT',
          },
          adminUser: { connect: { id: 'admin-7' } },
        },
      },
    ]);
  });

  it('pause and resume each write one row about the broadcast; a lost transition writes none', async () => {
    const created: Array<{ data: { action: string; metadata: Record<string, unknown> } }> = [];
    await service(created as unknown[], 1).pauseBroadcast('b1', admin(), META);
    await service(created as unknown[], 1).resumeBroadcast('b1', admin(), META);
    assert.deepEqual(
      created.map((row) => [row.data.action, row.data.metadata['targetId']]),
      [
        ['broadcast.paused', 'b1'],
        ['broadcast.resumed', 'b1'],
      ],
    );
    const none: unknown[] = [];
    await assert.rejects(service(none, 0).pauseBroadcast('b1', admin(), META), BadRequestException);
    assert.deepEqual(none, []);
  });
});

describe('which fields a change names', () => {
  const base = {
    audience: BroadcastAudience.ALL,
    audiencePlanId: null,
    audienceFilter: null,
    promoCode: null,
    payload: { text: 'a', parseMode: 'HTML', buttons: [{ text: 'x', url: 'https://e.x' }] },
  } as never;

  it('compares stored rows, so a re-saved identical form names nothing, whatever the key order', () => {
    const reordered = {
      audience: BroadcastAudience.ALL,
      audiencePlanId: null,
      audienceFilter: null,
      promoCode: null,
      payload: { buttons: [{ url: 'https://e.x', text: 'x' }], parseMode: 'HTML', text: 'a' },
    } as never;
    assert.deepEqual(changedBroadcastFields(base, reordered), []);
  });

  it('names a payload key that appeared, and a promo that changed', () => {
    const after = {
      audience: BroadcastAudience.ALL,
      audiencePlanId: null,
      audienceFilter: null,
      promoCode: 'SALE',
      payload: { text: 'a', parseMode: 'HTML', buttons: [{ text: 'x', url: 'https://e.x' }], mediaFileId: 'f' },
    } as never;
    assert.deepEqual(changedBroadcastFields(base, after), ['promoCode', 'payload.mediaFileId']);
  });

  it('an edit that omits parseMode names only the text, and only when it differs', () => {
    assert.deepEqual(changedSentBroadcastFields({ text: 'a', parseMode: 'HTML' }, { text: 'a' }), []);
    assert.deepEqual(changedSentBroadcastFields({ text: 'a', parseMode: 'HTML' }, { text: 'b' }), ['text']);
    assert.deepEqual(
      changedSentBroadcastFields({ text: 'a', parseMode: 'HTML' }, { text: 'a', parseMode: 'HTML' }),
      [],
    );
  });
});

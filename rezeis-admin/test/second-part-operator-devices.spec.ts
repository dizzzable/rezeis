import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SubscriptionStatus } from '@prisma/client';

import {
  strictOk,
  strictUnavailable,
  type RemnawaveStrictOutcome,
} from '../src/modules/remnawave/interfaces/remnawave-strict-outcome.interface';
import type { PanelUserRef } from '../src/modules/remnawave/services/panel-user-address';
import { AdminUserSubscriptionsController } from '../src/modules/users/controllers/admin-user-subscriptions.controller';
import { BulkUserOperationsService } from '../src/modules/users/services/bulk-user-operations.service';
import { NOT_IN_TERM_MODEL } from './helpers/term-model-hooks';

/**
 * The operator's device removals on a subscription of two parts.
 *
 * The merged link binds a device to BOTH profiles, and the only list any screen
 * shows is the first profile's. So the single removal on the user card unbinds
 * the device from the second profile too, and the bulk «Удалить устройства»
 * wipes both. The cabinet's side is `second-part-link-and-devices.spec.ts`.
 */

const ADMIN = { id: 'admin-1' } as never;
const REQ = { headers: {}, socket: {} } as never;
const refId = (ref: PanelUserRef): string => (typeof ref === 'string' ? ref : ref.remnawaveId);

function cardController(options: {
  readonly secondRemnawaveId: string | null;
  readonly second?: RemnawaveStrictOutcome<{ readonly total: number }>;
}) {
  const calls: string[] = [];
  const audits: Array<Record<string, unknown>> = [];
  const prisma = {
    subscription: {
      findUnique: async () => ({
        remnawaveId: '4711',
        remnawavePanelId: 4711,
        remnawavePanelUsername: 'rz_one',
        configUrl: 'https://sub/1',
        planSnapshot: null,
        userId: 'user-1',
        secondRemnawaveId: options.secondRemnawaveId,
        user: null,
      }),
    },
    adminAuditLog: {
      create: async (args: { data: Record<string, unknown> }) => {
        calls.push('audit');
        audits.push(args.data);
        return args.data;
      },
    },
  };
  const panel = {
    deletePanelUserDevice: async (ref: PanelUserRef, hwid: string) => {
      calls.push(`delete:${refId(ref)}:${hwid}`);
      return { total: 2 };
    },
    strictDeleteUserDevice: async (ref: PanelUserRef, hwid: string) => {
      assert.equal(typeof ref, 'string', 'the second profile is named by its bare numeric id');
      calls.push(`strict-delete:${refId(ref)}:${hwid}`);
      return options.second ?? strictOk({ total: 1 });
    },
  };
  const controller = new AdminUserSubscriptionsController(
    prisma as never,
    panel as never,
    {} as never,
    { info: () => undefined } as never,
    {} as never,
    {} as never,
    NOT_IN_TERM_MODEL as never,
  );
  return { controller, calls, audits };
}

describe('the operator unbinds one device of a subscription of two parts', () => {
  it('from the first profile, then from the second, and records it once', async () => {
    const { controller, calls, audits } = cardController({ secondRemnawaveId: '4712' });

    const result = await controller.revokeDevice('sub-1', 'hwid-x', ADMIN, REQ);

    assert.deepStrictEqual(calls, ['delete:4711:hwid-x', 'strict-delete:4712:hwid-x', 'audit']);
    assert.equal((result as { remainingDevices: number }).remainingDevices, 2);
    assert.equal(audits.length, 1);
  });

  it('still unbinds and records it when the second profile does not answer', async () => {
    const { controller, calls } = cardController({ secondRemnawaveId: '4712', second: strictUnavailable() });

    const result = await controller.revokeDevice('sub-1', 'hwid-x', ADMIN, REQ);

    assert.equal((result as { revoked: boolean }).revoked, true);
    assert.equal(calls[calls.length - 1], 'audit');
  });

  it('asks nothing of a second profile for a subscription of one part', async () => {
    const { controller, calls } = cardController({ secondRemnawaveId: null });

    await controller.revokeDevice('sub-1', 'hwid-x', ADMIN, REQ);

    assert.deepStrictEqual(calls, ['delete:4711:hwid-x', 'audit']);
  });
});

function bulkService(options: {
  readonly subscriptions: ReadonlyArray<Record<string, unknown>>;
  /** Profile ids whose wipe throws. */
  readonly failing?: readonly string[];
}) {
  const wiped: string[] = [];
  const audit: Array<Record<string, unknown>> = [];
  const prisma = {
    user: { findFirst: async () => ({ id: 'user-1', telegramId: 42n, isBlocked: false }) },
    subscription: { findMany: async () => options.subscriptions },
    adminAuditLog: {
      create: async (args: { data: Record<string, unknown> }) => {
        audit.push(args.data);
        return args.data;
      },
    },
  };
  const remnawave = {
    deleteAllPanelUserDevices: async (ref: PanelUserRef) => {
      const id = refId(ref);
      wiped.push(id);
      if (options.failing?.includes(id) === true) throw new Error('panel refused');
      return { total: 0 };
    },
  };
  const service = new BulkUserOperationsService(
    prisma as never,
    { warn: () => undefined, info: () => undefined } as never,
    { deleteUser: async () => undefined } as never,
    { block: async () => undefined, unblock: async () => undefined } as never,
    { hasPermission: async () => true } as never,
    remnawave as never,
    { enqueue: async () => undefined } as never,
  );
  const run = () =>
    service.execute({
      userIds: ['user-1'],
      action: 'revoke_devices' as never,
      currentAdmin: ADMIN,
      requestMetadata: { requestId: null, remoteAddress: null, userAgent: null },
    });
  return { run, wiped, audit };
}

function liveRow(id: string, remnawaveId: string, secondRemnawaveId: string | null): Record<string, unknown> {
  return {
    id,
    status: SubscriptionStatus.ACTIVE,
    expiresAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
    remnawaveId,
    remnawavePanelId: Number(remnawaveId),
    remnawavePanelUsername: `rz_${id}`,
    secondRemnawaveId,
  };
}

describe('«Удалить устройства» in bulk on a subscription of two parts', () => {
  it('wipes the second profile with the first, and counts the subscription once', async () => {
    const { run, wiped, audit } = bulkService({
      subscriptions: [liveRow('two', '4711', '4712'), liveRow('one', '4720', null)],
    });

    const result = await run();

    assert.deepStrictEqual(wiped, ['4711', '4712', '4720']);
    assert.equal(result.succeeded, 1);
    // Two subscriptions, not three profiles: the second profile is part of its own.
    const recorded = audit[0]?.['metadata'] as { readonly profiles: number; readonly failed: number };
    assert.equal(recorded.profiles, 2);
    assert.equal(recorded.failed, 0);
  });

  it('reports the subscription as failed when its second profile kept its devices', async () => {
    const { run, wiped } = bulkService({
      subscriptions: [liveRow('two', '4711', '4712')],
      failing: ['4712'],
    });

    const result = await run();

    assert.deepStrictEqual(wiped, ['4711', '4712']);
    assert.equal(result.succeeded, 0);
    assert.equal(result.failed, 1);
    assert.match(String(result.items[0]?.message), /1 of 1 profiles failed/);
  });
});

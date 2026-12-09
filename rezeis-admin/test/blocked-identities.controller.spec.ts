import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BadRequestException } from '@nestjs/common';
import type { Request } from 'express';

import { AdminBlockedIdentitiesController } from '../src/modules/blocked-identities/controllers/admin-blocked-identities.controller';
import { BlocklistSyncSettingsError } from '../src/modules/blocked-identities/services/blocklist-sync.service';

/**
 * How a refused URL reaches the operator.
 *
 * The outbound policy refuses some URLs — a loopback address, a cloud
 * metadata service, a private range — and the service says so in a sentence
 * that names the reason. That sentence IS the refusal: it is what tells the
 * operator which URL was refused and why.
 *
 * It used to arrive as a 500 with an empty body. The reason was there, inside
 * the error the filter swallowed; the operator saw "Internal server error" and
 * went to the logs for an answer the panel already had. A URL the policy will
 * not accept is a wrong INPUT, so it is a 400, and the body carries the
 * sentence.
 */

const ADMIN = { id: 'admin-1' } as never;

const REQUEST = {
  headers: {},
  ip: '127.0.0.1',
  socket: { remoteAddress: '127.0.0.1' },
} as unknown as Request;

function buildController(
  updateSettings: () => Promise<{ readonly enabled: boolean; readonly url: string }>,
): AdminBlockedIdentitiesController {
  const prisma = {
    adminAuditLog: {
      create: async (): Promise<undefined> => undefined,
    },
  };
  return new AdminBlockedIdentitiesController(
    {} as never,
    { updateSettings } as never,
    prisma as never,
  );
}

describe('saving the sync settings', () => {
  it('answers a refused URL with 400 and the policy\'s own sentence', async () => {
    const controller = buildController(async () => {
      throw new BlocklistSyncSettingsError(
        'the blocklist URL was refused: the URL points at a loopback address (127.0.0.0/8)',
      );
    });

    await assert.rejects(
      () =>
        controller.updateSyncSettings(
          { url: 'http://127.0.0.1/list.txt' },
          ADMIN,
          REQUEST,
        ),
      (error: unknown) => {
        assert.ok(
          error instanceof BadRequestException,
          `expected a 400, got ${String(error)}`,
        );
        assert.equal((error as BadRequestException).getStatus(), 400);
        assert.match((error as BadRequestException).message, /loopback/);
        return true;
      },
    );
  });

  it('does not turn an unrelated failure into a 400', async () => {
    // The mapping is narrow on purpose: a panel that is broken is not the
    // same thing as an operator who typed a URL the policy refuses, and the
    // second must not hide the first.
    const controller = buildController(async () => {
      throw new Error('the database is on fire');
    });

    await assert.rejects(
      () =>
        controller.updateSyncSettings(
          { url: 'https://example.com/list.txt' },
          ADMIN,
          REQUEST,
        ),
      (error: unknown) => {
        assert.ok(
          !(error instanceof BadRequestException),
          'a broken panel is not a wrong input',
        );
        assert.match((error as Error).message, /on fire/);
        return true;
      },
    );
  });

  it('saves the settings and records what it saved', async () => {
    const audited: Array<Record<string, unknown>> = [];
    const prisma = {
      adminAuditLog: {
        create: async (args: { readonly data: Record<string, unknown> }): Promise<undefined> => {
          audited.push(args.data);
          return undefined;
        },
      },
    };
    const controller = new AdminBlockedIdentitiesController(
      {} as never,
      {
        updateSettings: async () => ({
          enabled: true,
          url: 'https://example.com/list.txt',
        }),
      } as never,
      prisma as never,
    );

    const settings = await controller.updateSyncSettings(
      { url: 'https://example.com/list.txt', enabled: true },
      ADMIN,
      REQUEST,
    );

    assert.equal(settings.url, 'https://example.com/list.txt');
    assert.equal(settings.enabled, true);
    assert.equal(audited.length, 1);
    assert.equal(audited[0]?.action, 'blocked_identity.sync_settings');
  });
});

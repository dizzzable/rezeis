import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { InternalUserEdgeService } from '../src/modules/internal-user/services/internal-user-edge.service';

/**
 * The subscriber's own light/dark choice — the one write they make about
 * THEMSELVES — and what the panel is allowed to store.
 *
 *   - `updateThemeMode` (B3): the choice lived in one browser's `localStorage`,
 *     so a second device went back to the operator's default. The column is
 *     plain text, so the service narrows the value itself — `light`/`dark` or
 *     nothing.
 *
 * The name is not here: the owner decided it stays Telegram-set, so the panel
 * no longer writes it from the cabinet.
 */

const STUB_SETTINGS = {
  getInternalPlatformPolicy: async () => ({ accessMode: 'PUBLIC' as const }),
};
const STUB_GUARD = { evaluate: () => null };

function fakeUser(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: 'cmphfcr6i007v01jg0lcu653h',
    telegramId: BigInt(1036459677),
    username: 'Frodmaker',
    name: 'Maylo',
    email: null,
    role: 'USER',
    language: 'RU',
    themeMode: null,
    personalDiscount: 0,
    purchaseDiscount: 0,
    points: 0,
    maxSubscriptions: 1,
    isBlocked: false,
    isBotBlocked: false,
    isRulesAccepted: false,
    onboardingCompletedAt: null,
    createdAt: now,
    updatedAt: now,
    lastSeenAt: null,
    webAccount: null,
    ...overrides,
  };
}

function buildService(prisma: Record<string, unknown>): InternalUserEdgeService {
  return new InternalUserEdgeService(
    prisma as never,
    STUB_SETTINGS as never,
    STUB_GUARD as never,
    { info: () => undefined } as never,
    { attachReferrerManually: async () => undefined } as never,
  );
}

describe('InternalUserEdgeService.updateThemeMode', () => {
  it('stores the choice on the user row and echoes it back in the session', async () => {
    const calls: Array<{ data?: { themeMode?: unknown } }> = [];
    const service = buildService({
      user: {
        update: async (args: { data: { themeMode: unknown } }) => {
          calls.push(args);
          return fakeUser({ themeMode: args.data.themeMode });
        },
      },
    });

    const session = await service.updateThemeMode('cmphfcr6i007v01jg0lcu653h', 'light');

    assert.deepStrictEqual(calls[0]?.data, { themeMode: 'light' });
    assert.equal(session.themeMode, 'light');
  });

  it('refuses anything but the two brightnesses it can render', async () => {
    let called = false;
    const service = buildService({
      user: {
        update: async () => {
          called = true;
          return fakeUser();
        },
      },
    });

    await assert.rejects(
      () => service.updateThemeMode('cmphfcr6i007v01jg0lcu653h', 'system'),
      (err: unknown) => err instanceof BadRequestException,
    );
    assert.equal(called, false);
  });

  it('reads an unreadable stored value as "never chosen"', async () => {
    const service = buildService({
      user: { update: async () => fakeUser({ themeMode: 'sepia' }) },
    });

    const session = await service.updateThemeMode('cmphfcr6i007v01jg0lcu653h', 'dark');

    assert.equal(session.themeMode, null);
  });

  it('maps a missing user to a 404', async () => {
    const service = buildService({
      user: {
        update: async () => {
          throw new Prisma.PrismaClientKnownRequestError('No record was found for an update.', {
            code: 'P2025',
            clientVersion: 'test',
          });
        },
      },
    });

    await assert.rejects(
      () => service.updateThemeMode('cmphfcr6i007v01jg0lcu653h', 'dark'),
      (err: unknown) => err instanceof NotFoundException,
    );
  });
});

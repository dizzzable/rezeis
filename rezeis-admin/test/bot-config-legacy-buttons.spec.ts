/**
 * Legacy main-menu buttons: `subscription` / `buy` / `promo` / `referrals` /
 * `profile` / `activity` were declared as `CALLBACK` buttons and no handler
 * answered them (completeness `cabinet-bot` A1/B3): a tap got «Меню обновилось»
 * instead of the page the button named, and «Карта бота» drew the edge red.
 *
 * The panel now points such a row at the cabinet page that does the job on the
 * next boot. Pinned here: every id maps to its page, and the UPDATE only matches
 * an untouched default row (`CALLBACK`, no target) so an operator's own action
 * survives. The bot's own copy of the mapping is `BUTTON_KIND_MAP` in
 * `reiwa/src/bot/widgets/main-keyboard.ts` (pinned by its own spec).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BotButtonAction } from '@prisma/client';

import { InternalBotConfigService } from '../src/modules/bot-config/services/internal-bot-config.service';

/** The ids older deployments carry, and the page each one meant. */
const LEGACY: ReadonlyArray<readonly [string, string]> = [
  ['subscription', '/subscription'],
  ['buy', '/plans'],
  ['promo', '/promo'],
  ['referrals', '/referrals'],
  ['profile', '/settings'],
  ['activity', '/activity'],
];

interface UpdateCall {
  readonly where: {
    readonly buttonId: string;
    readonly actionType: string;
    readonly actionTarget: null;
  };
  readonly data: { readonly actionType: string; readonly actionTarget: string };
}

function buildService(): { service: InternalBotConfigService; updates: UpdateCall[] } {
  const updates: UpdateCall[] = [];
  const prismaService = {
    settings: { findFirst: async () => null },
    botButton: {
      count: async () => 5,
      updateMany: async (args: UpdateCall) => {
        updates.push(args);
        return { count: 1 };
      },
    },
    botEmoji: { findUnique: async () => ({ id: 'present' }) },
    botText: {
      findUnique: async () => ({ id: 'present' }),
      updateMany: async () => ({ count: 0 }),
    },
  };
  const service = new InternalBotConfigService(
    prismaService as never,
    { listAll: async () => [] } as never,
    { listAll: async () => [] } as never,
    { listAll: async () => [] } as never,
    { getActive: async () => null } as never,
  );
  return { service, updates };
}

describe('legacy main-menu buttons', () => {
  it('points every legacy id at the cabinet page it always meant', async () => {
    const { service, updates } = buildService();
    await service.onApplicationBootstrap();

    assert.deepEqual(
      updates.map((call) => [call.where.buttonId, call.data.actionTarget]),
      LEGACY.map(([id, target]) => [id, target]),
    );
    for (const call of updates) {
      // The Mini App page, not a callback the bot has no handler for.
      assert.equal(call.data.actionType, BotButtonAction.WEBAPP);
      // …and only an untouched default row is rewritten: an operator who chose
      // another action, or typed a target, is left exactly as they set it.
      assert.equal(call.where.actionType, BotButtonAction.CALLBACK);
      assert.equal(call.where.actionTarget, null);
    }
  });

  it('runs once per process — a second boot writes nothing more', async () => {
    const { service, updates } = buildService();
    await service.onApplicationBootstrap();
    const written = updates.length;
    await service.onApplicationBootstrap();
    assert.equal(updates.length, written);
  });
});

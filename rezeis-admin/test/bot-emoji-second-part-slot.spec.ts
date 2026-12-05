import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BotEmojiStudioService } from '../src/modules/bot-config/services/bot-emoji-studio.service';
import { InternalBotConfigService } from '../src/modules/bot-config/services/internal-bot-config.service';
import { CODE_SLOT_USAGE } from '../src/modules/bot-config/utils/slot-usage.util';

/**
 * SUB_TRAFFIC_2 — the icon of the second traffic line in the bot's greeting.
 *
 * A subscription issued from a plan of two parts has two Remnawave profiles,
 * each with its own traffic, and reiwa prints a traffic line for each
 * (`buildPartTrafficLine`): the first under SUB_TRAFFIC, the second under an
 * icon of its own, so an operator can tell the lines apart and give each its
 * glyph and premium emoji. That takes a slot row in «Слоты эмодзи» — reiwa
 * reads the key from the payload either way, but a key with no row is one
 * nobody can edit.
 *
 * What is pinned: the row reaches an install that was seeded before the key
 * existed, the seed never rewrites what an operator set, the payload carries
 * the slot, and the studio says where the bot uses it.
 */

const SLOT = 'SUB_TRAFFIC_2';
const GLYPH = '🛡';

interface EmojiRow {
  readonly id: string;
  readonly key: string;
  readonly unicode: string;
  readonly tgEmojiId: string | null;
}

/**
 * An install whose emoji table holds `existing` and keeps what the seed adds
 * to it — the same door (`onApplicationBootstrap`, then `getConfig`) a real
 * boot and a real reiwa request go through.
 */
function buildInstall(existing: readonly EmojiRow[] = []) {
  const emojis: EmojiRow[] = [...existing];
  const created: string[] = [];
  const texts: Array<{ key: string; value: string; visible: boolean }> = [];
  const buttons: Array<Record<string, unknown>> = [];

  const prismaService = {
    settings: { findFirst: async () => null },
    botButton: { count: async () => buttons.length },
    botEmoji: {
      findUnique: async ({ where }: { where: { key: string } }) =>
        emojis.find((row) => row.key === where.key) ?? null,
    },
    botText: {
      findUnique: async ({ where }: { where: { key: string } }) =>
        texts.some((row) => row.key === where.key) ? { id: where.key } : null,
      updateMany: async () => ({ count: 0 }),
    },
  };

  const emojisService = {
    listAll: async () => [...emojis],
    create: async (input: { key: string; unicode: string; tgEmojiId: string | null }) => {
      const row: EmojiRow = { id: `seeded-${input.key}`, ...input };
      emojis.push(row);
      created.push(input.key);
      return row;
    },
  };

  const service = new InternalBotConfigService(
    prismaService as never,
    {
      listAll: async () => [...buttons],
      create: async (input: Record<string, unknown>) => {
        buttons.push(input);
        return input;
      },
    } as never,
    emojisService as never,
    {
      listAll: async () => [...texts],
      create: async (input: { key: string; value: string; visible: boolean }) => {
        texts.push({ key: input.key, value: input.value, visible: input.visible });
        return input;
      },
    } as never,
    { getActive: async () => null } as never,
  );

  return { service, emojis, created, emojisService };
}

/** Every slot a fresh install is seeded with, as the seed wrote it. */
async function seededSlots(): Promise<EmojiRow[]> {
  const fresh = buildInstall();
  await fresh.service.onApplicationBootstrap();
  return fresh.emojis;
}

describe('the emoji slot of the second traffic line', () => {
  it('is seeded on a fresh install with a glyph and no premium emoji', async () => {
    const install = buildInstall();
    await install.service.onApplicationBootstrap();

    const row = install.emojis.find((emoji) => emoji.key === SLOT);
    assert.deepEqual(row, { id: `seeded-${SLOT}`, key: SLOT, unicode: GLYPH, tgEmojiId: null });
    // reiwa puts a premium entity over the FIRST code point of the glyph
    // (`lineWithEmoji`): a glyph of two would leave half of itself outside it.
    assert.equal([...GLYPH].length, 1);

    const payload = await install.service.getConfig();
    assert.deepEqual(payload.botEmojis[SLOT], { unicode: GLYPH, tgEmojiId: null });
    // The flat id map is gone from the payload (completeness `cabinet-bot` C2);
    // the glyph-and-id pair above is the whole contract now.
    assert.equal('menuTextCustomEmojiIds' in payload, false);
  });

  it('reaches an install seeded before the slot existed, and touches nothing else there', async () => {
    // Such an install: every other slot, the first traffic line's as the
    // operator re-drew it.
    const before = (await seededSlots())
      .filter((emoji) => emoji.key !== SLOT)
      .map((emoji) => (emoji.key === 'SUB_TRAFFIC' ? { ...emoji, unicode: '📊', tgEmojiId: '777' } : emoji));
    const install = buildInstall(before);

    await install.service.onApplicationBootstrap();

    assert.deepEqual(install.created, [SLOT]);
    assert.deepEqual(install.emojis.slice(0, before.length), before);
    const payload = await install.service.getConfig();
    assert.deepEqual(payload.botEmojis[SLOT], { unicode: GLYPH, tgEmojiId: null });
    assert.deepEqual(payload.botEmojis['SUB_TRAFFIC'], { unicode: '📊', tgEmojiId: '777' });
  });

  it('keeps the glyph and the premium emoji an operator gave it', async () => {
    const own: EmojiRow = { id: 'own', key: SLOT, unicode: '🚀', tgEmojiId: '5251203410396458957' };
    const install = buildInstall([...(await seededSlots()).filter((emoji) => emoji.key !== SLOT), own]);

    await install.service.onApplicationBootstrap();

    assert.deepEqual(install.created, []);
    const payload = await install.service.getConfig();
    assert.deepEqual(payload.botEmojis[SLOT], { unicode: '🚀', tgEmojiId: '5251203410396458957' });
    // `botEmojis` carries the premium id; the removed flat map used to repeat it.
    assert.equal(payload.botEmojis[SLOT].tgEmojiId, '5251203410396458957');
  });

  it('is used where the first line’s is — the studio says so on its row', async () => {
    assert.deepEqual(CODE_SLOT_USAGE[SLOT], CODE_SLOT_USAGE['SUB_TRAFFIC']);

    const install = buildInstall();
    await install.service.onApplicationBootstrap();
    const studio = new BotEmojiStudioService(
      { settings: { findFirst: async () => null } } as never,
      install.emojisService as never,
      { listAll: async () => [] } as never,
      // The studio also scans the active flow's screen texts; this case has no
      // flow, so an empty one keeps the slot's usage to the code sites.
      { getActive: async () => ({ screens: [] }) } as never,
    );

    const slot = (await studio.getStudio()).slots.find((entry) => entry.key === SLOT);
    assert.deepEqual(slot, {
      id: `seeded-${SLOT}`,
      key: SLOT,
      unicode: GLYPH,
      tgEmojiId: null,
      premiumPreview: null,
      usedIn: ['welcome.mini-profile'],
    });
  });
});

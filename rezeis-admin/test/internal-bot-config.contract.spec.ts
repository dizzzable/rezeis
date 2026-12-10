import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  BotButtonAction,
  BotButtonStyle,
  BotFlowButtonAction,
  BotFlowButtonStyle,
  BotFlowMediaType,
  BotFlowParseMode,
  BotFlowStatus,
} from '@prisma/client';

import { InternalBotConfigService } from '../src/modules/bot-config/services/internal-bot-config.service';

/**
 * Byte-parity guard for the `GET /api/internal/bot-config` contract (spec
 * Requirement 8). The bot-studio redesign (Waves 1–4) touched notification
 * templates, broadcasts and the read-only bot-map — NONE of which feed this
 * payload. This test pins the composed shape reiwa consumes so any accidental
 * drift in the contract fails loudly.
 *
 * We seed deterministic operator rows (one menu button, one emoji, one text +
 * its EN sibling, one published flow screen + button) and assert the mapped
 * payload exactly, plus the invariant entry shapes that reiwa depends on.
 */

const EXPECTED_TOP_LEVEL_KEYS = [
  'botEmojiOwnerHasPremium',
  'botEmojis',
  'buttons',
  'customEmojis',
  'features',
  'menuButton',
  'profile',
  'screens',
  'screensVersion',
  'systemButtonIcons',
  'systemButtonStyles',
  'translations',
  'visual',
] as const;

function buildService(
  extraTexts: ReadonlyArray<{ key: string; value: string; visible: boolean }> = [],
) {
  const button = {
    buttonId: 'webapp',
    label: 'Открыть приложение',
    visible: true,
    orderIndex: 0,
    style: BotButtonStyle.PRIMARY,
    onePerRow: true,
    iconCustomEmojiId: '5276127848644503161',
    actionType: BotButtonAction.WEBAPP,
    actionTarget: null,
  };
  const emoji = { key: 'CUSTOM_SLOT', unicode: '✨', tgEmojiId: '111222333' };
  const texts = [
    { key: 'profile.subscription', value: 'Подписка', visible: true },
    { key: 'profile.subscription@en', value: 'Subscription', visible: true },
    ...extraTexts,
  ];
  const flow = {
    id: 'flow-1',
    version: 3,
    status: BotFlowStatus.PUBLISHED,
    screens: [
      {
        id: 'screen-1',
        shortId: 'root',
        name: 'Главное',
        textRu: 'Привет',
        textEn: 'Hi',
        parseMode: BotFlowParseMode.HTML,
        mediaType: BotFlowMediaType.PHOTO,
        mediaFileId: 'file-1',
        mediaUrl: null,
        isRoot: true,
        buttons: [
          {
            id: 'btn-1',
            labelRu: 'Дальше',
            labelEn: 'Next',
            row: 0,
            col: 0,
            actionType: BotFlowButtonAction.NAVIGATE,
            targetScreenId: 'next',
            url: null,
            webAppUrl: null,
            callbackAction: null,
            style: BotFlowButtonStyle.PRIMARY,
            iconCustomEmojiId: null,
          },
        ],
      },
    ],
  };

  const prismaService = {
    settings: { findFirst: () => Promise.resolve(null) },
    botButton: { count: async () => 1 },
    botEmoji: { findUnique: async () => ({ id: 'seeded' }) },
    botText: { findUnique: async () => ({ id: 'seeded' }) },
  };

  const service = new InternalBotConfigService(
    prismaService as never,
    { listAll: async () => [button] } as never,
    { listAll: async () => [emoji] } as never,
    { listAll: async () => texts } as never,
    { getActive: async () => flow } as never,
  );
  return { service, emoji };
}

describe('internal bot-config contract (byte-parity)', () => {
  it('exposes exactly the documented top-level keys', async () => {
    const { service } = buildService();
    const payload = await service.getConfig();
    assert.deepStrictEqual(Object.keys(payload).sort(), [...EXPECTED_TOP_LEVEL_KEYS]);
  });

  it('maps a menu button to the exact reiwa shape', async () => {
    const { service } = buildService();
    const payload = await service.getConfig();
    assert.deepStrictEqual(payload.buttons, [
      {
        id: 'webapp',
        emoji: '',
        label: 'Открыть приложение',
        visible: true,
        order: 0,
        style: 'primary',
        onePerRow: true,
        iconCustomEmojiId: '5276127848644503161',
        actionType: 'webapp',
        actionTarget: null,
      },
    ]);
  });

  it('maps a published flow screen + button to the exact reiwa shape', async () => {
    const { service } = buildService();
    const payload = await service.getConfig();
    assert.deepStrictEqual(payload.screens, [
      {
        id: 'screen-1',
        shortId: 'root',
        name: 'Главное',
        textRu: 'Привет',
        textEn: 'Hi',
        parseMode: 'html',
        mediaType: 'photo',
        mediaFileId: 'file-1',
        mediaUrl: null,
        isRoot: true,
        buttons: [
          {
            id: 'btn-1',
            labelRu: 'Дальше',
            labelEn: 'Next',
            row: 0,
            col: 0,
            action: 'navigate',
            targetShortId: 'next',
            url: null,
            webAppUrl: null,
            callbackAction: null,
            style: 'primary',
            iconCustomEmojiId: null,
          },
        ],
      },
    ]);
    assert.equal(payload.screensVersion, 'flow-1:3:PUBLISHED');
  });

  it('delivers every screen banner kind the panel can save: photo, animation (GIF), video', async () => {
    // The owner's rule (05.12.2026): the bot supports GIF, video and photo, on
    // screens as well as in broadcasts. The panel saves these three
    // (`SCREEN_BANNER_MEDIA_TYPES`, `detectScreenMedia`); this asserts the bot
    // gets each one in its own payload, with the URL.
    const screenshot = (
      id: string,
      shortId: string,
      mediaType: BotFlowMediaType,
      mediaUrl: string,
    ) => ({
      id,
      shortId,
      name: shortId,
      textRu: '',
      textEn: '',
      parseMode: BotFlowParseMode.HTML,
      mediaType,
      mediaFileId: null,
      mediaUrl,
      isRoot: false,
      buttons: [],
    });
    const flow = {
      id: 'flow-media',
      version: 4,
      status: BotFlowStatus.PUBLISHED,
      screens: [
        screenshot('s-photo', 'photo', BotFlowMediaType.PHOTO, '/uploads/bot-flow/photo.png'),
        screenshot('s-gif', 'gif', BotFlowMediaType.ANIMATION, '/uploads/bot-flow/gif.gif'),
        screenshot('s-video', 'video', BotFlowMediaType.VIDEO, '/uploads/bot-flow/video.mp4'),
      ],
    };
    const service = new InternalBotConfigService(
      {
        settings: { findFirst: () => Promise.resolve(null) },
        botButton: { count: async () => 0 },
        botEmoji: { findUnique: async () => null },
        botText: { findUnique: async () => null },
      } as never,
      { listAll: async () => [] } as never,
      { listAll: async () => [] } as never,
      { listAll: async () => [] } as never,
      { getActive: async () => flow } as never,
    );

    const payload = await service.getConfig();
    assert.deepStrictEqual(
      payload.screens.map((screen) => ({ mediaType: screen.mediaType, mediaUrl: screen.mediaUrl })),
      [
        { mediaType: 'photo', mediaUrl: '/uploads/bot-flow/photo.png' },
        { mediaType: 'animation', mediaUrl: '/uploads/bot-flow/gif.gif' },
        { mediaType: 'video', mediaUrl: '/uploads/bot-flow/video.mp4' },
      ],
    );
  });

  it('projects the @en text sibling into a `.en` translation key', async () => {
    const { service } = buildService();
    const payload = await service.getConfig();
    assert.equal(payload.translations['profile.subscription'], 'Подписка');
    assert.equal(payload.translations['profile.subscription.en'], 'Subscription');
  });

  it('keeps every botEmojis entry to the { unicode, tgEmojiId } shape', async () => {
    const { service, emoji } = buildService();
    const payload = await service.getConfig();
    for (const entry of Object.values(payload.botEmojis)) {
      assert.deepStrictEqual(Object.keys(entry).sort(), ['tgEmojiId', 'unicode']);
    }
    assert.deepStrictEqual(payload.botEmojis[emoji.key], {
      unicode: '✨',
      tgEmojiId: '111222333',
    });
    // The flat `menuTextCustomEmojiIds` projection was removed on 06.12.2026:
    // nothing in reiwa read it, and `botEmojis` already carries the same id
    // (completeness `cabinet-bot` C2).
    assert.equal('menuTextCustomEmojiIds' in payload, false);
  });

  it('keeps visual + features + customEmojis defaults stable', async () => {
    const { service } = buildService();
    const payload = await service.getConfig();
    assert.equal(payload.botEmojiOwnerHasPremium, true);
    assert.deepStrictEqual(payload.customEmojis, {});
    // Only the flags reiwa reads are in the payload; the four constants nobody
    // read were removed on 06.12.2026 (completeness `cabinet-bot` C2).
    // `renewButtonEnabled` joined them on 10.12.2026, when «Продлить» got the
    // switch «Карта бота» was missing — it is read by `start.ts` through
    // `resolveRenewButton`, which is what earns it a place here.
    assert.deepStrictEqual(Object.keys(payload.features).sort(), [
      'miniAppEnabled',
      'referralsEnabled',
      'renewButtonEnabled',
    ]);
    // The visual block was NOT pinned by key before, which is how two dead
    // fields (`botDescription`, `channelUsername`) survived unread in it for as
    // long as they did — and how their removal passed this "byte-parity" guard
    // without a word. Pinned now, so the next addition or removal has to be
    // deliberate.
    assert.deepStrictEqual(Object.keys(payload.visual).sort(), [
      'bannerApplyAll',
      'bannerUrl',
      'subscriptionInfoFormat',
      'supportUsername',
      'welcomeMessage',
      'welcomeMessageEn',
    ]);
    assert.equal(payload.visual.subscriptionInfoFormat, 'full');
    // Additive `bannerApplyAll` flag (W3b-4): default false when the
    // `bot.banner_apply_all` text row is absent.
    assert.equal(payload.visual.bannerApplyAll, false);
    // Additive `systemButtonIcons` map (PW4): empty when no
    // `bot.sysbtn_icon.*` rows are configured.
    assert.deepStrictEqual(payload.systemButtonIcons, {});
    // The colour sibling (10.12.2026): empty when no `bot.sysbtn_style.*` rows
    // are configured, and then every system button keeps the colour reiwa
    // draws into it.
    assert.deepStrictEqual(payload.systemButtonStyles, {});
  });
});

/**
 * The settings the bot card writes.
 *
 * All of them are `visible: false` `BotText` rows, so the cases that matter are
 * the ones where a row is ABSENT — the state of every install that has never
 * opened the bot card, which is almost all of them.
 */
describe('operator-managed bot settings', () => {
  it('defaults the flags that shipped enabled to ON, and «Продлить» to OFF', async () => {
    // Reading a missing row as `false` would switch the invite screen and the
    // Mini App button off across every existing install on the update that
    // shipped these switches. The reader keeps the constant instead.
    const { service } = buildService();
    const payload = await service.getConfig();
    assert.equal(payload.features.referralsEnabled, true);
    assert.equal(payload.features.miniAppEnabled, true);
    // «Продлить» is the opposite case, and deliberately so (owner's decision,
    // 10.12.2026): no customer saw this button before it existed, and the
    // cabinet's own button already leads to /renew. An upgrade must not put it
    // on anybody's screen — an operator turns it on in «Карта бота».
    assert.equal(payload.features.renewButtonEnabled, false);
  });

  it('honours an explicit value, and only for the flags reiwa reads', async () => {
    const { service } = buildService([
      { key: 'bot.feature.referrals', value: 'false', visible: false },
      { key: 'bot.feature.mini_app', value: 'FALSE', visible: false },
      // The reverse direction matters too: this one is OFF by default, so the
      // switch's «on» has to survive.
      { key: 'bot.feature.renew_button', value: ' TRUE ', visible: false },
    ]);
    const payload = await service.getConfig();
    assert.equal(payload.features.referralsEnabled, false);
    // Case-insensitive: the switch writes lowercase, but a row edited by hand
    // through the texts table can carry anything.
    assert.equal(payload.features.miniAppEnabled, false);
    assert.equal(payload.features.renewButtonEnabled, true);
    // The four dead flags are gone from the payload entirely (06.12.2026).
    assert.deepEqual(Object.keys(payload.features).sort(), [
      'miniAppEnabled',
      'referralsEnabled',
      'renewButtonEnabled',
    ]);
  });

  it('ignores a value that is neither true nor false', async () => {
    // A hand-edited row with junk in it must not read as "off": a typo would
    // then disable a feature silently.
    const { service } = buildService([
      { key: 'bot.feature.referrals', value: 'da', visible: false },
    ]);
    const payload = await service.getConfig();
    assert.equal(payload.features.referralsEnabled, true);
  });

  it('ships the operator’s system-button colours, and ignores a value Telegram would refuse', async () => {
    // The colour sibling of the icon map: «Продлить» is the first system button
    // with one, because it was the first one the map could not edit at all.
    const { service } = buildService([
      { key: 'bot.sysbtn_style.renew', value: 'SUCCESS', visible: false },
      // A hand-edited row is not trusted: the switch only writes the four, and
      // anything else must fall back to the bot’s own colour rather than reach
      // Telegram as a style it rejects.
      { key: 'bot.sysbtn_style.back', value: 'TURQUOISE', visible: false },
      { key: 'bot.sysbtn_style.rules_open', value: 'danger', visible: false },
    ]);
    const payload = await service.getConfig();
    assert.deepStrictEqual(payload.systemButtonStyles, {
      renew: 'SUCCESS',
      // Case folded, because the panel writes capitals and an operator may not.
      rules_open: 'DANGER',
    });
  });

  it('passes the support handle through trimmed, and never as undefined', async () => {    // reiwa calls `.replace()` on this directly. An absent row has to arrive as
    // an empty string, not as `undefined`, or `/start` throws for everyone.
    const absent = await buildService().service.getConfig();
    assert.equal(absent.visual.supportUsername, '');

    const { service } = buildService([
      { key: 'bot.support_username', value: '  @rezeis_help  ', visible: false },
    ]);
    const payload = await service.getConfig();
    assert.equal(payload.visual.supportUsername, '@rezeis_help');
  });

  it('reports the Telegram profile as empty strings when unset', async () => {
    // Empty means "leave what Telegram already has" on the reiwa side. Sending
    // `null`, or omitting the field, would make that decision ambiguous there.
    const { service } = buildService();
    const payload = await service.getConfig();
    assert.deepStrictEqual(payload.profile, {
      name: '',
      description: '',
      shortDescription: '',
      nameEn: '',
      descriptionEn: '',
      shortDescriptionEn: '',
    });
  });

  it('carries the profile the operator wrote', async () => {
    const { service } = buildService([
      { key: 'bot.profile.name', value: 'Rezeis VPN', visible: false },
      { key: 'bot.profile.description', value: 'Быстрый VPN', visible: false },
      { key: 'bot.profile.short_description', value: 'VPN', visible: false },
    ]);
    const payload = await service.getConfig();
    assert.deepStrictEqual(payload.profile, {
      name: 'Rezeis VPN',
      description: 'Быстрый VPN',
      shortDescription: 'VPN',
      nameEn: '',
      descriptionEn: '',
      shortDescriptionEn: '',
    });
  });

  it('reads the English variants out of the @en sibling rows', async () => {
    // The sibling arrives as a SEPARATE row keyed `<key>@en`, which `mapTexts`
    // projects to a `.en` suffix in the map. Reading the row key here instead
    // of the projected one would find nothing and silently ship an empty
    // English profile — the failure has no error, only a Russian name shown
    // to English users.
    const { service } = buildService([
      { key: 'bot.profile.name', value: 'Резеис', visible: false },
      { key: 'bot.profile.name@en', value: 'Rezeis', visible: false },
      { key: 'bot.profile.short_description@en', value: 'Fast VPN', visible: false },
    ]);
    const payload = await service.getConfig();
    assert.equal(payload.profile.name, 'Резеис');
    assert.equal(payload.profile.nameEn, 'Rezeis');
    assert.equal(payload.profile.shortDescriptionEn, 'Fast VPN');
    // No English description was written, and an absent variant must stay
    // empty rather than inheriting the default: reiwa reads empty as "no
    // dedicated English version", which is what Telegram already does.
    assert.equal(payload.profile.descriptionEn, '');
  });

  it('defaults the menu button to the command list', async () => {
    // Telegram’s own default. An install that never touched this must not have
    // its button repointed by an update.
    const { service } = buildService();
    assert.deepStrictEqual((await service.getConfig()).menuButton, {
      kind: 'commands',
      text: '',
    });
  });

  it('carries the Mini App menu button and its label', async () => {
    const { service } = buildService([
      { key: 'bot.menu_button', value: 'web_app', visible: false },
      { key: 'bot.menu_button_text', value: '  Кабинет  ', visible: false },
    ]);
    assert.deepStrictEqual((await service.getConfig()).menuButton, {
      kind: 'web_app',
      text: 'Кабинет',
    });
  });

  it('reads any unrecognised menu-button value as the command list', async () => {
    // A hand-edited row with junk in it must not produce a third state reiwa
    // has no branch for.
    const { service } = buildService([
      { key: 'bot.menu_button', value: 'webapp', visible: false },
    ]);
    assert.equal((await service.getConfig()).menuButton.kind, 'commands');
  });

  it('keeps every config row out of the translations map', async () => {
    // These rows are written `visible: false` precisely so they never reach the
    // i18n layer. A leaked row would become an operator "translation"
    // overriding whatever key of the same name the bot resolves.
    const { service } = buildService([
      { key: 'bot.support_username', value: '@rezeis_help', visible: false },
      { key: 'bot.profile.name', value: 'Rezeis VPN', visible: false },
    ]);
    const payload = await service.getConfig();
    assert.equal(payload.translations['bot.support_username'], undefined);
    assert.equal(payload.translations['bot.profile.name'], undefined);
  });
});

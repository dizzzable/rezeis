/**
 * What the emoji slots the bot reads in code are for.
 *
 * A slot is a bare key — SUB_TRAFFIC, TRAFFIC_WARN — and «Слоты эмодзи» said
 * of it only where the bot uses it (`welcome.mini-profile`): one answer for
 * every line of the greeting's mini-profile. SUB_TRAFFIC_2 — the icon of the
 * second traffic line, which a subscription from a plan of two parts has —
 * made that too little: two rows read alike, and nothing said which line each
 * of them draws.
 *
 * A name is given only to a slot reiwa is known to read
 * (`bot-message/message-builder.ts`): a name on a slot nothing reads would
 * send an operator to edit what changes nothing. A slot without one shows its
 * key alone, as every slot did.
 *
 * The words are in the core dictionary (`emojiPacksPage.studio.slotNames`),
 * not in a page's bundle: «Слоты эмодзи» and «Карта бота» both show them.
 */
export interface BotEmojiSlotName {
  /** i18n key of the name. */
  readonly nameKey: string
  /** The name in English, for a render that beats the dictionary. */
  readonly defaultName: string
}

const NAMES = 'emojiPacksPage.studio.slotNames'

const SLOT_NAMES: ReadonlyMap<string, BotEmojiSlotName> = new Map(
  (
    [
      ['SUB_PROFILE', 'Subscription name'],
      ['SUB_DEVICES', 'Devices'],
      ['SUB_TRAFFIC', 'Traffic; for a plan of two parts, the first part’s traffic'],
      ['SUB_TRAFFIC_2', 'Traffic of the plan’s second part'],
      ['SUB_EXPIRY', 'Expiry date'],
      ['TRAFFIC_OK', 'Dot in a traffic line: under 80% used, or unlimited'],
      ['TRAFFIC_WARN', 'Dot in a traffic line: 80% used or more'],
      ['TRAFFIC_FULL', 'Dot in a traffic line: the limit is spent'],
      // The «Продлить» button on the bot's main menu (`resolveRenewButton`,
      // reiwa `bot/widgets/renew-button.ts`) — the glyph every other button of
      // the bot takes from a slot.
      ['RENEW', 'The «Renew subscription» button on the main menu'],
    ] as const
  ).map(([key, defaultName]) => [key, { nameKey: `${NAMES}.${key}`, defaultName }]),
)

/** The name of a slot, or `null` for a slot that has none. */
export function botEmojiSlotName(key: string): BotEmojiSlotName | null {
  return SLOT_NAMES.get(key) ?? null
}

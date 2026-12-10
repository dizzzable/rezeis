/** Types for the Bot Flow Editor feature. */

export type BotFlowButtonAction = 'NAVIGATE' | 'URL' | 'WEBAPP' | 'CALLBACK' | 'BACK' | 'START_OVER' | 'SUPPORT_URL'
export type BotFlowButtonStyle = 'PRIMARY' | 'SUCCESS' | 'DANGER' | 'DEFAULT'
// `MARKDOWN` was dropped on 06.12.2026: reiwa rendered it as plain text, so the
// picker never offered it and the server no longer stores it (completeness
// `cabinet-bot` B2). The screen editor's `PARSE_MODES` is the remaining pair.
export type BotFlowParseMode = 'HTML' | 'PLAIN'
export type BotFlowMediaType = 'PHOTO' | 'VIDEO' | 'DOCUMENT' | 'ANIMATION'
export type BotFlowStatus = 'DRAFT' | 'PUBLISHED' | 'ARCHIVED'

export interface BotFlowButton {
  id: string
  screenId: string
  labelRu: string
  labelEn: string
  row: number
  col: number
  actionType: BotFlowButtonAction
  targetScreenId: string | null
  url: string | null
  webAppUrl: string | null
  callbackAction: string | null
  style: BotFlowButtonStyle
  iconCustomEmojiId: string | null
}

export interface BotFlowScreen {
  id: string
  shortId: string
  flowId: string
  name: string
  textRu: string
  textEn: string
  parseMode: BotFlowParseMode
  mediaType: BotFlowMediaType | null
  mediaFileId: string | null
  mediaUrl: string | null
  positionX: number
  positionY: number
  isRoot: boolean
  buttons: BotFlowButton[]
}

export interface BotFlow {
  id: string
  name: string
  version: number
  status: BotFlowStatus
  layoutData: Record<string, unknown> | null
  publishedAt: string | null
  screens: BotFlowScreen[]
}

/** React Flow node data for a bot screen. */
export interface BotScreenNodeData extends Record<string, unknown> {
  shortId: string
  name: string
  textRu: string
  textEn: string
  parseMode: BotFlowParseMode
  mediaType: BotFlowMediaType | null
  mediaUrl: string | null
  isRoot: boolean
  buttons: BotFlowButton[][]  // grouped by row
  /**
   * Read-only preview of buttons reiwa injects at runtime (not stored in
   * `bot_flow_buttons`): the per-screen system buttons of built-in screens
   * (invite / rules / help) and the auto "◀️ В меню" row added to any screen
   * with no buttons. Rendered as muted chips so the operator sees the full
   * keyboard; the `isBack` chip anchors a dashed edge to the root screen.
   */
  systemButtons?: readonly SystemButtonPreview[]
}

/**
 * One runtime-injected system button, as the canvas chip AND the inspector
 * card show it — both read the same `computeSystemButtons` list.
 */
export interface SystemButtonPreview {
  readonly key: string
  /** i18n key for the chip label. */
  readonly labelKey: string
  /** True for the "back to menu" button — anchors the dashed edge to root. */
  readonly isBack: boolean
  /**
   * The slot of `renderSystemButton(label, '<iconKey>', …)` in reiwa — the
   * premium icon stored as `bot.sysbtn_icon.<iconKey>`. Absent where the bot
   * reads no such slot: a picker there would save an icon nobody sees.
   */
  readonly iconKey?: string
  /** The bot text key reiwa reads the caption from. */
  readonly textKey?: string
  /** i18n key saying when the bot shows the button; absent when it always does. */
  readonly conditionKey?: string
  /**
   * The `bot.feature.*` `BotText` row reiwa reads to decide whether this button
   * exists at all. Present only where the bot really reads a flag for it — a
   * switch on a button with no reader would be a control that saves nothing
   * (owner's rule, 10.12.2026: every button is editable from «Карта бота»).
   */
  readonly featureKey?: string
  /** i18n key of the sentence saying what turning it off hides. */
  readonly disableHintKey?: string
  /**
   * What an ABSENT `featureKey` row means for this button. Absent → `true`,
   * which suits a button that shipped before its switch. «Продлить» is `false`:
   * no customer saw it before it existed, so an upgrade must not add it.
   */
  readonly enabledByDefault?: boolean
  /**
   * The system-button id its COLOUR is stored under (`bot.sysbtn_style.<key>`),
   * when reiwa reads one for it. The same id the icon slot uses, and the one
   * `renderSystemButton` / `resolveSystemButtonStyle` match on.
   */
  readonly styleKey?: string
  /** i18n key of the colour the bot draws when the operator picks nothing. */
  readonly styleDefaultHintKey?: string
}

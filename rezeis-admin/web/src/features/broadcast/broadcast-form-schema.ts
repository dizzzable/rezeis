import { z } from 'zod'

export const BROADCAST_AUDIENCES = ['ALL', 'ACTIVE_SUBSCRIBERS', 'UNSUBSCRIBED', 'EXPIRED', 'TRIAL'] as const
export const BROADCAST_MEDIA_TYPES = ['none', 'photo', 'video'] as const
export const BROADCAST_MEDIA_SOURCE_MODES = ['upload', 'url', 'fileId'] as const
/**
 * The caption format the compose form offers.
 *
 * `HTML` is first and is the default: the form's own hint promises
 * `<b>`/`<i>`/`<a>`, and a caption written with them used to arrive with the
 * tags printed literally because the form never told the server a format.
 * `none` is a real choice, not a fallback — Telegram refuses an HTML message
 * it cannot parse, once per recipient, so copy with a bare `<` or `&` must be
 * sendable unformatted.
 */
export const BROADCAST_PARSE_MODES = ['HTML', 'none'] as const

export interface BroadcastFormDraft {
  readonly audience: string
  readonly title: string
  readonly text: string
  readonly promoCode: string
  readonly mediaType: 'none' | 'photo' | 'video'
  readonly mediaSourceMode: 'upload' | 'url' | 'fileId'
  readonly mediaValue: string
  /**
   * The panel's upload copy (`/uploads/broadcast/<file>`) that belongs to
   * `mediaValue` — what the cabinet feed and the letter show. '' when the media
   * is a link or a hand-typed file id, or there is none.
   */
  readonly mediaUrl: string
  readonly mediaKind: '' | 'image' | 'video' | 'animation'
  /** The caption format: `HTML` or `none` (see `BROADCAST_PARSE_MODES`). */
  readonly mediaParseMode: 'HTML' | 'none'
  readonly emailEnabled: boolean
  readonly telegramChannelChatId: string
  /** «Кнопка «Меню» под постом». */
  readonly menuButton: boolean
}

export interface BroadcastCreateRequest {
  readonly audience: (typeof BROADCAST_AUDIENCES)[number]
  readonly promoCode?: string
  readonly payload: {
    readonly title?: string
    readonly text?: string
    readonly mediaType: 'none' | 'photo' | 'video'
    readonly mediaFileId?: string
    readonly mediaUrl?: string
    readonly mediaKind?: '' | 'image' | 'video' | 'animation'
    readonly parseMode?: 'HTML' | 'none'
    readonly emailEnabled?: boolean
    readonly telegramChannelChatId?: string
    readonly menuButton?: boolean
  }
}

export interface BroadcastFormValidationMessages {
  readonly audienceInvalid: string
  readonly titleTooLong: string
  readonly textRequired: string
  readonly textTooLong: string
  readonly promoCodeTooLong: string
  readonly promoCodeInvalid: string
  readonly mediaTypeInvalid: string
  readonly mediaRequired: string
  readonly mediaTooLong: string
  readonly mediaUrlInvalid: string
  readonly mediaFileIdInvalid: string
  readonly telegramChannelChatIdInvalid: string
  readonly captionTooLong: string
}

/**
 * Telegram's caption limit for a photo or video — a quarter of what a plain
 * message allows. Mirrors `TELEGRAM_CAPTION_LIMIT` on the API, which refuses
 * the same payload; this copy is only so the operator hears it while typing
 * rather than after pressing send.
 */
export const TELEGRAM_CAPTION_LIMIT = 1024

const PROMO_CODE_PATTERN = /^[A-Z0-9._-]+$/
// Telegram chat ids: numeric (incl. negative supergroup/channel ids like
// -1001234567890) or an @username (5-32 chars, letters/digits/underscore).
const TELEGRAM_CHAT_ID_PATTERN = /^(-?\d+|@[A-Za-z0-9_]{5,32})$/

export function createBroadcastFormSchema(messages: BroadcastFormValidationMessages) {
  return z
    .object({
      audience: z.enum(BROADCAST_AUDIENCES, { error: messages.audienceInvalid }),
      title: z.string().trim().max(128, messages.titleTooLong),
      text: z.string().trim().max(4096, messages.textTooLong),
      promoCode: z.string().trim().max(64, messages.promoCodeTooLong),
      mediaType: z.enum(BROADCAST_MEDIA_TYPES, { error: messages.mediaTypeInvalid }),
      mediaSourceMode: z.enum(BROADCAST_MEDIA_SOURCE_MODES),
      mediaValue: z.string().trim().max(256, messages.mediaTooLong),
      mediaUrl: z.string().trim().max(256),
      mediaKind: z.enum(['', 'image', 'video', 'animation']),
      mediaParseMode: z.enum(BROADCAST_PARSE_MODES),
      emailEnabled: z.boolean(),
      telegramChannelChatId: z.string().trim().max(64),
      menuButton: z.boolean(),
    })
    .superRefine((values, ctx) => {
      const hasText = values.text.trim().length > 0

      const promo = values.promoCode.trim().toUpperCase()
      if (promo.length > 0 && !PROMO_CODE_PATTERN.test(promo)) {
        ctx.addIssue({ code: 'custom', path: ['promoCode'], message: messages.promoCodeInvalid })
      }

      const channelChatId = values.telegramChannelChatId.trim()
      if (channelChatId.length > 0 && !TELEGRAM_CHAT_ID_PATTERN.test(channelChatId)) {
        ctx.addIssue({
          code: 'custom',
          path: ['telegramChannelChatId'],
          message: messages.telegramChannelChatIdInvalid,
        })
      }

      if (values.mediaType === 'none') {
        if (!hasText) {
          ctx.addIssue({ code: 'custom', path: ['text'], message: messages.textRequired })
        }
        return
      }

      // Attached to media the text is a CAPTION, and Telegram takes a quarter
      // as much. Over the limit it refuses the send once per recipient, so the
      // panel filled with hundreds of delivery failures that were really one
      // caption that was too long.
      const title = values.title.trim()
      const captionLength = (title.length > 0 ? title.length + 2 : 0) + values.text.length
      if (captionLength > TELEGRAM_CAPTION_LIMIT) {
        ctx.addIssue({
          code: 'custom',
          path: ['text'],
          message: messages.captionTooLong.replace('{{count}}', String(captionLength)),
        })
      }

      const mediaValue = values.mediaValue.trim()
      if (mediaValue.length === 0) {
        ctx.addIssue({ code: 'custom', path: ['mediaValue'], message: messages.mediaRequired })
        return
      }

      if (values.mediaSourceMode === 'url') {
        if (!isHttpUrl(mediaValue)) {
          ctx.addIssue({ code: 'custom', path: ['mediaValue'], message: messages.mediaUrlInvalid })
        }
        return
      }

      if (/\s/.test(mediaValue)) {
        ctx.addIssue({ code: 'custom', path: ['mediaValue'], message: messages.mediaFileIdInvalid })
      }
    })
    .transform((values): BroadcastCreateRequest => {
      const title = values.title.trim()
      const text = values.text.trim()
      const promoCode = values.promoCode.trim().toUpperCase()
      const mediaValue = values.mediaValue.trim()
      const channelChatId = values.telegramChannelChatId.trim()
      // ── EVERY KEY, ALWAYS ────────────────────────────────────────────
      //
      // This body is used for CREATE and for PATCH, and the update merges only
      // the keys it is given. Omitting an empty field therefore meant "keep
      // whatever is stored", so switching the email channel OFF, clearing the
      // channel id, removing the promo tag or blanking the title all reported
      // success and shipped the old value — the operator turned email off and
      // every recipient with an address was still mailed.
      //
      // An explicit empty value is how each of these is cleared: the update DTO
      // documents `promoCode: ''` for exactly that, and `mergePayload` writes
      // whatever key it receives.
      const payload: BroadcastCreateRequest['payload'] = {
        mediaType: values.mediaType,
        title,
        text,
        mediaFileId: values.mediaType !== 'none' ? mediaValue : '',
        // Cleared with the media, like the file id: a stale copy would put an
        // earlier picture into the feed and the letter.
        mediaUrl: values.mediaType !== 'none' ? values.mediaUrl.trim() : '',
        mediaKind: values.mediaType !== 'none' && values.mediaUrl.trim().length > 0 ? values.mediaKind : '',
        // Sent every time, like every other key: an absent mode leaves the
        // stored value, and the operator's choice must win over it.
        parseMode: values.mediaParseMode,
        emailEnabled: values.emailEnabled,
        telegramChannelChatId: channelChatId,
        // Sent every time, off included: an absent key leaves the stored value.
        menuButton: values.menuButton,
      }

      return {
        audience: values.audience,
        promoCode,
        payload,
      }
    })
}

/**
 * The upload copy that belongs to ONE file id. Kept apart from `uploaded`
 * (which only lives for the dialog's upload preview) so a reopened draft keeps
 * its copy, and compared with the file id on save so a link or an id typed
 * over it never carries the earlier picture into the feed.
 */
export interface MediaCopy {
  readonly fileId: string
  readonly url: string
  readonly kind: 'image' | 'video' | 'animation'
}

/** The copy's url and kind when it still belongs to the media in the form. */
export function mediaCopyFor(
  copy: MediaCopy | null,
  mediaType: 'none' | 'photo' | 'video',
  mediaValue: string,
): { readonly mediaUrl: string; readonly mediaKind: '' | 'image' | 'video' | 'animation' } {
  if (copy === null || mediaType === 'none' || copy.fileId !== mediaValue.trim()) {
    return { mediaUrl: '', mediaKind: '' }
  }
  return { mediaUrl: copy.url, mediaKind: copy.kind }
}

export function flattenBroadcastFormErrors(error: z.ZodError): Record<string, string> {
  const errors: Record<string, string> = {}
  for (const issue of error.issues) {
    const path = issue.path.length === 0 ? 'form' : issue.path.join('.')
    errors[path] ??= issue.message
  }
  return errors
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password
  } catch {
    return false
  }
}

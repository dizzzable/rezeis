import { Buffer } from 'node:buffer';
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join, resolve } from 'node:path';

import {
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigType } from '@nestjs/config';

import { paymentsConfig } from '../../../common/config/payments.config';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { readPaymentOpsAlertSettings } from '../../../common/utils/payment-ops-alert-settings.util';
import { SettingsService } from '../../settings/services/settings.service';
import {
  EXT_BY_MIME,
  detectMediaMimeType,
} from '../../faq/services/faq-media-upload.service';
import {
  BROADCAST_UPLOAD_PREFIX,
  type BroadcastFeedMediaKind,
} from '../utils/broadcast-rich-content.util';

/**
 * Broadcast media upload — accepts a raw file buffer from the operator,
 * forwards it to Telegram via the bot's `sendPhoto` / `sendVideo` API to
 * obtain a `file_id`, and returns that id back to the frontend.
 *
 * Why route through Telegram?
 *   The broadcast worker sends each message via Telegram Bot API which
 *   accepts only `file_id` (cached upload), URL, or InputFile. Reusing
 *   a `file_id` is by far the cheapest option for high-volume broadcasts
 *   (no re-upload, no URL fetch). So we upload once via the bot and use
 *   the returned `file_id` in every subsequent send.
 *
 * Stash chat resolution priority:
 *   1. `Settings.systemNotifications.telegram.chatId` (the chat where
 *      operator events are routed) — preferred so files don't leak to
 *      end users.
 *   2. `Settings.systemNotifications.paymentOps.chatId` (payment ops chat)
 *      — fallback. NOT `Settings.paymentOpsAlerts`: that Json column exists
 *      in the schema but nothing has ever written to it, so the fallback that
 *      read it resolved to `{}` on every request since it was added.
 *
 * Limits (Telegram Bot API):
 *   - Photo: 10 MB max, JPEG/PNG/WEBP/GIF
 *   - Video: 50 MB max
 *   - Document fallback: 50 MB max
 */

const MAX_PHOTO_BYTES = 10 * 1024 * 1024
const MAX_VIDEO_BYTES = 50 * 1024 * 1024
const ACCEPTED_PHOTO_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const
const ACCEPTED_VIDEO_MIME = ['video/mp4', 'video/quicktime', 'video/webm', 'video/x-msvideo'] as const

export interface UploadedMediaInterface {
  readonly mediaType: 'photo' | 'video'
  readonly fileId: string
  readonly fileName: string
  readonly mimeType: string
  readonly sizeBytes: number
  /**
   * The panel's own copy, `/uploads/broadcast/<file>` — what the cabinet feed
   * and the letter show (C3). `null` when the copy could not be kept (a format
   * the header check does not know, a disk error): Telegram still has the file,
   * and the broadcast reaches the feed and the inbox as text, as it always did.
   */
  readonly mediaUrl: string | null
  readonly mediaKind: BroadcastFeedMediaKind
}

interface UploadInput {
  readonly buffer: Buffer
  readonly originalName: string
  readonly mimeType: string
  readonly mediaType: 'photo' | 'video'
}

@Injectable()
export class BroadcastMediaUploadService {
  private readonly logger = new Logger(BroadcastMediaUploadService.name)

  public constructor(
    private readonly prismaService: PrismaService,
    @Inject(paymentsConfig.KEY)
    private readonly paymentConfiguration: ConfigType<typeof paymentsConfig>,
    private readonly settingsService: SettingsService,
  ) {}

  public async upload(input: UploadInput): Promise<UploadedMediaInterface> {
    this.assertSize(input)
    this.assertMimeType(input)

    const botToken = await this.resolveBotToken()
    if (!botToken) {
      throw new ServiceUnavailableException('BOT_TOKEN is not configured')
    }

    const chatId = await this.resolveStashChatId()
    if (!chatId) {
      throw new ServiceUnavailableException(
        'Telegram stash chat is not configured. Open Notifications → Delivery settings and set Chat ID.',
      )
    }

    const formData = new FormData()
    formData.append('chat_id', chatId)
    const blob = new Blob([new Uint8Array(input.buffer)], { type: input.mimeType })
    if (input.mediaType === 'photo') {
      formData.append('photo', blob, input.originalName)
    } else {
      formData.append('video', blob, input.originalName)
      formData.append('supports_streaming', 'true')
    }
    formData.append('disable_notification', 'true')
    formData.append('caption', `[broadcast media stash] ${input.originalName}`)

    const endpoint = input.mediaType === 'photo' ? 'sendPhoto' : 'sendVideo'
    const url = `https://api.telegram.org/bot${botToken}/${endpoint}`

    let responsePayload: TelegramResponse
    try {
      const response = await fetch(url, { method: 'POST', body: formData })
      responsePayload = (await response.json()) as TelegramResponse
    } catch (err) {
      this.logger.error(`Telegram ${endpoint} failed: ${(err as Error).message}`)
      throw new ServiceUnavailableException('Failed to upload media to Telegram')
    }

    if (!responsePayload.ok || !responsePayload.result) {
      this.logger.error(
        `Telegram ${endpoint} returned error: ${responsePayload.description ?? 'unknown'}`,
      )
      throw new BadRequestException(
        `Telegram rejected the upload: ${responsePayload.description ?? 'unknown error'}`,
      )
    }

    const fileId = this.extractFileId(responsePayload.result, input.mediaType)
    if (!fileId) {
      throw new ServiceUnavailableException('Telegram response did not include a file_id')
    }

    const mediaKind: BroadcastFeedMediaKind =
      input.mediaType === 'video' ? 'video' : input.mimeType === 'image/gif' ? 'animation' : 'image'

    return {
      mediaType: input.mediaType,
      fileId,
      fileName: input.originalName,
      mimeType: input.mimeType,
      sizeBytes: input.buffer.length,
      mediaUrl: await this.keepCopy(input),
      mediaKind,
    }
  }

  /**
   * Keep the uploaded bytes on the panel, served under `/uploads/broadcast/`
   * by the same static route as every other upload (`main.ts`) and relayed by
   * the cabinet. Only after Telegram accepted the file, and only for a format
   * the header check recognises AND that matches what the browser declared —
   * the same rule the FAQ uploads follow, so nothing executable is ever served
   * from the panel's origin. Best-effort: a failure costs the feed its picture,
   * never the upload.
   */
  private async keepCopy(input: UploadInput): Promise<string | null> {
    const detected = detectMediaMimeType(input.buffer)
    if (detected === null || detected !== input.mimeType) return null
    const fileName = `${randomBytes(16).toString('hex')}${EXT_BY_MIME[detected]}`
    try {
      const dir = resolveBroadcastUploadsDir()
      await fs.mkdir(dir, { recursive: true })
      await fs.writeFile(join(dir, fileName), input.buffer, { mode: 0o644 })
      return `${BROADCAST_UPLOAD_PREFIX}${fileName}`
    } catch (err) {
      this.logger.warn(`Broadcast media copy not kept: ${(err as Error).message}`)
      return null
    }
  }

  /**
   * Resolve the bot token the SAME way the broadcast delivery worker does:
   * prefer the panel-managed (encrypted) token, then fall back to env
   * `BOT_TOKEN`. A Telegram `file_id` is bound to the bot that uploaded it,
   * so if the upload used a different token than the sender, every media
   * broadcast would fail with "wrong file identifier". Keeping both paths in
   * lock-step guarantees the stash upload and the send use one identity.
   * (See BroadcastDeliveryService.getBotToken.)
   */
  private async resolveBotToken(): Promise<string | null> {
    const stored = await this.settingsService.getDecryptedBotToken()
    if (stored) return stored
    return this.paymentConfiguration.botToken
  }

  private assertSize(input: UploadInput): void {
    const limit = input.mediaType === 'photo' ? MAX_PHOTO_BYTES : MAX_VIDEO_BYTES
    if (input.buffer.length > limit) {
      const limitMb = Math.round(limit / (1024 * 1024))
      throw new BadRequestException(
        `File too large. ${input.mediaType === 'photo' ? 'Photos' : 'Videos'} must be ≤ ${limitMb} MB.`,
      )
    }
    if (input.buffer.length === 0) {
      throw new BadRequestException('Empty file')
    }
  }

  private assertMimeType(input: UploadInput): void {
    const accepted: readonly string[] =
      input.mediaType === 'photo' ? ACCEPTED_PHOTO_MIME : ACCEPTED_VIDEO_MIME
    if (!accepted.includes(input.mimeType)) {
      throw new BadRequestException(
        `Unsupported file type: ${input.mimeType}. Allowed: ${accepted.join(', ')}`,
      )
    }
  }

  private async resolveStashChatId(): Promise<string | null> {
    const settings = await this.prismaService.settings.findFirst({
      select: { systemNotifications: true },
    })
    if (!settings) return null

    const sysJson = (settings.systemNotifications ?? {}) as Record<string, unknown>
    const tgConfig = (sysJson.telegram ?? {}) as Record<string, unknown>
    if (typeof tgConfig.chatId === 'string' && tgConfig.chatId.trim().length > 0) {
      return tgConfig.chatId.trim()
    }

    // Payment-ops chat, read through the same accessor the payments module and
    // the settings service use. `SettingsService.updatePaymentOpsAlertSettings`
    // persists this config into `systemNotifications.paymentOps` — the
    // `Settings.paymentOpsAlerts` column this used to read has no writer at
    // all, so the fallback never fired and an operator who had configured ONLY
    // the payment-ops chat got a 503 telling them to configure a chat.
    // `enabled` is deliberately not consulted: it gates whether payment ALERTS
    // are delivered, not whether the chat is a usable place to stash a file.
    return readPaymentOpsAlertSettings(settings.systemNotifications).chatId
  }

  private extractFileId(
    result: Record<string, unknown>,
    mediaType: 'photo' | 'video',
  ): string | null {
    if (mediaType === 'photo') {
      const photos = result.photo as Array<{ file_id: string; file_size?: number }> | undefined
      if (!Array.isArray(photos) || photos.length === 0) return null
      // Telegram returns multiple sizes — pick the largest.
      const largest = photos.reduce((acc, p) => ((p.file_size ?? 0) > (acc.file_size ?? 0) ? p : acc))
      return largest.file_id ?? null
    }
    const video = result.video as { file_id?: string } | undefined
    return typeof video?.file_id === 'string' ? video.file_id : null
  }
}

/** `<ADMIN_UPLOADS_DIR or data/uploads>/broadcast` — the root `main.ts` serves as `/uploads`. */
function resolveBroadcastUploadsDir(): string {
  const fromEnv = process.env.ADMIN_UPLOADS_DIR
  const root =
    fromEnv && fromEnv.trim().length > 0 ? resolve(fromEnv) : resolve(process.cwd(), 'data', 'uploads')
  return join(root, 'broadcast')
}

interface TelegramResponse {
  readonly ok: boolean
  readonly result?: Record<string, unknown>
  readonly description?: string
}

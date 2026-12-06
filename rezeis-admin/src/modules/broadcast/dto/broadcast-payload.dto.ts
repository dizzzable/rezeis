import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { BroadcastAudience } from '@prisma/client';

/**
 * «Подключение VPN»: people VERIFIED not connected, in ONE bucket — the two
 * are never mixed (the owner's «чтобы не смешивать»). Its own nested class so
 * the global `forbidNonWhitelisted` pipe refuses an unknown key inside it too.
 */
export class ConnectAudienceFilterDto {
  /** «Оплатил и не подключился» (`paid`) or «Пробный период или подарок — не подключился» (`trial`). */
  @IsIn(['paid', 'trial'])
  public bucket!: 'paid' | 'trial';

  /** «За последние, дней». */
  @IsInt()
  @Min(1)
  @Max(30)
  public withinDays!: number;

  /** «Не слать тем, кому уже помогли»; on when omitted. */
  @IsOptional()
  @IsBoolean()
  public excludeHelped?: boolean;
}

/**
 * Structured, multi-select audience filter. Every field is optional; unknown
 * values are dropped server-side by `normalizeAudienceFilter`, so validation
 * stays lenient (arrays of strings / a positive int). When present, this
 * supersedes the `audience` enum preset.
 */
export class AudienceFilterDto {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  public subscription?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  public planIds?: string[];

  @IsOptional()
  @IsInt()
  @Min(1)
  public inactiveDays?: number;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  public platforms?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  public contact?: string[];

  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type((): typeof ConnectAudienceFilterDto => ConnectAudienceFilterDto)
  public connect?: ConnectAudienceFilterDto;
}

export class BroadcastPayloadDto {
  @IsOptional()
  @IsString()
  @MaxLength(128)
  public title?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4096)
  public text?: string;

  @IsOptional()
  @IsIn(['none', 'photo', 'video'])
  public mediaType?: 'none' | 'photo' | 'video';

  @IsOptional()
  @IsString()
  @MaxLength(256)
  public mediaFileId?: string;

  /**
   * The panel's own copy of the uploaded file (`/uploads/broadcast/<file>`),
   * returned by `upload-media` next to the Telegram `file_id`. It is what the
   * cabinet feed and the letter show (C3): a `file_id` means nothing outside
   * the bot. An empty string clears it — the form sends every key, and a file
   * id typed by hand must not keep the picture of an earlier upload.
   */
  @IsOptional()
  @IsString()
  @MaxLength(256)
  @Matches(/^(?:|\/uploads\/broadcast\/[A-Za-z0-9][A-Za-z0-9._-]{0,200})$/, {
    message: 'mediaUrl must be an /uploads/broadcast/ path returned by upload-media',
  })
  public mediaUrl?: string;

  /** How the cabinet draws it: a picture, a GIF, or a player. Empty clears it. */
  @IsOptional()
  @IsIn(['', 'image', 'video', 'animation'])
  public mediaKind?: '' | 'image' | 'video' | 'animation';

  /**
   * The caption format, chosen in the compose form.
   *
   * `'HTML'` — what the form promises and offers first. `'none'` — "no
   * markup", for a caption that carries a bare `<` or `&`: Telegram refuses an
   * HTML message it cannot parse, once per recipient, so this has to be
   * selectable and not merely the fallback.
   *
   * `MarkdownV2` was accepted here and never reached the text leg, which is
   * HTML by construction (`composeTelegram` emits `<b>` for the title and
   * `<tg-emoji>` for custom emoji). A stored `MarkdownV2` therefore changed
   * nothing for a text broadcast and, for a caption, only worked where the
   * operator had escaped Telegram's eighteen special characters by hand — a
   * footgun with no UI behind it. Removed from the contract; the delivery
   * service still honours a legacy value already in a draft.
   */
  @IsOptional()
  @IsIn(['HTML', 'none'])
  public parseMode?: 'HTML' | 'none';

  /**
   * Additive delivery channel: also email each resolved recipient who has an
   * email on file (best-effort; the app fanout — cabinet feed + web-push +
   * Telegram DM — always runs regardless).
   */
  @IsOptional()
  @IsBoolean()
  public emailEnabled?: boolean;

  /**
   * Additive delivery channel: also post the broadcast ONCE to this Telegram
   * channel/group (chat id like `-100…` or `@username`; the bot must already
   * be a member/admin). Empty/omitted → no channel post.
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  public telegramChannelChatId?: string;

  /**
   * «Кнопка «Меню» под постом»: a «🏠 Главное меню» button under the post in
   * each recipient's chat with the bot, opening the menu as a new message so
   * the post stays. Not under the channel copy — the menu does not open there.
   * Omitted → no button, as every broadcast before it.
   */
  @IsOptional()
  @IsBoolean()
  public menuButton?: boolean;
}

export class CreateBroadcastDraftDto {
  @IsEnum(BroadcastAudience)
  public audience!: BroadcastAudience;

  @IsOptional()
  @IsString()
  public audiencePlanId?: string;

  /** Structured multi-select filter; supersedes `audience` when present. */
  @IsOptional()
  @ValidateNested()
  @Type((): typeof AudienceFilterDto => AudienceFilterDto)
  public audienceFilter?: AudienceFilterDto;

  /** Optional promo-code tag. Validated (exists + usable) on save. */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  public promoCode?: string;

  @IsOptional()
  @ValidateNested()
  @Type((): typeof BroadcastPayloadDto => BroadcastPayloadDto)
  public payload?: BroadcastPayloadDto;
}

export class UpdateBroadcastDraftDto {
  @IsOptional()
  @IsEnum(BroadcastAudience)
  public audience?: BroadcastAudience;

  @IsOptional()
  @IsString()
  public audiencePlanId?: string;

  /** Structured multi-select filter; supersedes `audience` when present. */
  @IsOptional()
  @ValidateNested()
  @Type((): typeof AudienceFilterDto => AudienceFilterDto)
  public audienceFilter?: AudienceFilterDto;

  /**
   * Optional promo-code tag. An empty string clears the tag; a non-empty
   * value is validated (exists + usable) on save.
   */
  @IsOptional()
  @IsString()
  @MaxLength(64)
  public promoCode?: string;

  @IsOptional()
  @ValidateNested()
  @Type((): typeof BroadcastPayloadDto => BroadcastPayloadDto)
  public payload?: BroadcastPayloadDto;
}

export class SendBroadcastDto {
  /** Optional delay in minutes for scheduled sends. */
  @IsOptional()
  @IsInt()
  @Min(1)
  public delayMinutes?: number;
}

/**
 * «Кому» for the test preview.
 *
 * Absent — the bot developer (`BOT_DEV_ID`) and every DEV-role user's cabinet,
 * exactly as before. Present — ONE explicit Telegram account, so the operator
 * can check a post on their own phone without asking anybody to change a
 * role. The id is numeric: Telegram chat ids are, and a string that is not one
 * cannot resolve to a user this panel knows.
 */
export class SendTestBroadcastDto {
  @IsOptional()
  @IsString()
  @Matches(/^-?\d{1,20}$/, { message: 'telegramId must be a numeric Telegram id' })
  public telegramId?: string;
}

/** «Получатели» (D4): one page, optionally one status. */
export class ListBroadcastRecipientsQueryDto {
  @IsOptional()
  @IsIn(['PENDING', 'SENT', 'FAILED', 'CANCELED'])
  public status?: 'PENDING' | 'SENT' | 'FAILED' | 'CANCELED';

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  public page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  public limit?: number;
}

export class EditBroadcastDto {
  @IsString()
  @MaxLength(4096)
  public text!: string;

  @IsOptional()
  @IsIn(['HTML', 'none'])
  public parseMode?: 'HTML' | 'none' | null;
}

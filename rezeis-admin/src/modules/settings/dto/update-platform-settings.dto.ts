import { AccessMode, Currency } from '@prisma/client';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

import {
  ENTRY_DENSITIES,
  ENTRY_FORMATS,
  ENTRY_ROUTE_SPEEDS,
  ENTRY_PANEL_WIDTHS,
  ENTRY_SHEETS,
  ENTRY_SIDES,
  ENTRY_VISUALS,
  type EntryDensity,
  type EntryFormat,
  type EntryRouteSpeed,
  type EntryPanelWidth,
  type EntrySheet,
  type EntrySide,
  type EntryVisual,
} from '../interfaces/platform-branding.interface';

/**
 * «Экран входа» — the cabinet's unauthenticated screens (owner, 04.12.2026).
 *
 * Every key is optional and merged KEY BY KEY over what is stored
 * (`mergePlatformEntry`), so the section can be saved one control at a time.
 * `title`/`subtitle` accept `null` — that means "use the cabinet's own,
 * translated text", which is the shipped state.
 */
/**
 * «Цены в кабинете» — how a plan's price is printed (owner, 05.12.2026).
 * Both keys optional and merged key by key, like the entry section.
 */
/**
 * One place on the entry planet: a country, and the operator's own words for it
 * («Рига», «99 ms»). The screen is unauthenticated, so the latency is TYPED, not
 * measured — the DTO bounds it to a four-digit number for that reason.
 */
export class EntryPlaceDto {
  @IsString()
  @Matches(/^[A-Za-z]{2}$/, { message: 'place.code must be an ISO 3166-1 alpha-2 code' })
  public code!: string;

  @IsOptional()
  @ValidateIf((_o: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(40)
  public city?: string | null;

  @IsOptional()
  @ValidateIf((_o: object, value: unknown): boolean => value !== null)
  @IsInt()
  @Min(0)
  @Max(9999)
  public pingMs?: number | null;
}
export class PricingDisplayDto {
  /** Show the effective monthly rate beside the period total. */
  @IsOptional()
  @IsBoolean()
  public emr?: boolean;

  /** With mr on, still print the period total underneath. */
  @IsOptional()
  @IsBoolean()
  public showPeriodTotal?: boolean;
}
export class PlatformEntrySettingsDto {
  /** The brand mark above the sheet. */
  @IsOptional()
  @IsBoolean()
  public showLogo?: boolean;

  /** The one-line explanation under the heading. */
  @IsOptional()
  @IsBoolean()
  public showSubtitle?: boolean;

  @IsOptional()
  @ValidateIf((_o: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(120)
  public title?: string | null;

  @IsOptional()
  @ValidateIf((_o: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(200)
  public subtitle?: string | null;

  /** «Создать аккаунт»; the cabinet also hides it when registration is closed. */
  @IsOptional()
  @IsBoolean()
  public showCreateAccount?: boolean;

  /** The divider and the external providers under the form. */
  @IsOptional()
  @IsBoolean()
  public showProviders?: boolean;

  /** The guest-support capsule at the foot of the sheet. */
  @IsOptional()
  @IsBoolean()
  public showSupport?: boolean;

  /** «Показывать тарифы гостям»: the public catalogue at `/tariffs` and its link. */
  @IsOptional()
  @IsBoolean()
  public showTariffs?: boolean;

  /** `glass` paints the sheet, `none` leaves the form on the background. */
  @IsOptional()
  @IsIn(ENTRY_SHEETS)
  public sheet?: EntrySheet;

  @IsOptional()
  @IsIn(ENTRY_PANEL_WIDTHS)
  public width?: EntryPanelWidth;

  @IsOptional()
  @IsIn(ENTRY_DENSITIES)
  public density?: EntryDensity;

  /** `classic` — the centred sheet on every screen; `split` — two panes on desktop. */
  @IsOptional()
  @IsIn(ENTRY_FORMATS)
  public format?: EntryFormat;

  @IsOptional()
  @IsIn(ENTRY_SIDES)
  public side?: EntrySide;

  /** What stands opposite the form in `split`; the planets are the cabinet's own toolkit. */
  @IsOptional()
  @IsIn(ENTRY_VISUALS)
  public visual?: EntryVisual;

  /**
   * Where the media visual comes from. `null` clears it. An https URL, a
   * data:image/video payload, or a file the panel uploaded itself
   * (`/uploads/branding/<name>.<ext>`, returned by «Загрузить файл» — the
   * cabinet relays those paths from its own origin, video included).
   */
  @IsOptional()
  @ValidateIf((_o: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(2048)
  @Matches(/^(?:https:\/\/\S+|data:(?:image|video)\/[^\s]+|\/uploads\/branding\/[A-Za-z0-9][A-Za-z0-9_-]*\.(?:png|jpe?g|webp|mp4|webm))$/i, {
    message:
      'mediaUrl must be an https:// URL, a data:image/data:video payload, or an uploaded /uploads/branding file',
  })
  public mediaUrl?: string | null;

  /** How far the media is darkened under the copy, in percent: 0–80. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(80)
  public mediaScrim?: number;

  /** Draw the planet's country markers; off leaves it bare. */
  @IsOptional()
  @IsBoolean()
  public showMarkers?: boolean;

  /** The planet's size on the entry screen, in percent of its default: 60–140. */
  @IsOptional()
  @IsInt()
  @Min(60)
  @Max(140)
  public planetSize?: number;

  /** The strip of country cards under the planet; off leaves the flags on the planet only. */
  @IsOptional()
  @IsBoolean()
  public placeStrip?: boolean;

  /** Country names beside the markers and the travelling routes between them. */
  @IsOptional()
  @IsBoolean()
  public showRoutes?: boolean;

  /** `#rrggbb` colour of the names over the planet; `null` follows the markers. */
  @IsOptional()
  @ValidateIf((_o: object, value: unknown): boolean => value !== null)
  @Matches(/^#[0-9a-fA-F]{6}$/, { message: 'labelColor must be a #rrggbb colour' })
  public labelColor?: string | null;

  /** The places the planet shows and the strip under it, at most 12. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => EntryPlaceDto)
  public places?: EntryPlaceDto[];

  /** How fast the route heads travel. */
  @IsOptional()
  @IsIn(ENTRY_ROUTE_SPEEDS)
  public routeSpeed?: EntryRouteSpeed;

  /** `#rrggbb` colour of the routes; `null` follows the markers. */
  @IsOptional()
  @ValidateIf((_o: object, value: unknown): boolean => value !== null)
  @Matches(/^#[0-9a-fA-F]{6}$/, { message: 'routeColor must be a #rrggbb colour' })
  public routeColor?: string | null;
}

/**
 * Multi-subscription policy block (persisted to `Settings.multiSubscriptionSettings`).
 */
export class MultiSubscriptionSettingsDto {
  @IsOptional()
  @IsBoolean()
  public enabled?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  public defaultMaxSubscriptions?: number;
}

/**
 * Template locales (RU/EN) of the retired Telegram templates below. Still
 * validated as they always were, so a body an older admin SPA sends is refused
 * or accepted exactly as before — and then ignored.
 */
export class VerificationLocalesDto {
  @IsOptional()
  @ValidateIf((_o: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(2048)
  public ru?: string | null;

  @IsOptional()
  @ValidateIf((_o: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(2048)
  public en?: string | null;
}

/**
 * ACCEPTED AND IGNORED — both templates.
 *
 * «Верификация (RU/EN)» and «Сброс пароля (RU/EN)» were never sent by anything
 * in the panel, the cabinet or the bot: a reset link goes out with the bot's
 * own text, and an e-mail code with the e-mail's own. So the Branding card no
 * longer offers them, the panel no longer presents or writes them, and what an
 * install stored stays in `platformPolicy.verification` untouched
 * (`mergePlatformBranding` carries every key it does not own).
 *
 * Still declared because an admin SPA loaded before this release sends both
 * with every Branding save, and the global `ValidationPipe`
 * (`forbidNonWhitelisted`) would answer that save with a 400. An exported
 * configuration does not need them: config import writes the `platformPolicy`
 * column as it is and never meets this DTO.
 */
export class VerificationTemplatesDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => VerificationLocalesDto)
  public telegramTemplate?: VerificationLocalesDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => VerificationLocalesDto)
  public passwordResetTelegramTemplate?: VerificationLocalesDto;
}

/**
 * Platform-branding texts block (persisted to `Settings.platformPolicy`).
 * Separate from the visual branding (`Settings.brandingSettings`).
 */
export class PlatformBrandingDto {
  @IsOptional()
  @ValidateIf((_o: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(128)
  public projectName?: string | null;

  /**
   * IANA time zone, e.g. `Europe/Moscow` — «Часовой пояс» of Settings →
   * «Платформа». `null` or empty: none, UTC everywhere.
   *
   * Only its shape is bounded here. Whether it is a zone is asked on save by
   * `SettingsService.updatePlatformSettings` (`platform-timezone.util.ts`):
   * the zone must be one both `Intl` and PostgreSQL know, and it is stored in
   * its proper IANA spelling — an offset, an abbreviation such as `CET` or a
   * name neither knows is a 400 naming the problem. A value stored before that
   * check, or by a config import, is still read by every reader with its own
   * fallback to UTC: a wrong hour, never a thrown notification.
   */
  @IsOptional()
  @ValidateIf((_o: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(64)
  public timezone?: string | null;

  @IsOptional()
  @ValidateIf((_o: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(128)
  public webTitle?: string | null;

  @IsOptional()
  @ValidateIf((_o: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(128)
  public channelUsername?: string | null;

  @IsOptional()
  @IsBoolean()
  public channelRecheck?: boolean;

  @IsOptional()
  @IsBoolean()
  public requireTelegramWebCredentials?: boolean;

  /** «Восстановление пароля по логину» (key kept from «по ссылке подписки») — see `PlatformBrandingInterface`. */
  @IsOptional()
  @IsBoolean()
  public subscriptionLinkRecovery?: boolean;

  /**
   * «Регистрация и вход по e-mail» — see `PlatformBrandingInterface`. A
   * boolean-only switch in the same column as the other cabinet sign-in policy.
   */
  @IsOptional()
  @IsBoolean()
  public emailRegistration?: boolean;

  /** «Экран входа» — see `PlatformEntrySettingsDto`. */
  @IsOptional()
  @ValidateNested()
  @Type(() => PlatformEntrySettingsDto)
  public entry?: PlatformEntrySettingsDto;

  /** «Цены в кабинете» — see PricingDisplayDto. */
  @IsOptional()
  @ValidateNested()
  @Type(() => PricingDisplayDto)
  public pricingDisplay?: PricingDisplayDto;

  /** Accepted and ignored — see `VerificationTemplatesDto`. */
  @IsOptional()
  @ValidateNested()
  @Type(() => VerificationTemplatesDto)
  public verification?: VerificationTemplatesDto;
}

/**
 * Validates partial updates for platform settings.
 */export class UpdatePlatformSettingsDto {
  @IsOptional()
  @IsBoolean()
  public rulesRequired?: boolean;

  @IsOptional()
  @ValidateIf((_object: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(2048)
  @IsUrl({ require_tld: false }, { message: 'rulesLink must be a valid URL' })
  public rulesLink?: string | null;

  @IsOptional()
  @IsBoolean()
  public channelRequired?: boolean;

  @IsOptional()
  @ValidateIf((_object: object, value: unknown): boolean => value !== null)
  @IsString()
  @Matches(/^-?\d+$/, { message: 'channelId must be a valid integer string' })
  public channelId?: string | null;

  @IsOptional()
  @ValidateIf((_object: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(2048)
  @IsUrl({ require_tld: false }, { message: 'channelLink must be a valid URL' })
  public channelLink?: string | null;

  /**
   * «Проверять только новых». `null` asks everyone; a moment asks only
   * accounts created at or after it. The same wire format as
   * `inviteModeStartedAt`, because the panel fills it the same way.
   */
  @IsOptional()
  @ValidateIf((_object: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(128)
  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/, {
    message: 'channelNewUsersSince must be a valid ISO-8601 UTC string',
  })
  public channelNewUsersSince?: string | null;

  @IsOptional()
  @IsEnum(AccessMode)
  public accessMode?: AccessMode;

  @IsOptional()
  @ValidateIf((_object: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(128)
  @Matches(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/, {
    message: 'inviteModeStartedAt must be a valid ISO-8601 UTC string',
  })
  public inviteModeStartedAt?: string | null;

  @IsOptional()
  @IsEnum(Currency)
  public defaultCurrency?: Currency;

  @IsOptional()
  @ValidateNested()
  @Type(() => MultiSubscriptionSettingsDto)
  public multiSubscriptionSettings?: MultiSubscriptionSettingsDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => PlatformBrandingDto)
  public platformBranding?: PlatformBrandingDto;

  /**
   * Admin bot token used for direct media broadcast delivery. Stored
   * AES-256-GCM-encrypted; an empty string clears it. Never echoed back.
   */
  @IsOptional()
  @ValidateIf((_object: object, value: unknown): boolean => value !== null)
  @IsString()
  @MaxLength(256)
  public botToken?: string | null;
}
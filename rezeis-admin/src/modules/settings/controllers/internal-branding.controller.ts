import { Controller, Get, UseGuards } from '@nestjs/common';
import { Inject } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { SkipThrottle } from '@nestjs/throttler';

import { appConfig } from '../../../common/config/app.config';
import { InternalAdminAuthGuard } from '../../auth/guards/internal-admin-auth.guard';
import { cabinetEmailEnabled } from '../../email/utils/cabinet-email';
import { EmailDeliveryService } from '../../email/services/email-delivery.service';
import { CustomIconInterface } from '../interfaces/custom-icon.interface';
import type {
  PlatformEntrySettings,
  PricingDisplaySettings,
} from '../interfaces/platform-branding.interface';
import { SettingsService } from '../services/settings.service';
import { type CabinetBrandingInterface, toCabinetBranding } from '../utils/branding-settings.util';

/**
 * Public-config payload sent down to reiwa on first SPA render.
 *
 * Includes everything the SPA needs to bootstrap itself before the user is
 * authenticated:
 *   - branding visuals (colours, fonts, effects),
 *   - localisation defaults derived from the operator's `.env`
 *     (`REZEIS_LOCALES` / `REZEIS_DEFAULT_LOCALE`).
 */
export interface InternalPublicConfigInterface {
  /** Without the panel's own logo — see `toCabinetBranding`. */
  readonly branding: CabinetBrandingInterface;
  readonly locales: readonly string[];
  readonly defaultLocale: string;
  /** Operator's custom icon library (reusable glyphs the cabinet can render). */
  readonly customIcons: CustomIconInterface[];
  /**
   * Operator-chosen default currency (Settings → "Валюта по умолчанию").
   * Drives display priority on the user edge: gateways that accept this
   * currency are listed first and plan prices in this currency are shown
   * first. It does NOT convert anything — prices still come from what the
   * operator configured per plan.
   */
  readonly defaultCurrency: string;
  /**
   * Platform-branding texts (project name, web page title) used by the SPA
   * to set the document title and brand-aware copy.
   */
  readonly platformBranding: {
    readonly projectName: string | null;
    readonly webTitle: string | null;
    /**
     * «Экран входа»: which blocks the cabinet's sign-in and sign-up screens
     * show, their texts, and the shape of the sheet they sit on (owner,
     * 04.12.2026). Always present and complete — the panel fills every field
     * from `DEFAULT_PLATFORM_ENTRY`, so the cabinet needs no defaults of its
     * own, and a cabinet older than the field ignores the key.
     */
    readonly entry: PlatformEntrySettings;
  };
  /**
   * Whether platform email delivery is configured + enabled (SMTP on with a
   * host). Drives the cabinet's email affordances: when `false`, reiwa hides
   * "link email" and email password-recovery — there's no way to deliver the
   * code, so offering it would be a dead end.
   */
  readonly emailEnabled: boolean;
  /**
   * Whether the cabinet's «Поддержка» page shows the Telegram button
   * («Тикеты поддержки» → «Настройки» → «Кнопка Telegram в поддержке
   * кабинета»). The handle itself is the cabinet's own
   * (`BOT_SUPPORT_USERNAME`); this only says whether to offer it. A cabinet older than 0.9.7.58 ignores it.
   */
  readonly telegramSupportButton: boolean;
  /**
   * «Цены в кабинете»: `emr` prints the effective monthly rate beside the
   * period total, `showPeriodTotal` keeps that total visible. Always present —
   * the panel fills it from `DEFAULT_PRICING_DISPLAY`.
   */
  readonly pricingDisplay: PricingDisplaySettings;
}

@Controller('internal/branding')
@UseGuards(InternalAdminAuthGuard)
// NOT THROTTLED PER ADDRESS. Every call here comes from the cabinet’s
// backend — one address, on behalf of every customer at once — so the global
// 600/minute per-IP limit was 600 requests a minute for the whole customer
// base together, and past it the cabinet stopped working for everybody. The
// argument in full, including why a per-address limit protects nothing on a
// route behind `InternalAdminAuthGuard`, is on
// `src/modules/user-hints/controllers/internal-user-hints.controller.ts`.
@SkipThrottle()
export class InternalBrandingController {
  public constructor(
    private readonly settingsService: SettingsService,
    private readonly emailDeliveryService: EmailDeliveryService,
    @Inject(appConfig.KEY)
    private readonly appConfiguration: ConfigType<typeof appConfig>,
  ) {}

  /**
   * Returns the typed branding payload alone, for callers that only need
   * visuals (e.g. payment-return page, public landing).
   */
  @Get()
  public async getBranding(): Promise<CabinetBrandingInterface> {
    return toCabinetBranding(await this.settingsService.getBrandingSettings());
  }

  /**
   * Returns the full public configuration (branding + locale defaults).
   * Reiwa SPA hits this on the very first request.
   */
  @Get('public-config')
  public async getPublicConfig(): Promise<InternalPublicConfigInterface> {
    const [branding, policy, customIcons] = await Promise.all([
      this.settingsService.getBrandingSettings(),
      this.settingsService.getInternalPlatformPolicy(),
      this.settingsService.getCustomIcons(),
    ]);
    const platformBranding = await this.settingsService.getPlatformBranding();
    const smtp = await this.emailDeliveryService.getSmtpSettings();
    const support = await this.settingsService.getSupportSettings();
    const locales = this.appConfiguration.locales;
    const defaultLocale = this.appConfiguration.defaultLocale;
    return {
      branding: toCabinetBranding(branding),
      locales,
      defaultLocale,
      customIcons,
      defaultCurrency: policy.defaultCurrency,
      platformBranding: {
        projectName: platformBranding.projectName,
        webTitle: platformBranding.webTitle,
        entry: platformBranding.entry,
      },
      emailEnabled: cabinetEmailEnabled(smtp),
      telegramSupportButton: support.cabinetTelegramButton,
      pricingDisplay: platformBranding.pricingDisplay,
    };
  }
}

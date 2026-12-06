import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import type { ConfigType } from '@nestjs/config';

import type { appConfig } from '../src/common/config/app.config';
import type { EmailDeliveryService } from '../src/modules/email/services/email-delivery.service';
import { InternalBrandingController } from '../src/modules/settings/controllers/internal-branding.controller';
import { UpdateBrandingSettingsDto } from '../src/modules/settings/dto/update-branding-settings.dto';
import { DEFAULT_BRANDING } from '../src/modules/settings/interfaces/branding-settings.interface';
import { extractUpdatedBrandingFields, type SettingsService } from '../src/modules/settings/services/settings.service';
import {
  mergeBrandingSettings,
  readBrandingSettings,
  toCabinetBranding,
} from '../src/modules/settings/utils/branding-settings.util';

/**
 * THE PANEL HAS A LOGO OF ITS OWN.
 *
 * The «Кастомизация» tab of the panel's settings wrote its «Ссылка на логотип»
 * into `logoUrl` — the CABINET's logo — and the panel's sidebar read it back.
 * The panel and the cabinet are two brands (owner decision, the same one that
 * separated `adminPanelName` from `brandName`), so the panel now has
 * `adminLogoUrl`: the panel reads and writes only that, an empty value is the
 * built-in Rezeis mark, and the cabinet never receives the field.
 */

const CABINET_LOGO = '/uploads/branding/cabinet.webp';
const PANEL_LOGO = '/uploads/branding/panel.webp';

describe('the stored panel logo', () => {
  it('is null by default and never inherited from the cabinet logo', () => {
    assert.equal(DEFAULT_BRANDING.adminLogoUrl, null);
    assert.equal(readBrandingSettings({}).adminLogoUrl, null);
    assert.equal(readBrandingSettings({ logoUrl: CABINET_LOGO }).adminLogoUrl, null);
  });

  it('is read from its own key and leaves the cabinet logo alone', () => {
    const branding = readBrandingSettings({ logoUrl: CABINET_LOGO, adminLogoUrl: PANEL_LOGO });
    assert.equal(branding.adminLogoUrl, PANEL_LOGO);
    assert.equal(branding.logoUrl, CABINET_LOGO);
  });

  it('is sanitised like every other branding image', () => {
    assert.equal(readBrandingSettings({ adminLogoUrl: 'javascript:alert(1)' }).adminLogoUrl, null);
    assert.equal(readBrandingSettings({ adminLogoUrl: '/uploads/branding/a..png' }).adminLogoUrl, null);
    assert.equal(readBrandingSettings({ adminLogoUrl: 42 }).adminLogoUrl, null);
  });

  it('merges without touching the cabinet logo, and clears back to null', () => {
    const merged = mergeBrandingSettings({
      existing: { logoUrl: CABINET_LOGO },
      patch: { adminLogoUrl: PANEL_LOGO },
    });
    assert.equal(readBrandingSettings(merged).adminLogoUrl, PANEL_LOGO);
    assert.equal(readBrandingSettings(merged).logoUrl, CABINET_LOGO);

    const cleared = mergeBrandingSettings({ existing: merged, patch: { adminLogoUrl: null } });
    assert.equal(readBrandingSettings(cleared).adminLogoUrl, null);
    assert.equal(readBrandingSettings(cleared).logoUrl, CABINET_LOGO);
  });
});

describe('the update contract for the panel logo', () => {
  async function problems(body: Record<string, unknown>): Promise<string[]> {
    const dto = plainToInstance(UpdateBrandingSettingsDto, body);
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    return errors.map((error) => error.property);
  }

  it('accepts an upload URL, an https URL, an empty string and null', async () => {
    assert.deepEqual(await problems({ adminLogoUrl: PANEL_LOGO }), []);
    assert.deepEqual(await problems({ adminLogoUrl: 'https://ops.example/mark.png' }), []);
    assert.deepEqual(await problems({ adminLogoUrl: '' }), []);
    assert.deepEqual(await problems({ adminLogoUrl: null }), []);
  });

  // A non-string passes the DTO exactly as it does for `adminPwaIconUrl` (the
  // `ValidateIf` only checks strings) and is read back as null; a string that
  // is not a safe image URL is refused here.
  it('refuses a string that is not a safe image URL', async () => {
    assert.deepEqual(await problems({ adminLogoUrl: 'javascript:alert(1)' }), ['adminLogoUrl']);
  });

  it('counts a panel-logo-only save as a change, so it is written', () => {
    const dto = plainToInstance(UpdateBrandingSettingsDto, { adminLogoUrl: PANEL_LOGO });
    assert.deepEqual(extractUpdatedBrandingFields(dto), ['adminLogoUrl']);
    const cleared = plainToInstance(UpdateBrandingSettingsDto, { adminLogoUrl: null });
    assert.deepEqual(extractUpdatedBrandingFields(cleared), ['adminLogoUrl']);
  });
});

describe('what the cabinet receives', () => {
  const stored = readBrandingSettings({ logoUrl: CABINET_LOGO, adminLogoUrl: PANEL_LOGO });

  function controller(): InternalBrandingController {
    const settings = {
      getBrandingSettings: async () => stored,
      getInternalPlatformPolicy: async () => ({ defaultCurrency: 'RUB' }),
      getCustomIcons: async () => [],
      getPlatformBranding: async () => ({
        projectName: null,
        webTitle: null,
        entry: {},
        pricingDisplay: { emr: false, showPeriodTotal: true },
      }),
      getSupportSettings: async () => ({ cabinetTelegramButton: false }),
    } as unknown as SettingsService;
    const email = { getSmtpSettings: async () => ({ enabled: false, host: '' }) } as unknown as EmailDeliveryService;
    const config = { locales: ['ru', 'en'], defaultLocale: 'ru' } as unknown as ConfigType<typeof appConfig>;
    return new InternalBrandingController(settings, email, config);
  }

  it('strips the panel logo and keeps the cabinet logo', () => {
    const cabinet = toCabinetBranding(stored);
    assert.equal(Object.prototype.hasOwnProperty.call(cabinet, 'adminLogoUrl'), false);
    assert.equal(cabinet.logoUrl, CABINET_LOGO);
  });

  it('never sees adminLogoUrl on GET /internal/branding', async () => {
    const branding = await controller().getBranding();
    assert.equal(Object.prototype.hasOwnProperty.call(branding, 'adminLogoUrl'), false);
    assert.equal(branding.logoUrl, CABINET_LOGO);
  });

  it('never sees adminLogoUrl on GET /internal/branding/public-config', async () => {
    const config = await controller().getPublicConfig();
    assert.equal(Object.prototype.hasOwnProperty.call(config.branding, 'adminLogoUrl'), false);
    assert.equal(JSON.stringify(config).includes(PANEL_LOGO), false);
    assert.equal(config.branding.logoUrl, CABINET_LOGO);
  });
});

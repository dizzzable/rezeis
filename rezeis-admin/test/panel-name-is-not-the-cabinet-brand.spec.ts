import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { UpdateBrandingSettingsDto } from '../src/modules/settings/dto/update-branding-settings.dto';
import { DEFAULT_BRANDING } from '../src/modules/settings/interfaces/branding-settings.interface';
import { extractUpdatedBrandingFields } from '../src/modules/settings/services/settings.service';
import {
  mergeBrandingSettings,
  readBrandingSettings,
} from '../src/modules/settings/utils/branding-settings.util';

/**
 * THE PANEL HAS A NAME OF ITS OWN.
 *
 * The panel's sidebar and browser tab used to show `brandName` — the
 * cabinet's display name — and the «Название панели» input on «Настройки
 * панели → Кастомизация» wrote that same field while its card promised the
 * settings "affect only the admin panel". Two consequences, both reported by
 * the owner from a fresh stand on 2026-11-21:
 *
 *   • a panel nobody had renamed headed itself `Reiwa`, the stock name of the
 *     OTHER half of the product;
 *   • renaming the panel renamed the cabinet, its emails and its pushes, and
 *     renaming the cabinet renamed the panel.
 *
 * `adminPanelName` is the panel's own field. `null` means "the panel's
 * built-in name", which the SPA supplies.
 *
 * The part that needs care is the row written BEFORE the field existed. Such a
 * row has no `adminPanelName` key at all, and an operator who typed a name
 * into either form is looking at it in the panel header today; an upgrade must
 * not take it away. So an absent key inherits the stored brand name — once:
 * every write goes through `mergeBrandingSettings`, which stores the whole
 * resolved object, so the first save after the upgrade writes the key and the
 * two names never move together again.
 */

const stock = DEFAULT_BRANDING.brandName;

describe('reading the panel name', () => {
  it('is unset on an installation nobody configured', () => {
    assert.equal(readBrandingSettings({}).adminPanelName, null);
    assert.equal(readBrandingSettings(null).adminPanelName, null);
    assert.equal(DEFAULT_BRANDING.adminPanelName, null);
  });

  it('keeps the name an operator was already seeing, on a row from before the split', () => {
    assert.equal(readBrandingSettings({ brandName: '2GET SHOP' }).adminPanelName, '2GET SHOP');
    assert.equal(readBrandingSettings({ brandName: '  2GET SHOP  ' }).adminPanelName, '2GET SHOP');
  });

  it('does not inherit the cabinet stock name, which any earlier save wrote back into the row', () => {
    // Every save stores the whole resolved object, so a row that was saved for
    // any reason — a colour, a logo — carries `brandName: <stock>` without
    // anyone having typed it. That is not a panel name; it is the leak this
    // field exists to stop.
    assert.equal(readBrandingSettings({ brandName: stock }).adminPanelName, null);
    assert.equal(readBrandingSettings({ brandName: '   ' }).adminPanelName, null);
    assert.equal(readBrandingSettings({ brandName: 42 }).adminPanelName, null);
  });

  it('never inherits once the key exists, whatever the cabinet is called', () => {
    assert.equal(readBrandingSettings({ brandName: 'Winger VPN', adminPanelName: null }).adminPanelName, null);
    assert.equal(readBrandingSettings({ brandName: 'Winger VPN', adminPanelName: '' }).adminPanelName, null);
    assert.equal(readBrandingSettings({ brandName: 'Winger VPN', adminPanelName: 7 }).adminPanelName, null);
    assert.equal(
      readBrandingSettings({ brandName: 'Winger VPN', adminPanelName: ' Ops room ' }).adminPanelName,
      'Ops room',
    );
  });

  it('leaves the cabinet brand exactly as it was', () => {
    assert.equal(readBrandingSettings({}).brandName, stock);
    assert.equal(readBrandingSettings({ brandName: 'Winger VPN', adminPanelName: 'Ops room' }).brandName, 'Winger VPN');
  });
});

describe('saving one name does not move the other', () => {
  it('renaming the panel leaves the cabinet brand alone', () => {
    const merged = mergeBrandingSettings({
      existing: { brandName: '2GET SHOP' },
      patch: { adminPanelName: 'Ops room' },
    });
    assert.equal(merged['adminPanelName'], 'Ops room');
    assert.equal(merged['brandName'], '2GET SHOP');
  });

  it('renaming the cabinet freezes the panel name a pre-split row was showing', () => {
    const merged = mergeBrandingSettings({
      existing: { brandName: '2GET SHOP' },
      patch: { brandName: '2GET VPN' },
    });
    assert.equal(merged['brandName'], '2GET VPN');
    assert.equal(merged['adminPanelName'], '2GET SHOP');
    assert.equal(readBrandingSettings(merged).adminPanelName, '2GET SHOP');
  });

  it('naming the cabinet on a fresh installation does not name the panel', () => {
    const merged = mergeBrandingSettings({ existing: {}, patch: { brandName: 'Winger VPN' } });
    assert.equal(merged['brandName'], 'Winger VPN');
    // The key is written, as `null`: that is what stops the next read from
    // taking this row for a pre-split one and inheriting «Winger VPN».
    assert.ok(Object.prototype.hasOwnProperty.call(merged, 'adminPanelName'));
    assert.equal(merged['adminPanelName'], null);
    assert.equal(readBrandingSettings(merged).adminPanelName, null);
  });

  it('a save about something else writes the key too', () => {
    const merged = mergeBrandingSettings({ existing: { brandName: stock }, patch: { tagline: 'Fast and quiet' } });
    assert.ok(Object.prototype.hasOwnProperty.call(merged, 'adminPanelName'));
    assert.equal(merged['adminPanelName'], null);
  });

  it('clearing the field returns the panel to its built-in name and stays there', () => {
    for (const cleared of ['', '   ', null]) {
      const merged = mergeBrandingSettings({
        existing: { brandName: '2GET SHOP', adminPanelName: 'Ops room' },
        patch: { adminPanelName: cleared },
      });
      assert.equal(merged['adminPanelName'], null, `cleared with ${JSON.stringify(cleared)}`);
      assert.equal(readBrandingSettings(merged).adminPanelName, null);
      assert.equal(merged['brandName'], '2GET SHOP');
    }
  });

  it('stores the name trimmed', () => {
    const merged = mergeBrandingSettings({ existing: {}, patch: { adminPanelName: '  Ops room  ' } });
    assert.equal(merged['adminPanelName'], 'Ops room');
  });
});

describe('the update contract for the panel name', () => {
  async function problems(body: Record<string, unknown>): Promise<string[]> {
    const dto = plainToInstance(UpdateBrandingSettingsDto, body);
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    return errors.map((error) => error.property);
  }

  it('accepts a name, an empty string and null', async () => {
    assert.deepEqual(await problems({ adminPanelName: 'Ops room' }), []);
    assert.deepEqual(await problems({ adminPanelName: '' }), []);
    assert.deepEqual(await problems({ adminPanelName: null }), []);
  });

  it('refuses what is not a name', async () => {
    assert.deepEqual(await problems({ adminPanelName: 42 }), ['adminPanelName']);
    assert.deepEqual(await problems({ adminPanelName: { name: 'Ops' } }), ['adminPanelName']);
    assert.deepEqual(await problems({ adminPanelName: 'x'.repeat(65) }), ['adminPanelName']);
  });

  it('holds the same length as the cabinet brand, measured after trimming', async () => {
    assert.deepEqual(await problems({ adminPanelName: 'x'.repeat(64) }), []);
    assert.deepEqual(await problems({ adminPanelName: `  ${'x'.repeat(64)}  ` }), []);
  });

  it('counts a panel-name-only save as a change, so it is written', () => {
    const dto = plainToInstance(UpdateBrandingSettingsDto, { adminPanelName: 'Ops room' });
    assert.deepEqual(extractUpdatedBrandingFields(dto), ['adminPanelName']);
    const cleared = plainToInstance(UpdateBrandingSettingsDto, { adminPanelName: null });
    assert.deepEqual(extractUpdatedBrandingFields(cleared), ['adminPanelName']);
  });
});

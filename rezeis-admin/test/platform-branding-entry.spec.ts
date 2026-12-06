import 'reflect-metadata';
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';

import { PlatformEntrySettingsDto } from '../src/modules/settings/dto/update-platform-settings.dto';
import { DEFAULT_PLATFORM_ENTRY } from '../src/modules/settings/interfaces/platform-branding.interface';
import {
  mergePlatformBranding,
  readPlatformBranding,
} from '../src/modules/settings/utils/platform-branding.util';

/**
 * «ЭКРАН ВХОДА» IN THE `Settings.platformPolicy` COLUMN (owner, 04.12.2026).
 *
 * The cabinet's sign-in and sign-up composition lives in one nested object. Two
 * properties make it safe to ship without a migration:
 *
 *  - EVERY field falls back on its own, so a column written by an older build —
 *    or half-edited by hand — still reads as a complete section, and an unknown
 *    enum value can never reach a cabinet that has no branch for it;
 *  - a PATCH merges KEY BY KEY, so the section can be saved one control at a
 *    time and a form that predates a field cannot reset it.
 */
describe('«Показывать тарифы гостям»', () => {
  it('is off on an install that never set it, and on anything but a boolean', () => {
    assert.equal(readPlatformBranding({}).entry.showTariffs, false);
    assert.equal(readPlatformBranding({ entry: { showTariffs: 'yes' } }).entry.showTariffs, false);
    assert.equal(readPlatformBranding({ entry: { showTariffs: true } }).entry.showTariffs, true);
  });

  it('is merged on its own: a save without it keeps it, a save with it changes only it', () => {
    const on = readPlatformBranding(mergePlatformBranding({ existing: {}, patch: { entry: { showTariffs: true } } }));
    assert.equal(on.entry.showTariffs, true);
    assert.equal(on.entry.showSupport, true);
    const stored = mergePlatformBranding({ existing: { entry: on.entry }, patch: { entry: { showSupport: false } } });
    const kept = readPlatformBranding(stored);
    assert.equal(kept.entry.showTariffs, true, 'an older form that does not send it cannot reset it');
    const off = readPlatformBranding(mergePlatformBranding({ existing: stored, patch: { entry: { showTariffs: false } } }));
    assert.equal(off.entry.showTariffs, false);
  });
});

describe('the planet on the entry screen: size and the strip of countries', () => {
  it('keeps today\'s look on an install that never set them', () => {
    const entry = readPlatformBranding({}).entry;
    assert.equal(entry.planetSize, 100);
    assert.equal(entry.placeStrip, true);
  });

  it('reads the size only as a whole percent from 60 to 140, and the strip only as a boolean', () => {
    assert.equal(readPlatformBranding({ entry: { planetSize: 60 } }).entry.planetSize, 60);
    assert.equal(readPlatformBranding({ entry: { planetSize: 140 } }).entry.planetSize, 140);
    for (const bad of [59, 141, 99.5, '120', null]) {
      assert.equal(readPlatformBranding({ entry: { planetSize: bad } }).entry.planetSize, 100, String(bad));
    }
    assert.equal(readPlatformBranding({ entry: { placeStrip: false } }).entry.placeStrip, false);
    assert.equal(readPlatformBranding({ entry: { placeStrip: 'no' } }).entry.placeStrip, true);
  });

  it('is merged on its own: a save without them keeps them, a save with them changes only them', () => {
    const set = mergePlatformBranding({
      existing: {},
      patch: { entry: { planetSize: 120, placeStrip: false } },
    });
    const stored = mergePlatformBranding({ existing: set, patch: { entry: { showSupport: false } } });
    const kept = readPlatformBranding(stored).entry;
    assert.equal(kept.planetSize, 120, 'an older form that does not send it cannot reset it');
    assert.equal(kept.placeStrip, false);
    const outOfRange = mergePlatformBranding({ existing: stored, patch: { entry: { planetSize: 500 } } });
    assert.equal(readPlatformBranding(outOfRange).entry.planetSize, 120, 'an out-of-range value keeps the stored one');
  });

  it('is validated by the DTO: 60–140 whole percent, boolean strip', async () => {
    const problems = async (plain: Record<string, unknown>) =>
      (await validate(plainToInstance(PlatformEntrySettingsDto, plain))).map((error) => error.property);
    assert.deepEqual(await problems({ planetSize: 60, placeStrip: false }), []);
    assert.deepEqual(await problems({ planetSize: 140 }), []);
    assert.deepEqual(await problems({ planetSize: 59 }), ['planetSize']);
    assert.deepEqual(await problems({ planetSize: 141 }), ['planetSize']);
    assert.deepEqual(await problems({ planetSize: 100.5 }), ['planetSize']);
    assert.deepEqual(await problems({ placeStrip: 'yes' }), ['placeStrip']);
  });
});

describe('reading the entry section', () => {
  it('gives the shipped composition when the column has no section at all', () => {
    assert.deepEqual(readPlatformBranding({}).entry, DEFAULT_PLATFORM_ENTRY);
    assert.deepEqual(readPlatformBranding(null).entry, DEFAULT_PLATFORM_ENTRY);
  });

  it('fills each missing field from the defaults, not the whole object', () => {
    const entry = readPlatformBranding({
      entry: { showProviders: false, width: 'wide' },
    }).entry;

    assert.equal(entry.showProviders, false);
    assert.equal(entry.width, 'wide');
    // Untouched keys keep the shipped value.
    assert.equal(entry.showLogo, true);
    assert.equal(entry.showSupport, true);
    assert.equal(entry.sheet, 'glass');
    assert.equal(entry.density, 'regular');
    assert.equal(entry.title, null);
  });

  it('refuses an enum value it has no branch for, and keeps the rest', () => {
    const entry = readPlatformBranding({
      entry: { sheet: 'cardboard', width: 42, density: 'SUPER', showLogo: 'yes' },
    }).entry;

    assert.equal(entry.sheet, 'glass');
    assert.equal(entry.width, 'medium');
    assert.equal(entry.density, 'regular');
    assert.equal(entry.showLogo, true, 'a non-boolean read as the default');
  });

  it('trims the two texts and reads a blank one as «как в кабинете»', () => {
    assert.equal(readPlatformBranding({ entry: { title: '  Вход  ' } }).entry.title, 'Вход');
    assert.equal(readPlatformBranding({ entry: { title: '   ' } }).entry.title, null);
  });

  it('reads the desktop pair, and keeps the classic screen when it cannot', () => {
    const entry = readPlatformBranding({
      entry: { format: 'split', side: 'right', visual: 'dither', showMarkers: false },
    }).entry;
    assert.equal(entry.format, 'split');
    assert.equal(entry.side, 'right');
    assert.equal(entry.visual, 'dither');
    assert.equal(entry.showMarkers, false);

    // Anything else is the shipped classic screen, not a crash on the login route.
    const refused = readPlatformBranding({
      entry: { format: 'panels', side: 'middle', visual: 'video' },
    }).entry;
    assert.equal(refused.format, 'classic');
    assert.equal(refused.side, 'left');
    assert.equal(refused.visual, 'none');
  });

  it('keeps a colour only as #rrggbb, and an unset one as null', () => {
    const set = readPlatformBranding({
      entry: { labelColor: '#FFD166', routeColor: '#00ff00' },
    }).entry;
    assert.equal(set.labelColor, '#ffd166', 'stored colours are normalised');
    assert.equal(set.routeColor, '#00ff00');

    const refused = readPlatformBranding({
      entry: { labelColor: 'red', routeColor: '#12345' },
    }).entry;
    assert.equal(refused.labelColor, null, 'a name of a colour reached three.js');
    assert.equal(refused.routeColor, null, 'a malformed hex reached three.js');

    assert.equal(readPlatformBranding({}).entry.labelColor, null);
  });
  it('keeps a media source only when a browser may load it, and the scrim in range', () => {
    const ok = readPlatformBranding({
      entry: { visual: 'media', mediaUrl: ' https://cdn.example/a.webp ', mediaScrim: 60 },
    }).entry;
    assert.equal(ok.mediaUrl, 'https://cdn.example/a.webp');
    assert.equal(ok.mediaScrim, 60);

    const script = readPlatformBranding({
      entry: { visual: 'media', mediaUrl: 'javascript:alert(1)' },
    }).entry;
    assert.equal(script.mediaUrl, null, 'a script URL reached the cabinet');

    assert.equal(readPlatformBranding({ entry: { mediaScrim: 300 } }).entry.mediaScrim, 35);
    assert.equal(readPlatformBranding({ entry: { mediaScrim: 12.5 } }).entry.mediaScrim, 35);
  });

  it('accepts a file the panel uploaded itself, and nothing that merely looks like one', () => {
    // «Загрузить файл» stores `/uploads/branding/<random>.<ext>`; the cabinet
    // relays that path from its own origin, video included — so the read path
    // must keep it instead of reading it as "not a source" and showing an empty
    // pane after a successful upload.
    assert.equal(
      readPlatformBranding({ entry: { visual: 'media', mediaUrl: '/uploads/branding/a1b2c3.mp4' } })
        .entry.mediaUrl,
      '/uploads/branding/a1b2c3.mp4',
    );
    for (const refused of [
      '/uploads/branding/../secret.mp4',
      '/uploads/branding/nested/a.mp4',
      '/uploads/branding/a.exe',
      '/uploads/other/a.mp4',
    ]) {
      assert.equal(
        readPlatformBranding({ entry: { visual: 'media', mediaUrl: refused } }).entry.mediaUrl,
        null,
        refused,
      );
    }
  });
});

describe('merging a patch into the entry section', () => {
  it('keeps a key the patch does not name', () => {
    const merged = mergePlatformBranding({
      existing: { entry: { showProviders: false, width: 'wide', title: 'Своё' } },
      patch: { entry: { showSupport: false } },
    });

    const entry = readPlatformBranding(merged).entry;
    assert.equal(entry.showSupport, false, 'the patched key did not land');
    assert.equal(entry.showProviders, false, 'a stored switch was lost');
    assert.equal(entry.width, 'wide', 'a stored width was lost');
    assert.equal(entry.title, 'Своё', 'a stored text was lost');
  });

  it('treats an explicit null as the value «use the cabinet’s own text»', () => {
    const merged = mergePlatformBranding({
      existing: { entry: { title: 'Своё', subtitle: 'Своё тоже' } },
      patch: { entry: { title: null } },
    });

    const entry = readPlatformBranding(merged).entry;
    assert.equal(entry.title, null);
    assert.equal(entry.subtitle, 'Своё тоже', 'the other text was dragged along');
  });

  it('leaves the section alone when the patch says nothing about it', () => {
    const merged = mergePlatformBranding({
      existing: { entry: { width: 'narrow' }, projectName: 'Rezeis' },
      patch: { projectName: 'Другое' },
    });

    assert.equal(readPlatformBranding(merged).entry.width, 'narrow');
    assert.equal(readPlatformBranding(merged).projectName, 'Другое');
  });

  it('carries keys it does not own, as the column is shared', () => {
    const merged = mergePlatformBranding({
      existing: { externalAuth: { emailPolicy: 'LINK' }, entry: { showLogo: false } },
      patch: { entry: { showLogo: true } },
    }) as Record<string, unknown>;

    assert.deepEqual(merged['externalAuth'], { emailPolicy: 'LINK' });
    assert.equal(readPlatformBranding(merged).entry.showLogo, true);
  });
});

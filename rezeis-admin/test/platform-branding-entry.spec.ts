import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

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

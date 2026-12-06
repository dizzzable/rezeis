import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { UpdateBrandingSettingsDto } from '../../src/modules/settings/dto/update-branding-settings.dto';
import {
  DASHBOARD_ICON_KEYS,
  ICON_EFFECTS,
  ICON_GLYPHS,
} from '../../src/modules/settings/interfaces/branding-settings.interface';
import {
  mergeBrandingSettings,
  readBrandingSettings,
  toCabinetBranding,
} from '../../src/modules/settings/utils/branding-settings.util';

/**
 * THE PANEL'S HALF OF A BRANDING ROUND TRIP, AS DATA.
 *
 * reiwa's round-trip specs (`icon-decor-round-trip`, …) drive the panel's form,
 * DTO and persistence and then the cabinet's guard and reader, end to end. They
 * can only do that where both checkouts sit side by side, so in CI — where each
 * repository is checked out alone — every case skipped.
 *
 * This module runs the panel's stages 2–4 (the API's DTO with `main.ts`'s pipe
 * options, the changed-field gate, the persistence normaliser and the cabinet
 * projection the internal endpoint serves) over a FIXED list of probe inputs,
 * and records what each one became: refused, or the exact value the cabinet is
 * sent. `reiwa-parity-digest.spec.ts` hashes that record; reiwa keeps the same
 * record in `test/support/panel-parity-manifest.ts`, pinned by the same
 * literal, and pushes every accepted value through the cabinet's guard and
 * reader in CI. The seam is checked on both sides of the wire without either
 * repository reading the other.
 *
 * What it does NOT cover: stage 1, the SPA's Zod form, which lives behind the
 * SPA's own module graph and is not loadable from this CommonJS runner. That
 * stage stays in reiwa's local-only cases, and the report says so.
 */

/** One probe's outcome: refused at the API, or what reached the cabinet's wire. */
export interface PanelSaveOutcome {
  readonly input: unknown;
  readonly accepted: boolean;
  /** The field as `toCabinetBranding(readBrandingSettings(stored))` serves it, JSON-round-tripped; `null` when refused. */
  readonly delivered: unknown;
}

/** The global `ValidationPipe`'s options in `src/main.ts`. */
const STRICT = { whitelist: true, forbidNonWhitelisted: true } as const;

/**
 * Save `{ [field]: value }` the way the settings API does, from an empty row,
 * and say what the cabinet would be sent. JSON at both ends: the HTTP body
 * loses every `undefined`, and so does the internal response.
 */
export function panelBrandingSave(field: string, value: unknown): PanelSaveOutcome {
  const body = JSON.parse(JSON.stringify({ [field]: value })) as Record<string, unknown>;
  const instance = plainToInstance(UpdateBrandingSettingsDto, body);
  const errors = validateSync(instance, STRICT);
  // Stage 3: a field that is not an own property of the DTO instance makes the
  // save a silent no-op — `200 OK`, nothing written. Recorded as a refusal.
  if (errors.length > 0 || !Object.prototype.hasOwnProperty.call(instance, field)) {
    return { input: value, accepted: false, delivered: null };
  }
  const stored = mergeBrandingSettings({ existing: {}, patch: body });
  const wire = JSON.parse(JSON.stringify(toCabinetBranding(readBrandingSettings(stored)))) as Record<
    string,
    unknown
  >;
  return { input: value, accepted: true, delivered: wire[field] ?? null };
}

/**
 * The `iconDecor` probes: the operator's real edits, every key, effect and
 * glyph the panel offers, a newer panel's unknown effect, and the spellings a
 * colour or a slug can arrive in. Built from the LIVE vocabularies, so a new
 * effect or key joins the probes — and moves the digest — by itself.
 */
export function iconDecorProbes(): Readonly<Record<string, unknown>> {
  const probes: Record<string, unknown> = {
    'the reported case': {
      quests: { effect: 'glow', color: '#f59e0b' },
      buy: { effect: 'pulse', color: '#22c55e' },
    },
    'every key the panel offers': Object.fromEntries(
      DASHBOARD_ICON_KEYS.map((key) => [key, { effect: 'pulse', color: '#ff0055' }]),
    ),
    'an effect from a newer panel': { quests: { effect: 'supernova' } },
    'a colour without its hash': { quests: { color: 'ff4081' } },
    'a three-digit colour': { bell: { color: '#0af' } },
    'an upper-case colour': { bell: { color: '#FF4081' } },
    'an eight-digit colour': { bell: { color: '#00aaff80' } },
    'an upper-case effect': { quests: { effect: 'Glow' } },
    'a padded effect': { quests: { effect: ' glow ' } },
    'an unknown member': { quests: { effect: 'glow', size: 2 } },
    'an empty entry': { quests: {} },
    'no decoration at all': {},
    'the 64-entry cap': Object.fromEntries(
      Array.from({ length: 64 }, (_, index) => [`icon-${index}`, { effect: 'glow' }]),
    ),
    'one over the cap': Object.fromEntries(
      Array.from({ length: 65 }, (_, index) => [`icon-${index}`, { effect: 'glow' }]),
    ),
  };
  for (const effect of ICON_EFFECTS) probes[`the '${effect}' effect`] = { quests: { effect } };
  for (const glyph of ICON_GLYPHS) probes[`the '${glyph}' glyph`] = { quests: { glyph } };
  return probes;
}

/** Every `iconDecor` probe through the panel's stages 2–4. */
export function iconDecorSaves(): Readonly<Record<string, PanelSaveOutcome>> {
  return Object.fromEntries(
    Object.entries(iconDecorProbes()).map(([name, value]) => [name, panelBrandingSave('iconDecor', value)]),
  );
}

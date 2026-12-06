import 'reflect-metadata';

import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';

import { UpdateBrandingSettingsDto } from '../../src/modules/settings/dto/update-branding-settings.dto';
import {
  APP_BACKGROUND_TEXTURES,
  DASHBOARD_ICON_KEYS,
  ICON_EFFECTS,
  ICON_GLYPHS,
  PLAN_CARD_TEXT_MODES,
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

/** The plan every single-entry `planCardStyles` probe is filed under. */
export const PLAN_CARD_PROBE_PLAN = 'plan_alpha';

/**
 * The `planCardStyles` probes: every shape each of the card's seven controls
 * can emit — gradients from the builder and pasted by hand, every accent
 * spelling, every texture preset, upload and URL shapes, an effect with and
 * without its props, every text mode — the spellings that must be refused,
 * and the 500-entry cap from both sides. Texture presets and text modes come
 * from the LIVE vocabularies, so a new one joins the probes by itself.
 */
export function planCardStyleProbes(): Readonly<Record<string, unknown>> {
  const one = (style: Record<string, unknown>): Record<string, unknown> => ({ [PLAN_CARD_PROBE_PLAN]: style });
  const gradient = 'linear-gradient(90deg,#111,#222)';
  const probes: Record<string, unknown> = {
    'a builder gradient': one({ gradient: 'linear-gradient(135deg, #6366f1 0%, #8b5cf6 100%)' }),
    'a two-stop gradient': one({ gradient }),
    'a radial gradient': one({ gradient: 'radial-gradient(circle at 30% 20%, #0ea5e9, #1e3a8a)' }),
    'a pasted gradient with colour functions and layers': one({
      gradient:
        'linear-gradient(135deg, rgba(99, 102, 241, 0.9) 0%, hsl(262 83% 58%) 100%), linear-gradient(45deg, #000 0%, #111 100%)',
    }),
    'a cleared gradient': one({ gradient: '', accent: '#22c55e' }),
    'a colour where a gradient belongs': one({ gradient: 'red' }),
    'a gradient carrying a url()': one({ gradient: 'linear-gradient(90deg,#111,#222), url(https://example.com/x.png)' }),
    'a lower-case accent': one({ accent: '#22c55e' }),
    'an upper-case accent': one({ accent: '#22C55E' }),
    'a three-digit accent': one({ accent: '#2c5' }),
    'an accent with alpha': one({ accent: '#22c55e80' }),
    'a padded accent': one({ accent: '  #22c55e  ' }),
    'a half-typed accent': one({ accent: '#22c5e' }),
    'a cleared accent': one({ accent: '', gradient }),
    'an uploaded texture': one({ textureUrl: '/uploads/branding/texture.png', texturePreset: null }),
    'a texture by https URL': one({ textureUrl: 'https://cdn.example.com/texture.png' }),
    'a texture as a data URI': one({ textureUrl: 'data:image/png;base64,iVBORw0KGgo=' }),
    'a texture by javascript URL': one({ textureUrl: 'javascript:alert(1)' }),
    'a texture back to none': one({ gradient, texturePreset: null, textureUrl: null }),
    'an unknown texture preset': one({ texturePreset: 'plaid' }),
    'an effect with its props': one({ gradient, cardEffect: 'silk', cardEffectProps: { speed: 4, scale: 1 } }),
    'an effect at an opacity step': one({ gradient, cardEffect: 'silk', cardEffectOpacity: 0.35000000000000003 }),
    'an effect turned off': one({ gradient, cardEffect: null }),
    'an effect from a newer panel': one({ gradient, cardEffect: 'hologram-rain' }),
    'an opacity out of range': one({ gradient, cardEffect: 'silk', cardEffectOpacity: 2 }),
    'a custom text colour, short': one({ gradient, text: { mode: 'custom', color: '#fff' } }),
    'a custom text colour, upper-case': one({ gradient, text: { mode: 'custom', color: '#22C55E' } }),
    'a custom text colour with alpha': one({ text: { mode: 'custom', color: '#22c55eff' } }),
    'a custom text mode without a colour': one({ text: { mode: 'custom', color: null } }),
    'a text mode from a newer panel': one({ gradient, text: { mode: 'shimmer', color: null } }),
    'an entry with every field empty': one({ gradient: '', accent: '', texturePreset: null, textureUrl: null }),
    'an unknown member': one({ gradient, sparkle: true }),
    'no plan styles at all': {},
    'the 500-entry cap': Object.fromEntries(
      Array.from({ length: 500 }, (_, index) => [`plan_${index}`, { accent: '#22c55e', gradient }]),
    ),
    'one over the cap': Object.fromEntries(
      Array.from({ length: 501 }, (_, index) => [`plan_${index}`, { accent: '#22c55e' }]),
    ),
  };
  for (const texturePreset of APP_BACKGROUND_TEXTURES) {
    probes[`the '${texturePreset}' texture`] = one({ texturePreset, textureUrl: null });
  }
  for (const mode of PLAN_CARD_TEXT_MODES) {
    if (mode === 'custom') continue;
    probes[`the '${mode}' text mode`] = one({ gradient, text: { mode, color: null } });
  }
  return probes;
}

/**
 * A map of `count` identical entries keyed `<keyPrefix>0 … <keyPrefix>(count-1)`,
 * written down as that sentence rather than as hundreds of lines. Only the
 * cap probes take this form; reiwa expands it back before its guard sees it.
 */
export interface UniformMap {
  readonly uniformEntries: number;
  readonly keyPrefix: string;
  readonly entry: unknown;
}

/** `map` as a `UniformMap` when it is a large one of identical entries, else unchanged. */
function summariseUniform(map: unknown, keyPrefix: string): unknown {
  if (typeof map !== 'object' || map === null || Array.isArray(map)) return map;
  const entries = Object.entries(map as Record<string, unknown>);
  if (entries.length < 100) return map;
  const first = JSON.stringify(entries[0]?.[1]);
  const uniform = entries.every(
    ([key, value], index) => key === `${keyPrefix}${index}` && JSON.stringify(value) === first,
  );
  return uniform ? { uniformEntries: entries.length, keyPrefix, entry: entries[0]?.[1] } : map;
}

/** Every `planCardStyles` probe through the panel's stages 2–4; the cap probes summarised. */
export function planCardStyleSaves(): Readonly<Record<string, PanelSaveOutcome>> {
  return Object.fromEntries(
    Object.entries(planCardStyleProbes()).map(([name, value]) => {
      const outcome = panelBrandingSave('planCardStyles', value);
      return [
        name,
        {
          input: summariseUniform(outcome.input, 'plan_'),
          accepted: outcome.accepted,
          delivered: summariseUniform(outcome.delivered, 'plan_'),
        },
      ];
    }),
  );
}

/** Every `iconDecor` probe through the panel's stages 2–4. */
export function iconDecorSaves(): Readonly<Record<string, PanelSaveOutcome>> {
  return Object.fromEntries(
    Object.entries(iconDecorProbes()).map(([name, value]) => [name, panelBrandingSave('iconDecor', value)]),
  );
}

import 'reflect-metadata';

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, it } from 'node:test';

import ts from 'typescript';

import { applyUploadResponseHeaders, MARKUP_UPLOAD_EXTENSIONS } from '../src/main';
import {
  APP_BACKGROUND_KINDS,
  APP_BACKGROUND_TEXTURES,
  BG_EFFECTS,
  BORDER_RADIUS_CLASSES,
  BRAND_LOGO_FRAMES,
  BRAND_PALETTE_SOURCES,
  CARD_EFFECT_SLOT_MODES,
  CARD_GRADIENT_SOURCES,
  CARD_LOGO_PRESETS,
  DASHBOARD_ICON_KEYS,
  ICON_COLOR_MODES,
  ICON_EFFECTS,
  ICON_GLYPHS,
  NAV_DESTINATIONS,
  NAV_ESSENTIAL_DESTINATIONS,
  NAV_MAX_VISIBLE,
  PLAN_CARD_TEXT_MODES,
  QR_EYE_SHAPES,
  QR_LOGO_PLATES,
  QR_LOGO_SIZES,
  QR_MODULE_SHAPES,
  QR_STYLE_PLAIN,
  SUBSCRIPTION_CARD_TEXT_MODES,
} from '../src/modules/settings/interfaces/branding-settings.interface';
import {
  QR_DARK_HEX_PATTERN,
  QR_LOGO_SRC_MAX_LENGTH,
  QR_LOGO_SRC_PATTERN,
  QR_LOGO_SVG_MAX_BYTES,
  QR_MAX_DARK_LUMINANCE,
  isQrLogoSrc,
  isUsableQrDark,
} from '../src/modules/settings/utils/branding-qr-style.util';
import { loginPolicy } from '../src/modules/auth/utils/login-policy.util';
import { iconDecorSaves, planCardStyleSaves } from './helpers/reiwa-parity-saves';

/**
 * THE PANEL'S HALF OF THE CROSS-REPO PARITY DIGEST.
 *
 * reiwa (the subscriber cabinet) mirrors several surfaces of this panel —
 * the `/uploads` header policy, the card effect catalog, the branding
 * vocabularies, and the later ones listed with their literals below. Its
 * guards used to read THIS repository's source text out of
 * a sibling checkout and skip when it was absent — which, in either
 * repository's CI, is always. So nothing anywhere enforced the parity except
 * a developer machine that happened to hold both trees: a one-sided edit to
 * any of these surfaces shipped green on both pipelines.
 *
 * The answer is a digest written down in BOTH repositories. reiwa states each
 * literal in the spec that guards the surface and computes it from
 * `test/support/panel-parity-manifest.ts`, its committed copy of the panel's
 * half. THIS file states the SAME literals and computes them from the
 * panel's LIVE sources — so a change to the panel without a new literal now
 * fails THIS repository's own test run, and the failure message names the
 * reiwa constant that has to move in the same change.
 *
 * Neither CI can read the other, stated plainly: if the panel changes AND
 * this file's literal is dutifully updated AND reiwa is never touched, both
 * pipelines stay green while the two repositories hold different digests for
 * the same surface. What this buys is that the divergence cannot happen by
 * ACCIDENT — it takes an edit to a constant whose failure message asked for
 * the other repository by name.
 *
 * Some surfaces are COPIES rather than two lists that must agree: code or CSS
 * a sync script puts into both trees byte-for-byte. For those reiwa keeps no
 * manifest — it hashes its own files the way the sync scripts do (LF form)
 * and this file hashes the panel's copy, and both land on the same literal.
 *
 * The digests are over MEANING, not bytes: object key order is normalised
 * away (a record is not a list), while every string, number, boolean, key
 * set and ARRAY ORDER is kept — reordering `MARKUP_UPLOAD_EXTENSIONS` or a
 * picker's options is a real change and moves the digest.
 */

// ── The digest machinery — a byte-for-byte mirror of reiwa's ────────────────

/**
 * Deterministic serialisation of the canonical form.
 *
 * Not `JSON.stringify`: that preserves insertion order for object keys, so
 * two sides which agree on every value but wrote them in a different order
 * would hash differently and the guard would fail on nothing.
 */
function canonicalise(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((element) => canonicalise(element)).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalise(record[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** SHA-256, hex, of the canonical form of `value`. */
function digestOf(value: unknown): string {
  return createHash('sha256').update(canonicalise(value), 'utf8').digest('hex');
}

/** `sha256("")` — pinned so a vacuous read cannot agree with itself forever. */
const EMPTY_INPUT_DIGEST =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** `digestOf({})` — the other shape a vacuous read takes. */
const EMPTY_OBJECT_DIGEST =
  '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a';

/** `digestOf([])`. */
const EMPTY_ARRAY_DIGEST =
  '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945';

/**
 * A fixture with a known canonical form, so the two properties this design
 * rests on are pinned rather than assumed: object keys are SORTED (`a` before
 * `b`, `c` before `d`) and array order is KEPT (`1` before `"x"`). A
 * canonicaliser that dropped values, flattened structure or sorted arrays
 * would still produce a stable digest for every real surface — and would be
 * blind. Identical values live in reiwa's `panel-parity-digest.ts`.
 */
const CANONICAL_FIXTURE = { b: [1, 'x'], a: { d: true, c: null } };
const CANONICAL_FIXTURE_FORM = '{"a":{"c":null,"d":true},"b":[1,"x"]}';
const CANONICAL_FIXTURE_DIGEST =
  '49bd9631390b56109ef9a77080d397067fdd5bfde2d9f67de64a11d73af2e3d3';

// ── The three literals — the answers, written down first ────────────────────

/**
 * SHA-256 of the canonical form of the `/uploads` policy
 * (`MARKUP_UPLOAD_EXTENSIONS` + `applyUploadResponseHeaders` in `src/main.ts`).
 *
 * Identical to `UPLOAD_POLICY_DIGEST` in `reiwa/test/api/upload-relay-headers.test.ts`,
 * which computes the same number from its committed copy of the policy.
 */
const UPLOAD_POLICY_DIGEST =
  '5867b819cfbca6d974151cfd1a2d2ee1dfd3bb81b49927e7537e1941c26ff958';

/**
 * SHA-256 of the canonical form of the card effect catalog
 * (`CARD_EFFECT_CATALOG` in `web/src/features/branding/card-effect-catalog.ts`).
 *
 * Identical to `CARD_EFFECT_PARITY_DIGEST` in `reiwa/test/web/card-effect-catalog-parity.test.ts`.
 */
const CARD_EFFECT_PARITY_DIGEST =
  '69ffc62564630a2eb08bc5973930057b0599d573cc1896c4f46fd603de459ba2';

/**
 * SHA-256 of the canonical form of the branding vocabularies (the interface,
 * the DTO and the form schema).
 *
 * Identical to `BRANDING_VOCABULARY_DIGEST` in `reiwa/test/web/branding-vocabulary-panel-parity.test.ts`.
 */
const BRANDING_VOCABULARY_DIGEST =
  '4dcb943aa3aa0af9f2739826c5de13befe16240556051278890c2baa1699fdaf';

/**
 * SHA-256 of the canonical form of what the branding page can word out of the
 * cabinet's delivery report (`web/src/features/branding/branding-delivery-fields.ts`).
 *
 * Identical to `BRANDING_DELIVERY_DIGEST` in `reiwa/test/web/branding-delivery-panel-parity.test.ts`.
 */
const BRANDING_DELIVERY_DIGEST =
  'b295e016cae1708e237b314a991e4ab96cc811c12039eca14db463ea21e6b373';

/**
 * SHA-256 of the canonical form of the icon-effect CSS this panel previews
 * with (`web/src/features/branding/icon-effects-preview.css`) — a COPY of the
 * marked block in reiwa's `web/src/index.css`, which reiwa hashes itself.
 *
 * Identical to `ICON_EFFECT_CSS_DIGEST` in `reiwa/test/web/icon-effect-css-parity.test.ts`.
 */
const ICON_EFFECT_CSS_DIGEST =
  '00aa2d9f4d1e86466edc1ca3877784aaff808b5fa3c74d5896bdeacc124d060a';

/**
 * SHA-256 of the canonical form of the card-effect components this panel is
 * the SOURCE of (`web/src/components/reactbits/`, copied into reiwa by
 * `web/scripts/sync-card-effects.mjs`): each file the manifest lists, hashed
 * from disk in LF form, plus the excluded names.
 *
 * Identical to `CARD_EFFECT_COMPONENTS_DIGEST` in `reiwa/web/test/card-effect-components-freeze.test.ts`,
 * which hashes reiwa's copies the same way.
 */
const CARD_EFFECT_COMPONENTS_DIGEST =
  'd2ea6b8d59f24301844f5f3a9e143d2a03d0e44e557cc4cbfba743907f88602a';

/**
 * SHA-256 of `{ files: { name: lfSha256(content) } }` over the four files of
 * the vendored QR renderer (`web/src/lib/qr/kit/`, copied from reiwa's
 * `web/src/lib/` by `web/scripts/sync-landing-kit.mjs`).
 *
 * Identical to `QR_KIT_DIGEST` in `reiwa/test/web/qr-style-round-trip.test.ts`,
 * which hashes the source files.
 */
const QR_KIT_DIGEST =
  'ac4f884e0db33c0653d85dc7bcf94d5a250877aa2379585d9e8fd59e377e1be4';

/**
 * SHA-256 of the canonical QR contract: the backend's closed vocabularies,
 * plain style, colour floor, logo address rule and size caps, and the
 * verdicts of `isUsableQrDark` / `isQrLogoSrc` on fixed probe lists.
 *
 * Identical to `QR_STYLE_CONTRACT_DIGEST` in `reiwa/test/web/qr-style-round-trip.test.ts`,
 * computed there from the cabinet's renderer.
 */
const QR_STYLE_CONTRACT_DIGEST =
  '495b9e91905fb94f2d9eb83e5731583ba5781531637b253fda33873407af03e7';

/**
 * SHA-256 of the canonical servers-globe surface: the vendored catalog
 * (`web/src/components/reactbits/originkit/globe-preferences.ts`, copied from
 * reiwa by `web/scripts/sync-originkit.mjs`) and the LF hashes of the files
 * that draw the planets.
 *
 * Identical to `SERVERS_GLOBE_DIGEST` in `reiwa/test/web/servers-globe-round-trip.test.ts`.
 */
const SERVERS_GLOBE_DIGEST =
  'afb13cf5761532f0e3d8852305da129cdd148c5578d9d8b7876581d95382d54e';

/**
 * SHA-256 of what this panel's API makes of a fixed list of `iconDecor`
 * saves (`iconDecorSaves()` in `test/helpers/reiwa-parity-saves.ts`): refused,
 * or the exact value the cabinet is sent.
 *
 * Identical to `ICON_DECOR_SAVES_DIGEST` in `reiwa/test/web/icon-decor-round-trip.test.ts`,
 * computed there from its committed copy, `PANEL_ICON_DECOR_SAVES`, whose every
 * accepted value it pushes through the cabinet's snapshot guard and theme
 * resolver.
 */
const ICON_DECOR_SAVES_DIGEST =
  'b9f8ab8879c4b0bdee0ff123ecf474aa2174be1f6428f83fd123c912e6cbba54';

/**
 * SHA-256 of what this panel's API makes of a fixed list of per-plan tariff-card
 * style saves (`planCardStyleSaves()` in `test/helpers/reiwa-parity-saves.ts`).
 *
 * Identical to `PLAN_CARD_STYLE_SAVES_DIGEST` in `reiwa/test/web/plan-card-styles-round-trip.test.ts`,
 * computed there from `PANEL_PLAN_CARD_STYLE_SAVES`, whose every accepted value
 * it pushes through the cabinet's snapshot guard and `resolvePlanCardStyle`.
 */
const PLAN_CARD_STYLE_SAVES_DIGEST =
  'eb4b4e14d05076dc75d8f6db547e7d0bc9c4937be540db3db024dff65fce83a7';

/**
 * SHA-256 of the canonical form of the panel's login policy (`loginPolicy` in
 * `src/modules/auth/utils/login-policy.util.ts`): the length bounds and the
 * character class of a login.
 *
 * Identical to `LOGIN_POLICY_DIGEST` in `reiwa/test/web/credential-rules-parity.test.ts`,
 * computed there from `PANEL_LOGIN_POLICY`, which it compares with the
 * cabinet's browser and BFF copies.
 */
const LOGIN_POLICY_DIGEST =
  '30d50db1b34608fbd6726ca894eba993fa69e29123a1537d7657842616347185';

/**
 * The message printed when a digest moves. It has to carry a REMEDY: two hex
 * strings with no remedy is a puzzle. It names the new value, this file's own
 * constant, and — the entire point — the constant in reiwa that has to change
 * in the same commit.
 */
function driftMessage(
  computed: string,
  ownConstant: string,
  reiwaConstant: string,
  reiwaFile: string,
  panelSources: readonly string[],
  // What reiwa has to do besides writing the literal. The default is the
  // manifest surfaces'; a synced copy names its sync script instead, because a
  // copy mirrored by hand is how copies drift.
  remedy = 'mirror the content change itself in reiwa/test/support/panel-parity-manifest.ts',
): string {
  return [
    'the committed digest no longer matches the panel content it is over.',
    '',
    `  computed now: ${computed}`,
    '',
    'Something in one of these changed:',
    ...panelSources.map((source) => `  - ${source}`),
    '',
    'TO FIX, IN ONE CHANGE, ON BOTH SIDES:',
    '  1. confirm the change above is intended — this digest is the only',
    '     thing that makes a one-sided edit to this surface visible;',
    `  2. set ${ownConstant} = "${computed}"`,
    '     in rezeis-admin/test/reiwa-parity-digest.spec.ts;',
    `  3. set ${reiwaConstant} to the SAME value`,
    `     in reiwa's ${reiwaFile},`,
    `     and ${remedy}.`,
    '',
    'Step 3 is not optional and nothing else enforces it: neither repository\'s',
    'CI can read the other. Skip it and the two halves of this policy drift',
    'apart with both pipelines green.',
  ].join('\n');
}

/** The vacuity floor every surface digest is asserted against. */
function assertNotEmptyDigest(digest: string, surface: string): void {
  for (const vacuous of [EMPTY_INPUT_DIGEST, EMPTY_OBJECT_DIGEST, EMPTY_ARRAY_DIGEST]) {
    assert.notEqual(
      digest,
      vacuous,
      `the pinned ${surface} digest is the digest of nothing — this guard is hashing an empty input`,
    );
  }
}

/** The canonicaliser itself, pinned once, the same way reiwa pins it. */
function assertCanonicaliserPinned(): void {
  assert.equal(canonicalise(CANONICAL_FIXTURE), CANONICAL_FIXTURE_FORM);
  assert.equal(digestOf(CANONICAL_FIXTURE), CANONICAL_FIXTURE_DIGEST);
}

// ── Surface 1: the /uploads header policy ───────────────────────────────────

interface LiveUploadHeader {
  readonly name: string;
  readonly value: string;
  readonly markupOnly: boolean;
}

/**
 * Derive the header list BEHAVIOURALLY, by calling the live helper against a
 * recording `res` — once for a markup extension and once for a file the
 * policy does not mark. A header that appears in both calls applies to every
 * upload; one that appears only for markup is the `Content-Disposition`
 * download-forcing header. This is stronger than reading the source text:
 * a change to the helper's condition or its header values lands here even
 * when the shape of the function does not move.
 */
function liveUploadHeaders(): LiveUploadHeader[] {
  const record = (path: string): Map<string, string> => {
    const set = new Map<string, string>();
    applyUploadResponseHeaders(
      {
        setHeader: (name: string, value: string): void => {
          set.set(name, value);
        },
      },
      path,
    );
    return set;
  };

  const markup = record('brand/logo.svg');
  const inline = record('brand/logo.png');

  const names = new Set([...markup.keys(), ...inline.keys()]);
  // Codepoint order, not `localeCompare`: the comparator must give the same
  // answer on every machine and CI image, or the digest would depend on the
  // runner's locale. For these ASCII header names the two agree anyway.
  return [...names]
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
    .map((name) => ({
      name,
      value: markup.get(name) ?? inline.get(name) ?? '',
      markupOnly: markup.has(name) && !inline.has(name),
    }));
}

// ── Surface 2: the card effect catalog ──────────────────────────────────────

const CATALOG_PATH = join(
  __dirname,
  '..',
  'web',
  'src',
  'features',
  'branding',
  'card-effect-catalog.ts',
);

interface LiveSlider {
  readonly min: number;
  readonly max: number;
  readonly default: number | null;
}

interface LiveCardEffect {
  readonly renderer: string;
  readonly fullOutputGamut: boolean;
  readonly sliders: Readonly<Record<string, LiveSlider>>;
}

/** Strip `satisfies` / `as` / parentheses to reach the literal underneath. */
function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (
    ts.isSatisfiesExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isParenthesizedExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function stringOf(node: ts.Expression | undefined): string | null {
  if (node === undefined) return null;
  const value = unwrap(node);
  return ts.isStringLiteralLike(value) ? value.text : null;
}

/**
 * The numeric value of a literal, including a negated one. `-90` is a prefix
 * unary expression over `90`; reading only `NumericLiteral` would silently
 * drop the minima of every slider that opens below zero.
 */
function numberOf(node: ts.Expression): number | null {
  const value = unwrap(node);
  if (ts.isNumericLiteral(value)) return Number(value.text);
  if (ts.isPrefixUnaryExpression(value) && value.operator === ts.SyntaxKind.MinusToken) {
    const operand = unwrap(value.operand);
    if (ts.isNumericLiteral(operand)) return -Number(operand.text);
  }
  return null;
}

function keyText(name: ts.PropertyName): string | null {
  if (
    ts.isIdentifier(name) ||
    ts.isStringLiteral(name) ||
    ts.isNoSubstitutionTemplateLiteral(name)
  ) {
    return name.text;
  }
  return null;
}

/**
 * Read `CARD_EFFECT_CATALOG` the way the compiler reads it.
 *
 * The catalog lives under `web/`, behind that build's own `@/` path alias, so
 * it is parsed from disk rather than imported — the same deliberate choice
 * `test/card-effect-catalog-contract.spec.ts` already makes. The AST, not a
 * regex: a line-shaped pattern over this file was shown (in that spec's
 * history) to silently miss or invent entries, and a guard that cannot see a
 * shape is a guard that certifies nothing.
 *
 * Only what reiwa's mirror holds survives into the digest: `renderer`,
 * `fullOutputGamut`, and every `type: 'slider'` control's `min`/`max`/`default`
 * keyed by the prop it drives. `name`, `palette` and non-slider controls are
 * deliberately not compared — a palette recolour is not a parity change.
 */
function liveCardEffectCatalog(): Readonly<Record<string, LiveCardEffect>> {
  const source = ts.createSourceFile(
    CATALOG_PATH,
    readFileSync(CATALOG_PATH, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  let literal: ts.ObjectLiteralExpression | null = null;
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name)) continue;
      if (declaration.name.text !== 'CARD_EFFECT_CATALOG') continue;
      if (declaration.initializer === undefined) continue;
      const candidate = unwrap(declaration.initializer);
      if (ts.isObjectLiteralExpression(candidate)) literal = candidate;
    }
  }
  assert.ok(literal, `no CARD_EFFECT_CATALOG object literal in ${CATALOG_PATH}`);

  const catalog: Record<string, LiveCardEffect> = {};
  for (const property of literal.properties) {
    assert.ok(
      ts.isPropertyAssignment(property),
      `panel catalog holds a ${ts.SyntaxKind[property.kind]}; it must stay a flat record of literal entries`,
    );
    const id = keyText(property.name);
    assert.ok(id, 'panel catalog entry has a key this test cannot read');

    const value = unwrap(property.initializer);
    assert.ok(ts.isObjectLiteralExpression(value), `panel catalog entry '${id}' is not an object literal`);

    let renderer: string | null = null;
    let fullOutputGamut = false;
    let sliders: Record<string, LiveSlider> = {};
    for (const field of value.properties) {
      if (!ts.isPropertyAssignment(field)) continue;
      const fieldName = keyText(field.name);
      if (fieldName === 'renderer') {
        const literalValue = unwrap(field.initializer);
        if (ts.isStringLiteral(literalValue)) renderer = literalValue.text;
      } else if (fieldName === 'fullOutputGamut') {
        fullOutputGamut = unwrap(field.initializer).kind === ts.SyntaxKind.TrueKeyword;
      } else if (fieldName === 'controls') {
        const controls = unwrap(field.initializer);
        assert.ok(
          ts.isArrayLiteralExpression(controls),
          `panel catalog entry '${id}' does not declare its controls as an array literal`,
        );
        sliders = {};
        for (const element of controls.elements) {
          const control = unwrap(element);
          if (!ts.isObjectLiteralExpression(control)) continue;

          let prop: string | null = null;
          let type: string | null = null;
          let min: number | null = null;
          let max: number | null = null;
          let fallback: number | null = null;
          for (const controlField of control.properties) {
            if (!ts.isPropertyAssignment(controlField)) continue;
            const controlFieldName = keyText(controlField.name);
            const controlValue = unwrap(controlField.initializer);
            if (controlFieldName === 'prop' && ts.isStringLiteral(controlValue)) {
              prop = controlValue.text;
            } else if (controlFieldName === 'type' && ts.isStringLiteral(controlValue)) {
              type = controlValue.text;
            } else if (controlFieldName === 'min') {
              min = numberOf(controlValue);
            } else if (controlFieldName === 'max') {
              max = numberOf(controlValue);
            } else if (controlFieldName === 'default') {
              fallback = numberOf(controlValue);
            }
          }
          if (type !== 'slider' || prop === null) continue;

          // Refused rather than skipped: a slider whose bounds this cannot
          // read would drop out of the digest in silence, and silence is what
          // the mirror must never be checked with.
          assert.ok(
            min !== null && max !== null,
            `panel slider '${id}.${prop}' declares no numeric min/max this test can read`,
          );
          sliders[prop] = { min, max, default: fallback };
        }
      }
    }
    assert.ok(renderer, `panel catalog entry '${id}' declares no string renderer`);
    catalog[id] = { renderer, fullOutputGamut, sliders };
  }
  return catalog;
}

// ── Surface 3: the branding vocabularies ────────────────────────────────────

const FORM_SCHEMA_PATH = join(
  __dirname,
  '..',
  'web',
  'src',
  'features',
  'branding',
  'branding-form-schema.ts',
);
const DTO_PATH = join(
  __dirname,
  '..',
  'src',
  'modules',
  'settings',
  'dto',
  'update-branding-settings.dto.ts',
);

/**
 * `export const NAME = ['a', 'b'] as const` → `['a', 'b']`.
 *
 * The form schema lives under `web/` behind the SPA's module resolution, so
 * like the catalog it is read from disk with the compiler's own parser.
 */
function readStringArrayConst(path: string, name: string): readonly string[] {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== name) continue;
      assert.ok(declaration.initializer !== undefined, `no \`${name}\` initializer in ${path}`);
      const initializer = unwrap(declaration.initializer);
      assert.ok(
        ts.isArrayLiteralExpression(initializer),
        `\`${name}\` in ${path} is no longer an array literal`,
      );
      const values = initializer.elements.map(
        (element) => stringOf(element) ?? '<non-literal>',
      );
      assert.ok(
        values.length > 0,
        `\`${name}\` in ${path} parsed as empty — an empty vocabulary would pass every comparison below`,
      );
      assert.ok(
        !values.includes('<non-literal>'),
        `\`${name}\` in ${path} holds a member this test cannot read`,
      );
      return values;
    }
  }
  assert.fail(`no \`${name}\` declaration in ${path}`);
}

/** The keys of `export const NAME = { key: …, … }` — the form's own dropdown order. */
function readObjectKeysConst(path: string, name: string): readonly string[] {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );

  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== name) continue;
      assert.ok(declaration.initializer !== undefined, `no \`${name}\` initializer in ${path}`);
      const initializer = unwrap(declaration.initializer);
      assert.ok(
        ts.isObjectLiteralExpression(initializer),
        `\`${name}\` in ${path} is no longer an object literal`,
      );
      const keys = initializer.properties.map((property) => {
        assert.ok(
          ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property),
          `\`${name}\` in ${path} holds a ${ts.SyntaxKind[property.kind]}; this test can only read a flat record`,
        );
        const key = keyText(property.name);
        assert.ok(key, `\`${name}\` in ${path} has a key this test cannot read`);
        return key;
      });
      assert.ok(keys.length > 0, `\`${name}\` in ${path} parsed as empty`);
      return keys;
    }
  }
  assert.fail(`no \`${name}\` declaration in ${path}`);
}

/**
 * The DTO's raw text, for the two facts the mirror holds about it: how many
 * `borderRadius` properties carry `@IsBorderRadiusClass()` (the layer that
 * tells the OPERATOR their input was wrong — lose the decorator and a bad
 * class is silently repaired on read), and every inline `@IsIn([...])`
 * vocabulary (the theme-mode discriminators, which the DTO spells out rather
 * than importing a named list).
 */
function liveDtoFacts(): {
  readonly borderRadius: { readonly declarations: number; readonly validators: number };
  readonly isInVocabularies: readonly (readonly string[])[];
} {
  const dto = readFileSync(DTO_PATH, 'utf8');
  const declarations = (dto.match(/public borderRadius[!?]?:/g) ?? []).length;
  const validators = (dto.match(/@IsBorderRadiusClass\(\)/g) ?? []).length;

  // Each list is SORTED and so is the outer list: `@IsIn` is a set membership
  // test, so the order a decorator writes its members in changes nothing an
  // operator or a subscriber can see.
  const isInVocabularies = [...dto.matchAll(/@IsIn\(\[([^\]]*)\]/g)]
    .map((match) =>
      match[1]
        .split(',')
        .map((piece) => piece.trim().replace(/^['"`]|['"`]$/g, ''))
        .filter((piece) => piece.length > 0)
        .sort(),
    )
    .sort((left, right) => (left.join(',') < right.join(',') ? -1 : left.join(',') > right.join(',') ? 1 : 0));

  return { borderRadius: { declarations, validators }, isInVocabularies };
}

// ── Surface 4: the branding delivery notice ─────────────────────────────────

const DELIVERY_FIELDS_PATH = join(
  __dirname,
  '..',
  'web',
  'src',
  'features',
  'branding',
  'branding-delivery-fields.ts',
);

/** `const NAME = /…/flags` → its source and flags, read with the compiler's parser. */
function readRegexConst(path: string, name: string): { readonly source: string; readonly flags: string } {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.name.text !== name) continue;
      assert.ok(declaration.initializer !== undefined, `no \`${name}\` initializer in ${path}`);
      const initializer = unwrap(declaration.initializer);
      assert.ok(
        initializer.kind === ts.SyntaxKind.RegularExpressionLiteral,
        `\`${name}\` in ${path} is no longer a regular expression literal`,
      );
      const text = (initializer as ts.RegularExpressionLiteral).text;
      const close = text.lastIndexOf('/');
      // Through `RegExp` rather than sliced, so `source` is spelled exactly as
      // reiwa's manifest spells it (`RegExp.prototype.source`).
      const regex = new RegExp(text.slice(1, close), text.slice(close + 1));
      return { source: regex.source, flags: regex.flags };
    }
  }
  assert.fail(`no \`${name}\` declaration in ${path}`);
}

/**
 * What the branding page has words for, in the shape of reiwa's
 * `PANEL_BRANDING_DELIVERY`: the labelled guard keys and the plain reasons,
 * both SORTED (they are lookup tables — no operator sees their order), and the
 * two patterns that read a reason carrying its own bounds, sorted by source.
 */
function liveBrandingDelivery(): {
  readonly fields: readonly string[];
  readonly reasons: readonly string[];
  readonly boundedReasonPatterns: readonly { readonly source: string; readonly flags: string }[];
} {
  const codepoint = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
  return {
    fields: [...readObjectKeysConst(DELIVERY_FIELDS_PATH, 'BRANDING_DELIVERY_FIELD_LABELS')].sort(codepoint),
    reasons: [...readStringArrayConst(DELIVERY_FIELDS_PATH, 'BRANDING_DELIVERY_REASONS')].sort(codepoint),
    boundedReasonPatterns: ['OUT_OF_RANGE', 'TOO_MANY']
      .map((name) => readRegexConst(DELIVERY_FIELDS_PATH, name))
      .sort((left, right) => codepoint(left.source, right.source)),
  };
}

// ── Surface 5: the icon-effect CSS ──────────────────────────────────────────

const ICON_EFFECT_CSS_PATH = join(
  __dirname,
  '..',
  'web',
  'src',
  'features',
  'branding',
  'icon-effects-preview.css',
);

const ICON_EFFECTS_BEGIN = '/* icon-effects:begin';
const ICON_EFFECTS_END = '/* icon-effects:end */';

/**
 * The one thing the panel's copy may add: every reduced-motion rule is scoped
 * so the operator's motion switch can lift them all at once. It is taken off
 * before hashing — reiwa's rules carry no such scope and must never grow one.
 */
const PANEL_MOTION_SCOPE = ':root:not([data-force-icon-motion]) ';

/**
 * The canonical form reiwa's `icon-effect-css-parity.test.ts` hashes from its
 * `index.css`: the marked block (LF, trimmed) and the reduced-motion
 * `.icon-effect-*` lines, sorted — the same extraction, line for line.
 */
function liveIconEffectCss(): { readonly rules: string; readonly reducedMotion: readonly string[] } {
  const css = readFileSync(ICON_EFFECT_CSS_PATH, 'utf8');
  const from = css.indexOf(ICON_EFFECTS_BEGIN);
  const to = css.indexOf(ICON_EFFECTS_END);
  assert.ok(from !== -1 && to !== -1, `the icon-effects markers are gone from ${ICON_EFFECT_CSS_PATH}`);
  const rules = css
    .slice(css.indexOf('\n', from) + 1, to)
    .replace(/\r\n/g, '\n')
    .trim();

  const at = css.indexOf('@media (prefers-reduced-motion: reduce) {');
  assert.ok(at !== -1, `no reduced-motion block in ${ICON_EFFECT_CSS_PATH}`);
  const scoped = css
    .slice(at, css.indexOf('\n}', at))
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.includes('.icon-effect-'));
  for (const rule of scoped) {
    assert.ok(
      rule.startsWith(PANEL_MOTION_SCOPE),
      `this reduced-motion rule ignores the panel's motion switch: ${rule}`,
    );
  }
  const reducedMotion = scoped
    .map((rule) => rule.slice(PANEL_MOTION_SCOPE.length))
    .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  return { rules, reducedMotion };
}

// ── Copy surfaces: files that exist byte-for-byte in both trees ─────────────

/**
 * SHA-256 of a source file's canonical LF form — the hash every sync script
 * in the pair writes into its manifest (`core.autocrlf=true` makes the same
 * committed bytes CRLF on disk). Identical to reiwa's `lfSha256`.
 */
function lfSha256(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/g, '\n'), 'utf8').digest('hex');
}

/** `{ name: lfSha256(content) }` for each listed file in `dir`, read from disk. */
function hashFiles(dir: string, names: readonly string[]): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of names) files[name] = lfSha256(readFileSync(join(dir, name), 'utf8'));
  return files;
}

// ── Surface 6: the card-effect components ───────────────────────────────────

const REACTBITS_DIR = join(__dirname, '..', 'web', 'src', 'components', 'reactbits');

/**
 * The canonical form reiwa's freeze test hashes from its copies. The NAMES
 * come from this tree's `card-effects.manifest.json` (the sync script writes
 * the same file into both trees), the HASHES from the files themselves — so a
 * component edited here without a re-sync moves this digest even though the
 * manifest did not change.
 */
function liveCardEffectComponents(): {
  readonly files: Readonly<Record<string, string>>;
  readonly excluded: readonly string[];
} {
  const manifest = JSON.parse(readFileSync(join(REACTBITS_DIR, 'card-effects.manifest.json'), 'utf8')) as {
    readonly files: Readonly<Record<string, string>>;
    readonly excluded: Readonly<Record<string, string>>;
  };
  const codepoint = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
  return {
    files: hashFiles(REACTBITS_DIR, Object.keys(manifest.files).sort(codepoint)),
    excluded: Object.keys(manifest.excluded).sort(codepoint),
  };
}

// ── Surface 7: the QR renderer kit and the QR style contract ────────────────

const QR_KIT_DIR = join(__dirname, '..', 'web', 'src', 'lib', 'qr', 'kit');
const QR_KIT_FILES = ['qr-logo-source.ts', 'qr-logo.ts', 'qr-options.ts', 'qr-style.ts'] as const;

/**
 * Colours the two contrast rules must give the same verdict on. The SAME list
 * is written in reiwa's `qr-style-round-trip.test.ts`; it is part of the
 * digest, so editing it on one side only is itself a drift.
 */
const QR_DARK_PROBES = [
  '#000', '#000000', '#595959', '#5a5a5a', '#5A5A5A', '#1e3a8a', '#1E3A8A', '#123',
  '#767676', '#808080', '#ffffff', '#ff0000', '#00ff00', '#0000ff', '#7f1d1d',
  '#14532d', '#3b0764', '#5959', '#gggggg', '000000', '#0000007f',
] as const;

/** Logo addresses the two address rules must give the same verdict on. Same list in reiwa. */
const QR_LOGO_SRC_PROBES = [
  '/uploads/branding/qr-logo.png',
  '/uploads/branding/QR_Logo-2.JPEG',
  '/uploads/branding/a.jpg',
  '/uploads/branding/a.webp',
  '/uploads/branding/a.svg',
  '/uploads/branding/a.gif',
  '/uploads/branding/.png',
  '/uploads/branding/../icons/a.png',
  '/uploads/branding/a..png',
  '/uploads/icons/a.png',
  'https://cdn.example.com/qr-logo.png',
  `/uploads/branding/${'a'.repeat(240)}.png`,
  `/uploads/branding/${'a'.repeat(230)}.png`,
] as const;

/**
 * The backend's half of the QR contract, in the shape reiwa builds from its
 * renderer. Imported LIVE: these are the constants the DTO (`QrStyleDto`,
 * `QrLogoDto`) and the reader (`readQrStyle`) actually use, so a rename
 * fails this spec's compilation rather than a parse.
 */
function liveQrStyleContract(): Record<string, unknown> {
  const pattern = (regex: RegExp): { readonly source: string; readonly flags: string } => ({
    source: regex.source,
    flags: regex.flags,
  });
  return {
    moduleShapes: [...QR_MODULE_SHAPES],
    eyeShapes: [...QR_EYE_SHAPES],
    logoSizes: [...QR_LOGO_SIZES],
    logoPlates: [...QR_LOGO_PLATES],
    plain: QR_STYLE_PLAIN,
    maxDarkLuminance: QR_MAX_DARK_LUMINANCE,
    darkHexPattern: pattern(QR_DARK_HEX_PATTERN),
    logoSrcPattern: pattern(QR_LOGO_SRC_PATTERN),
    logoSrcMaxLength: QR_LOGO_SRC_MAX_LENGTH,
    logoSvgMaxBytes: QR_LOGO_SVG_MAX_BYTES,
    darkVerdicts: Object.fromEntries(QR_DARK_PROBES.map((probe) => [probe, isUsableQrDark(probe)])),
    logoSrcVerdicts: Object.fromEntries(QR_LOGO_SRC_PROBES.map((probe) => [probe, isQrLogoSrc(probe)])),
  };
}

// ── Surface 8: the servers globe ────────────────────────────────────────────

const ORIGINKIT_DIR = join(__dirname, '..', 'web', 'src', 'components', 'reactbits', 'originkit');

/**
 * Node's own `import()`, out of TypeScript's reach: a written `import()` is
 * compiled to `require` here, and a type import of the SPA file would pull the
 * SPA's program into this one. The same device `mini-app-page-picker-saves`
 * uses; Node strips the file's types itself.
 */
const importNative = new Function('specifier', 'return import(specifier)') as (
  specifier: string,
) => Promise<unknown>;

/** What this spec reads of the vendored `globe-preferences.ts`, typed here. */
interface GlobePreferencesModule {
  readonly GLOBE_CATALOG: Readonly<Record<string, unknown>>;
  readonly GLOBE_VARIANTS: readonly string[];
  readonly DEFAULT_GLOBE_VARIANT: string;
  readonly GLOBE_COMPONENT_FILE: Readonly<Record<string, string>>;
  readonly GLOBE_SUPPORT_FILES: readonly string[];
}

/**
 * The canonical globe surface reiwa's `servers-globe-round-trip.test.ts`
 * hashes: the catalog the panel's control offers (read from the panel's own
 * vendored copy, which is what that control imports), and the LF hashes of
 * the files that draw each planet.
 */
async function liveServersGlobe(): Promise<Record<string, unknown>> {
  const globe = (await importNative(
    pathToFileURL(join(ORIGINKIT_DIR, 'globe-preferences.ts')).href,
  )) as GlobePreferencesModule;
  const names = [...Object.values(globe.GLOBE_COMPONENT_FILE), ...globe.GLOBE_SUPPORT_FILES].sort(
    (left, right) => (left < right ? -1 : left > right ? 1 : 0),
  );
  return {
    variants: [...globe.GLOBE_VARIANTS],
    defaultVariant: globe.DEFAULT_GLOBE_VARIANT,
    catalog: globe.GLOBE_CATALOG,
    componentFiles: globe.GLOBE_COMPONENT_FILE,
    files: hashFiles(ORIGINKIT_DIR, names),
  };
}

// ── The specs ───────────────────────────────────────────────────────────────

describe('reiwa parity digest', () => {
  describe('upload policy surface', () => {
    it('states the digest literal twice, over something', () => {
      // THE ANSWER, restated. If someone edits the constant at the top to
      // match a changed policy, this line objects — which is the whole point
      // of writing the expected value down twice.
      assert.equal(
        UPLOAD_POLICY_DIGEST,
        '5867b819cfbca6d974151cfd1a2d2ee1dfd3bb81b49927e7537e1941c26ff958',
      );

      assertCanonicaliserPinned();

      // NON-VACUITY of this surface's INPUT: a helper that set no headers, or
      // an extension list that read back empty, hashes to one of the three
      // digests below and would then agree with itself forever.
      const headers = liveUploadHeaders();
      assert.ok(
        MARKUP_UPLOAD_EXTENSIONS.length > 0,
        'MARKUP_UPLOAD_EXTENSIONS is empty — /uploads forces nothing to download',
      );
      assert.ok(headers.length > 0, 'applyUploadResponseHeaders set no headers at all');
      const form = canonicalise({ markupExtensions: [...MARKUP_UPLOAD_EXTENSIONS], headers });
      assert.ok(form.length > 200, 'the canonical upload policy came out empty');
      assert.ok(form.includes('".svg"'), 'the canonical upload policy lost its extensions');
      assertNotEmptyDigest(UPLOAD_POLICY_DIGEST, 'upload policy');
    });

    it('computes the digest from the LIVE /uploads policy', () => {
      const computed = digestOf({
        markupExtensions: [...MARKUP_UPLOAD_EXTENSIONS],
        headers: liveUploadHeaders(),
      });
      assert.equal(
        computed,
        UPLOAD_POLICY_DIGEST,
        driftMessage(computed, 'UPLOAD_POLICY_DIGEST', 'UPLOAD_POLICY_DIGEST', 'test/api/upload-relay-headers.test.ts', [
          'rezeis-admin/src/main.ts — MARKUP_UPLOAD_EXTENSIONS, applyUploadResponseHeaders',
        ]),
      );
    });
  });

  describe('card effect surface', () => {
    it('states the digest literal twice, over something', () => {
      assert.equal(
        CARD_EFFECT_PARITY_DIGEST,
        '69ffc62564630a2eb08bc5973930057b0599d573cc1896c4f46fd603de459ba2',
      );

      assertCanonicaliserPinned();

      // NON-VACUITY: a catalog that parsed as nothing would hash to one of
      // the three below and agree with itself forever.
      const catalog = liveCardEffectCatalog();
      assert.ok(
        Object.keys(catalog).length > 20,
        `expected the panel to offer more than 20 effects, read ${Object.keys(catalog).length}`,
      );
      const form = canonicalise(catalog);
      assert.ok(form.length > 5000, 'the canonical panel catalog came out empty');
      assert.ok(form.includes('"renderer"'), 'the canonical panel catalog lost its renderers');
      assert.ok(form.includes('"sliders"'), 'the canonical panel catalog lost its sliders');
      assertNotEmptyDigest(CARD_EFFECT_PARITY_DIGEST, 'card effect');
    });

    it('computes the digest from the LIVE card effect catalog', () => {
      const computed = digestOf(liveCardEffectCatalog());
      assert.equal(
        computed,
        CARD_EFFECT_PARITY_DIGEST,
        driftMessage(computed, 'CARD_EFFECT_PARITY_DIGEST', 'CARD_EFFECT_PARITY_DIGEST', 'test/web/card-effect-catalog-parity.test.ts', [
          'rezeis-admin/web/src/features/branding/card-effect-catalog.ts — CARD_EFFECT_CATALOG',
        ]),
      );
    });
  });

  describe('branding vocabulary surface', () => {
    it('states the digest literal twice, over something', () => {
      assert.equal(
        BRANDING_VOCABULARY_DIGEST,
        '4dcb943aa3aa0af9f2739826c5de13befe16240556051278890c2baa1699fdaf',
      );

      assertCanonicaliserPinned();

      // NON-VACUITY: 25 vocabularies in the mirror; a reader that lost the
      // interface, the form schema or the DTO hashes to one of the three
      // below and agrees with itself forever.
      const vocabularies = liveBrandingVocabularies();
      assert.equal(
        Object.keys(vocabularies).length,
        25,
        'the number of mirrored branding vocabularies moved — update this count and BOTH repositories',
      );
      for (const [name, values] of Object.entries(vocabularies)) {
        assert.ok(values.length > 0, `\`${name}\` read back empty`);
      }
      const dtoFacts = liveDtoFacts();
      assert.ok(
        dtoFacts.isInVocabularies.length > 1,
        "the DTO's inline @IsIn vocabularies read back as none",
      );
      assertNotEmptyDigest(BRANDING_VOCABULARY_DIGEST, 'branding vocabulary');
    });

    it('computes the digest from the LIVE branding vocabularies', () => {
      const computed = digestOf({
        vocabularies: liveBrandingVocabularies(),
        navMaxVisible: NAV_MAX_VISIBLE,
        dtoBorderRadius: liveDtoFacts().borderRadius,
        dtoIsInVocabularies: liveDtoFacts().isInVocabularies,
      });
      assert.equal(
        computed,
        BRANDING_VOCABULARY_DIGEST,
        driftMessage(computed, 'BRANDING_VOCABULARY_DIGEST', 'BRANDING_VOCABULARY_DIGEST', 'test/web/branding-vocabulary-panel-parity.test.ts', [
          'rezeis-admin/src/modules/settings/interfaces/branding-settings.interface.ts',
          'rezeis-admin/src/modules/settings/dto/update-branding-settings.dto.ts',
          'rezeis-admin/web/src/features/branding/branding-form-schema.ts',
        ]),
      );
    });
  });

  describe('branding delivery surface', () => {
    it('states the digest literal twice, over something', () => {
      assert.equal(
        BRANDING_DELIVERY_DIGEST,
        'b295e016cae1708e237b314a991e4ab96cc811c12039eca14db463ea21e6b373',
      );

      assertCanonicaliserPinned();

      // NON-VACUITY: the page labels some forty guard keys and words some
      // thirty reasons; a reader that lost either hashes to something stable.
      const delivery = liveBrandingDelivery();
      assert.ok(delivery.fields.length > 40, `read only ${delivery.fields.length} labelled fields`);
      assert.ok(delivery.reasons.length > 25, `read only ${delivery.reasons.length} reasons`);
      assert.equal(delivery.boundedReasonPatterns.length, 2);
      assertNotEmptyDigest(BRANDING_DELIVERY_DIGEST, 'branding delivery');
    });

    it('computes the digest from the LIVE delivery vocabulary', () => {
      const computed = digestOf(liveBrandingDelivery());
      assert.equal(
        computed,
        BRANDING_DELIVERY_DIGEST,
        driftMessage(computed, 'BRANDING_DELIVERY_DIGEST', 'BRANDING_DELIVERY_DIGEST', 'test/web/branding-delivery-panel-parity.test.ts', [
          'rezeis-admin/web/src/features/branding/branding-delivery-fields.ts — BRANDING_DELIVERY_FIELD_LABELS, BRANDING_DELIVERY_REASONS, OUT_OF_RANGE, TOO_MANY',
        ], 'regenerate PANEL_BRANDING_DELIVERY in reiwa/test/support/panel-parity-manifest.ts — and if the cabinet added the field or reason, this side is the one missing its words'),
      );
    });
  });

  describe('icon effect CSS surface', () => {
    it('states the digest literal twice, over something', () => {
      assert.equal(
        ICON_EFFECT_CSS_DIGEST,
        '00aa2d9f4d1e86466edc1ca3877784aaff808b5fa3c74d5896bdeacc124d060a',
      );

      assertCanonicaliserPinned();

      const css = liveIconEffectCss();
      assert.ok(css.rules.length > 500, 'the marked icon-effect block read back (nearly) empty');
      for (const effect of ['pulse', 'shake', 'glow', 'glint', 'iridescent']) {
        assert.ok(css.rules.includes(`.icon-effect-${effect}`), `the copy has no rule for .icon-effect-${effect}`);
      }
      assert.ok(css.reducedMotion.length > 0, 'no reduced-motion icon rules read back');
      assertNotEmptyDigest(ICON_EFFECT_CSS_DIGEST, 'icon effect CSS');
    });

    it("computes the digest from the panel's LIVE copy", () => {
      const computed = digestOf(liveIconEffectCss());
      assert.equal(
        computed,
        ICON_EFFECT_CSS_DIGEST,
        driftMessage(computed, 'ICON_EFFECT_CSS_DIGEST', 'ICON_EFFECT_CSS_DIGEST', 'test/web/icon-effect-css-parity.test.ts', [
          'rezeis-admin/web/src/features/branding/icon-effects-preview.css — the marked block and its reduced-motion rules',
        ], "make the change in reiwa's web/src/index.css (the source of this copy) and copy the marked block back here unchanged — an edit made here alone is a preview that lies"),
      );
    });
  });

  describe('card effect components surface', () => {
    it('states the digest literal twice, over something', () => {
      assert.equal(
        CARD_EFFECT_COMPONENTS_DIGEST,
        'd2ea6b8d59f24301844f5f3a9e143d2a03d0e44e557cc4cbfba743907f88602a',
      );

      assertCanonicaliserPinned();

      const components = liveCardEffectComponents();
      assert.ok(
        Object.keys(components.files).length >= 30,
        `the card-effect manifest lists only ${Object.keys(components.files).length} components`,
      );
      assert.deepEqual(components.excluded, ['Aurora.tsx', 'paper.tsx']);
      assertNotEmptyDigest(CARD_EFFECT_COMPONENTS_DIGEST, 'card effect components');
    });

    it('computes the digest from the LIVE components', () => {
      const computed = digestOf(liveCardEffectComponents());
      assert.equal(
        computed,
        CARD_EFFECT_COMPONENTS_DIGEST,
        driftMessage(computed, 'CARD_EFFECT_COMPONENTS_DIGEST', 'CARD_EFFECT_COMPONENTS_DIGEST', 'web/test/card-effect-components-freeze.test.ts', [
          'rezeis-admin/web/src/components/reactbits/*.tsx — every component card-effects.manifest.json lists',
          'rezeis-admin/web/src/components/reactbits/card-effects.manifest.json — the list itself',
        ], 'run web/scripts/sync-card-effects.mjs here so reiwa gets the same components and manifest'),
      );
    });
  });

  describe('QR renderer kit surface', () => {
    it('states the digest literal twice, over something', () => {
      assert.equal(QR_KIT_DIGEST, 'ac4f884e0db33c0653d85dc7bcf94d5a250877aa2379585d9e8fd59e377e1be4');
      assertCanonicaliserPinned();
      assertNotEmptyDigest(QR_KIT_DIGEST, 'QR kit');
    });

    it('computes the digest from the LIVE kit copy', () => {
      const computed = digestOf({ files: hashFiles(QR_KIT_DIR, QR_KIT_FILES) });
      assert.equal(
        computed,
        QR_KIT_DIGEST,
        driftMessage(computed, 'QR_KIT_DIGEST', 'QR_KIT_DIGEST', 'test/web/qr-style-round-trip.test.ts', [
          'rezeis-admin/web/src/lib/qr/kit/ — qr-style.ts, qr-options.ts, qr-logo.ts, qr-logo-source.ts',
        ], "make the change in reiwa's web/src/lib/ (the source) and run web/scripts/sync-landing-kit.mjs here — the kit is never edited by hand"),
      );
    });
  });

  describe('QR style contract surface', () => {
    it('states the digest literal twice, over something', () => {
      assert.equal(
        QR_STYLE_CONTRACT_DIGEST,
        '495b9e91905fb94f2d9eb83e5731583ba5781531637b253fda33873407af03e7',
      );
      assertCanonicaliserPinned();

      // NON-VACUITY: the probes must split both ways, or a rule that answered
      // the same for everything would hash to a stable, meaningless value.
      const contract = liveQrStyleContract();
      const dark = Object.values(contract.darkVerdicts as Record<string, boolean>);
      const src = Object.values(contract.logoSrcVerdicts as Record<string, boolean>);
      assert.ok(dark.includes(true) && dark.includes(false), 'the colour probes no longer split');
      assert.ok(src.includes(true) && src.includes(false), 'the logo address probes no longer split');
      assertNotEmptyDigest(QR_STYLE_CONTRACT_DIGEST, 'QR style contract');
    });

    it('computes the digest from the LIVE backend rules', () => {
      const computed = digestOf(liveQrStyleContract());
      assert.equal(
        computed,
        QR_STYLE_CONTRACT_DIGEST,
        driftMessage(computed, 'QR_STYLE_CONTRACT_DIGEST', 'QR_STYLE_CONTRACT_DIGEST', 'test/web/qr-style-round-trip.test.ts', [
          'rezeis-admin/src/modules/settings/interfaces/branding-settings.interface.ts — QR_MODULE_SHAPES, QR_EYE_SHAPES, QR_LOGO_SIZES, QR_LOGO_PLATES, QR_STYLE_PLAIN',
          'rezeis-admin/src/modules/settings/utils/branding-qr-style.util.ts — the colour floor, the logo address rule, QR_LOGO_SVG_MAX_BYTES',
          'the probe lists QR_DARK_PROBES / QR_LOGO_SRC_PROBES (identical in both specs)',
        ], "make reiwa's renderer (web/src/lib/qr-style.ts) say the same — and re-sync the kit, since the panel previews with a copy of it"),
      );
    });
  });

  describe('servers globe surface', () => {
    it('states the digest literal twice, over something', async () => {
      assert.equal(
        SERVERS_GLOBE_DIGEST,
        'afb13cf5761532f0e3d8852305da129cdd148c5578d9d8b7876581d95382d54e',
      );
      assertCanonicaliserPinned();

      const surface = await liveServersGlobe();
      assert.ok((surface.variants as string[]).length > 2, 'the globe catalog offers fewer than three planets');
      assert.ok(canonicalise(surface).length > 2000, 'the canonical globe surface came out empty');
      assertNotEmptyDigest(SERVERS_GLOBE_DIGEST, 'servers globe');
    });

    it('computes the digest from the LIVE vendored globe', async () => {
      const computed = digestOf(await liveServersGlobe());
      assert.equal(
        computed,
        SERVERS_GLOBE_DIGEST,
        driftMessage(computed, 'SERVERS_GLOBE_DIGEST', 'SERVERS_GLOBE_DIGEST', 'test/web/servers-globe-round-trip.test.ts', [
          'rezeis-admin/web/src/components/reactbits/originkit/globe-preferences.ts — the catalog the control offers',
          'rezeis-admin/web/src/components/reactbits/originkit/ — Globe.tsx, GlobeMesh.tsx, DitherGlobe.tsx, globe-land-110m.ts',
        ], "make the change in reiwa's originkit/ (the source) and run web/scripts/sync-originkit.mjs here — the copy is never edited by hand"),
      );
    });
  });

  describe('login policy surface', () => {
    it('states the digest literal twice, over something', () => {
      assert.equal(
        LOGIN_POLICY_DIGEST,
        '30d50db1b34608fbd6726ca894eba993fa69e29123a1537d7657842616347185',
      );
      assertCanonicaliserPinned();
      assert.ok(loginPolicy.maxLength > loginPolicy.minLength);
      assertNotEmptyDigest(LOGIN_POLICY_DIGEST, 'login policy');
    });

    it('computes the digest from the LIVE login policy', () => {
      const computed = digestOf({
        minLength: loginPolicy.minLength,
        maxLength: loginPolicy.maxLength,
        patternSource: loginPolicy.pattern.source,
        patternFlags: loginPolicy.pattern.flags,
      });
      assert.equal(
        computed,
        LOGIN_POLICY_DIGEST,
        driftMessage(computed, 'LOGIN_POLICY_DIGEST', 'LOGIN_POLICY_DIGEST', 'test/web/credential-rules-parity.test.ts', [
          'rezeis-admin/src/modules/auth/utils/login-policy.util.ts — loginPolicy',
        ], "mirror the change in the cabinet's web/src/features/auth/credential-rules.ts and src/api/lib/credential-policy.ts, then in PANEL_LOGIN_POLICY in reiwa/test/support/panel-parity-manifest.ts"),
      );
    });
  });

  describe('icon decor saves surface', () => {
    it('states the digest literal twice, over something', () => {
      assert.equal(
        ICON_DECOR_SAVES_DIGEST,
        'b9f8ab8879c4b0bdee0ff123ecf474aa2174be1f6428f83fd123c912e6cbba54',
      );
      assertCanonicaliserPinned();

      // NON-VACUITY: the probes must split both ways — an API that refused
      // everything (or took everything) would hash to a stable answer too —
      // and the operator's reported edit must be one that is taken.
      const saves = iconDecorSaves();
      const outcomes = Object.values(saves);
      assert.ok(outcomes.length > 20, `only ${outcomes.length} iconDecor probes`);
      assert.ok(outcomes.some((outcome) => outcome.accepted), 'the API refused every iconDecor probe');
      assert.ok(outcomes.some((outcome) => !outcome.accepted), 'the API took every iconDecor probe');
      assert.equal(saves['the reported case']?.accepted, true);
      assertNotEmptyDigest(ICON_DECOR_SAVES_DIGEST, 'icon decor saves');
    });

    it('computes the digest from the LIVE DTO, persistence and cabinet projection', () => {
      const computed = digestOf(iconDecorSaves());
      assert.equal(
        computed,
        ICON_DECOR_SAVES_DIGEST,
        driftMessage(computed, 'ICON_DECOR_SAVES_DIGEST', 'ICON_DECOR_SAVES_DIGEST', 'test/web/icon-decor-round-trip.test.ts', [
          'rezeis-admin/src/modules/settings/dto/update-branding-settings.dto.ts — IsIconDecorMap',
          'rezeis-admin/src/modules/settings/utils/branding-settings.util.ts — readIconDecorMap, mergeBrandingSettings, toCabinetBranding',
          'rezeis-admin/test/helpers/reiwa-parity-saves.ts — the probes',
        ], "regenerate PANEL_ICON_DECOR_SAVES in reiwa/test/support/panel-parity-manifest.ts from iconDecorSaves() and run reiwa's icon-decor round trip — it is what says whether the cabinet still takes every value this API now sends"),
      );
    });
  });

  describe('plan card style saves surface', () => {
    it('states the digest literal twice, over something', () => {
      assert.equal(
        PLAN_CARD_STYLE_SAVES_DIGEST,
        'eb4b4e14d05076dc75d8f6db547e7d0bc9c4937be540db3db024dff65fce83a7',
      );
      assertCanonicaliserPinned();

      const saves = planCardStyleSaves();
      const outcomes = Object.values(saves);
      assert.ok(outcomes.length > 40, `only ${outcomes.length} planCardStyles probes`);
      assert.ok(outcomes.some((outcome) => outcome.accepted), 'the API refused every planCardStyles probe');
      assert.ok(outcomes.some((outcome) => !outcome.accepted), 'the API took every planCardStyles probe');
      assert.equal(saves['a builder gradient']?.accepted, true);
      assertNotEmptyDigest(PLAN_CARD_STYLE_SAVES_DIGEST, 'plan card style saves');
    });

    it('computes the digest from the LIVE DTO, persistence and cabinet projection', () => {
      const computed = digestOf(planCardStyleSaves());
      assert.equal(
        computed,
        PLAN_CARD_STYLE_SAVES_DIGEST,
        driftMessage(computed, 'PLAN_CARD_STYLE_SAVES_DIGEST', 'PLAN_CARD_STYLE_SAVES_DIGEST', 'test/web/plan-card-styles-round-trip.test.ts', [
          'rezeis-admin/src/modules/settings/dto/update-branding-settings.dto.ts — the planCardStyles validators',
          'rezeis-admin/src/modules/settings/utils/branding-settings.util.ts — readPlanCardStyles, mergeBrandingSettings, toCabinetBranding',
          'rezeis-admin/test/helpers/reiwa-parity-saves.ts — the probes',
        ], "regenerate PANEL_PLAN_CARD_STYLE_SAVES in reiwa/test/support/panel-parity-manifest.ts from planCardStyleSaves() and run reiwa's plan-card round trip — it is what says whether the cabinet still takes every value this API now sends"),
      );
    });
  });
});

/**
 * The 25 vocabularies the mirror holds: seventeen named constants from the
 * interface (imported LIVE — they are backend sources, and a rename then
 * fails this spec's own compilation rather than a parse), seven from the
 * SPA's form schema and one derived map read from disk, and the numbers the
 * DTO states as text. Key names must match reiwa's manifest exactly; key
 * ORDER does not matter (canonicalise sorts keys).
 */
function liveBrandingVocabularies(): Readonly<Record<string, readonly string[]>> {
  return {
    bgEffects: [...BG_EFFECTS],
    appBackgroundKinds: [...APP_BACKGROUND_KINDS],
    appBackgroundTextures: [...APP_BACKGROUND_TEXTURES],
    iconColorModes: [...ICON_COLOR_MODES],
    iconEffects: [...ICON_EFFECTS],
    iconGlyphs: [...ICON_GLYPHS],
    dashboardIconKeys: [...DASHBOARD_ICON_KEYS],
    subscriptionCardTextModes: [...SUBSCRIPTION_CARD_TEXT_MODES],
    planCardTextModes: [...PLAN_CARD_TEXT_MODES],
    cardEffectSlotModes: [...CARD_EFFECT_SLOT_MODES],
    cardLogoPresets: [...CARD_LOGO_PRESETS],
    brandLogoFrames: [...BRAND_LOGO_FRAMES],
    navDestinations: [...NAV_DESTINATIONS],
    navEssentials: [...NAV_ESSENTIAL_DESTINATIONS],
    brandPaletteSources: [...BRAND_PALETTE_SOURCES],
    cardGradientSources: [...CARD_GRADIENT_SOURCES],
    borderRadiusClasses: [...BORDER_RADIUS_CLASSES],
    formBgEffects: readStringArrayConst(FORM_SCHEMA_PATH, 'BRANDING_BG_EFFECTS'),
    formIconColorModes: readStringArrayConst(FORM_SCHEMA_PATH, 'BRANDING_ICON_COLOR_MODES'),
    formSubscriptionCardTextModes: readStringArrayConst(
      FORM_SCHEMA_PATH,
      'BRANDING_SUBSCRIPTION_CARD_TEXT_MODES',
    ),
    formPlanCardTextModes: readStringArrayConst(FORM_SCHEMA_PATH, 'BRANDING_PLAN_CARD_TEXT_MODES'),
    formAppBackgroundKinds: readStringArrayConst(FORM_SCHEMA_PATH, 'BRANDING_APP_BG_KINDS'),
    formAppBackgroundTextures: readStringArrayConst(FORM_SCHEMA_PATH, 'BRANDING_APP_BG_TEXTURES'),
    formNavDestinations: readStringArrayConst(FORM_SCHEMA_PATH, 'BRANDING_NAV_DESTINATIONS'),
    // Derived in the form from the radii map rather than restated, so read
    // the map's keys — which is what the panel's own dropdown offers.
    formBorderRadiusClasses: readObjectKeysConst(FORM_SCHEMA_PATH, 'CORNER_RADII_BY_LEGACY_CLASS'),
  };
}

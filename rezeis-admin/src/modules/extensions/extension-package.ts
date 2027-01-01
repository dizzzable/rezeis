import { compileFunction } from 'node:vm';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { PayloadTooLargeException, UnprocessableEntityException } from '@nestjs/common';
import { zipSync } from 'fflate';
import { z } from 'zod';

import { business35, businessGrants35, businessPermissions35 } from './business35';
import { validPng } from './extension-png';
import { invalidRoute80 } from './platform-spec50';
import { MAX_MODULE34, MAX_MODULES34, MAX_PACKAGE33, Package33Error, parsePackage33 } from './package33';

import { studio, entrySkin, studioPermissions, sdkPermissions } from './studio';

export const MAX_RZX_BYTES = 18 * 1024;
const MAX_ENTRY_BYTES = 8192;
export const placementSlots = [
  'admin.tabs', 'cabinet.tabs',
  'admin.users', 'admin.plans', 'admin.add-ons',
  'admin.subscriptions', 'admin.payments', 'admin.promocodes',
  'admin.referrals', 'admin.partners', 'admin.broadcast',
  'admin.remnawave', 'admin.settings', 'admin.web-reiwa',
  'admin.bot-map', 'admin.analytics', 'admin.notifications',
  'admin.advertising', 'admin.quests', 'admin.wheel',
  'admin.contests', 'admin.automations', 'admin.support-tickets',
  'admin.faq', 'cabinet.dashboard', 'cabinet.subscription',
  'cabinet.subscription.devices', 'cabinet.subscription.connect', 'cabinet.partner',
  'cabinet.plans', 'cabinet.purchase', 'cabinet.renew',
  'cabinet.upgrade', 'cabinet.addons', 'cabinet.activity',
  'cabinet.promo', 'cabinet.referrals', 'cabinet.referrals.exchange',
  'cabinet.wheel', 'cabinet.events', 'cabinet.settings.transactions',
  'cabinet.settings.faq', 'cabinet.settings.notifications', 'cabinet.support',
  'cabinet.auth', 'cabinet.login', 'cabinet.register',
] as const;
export const authSlots = ['cabinet.auth', 'cabinet.login', 'cabinet.register'] as const;
export type PlacementSlot = typeof placementSlots[number];
export function isEntry(slot: string): boolean {
  return authSlots.some(name => name === slot);
}
const slot = z.enum(['admin.dashboard', 'cabinet.profile', ...placementSlots]);
const action = z.enum(['quests', 'plans', 'exchange']);
const grant = z.enum([
  ...businessPermissions35,
  ...studioPermissions,
  'ui.admin.dashboard', 'ui.cabinet.profile', ...placementSlots.map(place => `ui.${place}` as const), 'display.self.points',
  'run.module.compute', 'fix.partners.search', 'fix.withdrawals.search', 'fix.transactions.search',
  'open.quests', 'open.plans', 'open.exchange', 'fix.users.search', 'fix.users.csv', 'layout.admin.home', 'layout.cabinet.home', 'run.cabinet.flow', 'store.self.answers',
]);
export const grantsSchema = z.array(grant).max(48).refine(values => new Set(values).size === values.length);

function localized(limit: number) {
  // JSON Schema counts Unicode code points. Postgres text cannot store NUL or lone surrogates.
  const text = z.string().max(limit * 2).regex(/\S/).refine(value =>
    !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value) && Array.from(value).length <= limit);
  return z.strictObject({ ru: text, en: text });
}

const values = z.strictObject({
  title: localized(64).optional(),
  pageTitle: localized(64).optional(),
  pageMessage: localized(400).optional(),
  pageCode: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/).optional(),
  goal: z.int().min(1).max(1_000_000).optional(),
  scenario: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/).optional(),
});

const parameterKey = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const quantity = z.int().min(-1_000_000).max(1_000_000);
const auth = z.strictObject({
  layout: z.enum(['providers-first', 'form-first']),
  buttons: z.enum(['rows', 'icons', 'adaptive']),
  accountButton: z.enum(['standard', 'accent']).optional(),
  registerMessage: localized(120).optional(),
  order: z.array(z.enum(['TELEGRAM', 'GOOGLE', 'YANDEX', 'MAILRU'])).max(4)
    .refine(items => new Set(items).size === items.length),
  collapse: z.boolean(),
  sheet: z.enum(['glass', 'none']).optional(),
  width: z.enum(['narrow', 'medium', 'wide']).optional(),
  density: z.enum(['compact', 'regular']).optional(),
  registerTitle: localized(64).optional(),
  format: z.enum(['classic', 'split']).optional(),
  side: z.enum(['left', 'right']).optional(),
  visual: z.enum(['none', 'brand', 'effect', 'globe', 'globe-mesh', 'dither']).optional(),
  providerShape: z.enum(['pill', 'soft']).optional(),
});
// Older Reiwa BFFs use a strict auth schema and discard unknown top-level
// fields. Keep the original auth payload readable during a rolling upgrade.
type Auth = z.infer<typeof auth>;
type Presentation = Pick<Auth, 'format' | 'side' | 'visual' | 'providerShape' | 'registerTitle'>;
export function projectEntry(value: Auth): { auth: Omit<Auth, keyof Presentation>; presentation?: Presentation } {
  const { format, side, visual, providerShape, registerTitle, ...legacy } = value;
  const presentation = { format, side, visual, providerShape, registerTitle };
  return Object.values(presentation).some(item => item !== undefined)
    ? { auth: legacy, presentation } : { auth: legacy };
}

const home = z.strictObject({
  admin: z.array(z.enum(['metrics', 'actions', 'charts', 'health', 'attention', 'timeline']))
    .length(6).refine(items => new Set(items).size === items.length).optional(),
  cabinet: z.strictObject({
    order: z.array(z.enum(['connect', 'upgrade', 'renew', 'topUp']))
      .length(4).refine(items => new Set(items).size === items.length),
    columns: z.union([z.literal(2), z.literal(4)]),
  }).optional(),
});
const tabStyle = z.strictObject({
  icon: z.enum(['star', 'book', 'gift', 'game', 'help', 'chart']),
  order: z.int().min(0).max(99),
});
const audience = z.strictObject({
  language: z.enum(['all', 'RU', 'EN']),
  subscription: z.enum(['all', 'active', 'inactive']),
  users: z.array(z.string().regex(/^[A-Za-z0-9_-]{1,96}$/)).max(50),
  plan: z.string().regex(/^[A-Za-z0-9_-]{1,96}$/).optional(),
});
const question = z.strictObject({
  label: localized(200),
  choices: z.array(localized(64)).min(2).max(4),
  correct: z.int().min(0).max(3).optional(),
});
const tab = tabStyle.extend({
  questions: z.array(question).min(1).max(12).optional(),
  destination: z.enum(['plans', 'quests', 'exchange']).optional(),
});
const placement = z.strictObject({
  position: z.enum(['before', 'after']), order: z.int().min(0).max(99),
});
export const noticeSettings = z.strictObject({
  home: home.optional(),
  tabStyle: tabStyle.optional(), audience: audience.optional(),
  auth: auth.optional(),
  placement: placement.optional(),
  parameters: z.array(z.strictObject({ key: parameterKey, value: quantity }))
    .min(1).max(4).refine(items => new Set(items.map(item => item.key)).size === items.length).optional(),
  values: values.optional(),
  passPercent: z.int().min(1).max(100).optional(),
  tone: z.enum(['info', 'success', 'warning']),
  message: localized(400),
});

const manifestSchema = z.strictObject({
  manifestVersion: z.literal(1),
  apiVersion: z.enum(['1-preview.1', '2.0']),
  type: z.enum(['declarative', 'hotfix', 'module']),
  id: z.string().max(96).regex(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){2,5}$/),
  publisher: z.string().max(48).regex(/^[a-z][a-z0-9-]*$/),
  version: z.string().regex(/^(0|[1-9][0-9]{0,5})(\.(0|[1-9][0-9]{0,5})){2}$/),
  name: localized(64),
  permissions: grantsSchema,
});
const kind33 = z.enum(['fix', 'theme', 'page', 'game', 'module', 'app']);
const manifest33 = manifestSchema.extend({ apiVersion: z.enum(['3.3','3.4','3.5','3.7','4.0','5.0','6.0','7.0','8.0','9.0']), kind: kind33 });
const modulePath = z.string().regex(/^modules\/[A-Za-z0-9][A-Za-z0-9_-]{0,47}\.wasm$/);
const index33 = z.strictObject({
  declaredPages: z.int().min(0).max(2048).optional(),
  modules: z.array(z.strictObject({
    path: modulePath, sha256: z.hash('sha256'),
    offset: z.int().positive().max(MAX_PACKAGE33), bytes: z.int().positive().max(MAX_MODULE34),
  })).min(1).max(MAX_MODULES34).optional(),
  bytes: z.int().positive().max(MAX_PACKAGE33),
  unpackedBytes: z.int().positive().max(MAX_PACKAGE33),
  entries: z.array(z.strictObject({ path: z.string().max(180), bytes: z.int().nonnegative() })).max(256),
  assets: z.array(z.strictObject({
    path: z.string().max(180), mime: z.enum(['image/png', 'image/jpeg', 'image/webp', 'font/woff2']),
    offset: z.int().positive().max(MAX_PACKAGE33), bytes: z.int().positive().max(8 * 1024 * 1024),
    sha256: z.hash('sha256'),
  })).max(256),
});
type Index33 = z.infer<typeof index33>;
const prefix = Buffer.from('RZX/INDEX/3.3\n');
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

const blockLabel = localized(64);
const blocks = z.array(z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('metric'), label: blockLabel, value: localized(40) }),
  z.strictObject({ type: z.literal('progress'), label: blockLabel, percent: z.int().min(0).max(100) }),
  z.strictObject({ type: z.literal('list'), items: z.array(localized(100)).min(1).max(5) }),
  z.strictObject({ type: z.literal('details'), label: blockLabel, body: localized(400) }),
])).min(1).max(4).optional();

const page = z.strictObject({
  label: blockLabel,
  title: blockLabel,
  message: localized(400),
  blocks,
  image: z.strictObject({ png: z.string().max(4096).refine(validPng), alt: localized(100) }).optional(),
  code: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/).optional(),
}).optional();

const searchFix = z.strictObject({
  target: z.enum(['users.search', 'partners.search', 'withdrawals.search', 'transactions.search']),
  panelVersion: z.string().regex(/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){3}$/),
  rules: z.array(z.strictObject({
    prefix: z.string().max(64).regex(/^(?:[@#]|[A-Za-z0-9._:/-]+[:/])$/),
    field: z.enum(['username', 'referralCode', 'id']),
    stripTrailingSlash: z.boolean(),
  })).min(1).max(8).refine(rows => new Set(rows.map(row => row.prefix)).size === rows.length),
});

const csvFix = z.strictObject({
  target: z.literal('users.csv'),
  panelVersion: searchFix.shape.panelVersion,
  bom: z.boolean(),
});

const flow = z.array(z.strictObject({
  text: localized(200),
  choices: z.array(z.strictObject({
    label: blockLabel,
    next: z.int().min(1).max(12),
    score: z.int().min(0).max(1),
  })).min(2).max(4),
})).min(1).max(12).refine(steps => {
  // Forward-only graph, with steps.length as the terminal node.
  const reached = new Set([0]);
  return steps.every((step, index) => reached.has(index) && step.choices.every(choice => {
    reached.add(choice.next);
    return choice.next > index && choice.next <= steps.length;
  }));
});

const fields = z.strictObject({
  title: blockLabel.optional(),
  pageTitle: blockLabel.optional(),
  pageMessage: blockLabel.optional(),
  pageCode: blockLabel.optional(),
  goal: blockLabel.optional(),
  scenario: z.strictObject({
    label: blockLabel, base: blockLabel,
    options: z.array(z.strictObject({
      id: z.string().regex(/^[a-z][a-z0-9-]{0,31}$/),
      label: blockLabel, flow,
    })).min(1).max(4).refine(items => new Set(items.map(item => item.id)).size === items.length),
  }).optional(),
}).refine(value => Object.keys(value).length > 0);

const numericField = z.strictObject({
  label: blockLabel, min: quantity, max: quantity, initial: quantity,
});
const validRange = (field: z.infer<typeof numericField>) => field.min <= field.initial && field.initial <= field.max;
const compute = z.strictObject({
  wasm: z.string().min(64).max(5464).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  action: localized(32),
  inputs: z.array(numericField.refine(validRange)).min(1).max(4),
  parameters: z.array(numericField.extend({ key: parameterKey }).refine(validRange))
    .max(4).refine(items => new Set(items.map(item => item.key)).size === items.length),
  outputs: z.array(z.strictObject({
    label: blockLabel, labels: z.array(localized(100)).min(2).max(8).optional(),
  })).min(1).max(4),
});

const uiSchema = z.strictObject({
  business: business35.optional(),
  studio: studio.optional(), skin: entrySkin.optional(),
  home: home.optional(), tab: tab.optional(),
  auth: auth.optional(),
  placement: placement.optional(),
  compute: z.union([compute, compute.omit({ wasm: true }).extend({
    modules: z.array(modulePath).min(1).max(MAX_MODULES34),
  })]).optional(),
  fields: fields.optional(),
  hotfix: z.discriminatedUnion('target', [searchFix, csvFix]).optional(),
  flow: flow.optional(),
  actions: z.array(action).min(1).max(3).refine(values => new Set(values).size === values.length).optional(),
  pointsGoal: z.strictObject({
    target: z.int().min(1).max(1_000_000),
    below: localized(200),
    reached: localized(200),
  }).optional(),
  page,
  blocks,
  component: z.enum(['notice', 'hotfix', 'flow', 'compute', 'app']),
  slots: z.array(slot).max(5).refine(values => new Set(values).size === values.length),
  defaults: noticeSettings,
});

export function invalid(path: string, reason: string): never {
  throw new UnprocessableEntityException({
    code: 'EXTENSION_INVALID',
    message: 'Invalid extension',
    issues: [{ path, message: reason }],
  });
}

export function validate<T extends z.ZodType>(schema: T, value: unknown, path: string): z.output<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    invalid([path, ...issue.path].join('/'), 'SCHEMA');
  }
  return parsed.data;
}

function legacy(archive: Buffer) {
  if (archive.length > MAX_RZX_BYTES) throw new PayloadTooLargeException();

  // The preview accepts ONLY the two consecutive stored entries produced by the kit.
  // Bound the slices before parsing; never decompress or follow archive-supplied paths.
  let cursor = 0;
  const entries: Record<string, Buffer> = {};
  function read<T extends z.ZodType>(name: string, schema: T): z.output<T> {
    const start = cursor + 30 + name.length;
    if (start > archive.length || archive.readUInt16LE(cursor + 8) !== 0 ||
        !archive.subarray(cursor + 30, start).equals(Buffer.from(name))) invalid('package', 'PACKAGE');
    const size = archive.readUInt32LE(cursor + 18);
    if (size > MAX_ENTRY_BYTES || start + size > archive.length) invalid(name, 'SIZE');
    cursor = start + size;
    const bytes = archive.subarray(start, cursor);
    let value: unknown;
    try {
      value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      invalid(name, 'JSON');
    }
    const result = validate(schema, value, name);
    entries[name] = Buffer.from(JSON.stringify(value));
    return result;
  }

  const manifest = read('manifest.json', manifestSchema);
  const ui = read('ui.json', uiSchema);
  // Rebuild from accepted JSON to check both headers, CRCs, directory and exact end of file.
  if (!archive.equals(zipSync(entries, { level: 0, mtime: new Date(2000, 0, 1) }))) {
    invalid('package', 'PACKAGE');
  }
  return checked(manifest, ui, sha(archive));
}

function checked(manifest: z.infer<typeof manifestSchema> | z.infer<typeof manifest33>,
  ui: z.infer<typeof uiSchema>, sha256: string, index?: Index33) {
  const notice = manifest.type === 'declarative';
  const module = manifest.type === 'module';
  const fix = manifest.type === 'hotfix';
  const app = ui.component === 'app';
  const seven = manifest.apiVersion === '7.0' || manifest.apiVersion === '8.0' || manifest.apiVersion === '9.0';
  if ((manifest.apiVersion === '8.0' || manifest.apiVersion === '9.0') && ui.business?.platform && invalidRoute80(ui.business.platform)) {
    invalid('ui.json/business/platform/routes', 'BINDING');
  }
  if (ui.business?.platform?.fullstack?.forms && ((manifest.apiVersion !== '8.0' && manifest.apiVersion !== '9.0') || !app)) {
    invalid('ui.json/business/platform/fullstack/forms', 'BINDING');
  }
  if ((manifest.apiVersion === '9.0') !== !!ui.business?.sdk90 || seven !== !!ui.business?.sdk70 || app !== !!ui.business?.app ||
      app !== ('kind' in manifest && manifest.kind === 'app') || (app && !module)) invalid('ui.json/component', 'BINDING');
  const program = ui.component === 'compute';
  if (ui.hotfix?.target === 'transactions.search' && ui.hotfix.rules.some(rule => rule.field !== 'id')) {
    invalid('ui.json/hotfix/rules', 'FIELD');
  }
  if (ui.hotfix && (ui.hotfix.target === 'partners.search' || ui.hotfix.target === 'withdrawals.search') &&
      ui.hotfix.rules.some(rule => rule.field !== 'username')) invalid('ui.json/hotfix/rules', 'FIELD');
  if ((notice && (ui.component !== 'notice' || !ui.slots.length)) ||
      (module && ((program || app) ? !ui.slots.length :
        ui.component !== 'flow' || ui.slots.length !== 1 || ui.slots[0] !== 'cabinet.profile')) ||
      (fix && (ui.component !== 'hotfix' || ui.slots.length !== 0)) ||
      (!notice && (ui.pointsGoal || ui.actions || ui.page || ui.blocks)) ||
      Boolean(ui.hotfix) !== fix || Boolean(ui.flow) !== (module && !program && !app) ||
      Boolean(ui.compute) !== program || ui.defaults.home || ui.defaults.tabStyle || ui.defaults.audience || ui.defaults.auth || ui.defaults.placement || ui.defaults.parameters !== undefined ||
      (ui.defaults.passPercent !== undefined) !== !!ui.flow) invalid('ui.json/component', 'SCHEMA');
  if ((ui.pointsGoal || ui.actions) && (ui.slots.length !== 1 || ui.slots[0] !== 'cabinet.profile')) {
    invalid('ui.json/slots', 'AUDIENCE');
  }
  const extended = ui.slots.filter(place => place !== 'admin.dashboard' && place !== 'cabinet.profile');
  const entry = extended.some(place => ['cabinet.auth', 'cabinet.login', 'cabinet.register'].includes(place));
  if ((extended.length && !notice) || (ui.placement && (!extended.length || extended.length !== ui.slots.length)) ||
      entry !== Boolean(ui.auth) || (entry && (ui.slots.length !== 1 || ui.blocks || ui.page || ui.placement)) ||
      (ui.auth?.collapse && ui.auth.layout !== 'providers-first')) invalid('ui.json/slots', 'AUDIENCE');
  if (ui.home && (!notice || !Object.keys(ui.home).length || ui.slots.length !== Object.keys(ui.home).length ||
      !!ui.home.admin !== ui.slots.includes('admin.dashboard') ||
      !!ui.home.cabinet !== ui.slots.includes('cabinet.dashboard'))) invalid('ui.json/home', 'BINDING');
  const tabs = ui.slots.filter(place => place.endsWith('.tabs'));
  if (!!tabs.length !== !!ui.tab || (ui.tab && (tabs.length !== ui.slots.length || ui.placement ||
      ((ui.tab.questions || ui.tab.destination) && !tabs.includes('cabinet.tabs')) ||
      ui.tab.questions?.some(q => q.correct !== undefined && q.correct >= q.choices.length)))) {
    invalid('ui.json/tab', 'BINDING');
  }
  const controls = ui.fields;
  if (ui.defaults.values || (controls && (fix ||
      ((controls.pageTitle || controls.pageMessage) && !ui.page) ||
      (controls.pageCode && !ui.page?.code) ||
      (controls.goal && !ui.pointsGoal) || (controls.scenario && !ui.flow)))) {
    invalid('ui.json/fields', 'BINDING');
  }
  const chain = ui.compute && 'modules' in ui.compute ? ui.compute.modules : undefined;
  const game = ui.business;
  // A 4.0 portal is a host-rendered page. It cannot carry a worker or a WASM module.
  const portal = manifest.apiVersion === '4.0' && notice;
  if (portal && (manifest.kind !== 'page' || !ui.studio || ui.skin || ui.auth)) invalid('ui.json/studio', 'BINDING');
  const runtime = seven || (manifest.apiVersion === '4.0' && !portal) || manifest.apiVersion === '5.0' || manifest.apiVersion === '6.0';
  if ((seven || manifest.apiVersion === '6.0') !== !!game?.platform?.fullstack ||
      (seven || manifest.apiVersion === '5.0' || manifest.apiVersion === '6.0') !== !!game?.platform ||
      (!seven && manifest.apiVersion !== '6.0' && manifest.permissions.length > 30)) invalid('ui.json/business/platform', 'BINDING');
  const gameVersion = manifest.apiVersion === '3.5' || manifest.apiVersion === '3.7' || runtime;
  if (gameVersion !== !!game || (manifest.apiVersion === '3.7') !== !!game?.studio ||
      runtime !== !!game?.runtime) invalid('ui.json/business', 'BINDING');
  if (app) {
    if (ui.slots.length !== 1 || ui.slots[0] !== 'cabinet.profile' ||
        Object.keys(ui).some(k => !['defaults', 'slots', 'component', 'business'].includes(k))) invalid('ui.json/business', 'BINDING');
  } else if (game) {
    const spec = ui.compute;
    if (!spec || ui.slots.length !== 1 || ui.slots[0] !== 'cabinet.profile' ||
        Object.keys(ui).some(k => !['defaults', 'slots', 'component', 'compute', 'business'].includes(k)) ||
        spec.inputs.length !== 1 || spec.inputs[0].min !== 1 || spec.inputs[0].max !== game.moves.length ||
        spec.parameters.length || spec.outputs.length !== 4 || spec.outputs.some(output => output.labels)) {
      invalid('ui.json/business', 'BINDING');
    }
  } else if (manifest.permissions.length > 12) invalid('manifest.json/permissions', 'GRANTS');
  if (manifest.apiVersion === '3.4' || (gameVersion && !app)) {
    if (!module || manifest.kind !== (game ? 'game' : 'module') || !program || !chain || !index?.modules ||
        chain.length !== index.modules.length || new Set(chain).size !== chain.length ||
        chain.some((path, i) => index.modules?.[i].path !== path)) invalid('ui.json/compute/modules', 'BINDING');
  } else if (chain || index?.modules) invalid('ui.json/compute/modules', 'BINDING');
  // Compute-only bundles cannot opt into Studio, entry skins or host permissions.
  const additions = game ? businessGrants35(game) : sdkPermissions(portal ? '3.3' : manifest.apiVersion === '3.4' ? '1-preview.1' : manifest.apiVersion, ui);
  if (!additions || (!game && !ui.studio && manifest.permissions.length > 5)) invalid('ui.json/studio', 'BINDING');
  const required = new Set([...ui.slots.map(place => 'ui.' + place), ...additions]);
  if (ui.home?.admin) required.add('layout.admin.home');
  if (ui.home?.cabinet) required.add('layout.cabinet.home');
  if (ui.tab?.questions) required.add('store.self.answers');
  if (ui.tab?.destination) required.add('open.' + ui.tab.destination);
  if (ui.hotfix) required.add('fix.' + ui.hotfix.target);
  if (ui.compute) required.add('run.module.compute');
  if (ui.flow) required.add('run.cabinet.flow');
  if (ui.pointsGoal) required.add('display.self.points');
  for (const name of ui.actions ?? []) required.add('open.' + name);
  if (manifest.permissions.length !== required.size || manifest.permissions.some(key => !required.has(key))) {
    invalid('manifest.json/permissions', 'GRANTS');
  }
  const packageStats = 'kind' in manifest && index ? {
    kind: manifest.kind, bytes: index.bytes, files: index.entries.length, unpackedBytes: index.unpackedBytes,
    ...(index.modules && { memoryPages: index.declaredPages, modules: index.modules.map(({ path, bytes }) => ({ path, bytes })) }),
    entries: index.entries, assets: index.assets.length,
    metadataBytes: prefix.length + 32 + Buffer.byteLength(JSON.stringify({ manifest, ui, index })),
  } : undefined;
  return { manifest, ui, sha256, publisherVerified: false, ...(packageStats && { packageStats }), index };
}

export type NoticePackage = ReturnType<typeof checked>;

export function inspectPackage(archive: Buffer): NoticePackage {
  if (archive.length > MAX_PACKAGE33) throw new PayloadTooLargeException();
  let bundle;
  try {
    bundle = parsePackage33(archive);
  } catch (error) {
    if (error instanceof Package33Error) invalid(error.path, error.reason);
    throw error;
  }
  if (!bundle) return legacy(archive);
  const { manifest, ui, entries, unpackedBytes, assets } = bundle;
  const parsed = validate(uiSchema, ui, 'ui.json');
  if (parsed.business?.runtime) {
    // Match the Kit's strict function body. Parse only on upload, never run it
    // or send a parser exception containing source back to the operator.
    try { compileFunction('"use strict";\n' + parsed.business.runtime.js + '\n', ['sdk']); }
    catch { invalid('runtime/main.js', 'SYNTAX'); }
  }
  return checked(validate(manifest33, manifest, 'manifest.json'), parsed, sha(archive),
    validate(index33, {
      bytes: archive.length, entries, unpackedBytes,
      ...(bundle.modules.length && { modules: bundle.modules.map(({ path, offset, bytes }) =>
        ({ path, offset, bytes: bytes.length, sha256: sha(bytes) })) }),
      assets: assets.map(({ path, mime, bytes, offset }) => ({ path, mime, offset, bytes: bytes.length, sha256: sha(bytes) })),
    }, 'index'));
}

// Only the installer can mint a compact index. An uploaded file can never
// supply one. Bind the exact original digest to offsets, MIME types and UI.
function seal(key: string | undefined, digest: string, payload: Buffer) {
  if (!key) invalid('index', 'KEY');
  return createHmac('sha256', key).update(prefix).update(digest).update(payload).digest();
}

export function registryBytes(pkg: NoticePackage, archive: Buffer, key?: string) {
  if (!pkg.index) return new Uint8Array(archive);
  const { manifest, ui, index } = pkg;
  const payload = Buffer.from(JSON.stringify({ manifest, ui, index }));
  return new Uint8Array(Buffer.concat([prefix, seal(key, pkg.sha256, payload), payload]));
}

export function readRegistered(archive: Buffer, digest: string, key?: string): NoticePackage {
  if (!archive.subarray(0, prefix.length).equals(prefix)) return legacy(archive);
  const tag = archive.subarray(prefix.length, prefix.length + 32);
  const payload = archive.subarray(prefix.length + 32);
  if (tag.length !== 32 || !timingSafeEqual(tag, seal(key, digest, payload))) invalid('index', 'INTEGRITY');
  const data = JSON.parse(payload.toString('utf8'));
  return checked(validate(manifest33, data.manifest, 'manifest.json'), validate(uiSchema, data.ui, 'ui.json'),
    digest, validate(index33, data.index, 'index'));
}

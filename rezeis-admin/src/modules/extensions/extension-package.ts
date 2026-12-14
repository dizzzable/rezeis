import { createHash } from 'node:crypto';

import { PayloadTooLargeException, UnprocessableEntityException } from '@nestjs/common';
import { zipSync } from 'fflate';
import { z } from 'zod';

import { validPng } from './extension-png';

export const MAX_RZX_BYTES = 18 * 1024;
const MAX_ENTRY_BYTES = 8192;
const slot = z.enum(['admin.dashboard', 'cabinet.profile']);
const action = z.enum(['quests', 'plans', 'exchange']);
const grant = z.enum([
  'ui.admin.dashboard', 'ui.cabinet.profile', 'display.self.points',
  'run.module.compute', 'fix.partners.search', 'fix.withdrawals.search',
  'open.quests', 'open.plans', 'open.exchange', 'fix.users.search', 'fix.users.csv', 'run.cabinet.flow',
]);
export const grantsSchema = z.array(grant).max(5).refine(values => new Set(values).size === values.length);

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
export const noticeSettings = z.strictObject({
  parameters: z.array(z.strictObject({ key: parameterKey, value: quantity }))
    .min(1).max(4).refine(items => new Set(items.map(item => item.key)).size === items.length).optional(),
  values: values.optional(),
  passPercent: z.int().min(1).max(100).optional(),
  tone: z.enum(['info', 'success', 'warning']),
  message: localized(400),
});

const manifestSchema = z.strictObject({
  manifestVersion: z.literal(1),
  apiVersion: z.literal('1-preview.1'),
  type: z.enum(['declarative', 'hotfix', 'module']),
  id: z.string().max(96).regex(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){2,5}$/),
  publisher: z.string().max(48).regex(/^[a-z][a-z0-9-]*$/),
  version: z.string().regex(/^(0|[1-9][0-9]{0,5})(\.(0|[1-9][0-9]{0,5})){2}$/),
  name: localized(64),
  permissions: grantsSchema,
});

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
  target: z.enum(['users.search', 'partners.search', 'withdrawals.search']),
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
  compute: compute.optional(),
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
  component: z.enum(['notice', 'hotfix', 'flow', 'compute']),
  slots: z.array(slot).max(2).refine(values => new Set(values).size === values.length),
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

export function inspectPackage(archive: Buffer) {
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
  const notice = manifest.type === 'declarative';
  const module = manifest.type === 'module';
  const fix = manifest.type === 'hotfix';
  const program = ui.component === 'compute';
  if (ui.hotfix && (ui.hotfix.target === 'partners.search' || ui.hotfix.target === 'withdrawals.search') &&
      ui.hotfix.rules.some(rule => rule.field !== 'username')) invalid('ui.json/hotfix/rules', 'FIELD');
  if ((notice && (ui.component !== 'notice' || !ui.slots.length)) ||
      (module && (program ? !ui.slots.length :
        ui.component !== 'flow' || ui.slots.length !== 1 || ui.slots[0] !== 'cabinet.profile')) ||
      (fix && (ui.component !== 'hotfix' || ui.slots.length !== 0)) ||
      (!notice && (ui.pointsGoal || ui.actions || ui.page || ui.blocks)) ||
      Boolean(ui.hotfix) !== fix || Boolean(ui.flow) !== (module && !program) ||
      Boolean(ui.compute) !== program || ui.defaults.parameters !== undefined ||
      (ui.defaults.passPercent !== undefined) !== !!ui.flow) invalid('ui.json/component', 'SCHEMA');
  if ((ui.pointsGoal || ui.actions) && (ui.slots.length !== 1 || ui.slots[0] !== 'cabinet.profile')) {
    invalid('ui.json/slots', 'AUDIENCE');
  }
  const controls = ui.fields;
  if (ui.defaults.values || (controls && (fix ||
      ((controls.pageTitle || controls.pageMessage) && !ui.page) ||
      (controls.pageCode && !ui.page?.code) ||
      (controls.goal && !ui.pointsGoal) || (controls.scenario && !ui.flow)))) {
    invalid('ui.json/fields', 'BINDING');
  }
  const required = new Set(ui.slots.map(place => 'ui.' + place));
  if (ui.hotfix) required.add('fix.' + ui.hotfix.target);
  if (ui.compute) required.add('run.module.compute');
  if (ui.flow) required.add('run.cabinet.flow');
  if (ui.pointsGoal) required.add('display.self.points');
  for (const name of ui.actions ?? []) required.add('open.' + name);
  if (manifest.permissions.length !== required.size || manifest.permissions.some(key => !required.has(key))) {
    invalid('manifest.json/permissions', 'GRANTS');
  }
  return {
    manifest,
    ui,
    sha256: createHash('sha256').update(archive).digest('hex'),
    publisherVerified: false,
  };
}

export type NoticePackage = ReturnType<typeof inspectPackage>;

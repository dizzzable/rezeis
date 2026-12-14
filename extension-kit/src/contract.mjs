import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile, evaluate } from './compute.mjs';
import { validPng } from './png.mjs';
import Ajv from 'ajv';
import { unzipSync, zipSync } from 'fflate';
import manifestSchema from '../schemas/manifest.schema.json' with { type: 'json' };
import uiSchema from '../schemas/ui.schema.json' with { type: 'json' };

const ajv = new Ajv({ strict: true, allErrors: true });
const files = {
  'manifest.json': ajv.compile(manifestSchema),
  'ui.json': ajv.compile(uiSchema),
};
const settingsSchema = ajv.compile({ definitions: uiSchema.definitions, $ref: '#/definitions/settings' });
const maxFile = 8192;
export const maxPackage = 18 * 1024;
export const slots = uiSchema.properties.slots.items.enum;

export class ContractError extends Error {
  constructor(code, path, ru, en) {
    super(en);
    this.issue = { code, path, ru, en };
  }
}

function check(schema, value, path) {
  if (schema(value)) return;
  const error = schema.errors[0];
  const field = error.params.missingProperty ?? error.params.additionalProperty;
  const pointer = path + error.instancePath + (field === undefined ? '' : `/${field}`);
  const expected = error.params.allowedValues?.join(', ') ?? error.params.allowedValue ?? error.keyword;
  throw new ContractError(`SCHEMA_${error.keyword.toUpperCase()}`, pointer,
    `Проверьте поле по схеме: ${expected}`, `Check the field against the schema: ${expected}`);
}

export function checkSettings(value) {
  check(settingsSchema, value, 'settings');
}

function parse(bytes, filename) {
  if (bytes.length > maxFile) {
    throw new ContractError('SIZE', filename, 'Допустимо до 8 КиБ', 'Maximum size is 8 KiB');
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new ContractError('JSON', filename, 'Нужен корректный JSON в UTF-8', 'Expected valid UTF-8 JSON');
  }
}

function validate(input) {
  const data = {};
  for (const [file, schema] of Object.entries(files)) {
    if (!input[file]) throw new ContractError('MISSING', file, 'Нет файла', 'Missing file');
    data[file] = parse(input[file], file);
    check(schema, data[file], file);
  }
  const manifest = data['manifest.json'];
  const ui = data['ui.json'];
  if (ui.page?.image && !validPng(ui.page.image.png)) {
    throw new ContractError('PNG', 'ui.json/page/image/png', 'Проверьте размер и формат PNG', 'Check PNG dimensions and format');
  }
  const notice = manifest.type === 'declarative';
  const module = manifest.type === 'module';
  const fix = manifest.type === 'hotfix';
  const program = ui.component === 'compute';
  if ((notice && (ui.component !== 'notice' || !ui.slots.length)) ||
      (module && (program ? !ui.slots.length : ui.component !== 'flow' || ui.slots.length !== 1 || ui.slots[0] !== 'cabinet.profile')) ||
      (fix && (ui.component !== 'hotfix' || ui.slots.length !== 0)) ||
      (!notice && (ui.pointsGoal || ui.actions || ui.page || ui.blocks)) ||
      Boolean(ui.hotfix) !== fix || Boolean(ui.flow) !== (module && !program) ||
      Boolean(ui.compute) !== program || ui.defaults.parameters !== undefined ||
      (ui.defaults.passPercent !== undefined) !== !!ui.flow) {
    throw new ContractError('KIND', 'ui.json/component', 'Проверьте тип пакета и поля', 'Check package type and fields');
  }
  if (ui.compute) {
    const { inputs, parameters, wasm } = ui.compute;
    if ([...inputs, ...parameters].some(f => f.min > f.initial || f.initial > f.max) ||
        new Set(parameters.map(p => p.key)).size !== parameters.length) {
      throw new ContractError('FIELDS', 'ui.json/compute', 'Проверьте диапазоны и ключи',
        'Check ranges and keys');
    }
    if (!wasm || evaluate({ wasm, validateOnly: true }) !== true) {
      throw new ContractError('ABI', 'logic.wat', 'Нужен модуль compute-v1', 'Expected a compute-v1 module');
    }
  }
  if (ui.hotfix?.rules && ui.hotfix.target !== 'users.search' && ui.hotfix.rules.some(r => r.field !== 'username')) {
    throw new ContractError('FIELD', 'ui.json/hotfix/rules', 'Доступно только имя пользователя', 'Only username is supported');
  }
  if (ui.hotfix?.rules && new Set(ui.hotfix.rules.map(rule => rule.prefix)).size !== ui.hotfix.rules.length) {
    throw new ContractError('DUPLICATE', 'ui.json/hotfix/rules', 'Префиксы должны различаться', 'Use unique prefixes');
  }
  const fields = ui.fields;
  if (ui.defaults.values || (fields && (fix ||
      ((fields.pageTitle || fields.pageMessage) && !ui.page) ||
      (fields.pageCode && !ui.page?.code) ||
      (fields.goal && !ui.pointsGoal) || (fields.scenario && !ui.flow)))) {
    throw new ContractError('BINDING', 'ui.json/fields', 'Нет связанного поля', 'Field has no matching content');
  }
  const options = fields?.scenario?.options ?? [];
  if (new Set(options.map(item => item.id)).size !== options.length) {
    throw new ContractError('DUPLICATE', 'ui.json/fields/scenario/options',
      'Идентификаторы сценариев должны различаться', 'Use unique route IDs');
  }
  function checkFlow(flow, path) {
    const reached = new Set([0]);
    for (const [index, step] of flow.entries()) {
      if (!reached.has(index) || step.choices.some(c => c.next <= index || c.next > flow.length)) {
        throw new ContractError('FLOW', path + '/' + index,
          'Все шаги должны быть достижимы, переходы только вперёд', 'Every step must be reachable and lead forward');
      }
      for (const choice of step.choices) reached.add(choice.next);
    }
  }
  if (ui.flow) checkFlow(ui.flow, 'ui.json/flow');
  options.forEach((item, index) => checkFlow(item.flow, 'ui.json/fields/scenario/options/' + index + '/flow'));
  const required = ui.slots.map(slot => `ui.${slot}`);
  if ((ui.pointsGoal || ui.actions) && (ui.slots.length !== 1 || ui.slots[0] !== 'cabinet.profile')) {
    throw new ContractError('AUDIENCE', 'ui.json/slots',
      'Личные цели и кнопки доступны только в профиле', 'Personal goals and actions require a profile-only notice');
  }
  if (ui.hotfix) required.push('fix.' + ui.hotfix.target);
  if (ui.compute) required.push('run.module.compute');
  if (ui.flow) required.push('run.cabinet.flow');
  if (ui.pointsGoal) required.push('display.self.points');
  for (const action of ui.actions ?? []) required.push('open.' + action);
  if (manifest.permissions.length !== required.length || required.some(p => !manifest.permissions.includes(p))) {
    throw new ContractError('GRANTS', 'manifest.json/permissions',
      `Укажите только: ${required.join(', ')}`, `Use exactly: ${required.join(', ')}`);
  }
  return { manifest, ui };
}

// Fixed timestamp (local ZIP time), file order and encoding make builds reproducible.
function encode({ manifest, ui }) {
  const bytes = value => Buffer.from(JSON.stringify(value));
  return Buffer.from(zipSync({
    'manifest.json': bytes(manifest),
    'ui.json': bytes(ui),
  }, { level: 0, mtime: new Date(2000, 0, 1) }));
}

export function build(dir) {
  const input = {};
  for (const file of Object.keys(files)) {
    const path = join(dir, file);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile()) throw new ContractError('MISSING', file, 'Нужен обычный файл', 'Expected a regular file');
    if (stat.size > maxFile) throw new ContractError('SIZE', file, 'Допустимо до 8 КиБ', 'Maximum size is 8 KiB');
    input[file] = readFileSync(path);
  }
  const ui = parse(input['ui.json'], 'ui.json');
  const source = join(dir, 'logic.wat');
  const stat = lstatSync(source, { throwIfNoEntry: false });
  if (ui?.component === 'compute' || stat) {
    if (ui?.component !== 'compute' || !ui.compute || Object.hasOwn(ui.compute, 'wasm') ||
        !stat?.isFile() || stat.size > 32768) {
      throw new ContractError('SOURCE', 'logic.wat', 'Нужен исходник до 32 КиБ, без wasm в JSON',
        'Use a source file up to 32 KiB and omit wasm in JSON');
    }
    try {
      ui.compute.wasm = compile(readFileSync(source, 'utf8'));
    } catch (error) {
      const detail = String(error.message).slice(0, 500);
      throw new ContractError('WAT', 'logic.wat', 'Ошибка сборки. ' + detail, 'Compilation failed. ' + detail);
    }
    input['ui.json'] = Buffer.from(JSON.stringify(ui));
  }
  return encode(validate(input));
}

export function inspect(bytes) {
  if (bytes.length > maxPackage) {
    throw new ContractError('SIZE', 'package', 'Допустимо до 18 КиБ', 'Maximum size is 18 KiB');
  }
  const invalid = () => new ContractError('PACKAGE', 'package',
    'Нужен неизменённый пакет, собранный CLI', 'Expected an unmodified CLI-built package');
  let input;
  try {
    const seen = new Set();
    input = unzipSync(bytes, { filter(entry) {
      if (!Object.hasOwn(files, entry.name) || seen.has(entry.name) ||
          entry.compression !== 0 || entry.size !== entry.originalSize || entry.size > maxFile) {
        throw invalid();
      }
      seen.add(entry.name);
      return true;
    } });
  } catch {
    throw invalid();
  }
  const result = validate(input);
  // Reject extra bytes, ambiguous headers and modified content. This is NOT publisher authentication.
  if (!encode(result).equals(bytes)) throw invalid();
  return { ...result, sha256: createHash('sha256').update(bytes).digest('hex') };
}

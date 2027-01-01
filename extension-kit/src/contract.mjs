import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compile, evaluate, evaluate34 } from './compute.mjs';
import { checkWorkerSyntax, encode33 } from './build33.mjs';
import { Package33Error, parsePackage33 } from './package33.ts';
import { validPng } from './png.mjs';
import { invalidRoute80 } from './platform-spec50.ts';
import Ajv from 'ajv';
import { unzipSync, zipSync } from 'fflate';
import manifestSchema from '../schemas/manifest.schema.json' with { type: 'json' };
import manifest33Schema from '../schemas/manifest33.schema.json' with { type: 'json' };
import manifest34Schema from '../schemas/manifest34.schema.json' with { type: 'json' };
import manifest35Schema from '../schemas/manifest35.schema.json' with { type: 'json' };
import pageManifest40Schema from '../schemas/manifest40-page.schema.json' with { type: 'json' };
import pageUi40Schema from '../schemas/ui40-page.schema.json' with { type: 'json' };
import platform90Schema from '../schemas/platform90.schema.json' with { type: 'json' };
import manifest90Schema from '../schemas/manifest90.schema.json' with { type: 'json' };
import ui90Schema from '../schemas/ui90.schema.json' with { type: 'json' };
import app90Schema from '../schemas/ui90-app.schema.json' with { type: 'json' };
import platform80Schema from '../schemas/platform80.schema.json' with { type: 'json' };
import manifest80Schema from '../schemas/manifest80.schema.json' with { type: 'json' };
import ui80Schema from '../schemas/ui80.schema.json' with { type: 'json' };
import app80Schema from '../schemas/ui80-app.schema.json' with { type: 'json' };
import platform70Schema from '../schemas/platform70.schema.json' with { type: 'json' };
import manifest70Schema from '../schemas/manifest70.schema.json' with { type: 'json' };
import ui70Schema from '../schemas/ui70.schema.json' with { type: 'json' };
import app70Schema from '../schemas/ui70-app.schema.json' with { type: 'json' };
import platform60Schema from '../schemas/platform60.schema.json' with { type: 'json' };
import manifest60Schema from '../schemas/manifest60.schema.json' with { type: 'json' };
import runtime60Schema from '../schemas/runtime60.schema.json' with { type: 'json' };
import ui60Schema from '../schemas/ui60.schema.json' with { type: 'json' };
import manifest50Schema from '../schemas/manifest50.schema.json' with { type: 'json' };
import platform50Schema from '../schemas/platform50.schema.json' with { type: 'json' };
import ui50Schema from '../schemas/ui50.schema.json' with { type: 'json' };
import manifest40Schema from '../schemas/manifest40.schema.json' with { type: 'json' };
import runtime40Schema from '../schemas/runtime40.schema.json' with { type: 'json' };
import ui40Schema from '../schemas/ui40.schema.json' with { type: 'json' };
import manifest37Schema from '../schemas/manifest37.schema.json' with { type: 'json' };
import studio37Schema from '../schemas/studio37.schema.json' with { type: 'json' };
import ui37Schema from '../schemas/ui37.schema.json' with { type: 'json' };
import ui35Schema from '../schemas/ui35.schema.json' with { type: 'json' };
import { business35, businessGrants35 } from './business35.ts';
import uiSchema from '../schemas/ui.schema.json' with { type: 'json' };

const ajv = new Ajv({ strict: true, allErrors: true });
ajv.addFormat('date', value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === value;
});
import skinSchema from '../schemas/skin.schema.json' with { type: 'json' };
ajv.addSchema(skinSchema, 'skin.schema.json');
import studioSchema from '../schemas/studio.schema.json' with { type: 'json' };
import { studio, sdkPermissions } from './studio.ts';
ajv.addSchema(studioSchema, 'studio.schema.json');
ajv.addSchema(manifestSchema, 'manifest.schema.json');
ajv.addSchema(uiSchema, 'ui.schema.json');
const files = {
  'manifest.json': ajv.compile(manifestSchema),
  'ui.json': ajv.compile(uiSchema),
};
const manifest33 = ajv.compile(manifest33Schema);
const manifest34 = ajv.compile(manifest34Schema);
const manifest35 = ajv.compile(manifest35Schema);
const ui35 = ajv.compile(ui35Schema);
const pageManifest40 = ajv.compile(pageManifest40Schema);
const pageUi40 = ajv.compile(pageUi40Schema);
const manifest40 = ajv.compile(manifest40Schema);
ajv.addSchema(runtime40Schema, 'runtime40.schema.json');
const ui40 = ajv.compile(ui40Schema);
const manifest50 = ajv.compile(manifest50Schema);
ajv.addSchema(platform50Schema, 'platform50.schema.json');
const ui50 = ajv.compile(ui50Schema);
const manifest60 = ajv.compile(manifest60Schema);
ajv.addSchema(platform60Schema, 'platform60.schema.json');
ajv.addSchema(runtime60Schema, 'runtime60.schema.json');
const ui60 = ajv.compile(ui60Schema);
const manifest70 = ajv.compile(manifest70Schema);
ajv.addSchema(platform70Schema, 'platform70.schema.json');
const ui70 = ajv.compile(ui70Schema);
const app70 = ajv.compile(app70Schema);
const manifest80 = ajv.compile(manifest80Schema);
ajv.addSchema(platform80Schema, 'platform80.schema.json');
const ui80 = ajv.compile(ui80Schema);
const app80 = ajv.compile(app80Schema);
const manifest90 = ajv.compile(manifest90Schema);
ajv.addSchema(platform90Schema, 'platform90.schema.json');
const ui90 = ajv.compile(ui90Schema);
const app90 = ajv.compile(app90Schema);
const manifest37 = ajv.compile(manifest37Schema);
ajv.addSchema(studio37Schema, 'studio37.schema.json');
const ui37 = ajv.compile(ui37Schema);
const settingsSchema = ajv.compile({
  definitions: uiSchema.definitions,
  ...uiSchema.definitions.settings,
  properties: {
    ...uiSchema.definitions.settings.properties,
    auth: uiSchema.properties.auth, placement: uiSchema.properties.placement, home: uiSchema.properties.home,
    tabStyle: { type: 'object', additionalProperties: false, required: ['icon','order'],
      properties: { icon: uiSchema.properties.tab.properties.icon, order: uiSchema.properties.tab.properties.order } },
    audience: { type: 'object', additionalProperties: false, required: ['language','subscription','users'],
      properties: {
        language: { enum: ['RU','EN','all'] }, subscription: { enum: ['active','inactive','all'] },
        plan: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,96}$' },
        users: { type: 'array', maxItems: 50, items: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,96}$' } },
      } },
  },
});
const maxFile = 8192;
export const maxPackage = 18 * 1024;
export const slots = uiSchema.properties.slots.items.enum;

export class ContractError extends Error {
  constructor(code, path, ru, en) {
    super(en);
    this.issue = { code, path, ru, en };
  }
}

const messages33 = {
  COMPILER: ['Для сборки WAT выполните npm ci', 'Run npm ci to install the WAT compiler'],
  SQL: ['Проверьте параметры и синтаксис SQL', 'Check SQL syntax and parameters'],
  RUNTIME: ['Проверьте папку runtime и файлы JS, HTML и CSS', 'Check the runtime directory and JS, HTML and CSS files'],
  SYNTAX: ['Проверьте синтаксис скрипта', 'Check the worker script syntax'],
  MODULE: ['Укажите в modules/ исходник .wat или готовый .wasm для каждого шага', 'Provide one .wat source or .wasm binary per step under modules/'],
  ASSET: ['Проверьте тип, размеры и путь ресурса', 'Check the asset type, size and path'],
  PATH: ['Нужны уникальные локальные пути и обычные файлы', 'Use unique local paths and regular files'],
  JSON: ['Проверьте JSON в UTF-8 и повторяющиеся ключи', 'Check UTF-8 JSON and duplicate keys'],
  KIND: ['Проверьте соответствие kind содержимому', 'Check that kind matches the content'],
  PACKAGE: ['Нужен неизменённый архив из CLI', 'Use an unmodified CLI archive'],
  SIZE: ['Превышено ограничение пакета или файла', 'Package or file limit exceeded'],
  REFERENCE: ['Проверьте ссылки, циклы и лишние файлы', 'Check references, cycles and unused files'],
  SOURCE: ['Нужен корректный logic.wat, без wasm в JSON', 'Use a valid logic.wat and omit wasm in JSON'],
};

function packageStep(fn) {
  try { return fn(); } catch (e) {
    if (!(e instanceof Package33Error)) throw e;
    throw new ContractError(e.reason, e.path, ...messages33[e.reason]);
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
  return checkContent(data['manifest.json'], data['ui.json']);
}

function checkContent(manifest, ui, binaries = []) {
  let memoryPages;
  if (ui.page?.image && !validPng(ui.page.image.png)) {
    throw new ContractError('PNG', 'ui.json/page/image/png', 'Проверьте размер и формат PNG', 'Check PNG dimensions and format');
  }
  const catalog = manifest.apiVersion === '7.0' || manifest.apiVersion === '8.0' || manifest.apiVersion === '9.0';
  const app = catalog && manifest.kind === 'app';
  const game = catalog || manifest.apiVersion === '3.5' || manifest.apiVersion === '3.7' || manifest.apiVersion === '5.0' || manifest.apiVersion === '6.0' ||
    (manifest.apiVersion === '4.0' && manifest.type !== 'declarative');
  if (game) {
    const rules = business35.safeParse(ui.business);
    if (!rules.success) {
      const field = rules.error.issues[0].path.join('/');
      throw new ContractError('BUSINESS', 'ui.json/business/' + field,
        'Проверьте правила, награды и ограничения игры', 'Check game rules, rewards and limits');
    }
    if (manifest.apiVersion === '8.0' && rules.data.platform) {
      const bad = invalidRoute80(rules.data.platform);
      if (bad) throw new ContractError('TYPES_ARGUMENT','routes/' + bad.route + '/args/' + bad.index,
        'Аргумент несовместим с типом поля или хода', 'Argument conflicts with a field type or move input');
    }
    if (rules.data.runtime) packageStep(() => checkWorkerSyntax(rules.data.runtime.js));
    const move = ui.compute?.inputs[0];
    if (!app && (!move || move.min !== 1 || move.max !== rules.data.moves.length)) {
      throw new ContractError('MOVES', 'ui.json/compute/inputs',
        'Номера ходов должны начинаться с 1 и соответствовать кнопкам', 'Number moves from 1 through the button count');
    }
  }
  const notice = manifest.type === 'declarative';
  const module = manifest.type === 'module';
  const fix = manifest.type === 'hotfix';
  const program = ui.component === 'compute';
  if ((notice && (ui.component !== 'notice' || !ui.slots.length)) ||
      (module && !app && (program ? !ui.slots.length : ui.component !== 'flow' || ui.slots.length !== 1 || ui.slots[0] !== 'cabinet.profile')) ||
      (fix && (ui.component !== 'hotfix' || ui.slots.length !== 0)) ||
      (!notice && (ui.pointsGoal || ui.actions || ui.page || ui.blocks)) ||
      Boolean(ui.hotfix) !== fix || Boolean(ui.flow) !== (module && !program && !app) ||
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
    if (game || manifest.apiVersion === '3.4') {
      const verified = evaluate34(binaries, { validateOnly: true });
      if (verified?.reason === 'memory') {
        throw new ContractError('MEMORY', 'ui.json/compute/modules',
          'Проверьте максимумы памяти модулей и общий лимит 128 МиБ', 'Check module memory maxima and the combined 128 MiB limit');
      }
      if (!verified?.ok) throw new ContractError('ABI', 'ui.json/compute/modules',
        'Проверьте сигнатуру compute-v2, экспорты и время проверки', 'Check the compute-v2 signature, exports and validation time');
      memoryPages = verified.peakPages;
    } else if (ui.compute.modules || !wasm || evaluate({ wasm, validateOnly: true }) !== true) {
      throw new ContractError('ABI', 'logic.wat', 'Нужен модуль compute-v1', 'Expected a compute-v1 module');
    }
  }
  if (ui.hotfix?.rules && ui.hotfix.target !== 'users.search' &&
      ui.hotfix.rules.some(r => r.field !== (ui.hotfix.target === 'transactions.search' ? 'id' : 'username'))) {
    throw new ContractError('FIELD', 'ui.json/hotfix/rules', 'Поле не соответствует цели поиска', 'Field does not match the search target');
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
  const extended = ui.slots.filter(place => place !== 'admin.dashboard' && place !== 'cabinet.profile');
  const entry = extended.some(place => ['cabinet.auth', 'cabinet.login', 'cabinet.register'].includes(place));
  if ((extended.length && !notice) || (ui.placement && (!extended.length || extended.length !== ui.slots.length)) ||
      entry !== Boolean(ui.auth) || (entry && (ui.slots.length !== 1 || ui.blocks || ui.page || ui.placement)) ||
      (ui.auth?.collapse && ui.auth.layout !== 'providers-first')) {
    throw new ContractError('AUDIENCE', 'ui.json/slots',
      'Проверьте назначение и вид экрана', 'Check the destination and screen layout');
  }
  if (ui.home && (!notice || ui.slots.length !== Object.keys(ui.home).length ||
      !!ui.home.admin !== ui.slots.includes('admin.dashboard') ||
      !!ui.home.cabinet !== ui.slots.includes('cabinet.dashboard'))) {
    throw new ContractError('BINDING', 'ui.json/home', 'Проверьте главные экраны', 'Check home destinations');
  }
  const tabs = ui.slots.filter(place => place.endsWith('.tabs'));
  if (!!tabs.length !== !!ui.tab || (ui.tab && (tabs.length !== ui.slots.length || ui.placement ||
      ((ui.tab.questions || ui.tab.destination) && !tabs.includes('cabinet.tabs')) ||
      ui.tab.questions?.some(q => q.correct !== undefined && q.correct >= q.choices.length)))) {
    throw new ContractError('BINDING', 'ui.json/tab', 'Проверьте вкладки и ответы', 'Check tabs and answers');
  }
  // Compute-v2 deliberately exposes no Studio or skin grants.
  const studioVersion = manifest.apiVersion === '3.4' ? '1-preview.1' : manifest.apiVersion === '4.0' ? '3.3' : manifest.apiVersion;
  const additions = game ? businessGrants35(ui.business) : sdkPermissions(studioVersion, ui);
  if (!additions || (ui.studio ? !studio.safeParse(ui.studio).success : !game && manifest.permissions.length > 5)) {
    throw new ContractError('BINDING', 'ui.json/studio', 'Проверьте экраны, команды и версию SDK', 'Check screens, commands and SDK version');
  }
  const required = [...ui.slots.map(slot => 'ui.' + slot), ...additions];
  if ((ui.pointsGoal || ui.actions) && (ui.slots.length !== 1 || ui.slots[0] !== 'cabinet.profile')) {
    throw new ContractError('AUDIENCE', 'ui.json/slots',
      'Личные цели и кнопки доступны только в профиле', 'Personal goals and actions require a profile-only notice');
  }
  if (ui.home?.admin) required.push('layout.admin.home');
  if (ui.home?.cabinet) required.push('layout.cabinet.home');
  if (ui.tab?.questions) required.push('store.self.answers');
  if (ui.tab?.destination) required.push('open.' + ui.tab.destination);
  if (ui.hotfix) required.push('fix.' + ui.hotfix.target);
  if (ui.compute) required.push('run.module.compute');
  if (ui.flow) required.push('run.cabinet.flow');
  if (ui.pointsGoal) required.push('display.self.points');
  for (const action of ui.actions ?? []) required.push('open.' + action);
  if (manifest.permissions.length !== required.length || required.some(p => !manifest.permissions.includes(p))) {
    throw new ContractError('GRANTS', 'manifest.json/permissions',
      `Укажите только: ${required.join(', ')}`, `Use exactly: ${required.join(', ')}`);
  }
  return { manifest, ui, ...(memoryPages !== undefined && { memoryPages }) };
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
    if (file === 'manifest.json' && ['3.3', '3.4', '3.5', '3.7', '4.0', '5.0', '6.0', '7.0', '8.0', '9.0'].includes(parse(input[file], file)?.apiVersion)) {
      const bytes = packageStep(() => encode33(dir));
      inspect(bytes);
      return bytes;
    }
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

export function inspect(bytes, { includeModules = false } = {}) {
  if (!Buffer.isBuffer(bytes)) bytes = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const bundle = packageStep(() => parsePackage33(bytes));
  if (bundle) {
    const { manifest, ui, entries, assets, unpackedBytes, files: count } = bundle;
    const schemas = {
      '3.3': [manifest33, files['ui.json']],
      '3.4': [manifest34, files['ui.json']],
      '3.5': [manifest35, ui35],
      '3.7': [manifest37, ui37],
      '4.0': manifest.type === 'declarative' ? [pageManifest40, pageUi40] : [manifest40, ui40],
      '5.0': [manifest50, ui50],
      '6.0': [manifest60, ui60],
      '7.0': [manifest70, manifest.kind === 'app' ? app70 : ui70],
      '8.0': [manifest80, manifest.kind === 'app' ? app80 : ui80],
      '9.0': [manifest90, manifest.kind === 'app' ? app90 : ui90],
    }[manifest.apiVersion];
    check(schemas[0], manifest, 'manifest.json');
    check(schemas[1], ui, 'ui.json');
    const binaries = bundle.modules.map(m => m.bytes);
    const { memoryPages } = checkContent(manifest, ui, binaries);
    return {
      manifest, ui, sha256: createHash('sha256').update(bytes).digest('hex'),
      ...(includeModules && binaries.length && { binaries: binaries.map(b => Buffer.from(b)) }),
      packageStats: { kind: manifest.kind, bytes: bytes.length, files: count, unpackedBytes, entries, assets: assets.length,
        ...(binaries.length && { memoryPages, modules: bundle.modules.map(m => ({ path: m.path, bytes: m.bytes.length })) }) },
    };
  }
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

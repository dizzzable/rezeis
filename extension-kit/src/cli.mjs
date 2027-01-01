#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { z } from 'zod/v4';
import { isDeepStrictEqual } from 'node:util';
import { encode33 } from './build33.mjs';
import { parseSql50 } from './sql50.ts';
import { types80, writeClient90 } from './types80.mjs';
import { compare60, develop60, doctor60 } from './develop60.mjs';
import { template50, template60, placements60, replacePlacements60 } from './platform-spec50.ts';
import { studio37 } from './studio37.ts';
import { copyFileSync, renameSync, unlinkSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { build, ContractError, inspect, slots } from './contract.mjs';
import { MAX_PACKAGE33 } from './package33.ts';
import { validPng } from './png.mjs';
import { Preview, preview, runtimeSummary40 } from './preview.mjs';

const formulas = ['data-planner', 'capacity-planner', 'compute-example'];
const gallery = ['pages/home.json', 'pages/info.json', 'components/hero.json', 'assets/art/hills.png'];
const templates = [
  'app-data', 'app-workflow', 'game-league', 'app-support', 'app-tournament', 'app-guide', 'app-service', 'game-diary', 'fullstack-guide', 'fullstack-offers', 'compute-chain', 'platform-diary', 'platform-tasks', 'runtime-cup', 'runtime-portal', 'runtime-referral', 'runtime-pulse', 'studio-arcade', 'treasure-island', 'snow-delivery', 'tap-star',
  ...formulas, 'entry-theme', 'trail-game', 'studio-gallery', 'studio-entry', 'studio-club', 'studio-home', 'studio-calculator', 'home-layout', 'club-tab', 'adaptive-entry', 'split-entry', 'transaction-links', 'entry-layout', 'renewal-guide', 'partner-links', 'withdrawal-links',
  'service-status', 'operator-notes', 'support-hours', 'loyalty-demo', 'summit-club',
  'personal-goal', 'club-actions', 'search-fix', 'csv-header', 'signal-station', 'station-modes', 'club-settings',
];

// Authoring only. Check both the current project and the complete proposed archive before replacing ui.json.
function importStudio(root, input) {
  function regular(path) {
    const file = lstatSync(path);
    if (!file.isFile() || file.nlink !== 1 || file.size > 1048576)
      throw new ContractError('PATH','studio','Нужен обычный JSON до 1 МиБ','Expected a regular JSON file up to 1 MiB');
    return readFileSync(path);
  }
  if (!lstatSync(root).isDirectory()) throw new ContractError('PATH','studio','Выберите папку проекта','Select the project directory');
  const current = inspect(build(root));
  if (current.manifest.apiVersion !== '3.7')
    throw new ContractError('KIND','studio','Нужен проект SDK 3.7','Requires a 3.7 project');
  const filename = join(root,'ui.json');
  const previous = regular(filename);
  const parse = bytes => JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
  const ui = parse(previous);
  const studio = studio37.safeParse(parse(regular(input)));
  if (!studio.success || !ui.business?.studio || ui.business.studio.$ref ||
      (current.manifest.id === 'org.example.studio-arcade' && studio.data.tournament?.prizes.includes(1)))
    throw new ContractError('STUDIO','ui.json/business/studio',
      'Проверьте сцены и места турнира. В шаблоне награда 1 зарезервирована за победу.',
      'Check scenes and tournament prizes. The template reserves reward 1 for a winning round.');
  // A trip through the editor can reorder object keys. Preserve the archive
  // digest when no scene, sprite or tournament rule actually changed.
  if (isDeepStrictEqual(ui.business.studio, studio.data)) {
    return { file: filename, scenes: studio.data.scenes.length, sha256: current.sha256 };
  }
  ui.business.studio = studio.data;
  const next = Buffer.from(JSON.stringify(ui,null,2)+'\n');
  const candidate = inspect(encode33(root,next));
  if (!regular(filename).equals(previous)) throw new ContractError('CONFLICT','ui.json','Файл изменился','File changed');
  if (!next.equals(previous)) {
    const temp = join(root,'.studio-'+randomUUID()+'.tmp');
    writeFileSync(temp,next,{flag:'wx',mode:0o600});
    try { renameSync(temp,filename); } catch (error) { unlinkSync(temp); throw error; }
  }
  return { file: filename, scenes: studio.data.scenes.length, sha256: candidate.sha256 };
}

function run(command, target, ...extra) {
  if (command === 'link') {
    const [generation, route] = extra;
    if (!z.uuid().safeParse(target).success || extra.length !== 2 ||
        !/^[1-9][0-9]{0,9}$/.test(generation) || Number(generation) > 2147483647 ||
        !/^\/[A-Za-z0-9_/-]{0,95}$/.test(route) || route.includes('//')) {
      throw new ContractError('LINK','args',
        'Нужны UUID установки, её поколение и локальный путь приложения',
        'Use the installation UUID, generation and local app path');
    }
    return { path:'/settings?app=' + target.toLowerCase() + '.' + generation + '&route=' + route };
  }
  if (command === 'compare' && target && extra.length === 1) {
    return compare60(resolve(target), resolve(extra[0]));
  }
  if ((command === 'sql' || command === 'sql60') && target && extra.length <= 1) {
    try {
      const params = extra[0] ? JSON.parse(extra[0]) : [];
      return { operation: (command === 'sql60' ? template60 : template50).parse(parseSql50(target, params, command === 'sql60')) };
    } catch {
      throw new ContractError('SQL', 'sql', 'Проверьте синтаксис SQL и параметры', 'Check SQL syntax and parameters');
    }
  }
  if (command === 'templates' && target === undefined) {
    return { templates:templates.map(template => {
      const root = new URL('../examples/' + template + '/',import.meta.url);
      const { apiVersion, kind, name, permissions } = JSON.parse(readFileSync(new URL('manifest.json',root),'utf8'));
      return { template,apiVersion,kind,name,permissions,scenario:existsSync(new URL('scenario.json',root)) };
    }) };
  }
  if (command === 'slots' && !target) {
    return { runtime: ['profile', 'home', 'subscriptions', 'bonuses', 'admin', ...placements60].map(placement => ({
      placement, grant: placement === 'profile' ? 'ui.cabinet.profile' : 'runtime.' + placement,
      ...(replacePlacements60.includes(placement) && { replaceWith: 'fullstack.replace' }),
      previewOnly: placement === 'admin', ...(placements60.includes(placement) && { since: '6.0' }),
    })), placements: slots.map(slot => ({
      slot, grant: 'ui.' + slot,
      supports: ['cabinet.auth', 'cabinet.login', 'cabinet.register'].includes(slot) ? ['auth']
        : slot.endsWith('.tabs') ? ['tab', 'studio']
        : slot === 'cabinet.profile' ? ['notice', 'flow', 'compute', 'app']
          : slot === 'admin.dashboard' ? ['notice', 'compute', 'home', 'studio'] : slot === 'cabinet.dashboard' ? ['notice', 'placement', 'home', 'studio'] : ['notice', 'placement', 'studio'],
    })) };
  }
  let hosts;
  if (command === 'doctor' && extra.includes('--hosts')) {
    const index = extra.indexOf('--hosts');
    hosts = extra[index+1];
    if (!hosts || !hosts.startsWith('@') || extra.lastIndexOf('--hosts') !== index)
      throw new ContractError('HOSTS','args','Укажите --hosts @hosts.json','Use --hosts @hosts.json');
    extra.splice(index,2);
  }
  const invalidArgs = command === 'studio' || command === 'debug' ? extra.length !== 1
    : command === 'simulate' ? extra.length < 1 || extra.length > 2
    : command === 'types' || command === 'client' ? extra.length > 1 || (extra.length === 1 && extra[0] !== '--check')
    : command === 'create' || command === 'doctor' ? extra.length > 1 : extra.length !== 0;
  if (!target || invalidArgs ||
      !['studio', 'simulate', 'debug', 'doctor', 'types', 'client', 'create', 'validate', 'inspect', 'build', 'preview', 'image'].includes(command)) {
    throw new ContractError('USAGE', 'args',
      'Укажите команду и путь, для simulate добавьте ввод', 'Specify a command and path, plus input for simulate');
  }
  const path = resolve(target);
  if (command === 'create') {
    const template = extra[0] ?? 'service-status';
    if (!templates.includes(template)) {
      throw new ContractError('TEMPLATE', 'template',
        'Выберите пример из списка ' + templates.join(', '), 'Choose one of ' + templates.join(', '));
    }
    if (existsSync(path)) throw new ContractError('EXISTS', 'path', 'Выберите новую папку', 'Choose a new directory');
    mkdirSync(path);
    const extras = formulas.includes(template) ? ['logic.wat'] : template === 'studio-gallery' ? gallery :
      template.startsWith('app-')
        ? ['runtime/main.js','runtime/view.html','runtime/style.css','scenario.json'] :
      template === 'game-diary'
        ? ['runtime/main.js','runtime/view.html','runtime/style.css','scenario.json','modules/diary.wat'] :
      template === 'fullstack-guide' || template === 'fullstack-offers'
        ? ['runtime/main.js', 'runtime/view.html', 'runtime/style.css', 'modules/' + template.slice(10) + '.wat', 'scenario.json'] :
      template === 'platform-tasks' ? ['runtime/main.js', 'runtime/view.html', 'runtime/style.css', 'modules/tasks.wat', 'scenario.json'] :
      template === 'platform-diary' ? ['runtime/main.js', 'runtime/view.html', 'runtime/style.css', 'modules/diary.wat', 'scenario.json'] :
      template === 'runtime-cup' || template === 'game-league' ? ['runtime/main.js', 'runtime/view.html', 'runtime/style.css', 'modules/cup.wat', 'scenario.json'] :
      template === 'runtime-referral' ? ['runtime/main.js', 'runtime/view.html', 'runtime/style.css', 'modules/referral.wat', 'scenario.json'] :
      template === 'runtime-pulse' ? ['runtime/main.js', 'runtime/view.html', 'runtime/style.css', 'modules/pulse.wat', 'scenario.json'] :
      template === 'studio-arcade' ? ['modules/arcade.wat'] :
      template === 'tap-star' ? ['modules/star.wat'] :
      template === 'snow-delivery' ? ['modules/roofs.wat'] :
      template === 'treasure-island' ? ['modules/island.wat'] :
      template === 'compute-chain' ? ['modules/weeks.wat', 'modules/bonus.wat'] :
      template === 'entry-theme' ? ['assets/art/hills.png'] :
      template === 'trail-game' ? ['assets/art/hills.png', 'components/hero.json', 'components/distance.json',
        'components/trail.json', 'components/game.json', 'pages/home.json', 'pages/ridge.json',
        'pages/summit.json', 'pages/done.json'] : [];
    for (const file of ['manifest.json', 'ui.json', ...extras]) {
      mkdirSync(dirname(join(path, file)), { recursive: true });
      copyFileSync(new URL(`../examples/${template}/${file}`, import.meta.url), join(path, file));
    }
    if (['runtime-cup', 'runtime-pulse', 'runtime-referral'].includes(template)) {
      copyFileSync(new URL('./sdk40.d.ts', import.meta.url), join(path, 'runtime/sdk40.d.ts'));
    }
    if (template === 'app-data' || template === 'app-workflow' || template === 'game-league') {
      const pkg=inspect(build(path));
      types80(path,pkg);
      writeClient90(path,pkg);
    } else if (template === 'app-support' || template === 'app-tournament' || template === 'app-service') {
      types80(path,inspect(build(path)));
    } else if (template.startsWith('app-') || template === 'game-diary') {
      copyFileSync(new URL('./sdk70.d.ts', import.meta.url), join(path, 'runtime/sdk70.d.ts'));
      if (template === 'game-diary') {
        copyFileSync(new URL('./sdk70-game.d.ts', import.meta.url), join(path, 'runtime/sdk70-game.d.ts'));
      }
    }
    if (template.startsWith('fullstack-')) {
      copyFileSync(new URL('./sdk60.d.ts', import.meta.url), join(path, 'runtime/sdk60.d.ts'));
    }
    if (template === 'platform-diary' || template === 'platform-tasks') {
      copyFileSync(new URL('./sdk50.d.ts', import.meta.url), join(path, 'runtime/sdk50.d.ts'));
    }
    return { directory: path, template };
  }

  if (command === 'studio') return importStudio(path, resolve(extra[0]));
  if (command === 'image') {
    const file = lstatSync(path);
    const png = file.isFile() && file.size <= 3072 ? readFileSync(path).toString('base64') : '';
    if (!validPng(png)) {
      throw new ContractError('PNG', 'image',
        'Нужен PNG без метаданных до 512×256 и 3 КиБ, RGB/RGBA 8 бит',
        'Use a metadata-free PNG up to 512×256 and 3 KiB, 8-bit RGB/RGBA');
    }
    return { png };
  }
  const source = lstatSync(path);
  if (!source.isDirectory() && (!source.isFile() || source.size > MAX_PACKAGE33)) {
    throw new ContractError('INPUT', 'path', 'Нужен файл до 50 МиБ или папка', 'Expected a file up to 50 MiB or a directory');
  }
  const bytes = source.isDirectory() ? build(path) : readFileSync(path);
  const pkg = inspect(bytes);
  const { manifest, ui, sha256, packageStats } = pkg;
  const result = { id: manifest.id, version: manifest.version, permissions: manifest.permissions, sha256 };
  if (command === 'types') return { ...result, declarations:types80(path,pkg,extra[0] === '--check') };
  if (command === 'client') return { ...result, client:writeClient90(path,pkg,extra[0] === '--check') };
  if (command === 'doctor') {
    const report=doctor60(bytes,pkg,extra[0],hosts);
    if (report.hostCheck && !report.hostCheck.compatible) process.exitCode = 1;
    return { ...result, ...report, ok:!process.exitCode };
  }
  if (command === 'inspect') {
    const business = ui.business?.runtime ? { ...ui.business, runtime: runtimeSummary40(ui.business.runtime) } : ui.business;
    return { ...result, manifest, slots: ui.slots, ...(business && { business }), publisherVerified: false,
      packageStats: packageStats ?? { bytes: bytes.length, files: 2, assets: 0 } };
  }
  if (packageStats) Object.assign(result, { kind: manifest.kind, bytes: bytes.length, files: packageStats.files });
  if (command === 'debug' && !ui.business?.runtime) {
    throw new ContractError('RUNTIME', 'debug', 'Нужен модуль SDK 4.0–9.0', 'Expected a runtime module for SDK 4.0–9.0');
  }
  if (command === 'simulate' || command === 'debug') {
    const policy = { grants: manifest.permissions, supported: ui.slots, panelVersion: ui.hotfix?.panelVersion };
    const demo = new Preview(bytes);
    if (ui.business) {
      demo.enable(policy);
      let fixture;
      if (/^[1-8]$/.test(extra[0]) && (extra.length === 1 || /^\d{1,4}$/.test(extra[1]))) {
        fixture = { steps: [{ move: Number(extra[0]), roll: Number(extra[1] ?? 5000) }] };
      } else if (extra.length === 1 && ui.business.runtime && extra[0].startsWith('@')) {
        const input = resolve(extra[0].slice(1));
        const stat = lstatSync(input, { throwIfNoEntry: false });
        if (stat?.isFile() && stat.nlink === 1 && stat.size <= 65536) {
          try { fixture = JSON.parse(readFileSync(input, 'utf8')); } catch { /* Report a safe bilingual validation error. */ }
        }
      } else if (extra.length === 1 && extra[0].length <= (ui.business.studio || ui.business.runtime ? 65536 : 4096)) {
        try { fixture = JSON.parse(extra[0]); } catch { /* Report a safe bilingual validation error. */ }
      }
      if (command === 'debug') {
        result.debug = demo.debug(fixture, policy);
        return result;
      }
      result.simulation = demo.simulate(fixture, policy);
      if (!result.simulation) throw new ContractError('GAME', 'simulate',
        'Проверьте ходы, подтверждение цены, события и результат игры',
        'Check the moves, cost confirmation, events and game output');
      return result;
    }
    if (extra.length === 2) demo.configure({ ...ui.defaults, values: { scenario: extra[1] } });
    demo.enable(policy);
    if (ui.compute && !/^-?\d{1,7}(?:,-?\d{1,7}){0,3}$/.test(extra[0])) {
      throw new ContractError('INPUT', 'args', 'Введите целые числа через запятую', 'Use comma-separated integers');
    }
    if (ui.studio) {
      result.simulation = demo.simulate(JSON.parse(extra[0]), policy);
      if (!result.simulation) throw new ContractError('INPUT','args','Проверьте события','Check events');
      return result;
    }
    if (!ui.compute && !ui.hotfix && (!ui.flow || !/^(?:start|[0-3](?:,[0-3]){0,11})$/.test(extra[0]))) {
      throw new ContractError('INPUT', 'args',
        'Для игры укажите start или номера ответов от 0 через запятую',
        'For a game use start or comma-separated answer indices starting at 0');
    }
    const input = ui.hotfix ? extra[0] : extra[0] === 'start' ? [] : extra[0].split(',').map(Number);
    result.simulation = demo.simulate(input, policy);
    if (ui.compute && !result.simulation) {
      throw new ContractError('COMPUTE', ui.compute.modules ? 'ui.json/compute/modules' : 'logic.wat', 'Проверьте числа, формулу и время выполнения',
        'Check the inputs, formula and execution time');
    }
  }
  if (command === 'preview') result.simulation = preview(bytes);
  if (command === 'build') {
    if (!source.isDirectory()) throw new ContractError('INPUT', 'path', 'Нужна папка проекта', 'Expected a project directory');
    const dir = join(path, 'dist');
    mkdirSync(dir, { recursive: true });
    if (!lstatSync(dir).isDirectory()) throw new ContractError('PATH', 'dist', 'Нужна обычная папка', 'Use a regular directory');
    result.file = join(dir, `${manifest.id}-${manifest.version}.rzx`);
    try {
      writeFileSync(result.file, bytes, { flag: 'wx' });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = lstatSync(result.file);
      if (!existing.isFile() || existing.size !== bytes.length || !readFileSync(result.file).equals(bytes)) {
        throw new ContractError('CONFLICT', 'manifest.json/version',
          'Файл другой сборки уже существует. Поднимите версию', 'A different build already exists. Increment the version');
      }
    }
  }
  return result;
}

try {
  if (process.argv[2] === 'dev' && process.argv.length === 4) {
    const stop = develop60(resolve(process.argv[3]), entry => console.log(JSON.stringify(entry)));
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } else console.log(JSON.stringify({ ok: true, ...run(...process.argv.slice(2)) }, null, 2));
} catch (error) {
  const issue = error instanceof ContractError ? error.issue : {
    code: 'IO', path: 'input', ru: 'Проверьте путь, файлы и доступ к ним', en: 'Check path, files and access',
  };
  console.log(JSON.stringify({ ok: false, error: issue }, null, 2));
  process.exitCode = 1;
}

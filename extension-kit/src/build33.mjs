import { lstatSync, opendirSync, readFileSync } from 'node:fs';
import { marker90, client90 } from './client90.mjs';
import { business35 } from './business35.ts';
import { parseSql50 } from './sql50.ts';
import { compileFunction } from 'node:vm';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { compile, compileBinary, compilerAvailable } from './compute.mjs';
import { MAX_FILES33, MAX_JSON33, MAX_JSON60, MAX_MODULES34, Package33Error, entryLimit33, json33, limitOf33, packageKind33 } from './package33.ts';

function regular(root, name, limit) {
  const file = join(root, name);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1) throw new Package33Error(name, 'PATH');
  if (stat.size > limit) throw new Package33Error(name, 'SIZE');
  return readFileSync(file);
}

function compileModule(root, ui) {
  const source = lstatSync(join(root, 'logic.wat'), { throwIfNoEntry: false });
  if (ui?.component !== 'compute' && !source && !Object.hasOwn(ui ?? {}, 'compute')) return;
  if (ui?.component !== 'compute' || !ui.compute || typeof ui.compute !== 'object' ||
      Object.hasOwn(ui.compute, 'wasm') || !source) throw new Package33Error('logic.wat', 'SOURCE');
  if (!compilerAvailable) throw new Package33Error('logic.wat','COMPILER');
  const bytes = regular(root, 'logic.wat', 32768);
  try {
    ui.compute.wasm = compile(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Package33Error('logic.wat', 'SOURCE');
  }
}

// No relative file references in guest JSON. Only these three files may
// enter a runtime package. Check source syntax without running guest code.
function embedRuntime(root, runtime, fullstack) {
  const folder = lstatSync(join(root, 'runtime'), { throwIfNoEntry: false });
  if (!folder?.isDirectory() || !runtime || typeof runtime !== 'object' || Array.isArray(runtime) ||
      Object.hasOwn(runtime, '$ref')) throw new Package33Error('runtime', 'RUNTIME');
  for (const [field, filename, limit] of [
    ['js', 'main.js', fullstack ? 1048576 : 262144], ['html', 'view.html', 16384], ['css', 'style.css', 16384],
  ]) {
    const path = 'runtime/' + filename;
    if (Object.hasOwn(runtime, field)) throw new Package33Error(path, 'RUNTIME');
    const raw = regular(root, path, limit);
    try {
      runtime[field] = new TextDecoder('utf-8', { fatal: true }).decode(raw).replaceAll('\r\n', '\n');
    } catch { throw new Package33Error(path, 'RUNTIME'); }
  }
  checkWorkerSyntax(runtime.js);
}

// A complete program is not necessarily a valid worker function body. Parse
// the exact body in strict mode without calling it or loading dependencies.
export function checkWorkerSyntax(source) {
  try {
    compileFunction('"use strict";\n' + source + '\n', ['sdk'], { filename: 'runtime/main.js' });
  } catch { throw new Package33Error('runtime/main.js', 'SYNTAX'); }
}

// SQL is only syntactic sugar in the authoring directory. No source
// strings, commands or raw expressions are permitted on the host wire.
function compileRoutes50(platform, fullstack) {
  if (!Array.isArray(platform?.routes)) return;
  for (const [i, route] of platform.routes.entries()) {
    if (!Array.isArray(route?.operations)) continue;
    route.operations = route.operations.map((entry,j) => {
      if (!entry || !Object.hasOwn(entry, 'sql')) return entry;
      try {
        if (Object.keys(entry).some(k => k !== 'sql' && k !== 'params')) throw Error();
        return parseSql50(entry.sql, entry.params, fullstack);
      } catch {
        throw new Package33Error('ui.json/business/platform/routes/' + i + '/operations/' + j, 'SQL');
      }
    });
  }
}

// Only visit package directories. Never resolve a reference as a
// filesystem path. Authoring notes, dist/ and unrelated root files stay local.
export function encode33(root, uiOverride) {
  const entries = {};
  const manifest = json33(regular(root, 'manifest.json', 8192), 'manifest.json', true);
  let remaining = limitOf33(packageKind33(manifest));
  const sdk70 = manifest.apiVersion === '7.0' || manifest.apiVersion === '8.0' || manifest.apiVersion === '9.0';
  const app = sdk70 && manifest.kind === 'app';
  const fullstack = sdk70 || manifest.apiVersion === '6.0';
  const game = fullstack || manifest.apiVersion === '3.5' || manifest.apiVersion === '3.7' || manifest.apiVersion === '5.0' ||
    (manifest.apiVersion === '4.0' && manifest.type !== 'declarative');
  const compute34 = !app && (game || manifest.apiVersion === '3.4');
  if (app && (manifest.type !== 'module' || ['modules','logic.wat'].some(name =>
      lstatSync(join(root, name), { throwIfNoEntry:false })))) {
    throw new Package33Error('manifest.json/kind','KIND');
  }
  if (!game && manifest.apiVersion === '4.0' &&
      (manifest.kind !== 'page' || ['runtime','modules','logic.wat'].some(name =>
        lstatSync(join(root, name), { throwIfNoEntry: false })))) {
    throw new Package33Error('manifest.json/kind', 'KIND');
  }
  if (compute34 && (manifest.type !== 'module' || manifest.kind !== (game ? 'game' : 'module'))) {
    throw new Package33Error('manifest.json/kind', 'KIND');
  }
  if (compute34 && lstatSync(join(root, 'logic.wat'), { throwIfNoEntry: false })) {
    throw new Package33Error('logic.wat', 'MODULE');
  }
  const sources = new Map();
  let json = fullstack ? MAX_JSON60 : MAX_JSON33;
  const paths = [];
  let count = 2;
  function scan(dir, depth) {
    const folder = join(root, dir);
    const stat = lstatSync(folder, { throwIfNoEntry: false });
    if (!stat && !depth) return;
    if (!stat?.isDirectory() || depth > 3) throw new Package33Error(dir, 'PATH');
    const handle = opendirSync(folder);
    try {
      for (let entry; (entry = handle.readSync());) {
        if (++count > MAX_FILES33 * 4) throw new Package33Error(dir, 'SIZE');
        const name = dir + '/' + entry.name;
        if (entry.isDirectory() && dir !== 'modules') scan(name, depth + 1);
        else {
          const path = dir === 'modules' ? name.replace(/\.wat$/, '.wasm') : name;
          entryLimit33(path, compute34, fullstack);
          if (!entry.isFile()) throw new Package33Error(name, 'PATH');
          if (paths.length >= MAX_FILES33 - 2) throw new Package33Error(name, 'SIZE');
          if (dir === 'modules') {
            if (sources.has(path)) throw new Package33Error(path, 'PATH');
            if (sources.size >= MAX_MODULES34) throw new Package33Error(path, 'SIZE');
            sources.set(path, name);
          }
          paths.push(path);
        }
      }
    } finally {
      handle.closeSync();
    }
  }
  for (const dir of ['assets', 'pages', 'components']) scan(dir, 0);
  if (compute34) scan('modules', 0);
  for (const path of ['manifest.json', 'ui.json', ...paths.sort()]) {
    const isJson = path.endsWith('.json');
    const source = sources.get(path) ?? path;
    const limit = entryLimit33(path, compute34, fullstack);
    const wat = source.endsWith('.wat');
    const raw = path === 'ui.json' && uiOverride ? uiOverride :
      regular(root, source, wat ? limit : Math.min(limit, remaining, isJson ? json : Infinity));
    if (raw.length > limit || (isJson && raw.length > json)) throw new Package33Error(path, 'SIZE');
    if (isJson) {
      const value = json33(raw, path, true, fullstack);
      if (path === 'ui.json') {
        if (typeof value?.component !== 'string') throw new Package33Error(path, 'KIND');
        if (sdk70) {
          const spec = value.business;
          if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Package33Error('ui.json/business','KIND');
          // Preserve supplied values so contradictory declarations fail strict
          // validation. A normal app author supplies no game ABI or WAT.
          value.business = {
            sdk70:true, ...(manifest.apiVersion === '9.0' && {sdk90:true}), ...(app && {
              app:true, schema:1, moves:[], rewards:[], leaderboard:false, events:[], readUser:false, readSubscription:false,
            }), ...spec,
          };
          if (app) {
            if (!spec.runtime || typeof spec.runtime !== 'object' || Array.isArray(spec.runtime)) {
              throw new Package33Error('ui.json/business/runtime','KIND');
            }
            value.business.runtime = {
              width:640, height:320, surface:'2d', audio:false, inputs:[], inventory:0, rooms:0, ...spec.runtime,
            };
          }
        }
        if (!compute34 && !app) compileModule(root, value);
        if (fullstack || manifest.apiVersion === '5.0') compileRoutes50(value.business?.platform, fullstack);
        if (game && (fullstack || manifest.apiVersion === '4.0' || manifest.apiVersion === '5.0')) {
          embedRuntime(root, value.business?.runtime, fullstack);
          const script=value.business.runtime.js;
          if (manifest.apiVersion === '9.0' && script.startsWith(marker90)) {
            const spec=business35.safeParse(value.business);
            if (!spec.success || !spec.data.platform || !spec.data.runtime) throw new Package33Error('ui.json/business','RUNTIME');
            value.business.runtime.js=client90(spec.data)+script.slice(marker90.length);
            checkWorkerSyntax(value.business.runtime.js);
          }
        }
      }
      entries[path] = Buffer.from(JSON.stringify(value));
      json -= raw.length;
    } else if (wat) {
      if (!compilerAvailable) throw new Package33Error(source,'COMPILER');
      try {
        entries[path] = compileBinary(new TextDecoder('utf-8', { fatal: true }).decode(raw), source);
      } catch {
        throw new Package33Error(source, 'MODULE');
      }
      if (entries[path].length > limit) throw new Package33Error(source, 'SIZE');
    } else entries[path] = raw;
    remaining -= entries[path].length;
    if (remaining < 0) throw new Package33Error('package', 'SIZE');
  }
  const bytes = Buffer.from(zipSync(entries, { level: 0, mtime: new Date(2000, 0, 1) }));
  if (bytes.length > limitOf33(manifest.kind)) throw new Package33Error('package', 'SIZE');
  return bytes;
}

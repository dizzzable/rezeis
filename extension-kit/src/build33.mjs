import { lstatSync, opendirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { compile } from './compute.mjs';
import { MAX_FILES33, MAX_JSON33, Package33Error, entryLimit33, json33, limits33, packageKind33 } from './package33.ts';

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
  const bytes = regular(root, 'logic.wat', 32768);
  try {
    ui.compute.wasm = compile(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Package33Error('logic.wat', 'SOURCE');
  }
}

// Only visit the three package directories. Never resolve a reference as a
// filesystem path. Authoring notes, dist/ and unrelated root files stay local.
export function encode33(root) {
  const entries = {};
  const manifest = json33(regular(root, 'manifest.json', 8192), 'manifest.json', true);
  let remaining = limits33[packageKind33(manifest)];
  let json = MAX_JSON33;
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
        if (entry.isDirectory()) scan(name, depth + 1);
        else {
          entryLimit33(name);
          if (!entry.isFile()) throw new Package33Error(name, 'PATH');
          if (paths.length >= MAX_FILES33 - 2) throw new Package33Error(name, 'SIZE');
          paths.push(name);
        }
      }
    } finally {
      handle.closeSync();
    }
  }
  for (const dir of ['assets', 'pages', 'components']) scan(dir, 0);
  for (const path of ['manifest.json', 'ui.json', ...paths.sort()]) {
    const isJson = path.endsWith('.json');
    const raw = regular(root, path, Math.min(entryLimit33(path), remaining, isJson ? json : Infinity));
    if (isJson) {
      const value = json33(raw, path, true);
      if (path === 'ui.json') {
        if (typeof value?.component !== 'string') throw new Package33Error(path, 'KIND');
        compileModule(root, value);
      }
      entries[path] = Buffer.from(JSON.stringify(value));
      json -= raw.length;
    } else entries[path] = raw;
    remaining -= entries[path].length;
  }
  const bytes = Buffer.from(zipSync(entries, { level: 0, mtime: new Date(2000, 0, 1) }));
  if (remaining < 0 || bytes.length > limits33[manifest.kind]) throw new Package33Error('package', 'SIZE');
  return bytes;
}

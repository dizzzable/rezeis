// Run from the workspace. Keep both products independently buildable.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { z } from 'zod';
import { studio, entrySkin } from '../src/studio.ts';
const file = path => new URL('../' + path, import.meta.url);
function sync(path, content) {
  const prior = existsSync(file(path)) ? readFileSync(file(path), 'utf8') : '';
  const next = content.replaceAll('\r\n', '\n');
  if (prior.replaceAll('\r\n','\n') === next) return;
  if (process.argv.includes('--check')) throw Error('SDK drift: ' + path);
  writeFileSync(file(path), prior.includes('\r\n') ? next.replaceAll('\n', '\r\n') : next);
}
sync('schemas/studio.schema.json', JSON.stringify(z.toJSONSchema(studio, {target:'draft-7', reused:'ref'}), null, 2) + '\n');
sync('schemas/skin.schema.json', JSON.stringify(z.toJSONSchema(entrySkin, {target:'draft-7'}), null, 2) + '\n');
const panel = '../rezeis-admin/web/src/features/extensions/';
const cabinet = '../../reiwa/web/src/features/extensions/';
for (const path of ['../rezeis-admin/src/modules/extensions/', panel, '../../reiwa/src/api/lib/', cabinet]) {
  sync(path + 'studio.ts', readFileSync(file('src/studio.ts'), 'utf8'));
}
for (const name of ['studio-view.tsx','studio.css','studio-assets.ts']) {
  if (existsSync(file(panel + name))) sync(cabinet + name, readFileSync(file(panel + name), 'utf8'));
}

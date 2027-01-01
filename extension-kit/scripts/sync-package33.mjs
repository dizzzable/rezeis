// The CLI runs directly on Node. Nest builds a local copy with tsc.
import { z } from 'zod/v4';
import { platform50, platform60, platform70, platform80, platform90, platformPermissions60, platformPermissions70, platformPermissions80, platformPermissions90 } from '../src/platform-spec50.ts';
import { runtime40, runtime60 } from '../src/business35.ts';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const source = new URL('../src/package33.ts', import.meta.url);
const next = readFileSync(source, 'utf8').replaceAll('\r\n', '\n');
function sync(path, content) {
  const target = new URL('../../rezeis-admin/' + path, import.meta.url);
  const prior = existsSync(target) ? readFileSync(target, 'utf8') : '';
  if (prior.replaceAll('\r\n', '\n') === content) return;
  if (process.argv.includes('--check')) throw Error('Extension Kit drift: ' + path);
  writeFileSync(target, prior.includes('\r\n') ? content.replaceAll('\n', '\r\n') : content);
}
// Only the pure Studio predicate is shared with the browser. Keep Node builtins out of Vite.
const browser = next.match(/^\/\/ BEGIN browser contract\n([\s\S]+?)^\/\/ END browser contract$/m);
if (!browser?.[1].includes('export function interactive33(')) throw Error('Missing SDK 3.3 browser contract');
sync('src/modules/extensions/package33.ts', next);
const studio37 = readFileSync(new URL('../src/studio37.ts', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
sync('src/modules/extensions/studio37.ts', studio37);
sync('web/src/features/extensions/studio37.ts', studio37);
const platform = readFileSync(new URL('../src/platform-spec50.ts', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
sync('src/modules/extensions/platform-spec50.ts', platform);
const sql = readFileSync(new URL('../src/sql50.ts', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
sync('src/modules/extensions/sql50.ts', sql);
sync('web/src/features/extensions/platform-spec50.ts', platform);
const business = readFileSync(new URL('../src/business35.ts', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const markup = readFileSync(new URL('../src/markup.ts', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
sync('src/modules/extensions/markup.ts', markup);
sync('web/src/features/extensions/markup.ts', markup);
sync('web/src/features/extensions/runtime40/markup.ts', markup);
if (process.argv.includes('--reiwa')) sync('../../reiwa/web/src/features/extensions/runtime40/markup.ts', markup);
sync('../extension-kit/schemas/runtime40.schema.json', JSON.stringify(z.toJSONSchema(runtime40, { target: 'draft-7' }), null, 2) + '\n');
sync('../extension-kit/schemas/platform50.schema.json', JSON.stringify(z.toJSONSchema(platform50, { target: 'draft-7' }), null, 2) + '\n');
for (const [file, contract] of [['runtime60', runtime60], ['platform60', platform60], ['platform70', platform70], ['platform80', platform80], ['platform90', platform90]]) {
  sync('../extension-kit/schemas/' + file + '.schema.json', JSON.stringify(z.toJSONSchema(contract, { target: 'draft-7' }), null, 2) + '\n');
}
function schema50(name) {
  return JSON.parse(readFileSync(new URL('../schemas/' + name + '50.schema.json', import.meta.url), 'utf8'));
}
const manifest = schema50('manifest');
manifest.title = 'Rezeis FullStack 6.0';
manifest.properties.apiVersion.const = '6.0';
manifest.properties.permissions.maxItems = 48;
manifest.properties.permissions.items.enum.push(...platformPermissions60);
const ui = schema50('ui');
ui.title = 'FullStack application / Приложение SDK 6.0';
ui.properties.business.properties.runtime.$ref = 'runtime60.schema.json';
ui.properties.business.properties.platform.$ref = 'platform60.schema.json';
sync('../extension-kit/schemas/manifest60.schema.json', JSON.stringify(manifest, null, 2) + '\n');
sync('../extension-kit/schemas/ui60.schema.json', JSON.stringify(ui, null, 2) + '\n');
const manifest70 = structuredClone(manifest);
manifest70.title = 'Rezeis FullStack 7.0';
manifest70.properties.apiVersion.const = '7.0';
manifest70.properties.kind = { enum:['app','game'] };
manifest70.properties.permissions.items.enum.push(...platformPermissions70);
const appRights = manifest70.properties.permissions.items.enum.filter(value =>
  value === 'ui.cabinet.profile' || /^(app|runtime|catalog|fullstack|platform)\./.test(value));
manifest70.if = { type:'object', properties:{ kind:{ const:'app' } } };
manifest70.then = { type:'object', properties:{ permissions:{ type:'array', items:{enum:appRights} } } };
manifest70.else = { type:'object', properties:{ permissions:{ type:'array',
  items:{ not:{enum:['app.runtime','app.audio']} } } } };
const game70 = structuredClone(ui);
game70.title = 'FullStack game / Игра SDK 7.0';
game70.properties.business.required.push('sdk70');
game70.properties.business.properties.sdk70 = { const:true };
game70.properties.business.properties.platform.$ref = 'platform70.schema.json';
const app70 = structuredClone(game70);
app70.title = 'FullStack application / Приложение SDK 7.0';
app70.required = app70.required.filter(key => key !== 'compute');
delete app70.properties.compute;
app70.properties.component.const = 'app';
app70.properties.business.required.push('app');
Object.assign(app70.properties.business.properties, {
  app: { const:true }, moves:{ const:[] }, rewards:{ const:[] }, events:{ const:[] },
  runtime:{ allOf:[{ $ref:'runtime60.schema.json' }, { type:'object', properties:{
    inputs:{const:[]}, inventory:{const:0}, rooms:{const:0}, tournament:false,
  } }] },
  platform:{ allOf:[{ $ref:'platform70.schema.json' }, { type:'object', properties:{
    routes:{type:'array',items:{type:'object',properties:{trigger:{const:'api'}}}},
  } }] },
  leaderboard:{ const:false }, readUser:{ const:false }, readSubscription:{ const:false },
});
for (const [file, schema] of [['manifest70',manifest70],['ui70',game70],['ui70-app',app70]]) {
  sync('../extension-kit/schemas/' + file + '.schema.json', JSON.stringify(schema, null, 2) + '\n');
}
const manifest80 = structuredClone(manifest70);
manifest80.title = 'Rezeis FullStack 8.0';
manifest80.properties.apiVersion.const = '8.0';
manifest80.properties.permissions.items.enum.push(...platformPermissions80);
manifest80.then.properties.permissions.items.enum.push(...platformPermissions80);
manifest80.else.properties.permissions.items.not.enum.push(...platformPermissions80);
const app80 = structuredClone(app70);
app80.title = 'FullStack application / Приложение SDK 8.0';
app80.properties.business.properties.platform.allOf[0].$ref = 'platform80.schema.json';
// Games deliberately use the 7.0 platform: forms are host-only for apps.
const game80 = structuredClone(game70);
game80.title = 'FullStack game / Игра SDK 8.0';
for (const [file, schema] of [['manifest80',manifest80],['ui80',game80],['ui80-app',app80]]) {
  sync('../extension-kit/schemas/' + file + '.schema.json', JSON.stringify(schema, null, 2) + '\n');
}
const manifest90 = structuredClone(manifest80);
manifest90.title = 'Rezeis FullStack 9.0';
manifest90.properties.apiVersion.const = '9.0';
manifest90.properties.permissions.items.enum.push(...platformPermissions90);
manifest90.then.properties.permissions.items.enum.push(...platformPermissions90);
manifest90.else.properties.permissions.items.not.enum.push('fullstack.receipts');
const app90 = structuredClone(app80);
const game90 = structuredClone(game80);
for (const schema of [app90,game90]) {
  schema.title = schema.title.replace('8.0','9.0');
  schema.properties.business.required.push('sdk90');
  schema.properties.business.properties.sdk90 = {const:true};
}
app90.properties.business.properties.platform.allOf[0].$ref = 'platform90.schema.json';
game90.properties.business.properties.platform.$ref = 'platform90.schema.json';
for (const [file,schema] of [['manifest90',manifest90],['ui90',game90],['ui90-app',app90]]) {
  sync('../extension-kit/schemas/' + file + '.schema.json', JSON.stringify(schema, null, 2) + '\n');
}
const common = business.replace("from './platform-spec50.ts'", "from './platform-spec50'").replace("from './markup.ts'", "from './markup'").replace("from './studio37.ts'", "from './studio37'");
sync('src/modules/extensions/business35.ts', common);
sync('web/src/features/extensions/business35.ts', common);
sync('web/src/features/extensions/interactive33.ts', '// Generated by extension-kit/scripts/sync-package33.mjs\n' + browser[1]);

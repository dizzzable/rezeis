// Route-aware editor types are generated entirely from the normalized,
// validated archive. No guest program, SQL, form value or webhook data is
// interpolated. The manifest digest catches stale declarations in CI.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { client90 } from './client90.mjs';
import { ContractError } from './contract.mjs';
import { isRead50, routeBindings80 } from './platform-spec50.ts';

const digest = value => createHash('sha256').update(value).digest('hex');
const lf = text => text.replaceAll('\r\n','\n');
const marker = '// RZX-generated route types, body SHA-256 ';
const typeOf = {text:'string', int:'number', bool:'boolean'};
const quote = value => JSON.stringify(value);
const tab = name => 'SdkTable_' + name;
const tuple = types => 'readonly [' + types.join(', ') + ']';

function localRoute(route, tables, scalar) {
  const { args:values, conflict } = routeBindings80(route,tables);
  if (conflict !== null) throw new ContractError('TYPES_ARGUMENT','routes/' + route.name + '/args/' + conflict,
    'Один аргумент связан с несовместимыми типами полей',
    'One argument is bound to incompatible column types');
  const output = route.operations.map(op => {
    if(op.op==='expect'||op.op==='revision')return '[{ revision: string }]';
    if(op.op==='aggregate')return '[{ value: '+(op.fn==='count'?'number':
      op.fn==='sum'||op.fn==='avg'?'string | null':'number | null')+' }]';
    return op.op === 'delete' ? '{ id: string }[]' : tab(op.table) + '[]';
  });
  const args = Array.from({length:values.length},(_,i) =>
    'arg' + i + (values[i] ? '_' + values[i].key + ': ' + typeOf[values[i].type] : ': ' + scalar));
  return { name:route.name, read:isRead50(route), args:tuple(args), rows:'[' + output.join(', ') + ']' };
}

export function projectRoutes(platform, suffix) {
  const tables = new Map(platform.storage.tables.map(table => [table.name,table]));
  const routes = platform.routes.filter(route => route.trigger === 'api')
    .map(route => localRoute(route,tables,'Scalar' + suffix));
  const protectedRoutes = new Set(platform.fullstack?.forms?.map(form => form.route));
  for (const service of platform.fullstack?.integrations ?? []) {
    if (protectedRoutes.has(service.route)) continue;
    const args = service.fields.map((field,i) => 'arg' + i + '_' + field + ': string');
    const fields = service.result.map(field => quote(field) + ': string');
    routes.push({ name:service.route, read:false, args:tuple(args), rows:'[[{ ' + fields.join('; ') + ' }]]' });
  }
  return routes;
}

function declaration(pkg, base, suffix, routes) {
  const { manifest, ui:{business} } = pkg;
  const { platform, runtime } = business;
  const fingerprint = digest(JSON.stringify({manifest, platform, audio:runtime.audio, placements:runtime.placements}));
  const lines = [
    '// Contract SHA-256 ' + fingerprint,
    '// Regenerate from the project directory with rzx types <project>.',
  ];
  for (const table of platform.storage.tables) {
    lines.push('interface ' + tab(table.name) + ' {', '  id: string');
    for (const column of table.columns) lines.push('  ' + quote(column.name) + ': ' + typeOf[column.type] + ' | null');
    lines.push('}');
  }
  const reads = routes.filter(r => r.read).map(r => quote(r.name));
  lines.push('interface SdkRouteMap {');
  for (const route of routes) {
    lines.push('  ' + quote(route.name) + ': { args: ' + route.args + '; rows: ' + route.rows + ' }');
  }
  lines.push('}', 'type SdkReadRoute = ' + (reads.join(' | ') || 'never'));
  // If a method name is a union, every possible route must accept the
  // provided tuple. Indexing the map directly would allow any one tuple.
  if (routes.length) lines.push(
    'type SdkArgs<R extends keyof SdkRouteMap> = {',
    "  [K in R]: (args: SdkRouteMap[K]['args']) => void",
    '}[R] extends (args: infer A) => void ? A : never',
  );
  const api = routes.length ? [
    '  api<R extends keyof SdkRouteMap>(route: R,',
    "    ...params: SdkRouteMap[R]['args'] extends readonly [] ? [args?: readonly []] : [args: SdkArgs<R>]",
    "  ): Promise<{rows: SdkRouteMap[R]['rows']}>",
  ] : ['  api(route: never): never'];
  const watch = reads.length ? [
    "  watch<R extends SdkReadRoute>(route: R, args: SdkArgs<R>,",
    "    fn: (result: {rows: SdkRouteMap[R]['rows']} | null) => void, intervalMs?: number): () => void",
  ] : ['  watch(route: never): never'];
  // Do not leave a fallback overload which would silently accept misspelled
  // methods, extra fields or write routes passed to watch.
  const signature = /^  api\(route:string, args\?:[^\n]+\n  watch\(route:string, args:[^\n]+$/m;
  if (!signature.test(base)) throw Error('SDK template mismatch');
  const body = base.replace(signature, [...api,...watch].join('\n'))
    .replace(/readonly surface: [^\n]+/, 'readonly surface: ' + quote(platform.ui === 'dom' ? 'none' : runtime.surface))
    .replace(/readonly canvas: ([^\n]+)/, 'readonly canvas: ' + (platform.ui === 'dom' ? 'null' : '$1'))
    .replace('readonly document?: Document' + suffix,
      'readonly document: ' + (platform.ui === 'canvas' ? 'undefined' : 'Document' + suffix));
  if (business.sdk70 && !business.app) {
    lines.push('interface ExtensionSDK' + suffix + ' { move(index: number, values?: readonly number[]): void }');
  }
  if(platform.fullstack?.receipts) {
    lines.push("interface ExtensionSDK90 { onRequest(callback: (receipt: {form: string; state: 'accepted' | 'declined' | 'withdrawn'}) => void): () => void }");
  }
  if(runtime.js.startsWith('/* Generated SDK client */') && suffix==='90') {
    lines.push("declare const client: Pick<ExtensionSDK90, 'api'|'watch'"+(business.app?'':"|'move'")+"> & {",
      "  readonly routes: { [K in keyof SdkRouteMap]: (...args: SdkRouteMap[K]['args']) => Promise<{rows: SdkRouteMap[K]['rows']}> }","}");
  }
  lines.push(body);
  const output = lines.join('\n');
  return marker + digest(output) + '\n' + output;
}

const safeStat = file => lstatSync(file, { throwIfNoEntry:false });
function read(file) {
  const stat = safeStat(file);
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2 * 1024 * 1024) {
    throw new ContractError('PATH','runtime','Нужен обычный файл типов','Expected a regular declaration file');
  }
  return lf(readFileSync(file,'utf8'));
}

export function types80(project, pkg, check = false) {
  const { manifest, ui } = pkg;
  const platform = ui.business?.platform;
  if (!platform || !['5.0','6.0','7.0','8.0','9.0'].includes(manifest.apiVersion)) {
    throw new ContractError('TYPES','manifest.json/apiVersion',
      'Для генерации типов нужен проект SDK 5.0–9.0 с API',
      'Project types require an SDK 5.0–9.0 platform app or game');
  }
  const folder = join(project,'runtime');
  if (!safeStat(project)?.isDirectory() || !safeStat(folder)?.isDirectory()) {
    throw new ContractError('PATH','runtime','Выберите папку исходников','Select a project source directory');
  }
  const suffix = manifest.apiVersion.replace('.','');
  const filename = 'sdk' + suffix + '.d.ts';
  const base = lf(readFileSync(new URL('./' + filename,import.meta.url),'utf8'));
  const routes = projectRoutes(platform, suffix);
  const output = declaration(pkg,base,suffix,routes);
  const file = join(folder,filename);
  const before = read(file);
  const conflict = () => new ContractError('TYPES_CONFLICT','runtime/' + filename,
    'Сохраните ручные изменения или прежние типы отдельно перед генерацией',
    'Move edited or previous SDK declarations aside before regenerating');
  if (ui.business.app && safeStat(join(folder,'sdk' + suffix + '-game.d.ts'))) throw conflict();
  for (const other of ['40','50','60','70','80','90']) {
    if (other !== suffix && (safeStat(join(folder,'sdk' + other + '.d.ts')) ||
        safeStat(join(folder,'sdk' + other + '-game.d.ts')))) throw conflict();
  }
  if (before !== output) {
    if (check) throw new ContractError('TYPES_STALE','runtime/' + filename,
      'Обновите типы командой types без --check', 'Run types without --check to refresh declarations');
    if (before !== null && before !== base) {
      const first = before.indexOf('\n');
      if (first < 0 || before.slice(0,first) !== marker + digest(before.slice(first+1))) throw conflict();
    }
    if (before === null) writeFileSync(file,output,{flag:'wx'});
    else {
      const temp = join(folder,'.sdk-'+randomUUID()+'.tmp');
      writeFileSync(temp,output,{flag:'wx'});
      try {
        if (read(file) !== before) throw conflict();
        renameSync(temp,file);
      } catch (error) { unlinkSync(temp); throw error; }
    }
  }
  return { file, check, changed:before !== output, routes:routes.map(r => r.name),
    watched:routes.filter(r => r.read).map(r => r.name), sha256:digest(output) };
}

export function writeClient90(project,pkg,check=false) {
  if(!pkg.ui.business?.platform || !safeStat(project)?.isDirectory()) throw new ContractError(
    'CLIENT','runtime','Выберите проект SDK 5.0–9.0','Choose an SDK 5.0–9.0 project');
  const folder=join(project,'runtime');
  if(!safeStat(folder)?.isDirectory()) throw new ContractError('PATH','runtime','Нужен каталог runtime','Expected runtime directory');
  const file=join(folder,'client.generated.js');
  const before=read(file);
  const body=client90(pkg.ui.business);
  const output=marker+digest(body)+'\n'+body;
  if(before!==output){
    if(check) throw new ContractError('CLIENT_STALE','runtime/client.generated.js',
      'Обновите клиент командой client','Regenerate with the client command');
    const conflict=()=>new ContractError('CLIENT_CONFLICT','runtime/client.generated.js',
      'Сохраните ручные изменения отдельно','Move custom edits aside before regenerating');
    if(before===null)writeFileSync(file,output,{flag:'wx'});
    else {
      const first=before.indexOf('\n');
      if(first<0||before.slice(0,first)!==marker+digest(before.slice(first+1)))throw conflict();
      const temp=join(folder,'.client-'+randomUUID()+'.tmp');
      writeFileSync(temp,output,{flag:'wx'});
      try {
        if(read(file)!==before)throw conflict();
        renameSync(temp,file);
      } catch(error){unlinkSync(temp);throw error;}
    }
  }
  return {file,changed:before!==output,check,sha256:digest(output)};
}

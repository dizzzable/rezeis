// Offline development. Never open a listener or execute guest JS. Preview
// artifacts live in a new private directory, apart from versioned builds.
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, opendirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { build, ContractError, inspect } from './contract.mjs';
import { MAX_PACKAGE33 } from './package33.ts';

const invalid = () => { throw new ContractError('PATH', 'input', 'Проверьте папку проекта', 'Check the project directory'); };
const safeStat = path => lstatSync(path, { throwIfNoEntry:false, bigint:true });

function readProject(path) {
  const stat = safeStat(path);
  if (stat?.isDirectory()) return build(path);
  if (!stat?.isFile() || stat.nlink !== 1n || stat.size > MAX_PACKAGE33) invalid();
  return readFileSync(path);
}
const minus = (a,b) => a.filter(v => !b.includes(v)).sort();
function schemaImpact(a,b) {
  if (!a || !b) return a ? 'removed' : b ? 'added' : 'none';
  const normalized = spec => ({ ...spec, tables: spec.tables.map(t => ({
    ...t, indexes: [...(t.indexes ?? [])].sort(), columns: [...t.columns].sort(byName),
  })).sort(byName) });
  function byName(x,y) { return x.name < y.name ? -1 : x.name > y.name ? 1 : 0; }
  if (isDeepStrictEqual(normalized(a), normalized(b))) return 'unchanged';
  if (a.version === b.version) return 'version-conflict';
  if (a.version > b.version) return 'check-history';
  for (const table of a.tables) {
    const next = b.tables.find(t => t.name === table.name);
    if (!next || minus(table.indexes ?? [], next.indexes ?? []).length ||
        table.columns.some(c => !next.columns.some(item => isDeepStrictEqual(c,item)))) return 'incompatible';
  }
  return (a.maxRows > b.maxRows || a.maxBytes > b.maxBytes) ? 'check-quota' : 'additive';
}

export function compare60(fromPath, toPath) {
  const from = inspect(readProject(fromPath), { includeModules:true });
  const to = inspect(readProject(toPath), { includeModules:true });
  const a = from.manifest, b = to.manifest;
  if (a.id !== b.id || a.publisher !== b.publisher || a.type !== b.type) {
    throw new ContractError('IDENTITY','manifest.json','Сравнивайте версии одного пакета','Compare revisions of the same package');
  }
  const summary = pkg => ({
    apiVersion:pkg.manifest.apiVersion, version:pkg.manifest.version, sha256:pkg.sha256,
    trust:pkg.ui.business?.platform?.fullstack?.trust ?? null,
    replace:pkg.ui.business?.platform?.fullstack?.replace === true,
    service:pkg.ui.business?.platform?.fullstack?.service ?? null,
    hooks:pkg.ui.business?.platform?.fullstack?.hooks ?? [],
    storageVersion:pkg.ui.business?.platform?.storage.version ?? null,
  });
  const left = from.ui.business, right = to.ui.business;
  const before = left?.runtime?.placements ?? [], after = right?.runtime?.placements ?? [];
  const changed = !isDeepStrictEqual(from.ui,to.ui);
  const permissions = { added:minus(b.permissions,a.permissions), removed:minus(a.permissions,b.permissions) };
  return {
    id:a.id, publisher:a.publisher, publisherVerified:false, from:summary(from), to:summary(to),
    identical:from.sha256 === to.sha256,
    versionConflict:a.version === b.version && from.sha256 !== to.sha256,
    permissions, placements:{ added:minus(after,before), removed:minus(before,after) },
    changes:{ ui:changed, runtime:!isDeepStrictEqual(left?.runtime,right?.runtime),
      modules:!isDeepStrictEqual(from.binaries,to.binaries),
      routes:!isDeepStrictEqual(left?.platform?.routes,right?.platform?.routes),
      fullstack:!isDeepStrictEqual(left?.platform?.fullstack,right?.platform?.fullstack),
      storage:schemaImpact(left?.platform?.storage,right?.platform?.storage) },
  };
}

// Scan only known package inputs and never follow directory links. Watching
// source folders recursively could include dist/, private notes and symlinks.
function stamp(root) {
  const hash = createHash('sha256');
  let budget = 1100;
  function scan(path, depth) {
    if (--budget < 0 || depth > 4) invalid();
    const stat = safeStat(path);
    if (!stat) return;
    if (stat.isSymbolicLink()) invalid();
    if (stat.isDirectory()) {
      const dir = opendirSync(path);
      try {
        for (let item; (item = dir.readSync());) scan(join(path,item.name), depth + 1);
      } finally { dir.closeSync(); }
    } else {
      if (!stat.isFile() || stat.nlink !== 1n) invalid();
      hash.update([path,stat.ino,stat.ctimeNs,stat.mtimeNs,stat.size].join('\0') + '\0');
    }
  }
  for (const key of ['manifest.json','ui.json','logic.wat','runtime','assets','pages','components','modules','scenario.json']) {
    scan(join(root,key),0);
  }
  return hash.digest('hex');
}

export function develop60(root, emit) {
  if (!safeStat(root)?.isDirectory()) invalid();
  const dist = join(root,'dist');
  if (!safeStat(dist)) mkdirSync(dist, { mode:0o700 });
  if (!safeStat(dist)?.isDirectory()) invalid();
  const folder = join(dist,'dev-' + randomUUID());
  mkdirSync(folder, { mode:0o700 });
  const targets = [root, dist, folder].map(path => ({ path, stat:safeStat(path) }));
  const file = join(folder,'preview.rzx');
  let signature, published, previousError;
  let revision = 0;
  function poll() {
    try {
      for (const { path, stat } of targets) {
        const current = safeStat(path);
        if (!current?.isDirectory() || current.ino !== stat.ino || current.dev !== stat.dev) invalid();
      }
      const next = stamp(root);
      if (next === signature && !previousError) return;
      if (next === signature && previousError && previousError !== 'IO') return;
      signature = next;
      const bytes = build(root);
      const { sha256, manifest } = inspect(bytes);
      if (stamp(root) !== next) { signature = undefined; return; }
      if (!published || published.sha256 !== sha256) {
        const temp = join(folder, randomUUID() + '.tmp');
        writeFileSync(temp, bytes, { flag:'wx', mode:0o600 });
        renameSync(temp,file);
        published = { file, sha256, id:manifest.id, version:manifest.version, revision:++revision };
      }
      previousError = undefined;
      emit({ ok:true, event:'preview', ...published });
    } catch (error) {
      const issue = error instanceof ContractError ? error.issue : {
        code:'IO', path:'input', ru:'Проверьте путь и доступ к файлам', en:'Check path and file access',
      };
      if (previousError !== issue.code) emit({ ok:false, event:'invalid', error:issue, retained:published ?? null });
      previousError = issue.code;
    }
  }
  poll();
  const timer = setInterval(poll, 400);
  return () => clearInterval(timer);
}

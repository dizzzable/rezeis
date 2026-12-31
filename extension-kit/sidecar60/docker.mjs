import { spawn } from 'node:child_process';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { Conflict, hash, secret } from './control.mjs';

const OWNER = 'org.rezeis.sidecar60.owner';
const limit = 32 * 1024 * 1024;
const invalid = () => { throw new Conflict(); };

// No shell, user-supplied arguments, paths, build, pulls, logs or inspect
// output in exceptions. A managed subprocess receives only its own secrets.
export async function docker(args, { env = {}, input, max = 1024 * 1024, timeout = 30000 } = {}) {
  const clean = Object.fromEntries(['PATH','HOME','ProgramFiles','ProgramData','USERPROFILE','SystemRoot','LOCALAPPDATA','APPDATA','TEMP',
    'TMP','DOCKER_CONFIG','XDG_RUNTIME_DIR'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { env: { ...clean, ...env }, windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'], timeout });
    const chunks = [];
    let n = 0;
    child.stdout.on('data', chunk => {
      n += chunk.length;
      if (n > max) child.kill();
      else chunks.push(chunk);
    });
    child.stdin.on('error', () => {});
    child.on('error', () => reject(new Error('Engine unavailable')));
    child.on('close', code => code === 0 && n <= max ? resolve(Buffer.concat(chunks)) :
      reject(new Error('Engine request failed')));
    child.stdin.end(input);
  });
}

export function sealed(cfg, pass, bytes, decrypt = false) {
  const data = Buffer.from(bytes);
  const nonce = decrypt ? data.subarray(0, 12) : randomBytes(12);
  const key = Buffer.from(hash('sidecar60/backup/' + pass), 'hex');
  const aad = Buffer.from('snapshot/1/' + cfg.scope);
  if (decrypt) {
    const cipher = createDecipheriv('aes-256-gcm', key, nonce);
    cipher.setAAD(aad);
    cipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]);
  }
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(aad);
  const body = Buffer.concat([cipher.update(data), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), body]);
}

export async function engine(cfg, log, keys, exec = docker) {
  if (!['control','admin','app','backup','hook','reader'].every(k => secret(keys[k])) ||
      cfg.images.some(i => i.access === 'events+lookup') && !secret(keys.lookup) ||
      new Set(Object.values(keys)).size !== Object.keys(keys).length) throw new Error('Distinct agent secrets required');
  const text = async (...args) => (await exec(args)).toString().trim();
  const socket = await text('context','inspect','--format','{{.Endpoints.docker.Host}}');
  if (!/^(?:npipe:\/\/\/\/\.\/pipe\/|unix:\/)/.test(socket) ||
      process.env.DOCKER_HOST && process.env.DOCKER_HOST !== socket || process.env.DOCKER_CONTEXT) invalid();
  // Pin the checked local endpoint even if the global Docker context changes.
  const call = (args, opts) => exec(['--host',socket,...args], opts);
  const cmd = async (...args) => (await call(args)).toString().trim();
  const json = async (...args) => JSON.parse(await cmd(...args));
  const owner = log.get('owner') || randomUUID();
  log.set('owner', owner);
  const label = OWNER + '=' + owner;
  const prefix = 'sdk60-' + cfg.scope;
  const app = prefix + '-app', db = prefix + '-db', data = prefix + '-data';
  const network = prefix + '-private', ingress = prefix + '-ingress';
  const image = version => cfg.images.find(i => i.version === version)?.image;
  const credentials = access => access === 'none' ? {} : {
    SDK60_DB_APP: keys.app, SDK60_WEBHOOK: keys.hook, SDK60_READER: keys.reader,
    ...(access === 'events+lookup' && { SDK60_LOOKUP: keys.lookup }),
  };
  const reserved = entry => /^SDK60_(?:DB_APP|WEBHOOK|READER|LOOKUP|CONTROL|BACKUP|ADMIN|APP|HOOK)=/.test(entry);
  // A lease describes a specific access profile. A crash can leave a healthy
  // container on the same version but with obsolete keys or resource limits.
  // Never reuse it, and never put actual or expected values into diagnostics.
  function matches(info, version) {
    const approval = cfg.images.find(i => i.version === version);
    if (!approval || info.Image !== approval.image ||
        info.Config.Labels['org.rezeis.sidecar60.version'] !== version ||
        info.Config.Labels['org.rezeis.sidecar60.generation'] !== String(cfg.generation)) return false;
    const expected = Object.entries(credentials(approval.access));
    const present = (info.Config.Env ?? []).filter(reserved);
    return present.length === expected.length && expected.every(([k,v]) => present.includes(k + '=' + v)) &&
      info.HostConfig?.Memory === cfg.memoryMiB * 1024 * 1024 && info.HostConfig.NanoCpus === cfg.cpus * 1e9;
  }
  const valid = async name => {
    const kind = name === data ? 'volume' : [network, ingress].includes(name) ? 'network' : 'container';
    const names = await cmd(kind,'ls',...(kind === 'container' ? ['-a'] : []),'--filter','name=' + name,
      '--format', kind === 'container' ? '{{.Names}}' : '{{.Name}}');
    if (!names.split(/\r?\n/).includes(name)) return null;
    const [info] = await json(kind,'inspect',name);
    if ((kind === 'container' ? info.Config.Labels : info.Labels)?.[OWNER] !== owner) invalid();
    if (kind === 'network' && (info.Driver !== 'bridge' || !info.Internal ||
        info.Options?.['com.docker.network.bridge.gateway_mode_ipv4'] !== 'isolated')) invalid();
    if (kind === 'volume' && (info.Driver !== 'local' || Object.keys(info.Options ?? {}).length)) invalid();
    return info;
  };
  async function checkImage(id, application) {
    if (!id) invalid();
    const [info] = await json('image', 'inspect', id);
    if (info.Id !== id || info.Os !== 'linux' || application && ((info.Config.Env ?? []).some(reserved) ||
        Object.keys(info.Config.Volumes ?? {}).length ||
        !['CMD','CMD-SHELL'].includes(info.Config.Healthcheck?.Test?.[0]))) invalid();
  }
  async function ensureNetwork(name) {
    if (!await valid(name)) {
      await cmd('network','create','--internal','--driver','bridge','--label',label,
        '--opt','com.docker.network.bridge.gateway_mode_ipv4=isolated',name);
      if (!await valid(name)) invalid();
    }
  }
  const sql = (statement, database = 'postgres') => call(['exec','-i','-u','postgres',db,'psql','-X','-v',
    'ON_ERROR_STOP=1','-U','postgres','-d',database,'-Atq'], { input: statement });
  async function ensureDB() {
    if (log.get('database') && log.get('database') !== cfg.database) invalid();
    await checkImage(cfg.database, false);
    await ensureNetwork(network);
    await ensureNetwork(ingress);
    const volume = await valid(data);
    let server = await valid(db);
    if (!volume) {
      // Never silently initialise an empty cluster if a prior volume is missing.
      if (server || log.get('database')) invalid();
      await cmd('volume','create','--label',label,data);
    }
    if (!server) {
      await call(['run','--pull=never','-d','--name',db,'--label',label,
        '--network',network,'--network-alias','db','--memory','384m','--memory-swap','384m',
        '--pids-limit','96','--cpus','0.75','--security-opt','no-new-privileges:true',
        '--log-driver','local','--log-opt','max-size=2m','--log-opt','max-file=2',
        '--mount','type=volume,source='+data+',target=/var/lib/postgresql',
        '-e','POSTGRES_DB=developer','-e','POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256',
        '-e','POSTGRES_PASSWORD',cfg.database],
        { env: { POSTGRES_PASSWORD: keys.admin } });
      server = await valid(db);
    }
    if (!server || server.Image !== cfg.database || server.HostConfig.Privileged ||
        !server.Mounts.some(m => m.Name === data && m.Destination === '/var/lib/postgresql')) invalid();
    if (!server.State.Running) await cmd('start',db);
    for (let i=0; ;i++) {
      try { await cmd('exec',db,'pg_isready','-h','127.0.0.1','-U','postgres','-d','developer'); break; }
      catch { if (i > 40) throw new Error('Database not ready'); await wait(300); }
    }
    if (!log.get('database')) {
      // The mandatory base64url alphabet was checked before constructing SQL.
      await sql(`BEGIN;
        CREATE ROLE sidecar LOGIN NOSUPERUSER NOINHERIT NOCREATEDB NOCREATEROLE NOREPLICATION
          CONNECTION LIMIT 6 PASSWORD '${keys.app}';
        REVOKE ALL ON DATABASE postgres, template1, developer FROM PUBLIC;
        GRANT CONNECT ON DATABASE developer TO sidecar;
        REVOKE ALL ON SCHEMA public FROM PUBLIC;
        CREATE SCHEMA sidecar AUTHORIZATION sidecar;
        ALTER ROLE sidecar SET search_path = pg_catalog, sidecar;
        ALTER ROLE sidecar SET timezone = 'UTC';
        ALTER ROLE sidecar SET statement_timeout = '10s';
        ALTER ROLE sidecar SET idle_in_transaction_session_timeout = '15s';
        COMMIT;`, 'developer');
      log.set('database', cfg.database);
    }
  }
  async function status() {
    const info = await valid(app);
    const version = info?.Config.Labels['org.rezeis.sidecar60.version'] ?? null;
    const previous = log.get('previous') || null;
    const authorised = version && matches(info,version);
    const state = !info ? 'absent' : !info.State.Running ? 'stopped' :
      authorised && info.State.Health?.Status === 'healthy' && Number(log.get('until')) > Date.now()
        ? 'running' : 'failed';
    return { state, version, previous: image(previous) ? previous : null };
  }
  async function stop() {
    const info = await valid(app);
    if (info?.State.Running) await cmd('stop','-t','5',info.Id);
    log.set('until', '');
  }
  async function launch(version) {
    const id = image(version);
    await checkImage(id, true);
    const access = cfg.images.find(i => i.version === version).access;
    const events = access !== 'none';
    const env = credentials(access);
    if (events) await ensureDB();
    else await ensureNetwork(ingress);
    const old = await valid(app);
    // A created or unhealthy container is not a rollback candidate. Keep
    // the last version that actually passed its health check across a crash.
    const prior = log.get('verified');
    const verified = () => {
      log.set('verified',version);
      if (log.get('previous') === version) log.set('previous','');
    };
    const until = () => log.set('until', Date.now() + cfg.leaseSeconds * 1000);
    if (old?.State.Running && old.State.Health?.Status === 'healthy' && matches(old,version)) {
      until();
      return verified();
    }
    if (prior && prior !== version) log.set('previous', image(prior) ? prior : '');
    if (old) { await stop(); await cmd('rm','-v',old.Id); }
    // Allow only the reviewed local image. No package-defined Docker options,
    // shell, mounts, published ports, external networks or restart policy.
    await call(['create','--pull=never','--name',app,'--label',label,
      '--label','org.rezeis.sidecar60.version='+version,
      '--label','org.rezeis.sidecar60.generation='+cfg.generation,
      '--network',events ? network : ingress,...(events ? [] : ['--network-alias','api']),'--read-only','--init','--user','1000:1000','--cap-drop','ALL',
      '--security-opt','no-new-privileges:true','--memory',cfg.memoryMiB+'m',
      '--memory-swap',cfg.memoryMiB+'m','--cpus',String(cfg.cpus),'--pids-limit','48',
      '--tmpfs','/tmp:rw,noexec,nosuid,nodev,size=8m','--ulimit','nofile=256:256',
      '--log-driver','local','--log-opt','max-size=2m','--log-opt','max-file=2',
      ...Object.keys(env).flatMap(name => ['-e',name]),id], { env });
    try {
      if (events) await cmd('network','connect','--alias','api',ingress,app);
      until();
      await cmd('start',app);
      for (let i=0; i<40; i++) {
        const [info] = await json('container','inspect',app);
        if (!info.State.Running || info.State.Health?.Status === 'unhealthy') break;
        if (info.State.Health?.Status === 'healthy') {
          if (!matches(info,version)) invalid();
          return verified();
        }
        await wait(400);
      }
      throw new Error('Startup failed');
    } catch (e) { await stop(); throw e; }
  }
  async function backup() {
    if (!log.get('database') || !(await valid(db))?.State.Running) invalid();
    const bytes = await call(['exec','-u','postgres',db,'pg_dump','-Fc','--no-owner','--no-acl',
      '-U','sidecar','-n','sidecar','-d','developer'], { max: limit });
    if (bytes.subarray(0,5).toString() !== 'PGDMP') invalid();
    log.backup(sealed(cfg, keys.backup, bytes));
  }
  async function restore() {
    if ((await valid(app))?.State.Running || !log.hasBackup() || !(await valid(db))?.State.Running) invalid();
    const bytes = sealed(cfg, keys.backup, log.read(), true);
    // Import into a new database as the non-superuser. Never execute archive
    // contents in the administrator's session. Atomic rename preserves the
    // previous database for manual inspection. No restore from a URL or path.
    await sql('DROP DATABASE IF EXISTS sdk60_stage;\nCREATE DATABASE sdk60_stage TEMPLATE template0;\n');
    await sql('REVOKE ALL ON DATABASE sdk60_stage FROM PUBLIC; REVOKE ALL ON SCHEMA public FROM PUBLIC;' +
      ' GRANT CREATE, CONNECT ON DATABASE sdk60_stage TO sidecar;', 'sdk60_stage');
    await call(['exec','-i','-u','postgres',db,'pg_restore','-U','sidecar','-d','sdk60_stage',
      '--no-owner','--no-acl','--single-transaction','--exit-on-error'], { input: bytes });
    await sql('REVOKE CREATE ON DATABASE sdk60_stage FROM sidecar;', 'sdk60_stage');
    await sql('DROP DATABASE IF EXISTS sdk60_previous;\nBEGIN;\n' +
      'REVOKE CONNECT ON DATABASE developer FROM sidecar;\n' +
      'ALTER DATABASE developer RENAME TO sdk60_previous;\n' +
      'ALTER DATABASE sdk60_stage RENAME TO developer;\nCOMMIT;\n');
  }
  return { status, start: () => launch(cfg.version), stop, backup, restore,
    async rollback() {
      const prior = log.get('previous');
      if (!prior || !image(prior)) invalid();
      await launch(prior);
    },
    async reconcile() {
      const current = await status();
      if (current.state === 'failed') await stop();
    },
  };
}

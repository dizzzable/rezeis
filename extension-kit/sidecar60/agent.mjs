import { once } from 'node:events';
import { readFileSync, statSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { configuration, controller, journal, recoverStop } from './control.mjs';
import { engine } from './docker.mjs';

async function main() {
  const [file, folder, port = '9860'] = process.argv.slice(2);
  if (!file || !folder || !isAbsolute(file) || !isAbsolute(folder) ||
      !/^\d{4,5}$/.test(port) || Number(port) < 1024 || Number(port) > 65535)
    throw new Error('Use absolute paths and an unprivileged port');
  const info = statSync(folder);
  if (!info.isDirectory() || process.platform !== 'win32' &&
      (info.uid !== process.getuid() || (info.mode & 0o077))) throw new Error('Private directory required');
  process.umask(0o077);
  const allow = configuration(JSON.parse(readFileSync(file, 'utf8')));
  const keys = Object.fromEntries(['admin','app','backup','control','reader','hook'].map(key =>
    [key, process.env['SDK60_' + key.toUpperCase()]]));
  if (allow.images.some(i => i.access === 'events+lookup')) keys.lookup = process.env.SDK60_LOOKUP;
  const log = journal(allow, folder + '/' + allow.scope + '.sqlite');
  const runtime = await engine(allow, log, keys);
  await recoverStop(log, runtime);
  await runtime.reconcile();
  const api = controller(allow, keys.control, log, runtime);
  api.server.listen(Number(port),'127.0.0.1');
  await once(api.server,'listening');
  console.log('Control on loopback. Private HTTPS proxy required. Scope ' + allow.scope);
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    try {
      await api.close();
      await runtime.stop();
    } finally { log.close(); }
  };
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal, () => {
    close().catch(() => { console.error('Stop failed'); process.exitCode = 1; });
  });
}
main().catch(() => { console.error('Agent failed to initialise'); process.exitCode = 1; });

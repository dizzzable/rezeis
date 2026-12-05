import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { SystemLogsService } from '../src/modules/system-logs/services/system-logs.service';
import {
  SYSTEM_LOG_FILE_MAX_BYTES,
  resolveSystemLogFilePath,
} from '../src/modules/system-logs/utils/system-log-file.util';

/**
 * B3 — taking the log away, and the worker's half of it.
 *
 * The page had "Clear" and nothing else, so the one place an operator looks
 * while diagnosing something was the one place a copy could not be taken. And
 * the worker — which runs the schedules, the processors and every restore —
 * never installed the Nest logger at all, so its lines were absent from the
 * page by construction.
 */
describe('SystemLogsService: export and the shared log file', () => {
  let directory = '';
  let previousFile: string | undefined;
  let previousNodeEnv: string | undefined;

  before(async () => {
    previousFile = process.env.SYSTEM_LOG_FILE;
    previousNodeEnv = process.env.NODE_ENV;
    directory = await fsp.mkdtemp(path.join(os.tmpdir(), 'rezeis-system-logs-'));
  });

  after(async () => {
    restoreEnv('SYSTEM_LOG_FILE', previousFile);
    restoreEnv('NODE_ENV', previousNodeEnv);
    await fsp.rm(directory, { recursive: true, force: true });
  });

  it('exports the filtered lines as text a support ticket can carry', () => {
    const service = new SystemLogsService();
    service.log('ordinary line', 'SomeContext');
    service.warn('something odd', 'SomeContext');
    service.error('it broke', undefined, 'Other');

    const text = service.exportText({ level: 'warn' });

    assert.match(text, /^# rezeis-admin system logs$/mu);
    assert.match(text, /# lines: 1/u);
    assert.match(text, /WARN\s+SomeContext something odd/u);
    assert.doesNotMatch(text, /ordinary line/u, 'the level filter was ignored');
    assert.doesNotMatch(text, /it broke/u);
  });

  it('exports every line when no filter is given, oldest first', () => {
    const service = new SystemLogsService();
    service.log('first', 'Ctx');
    service.log('second', 'Ctx');

    const text = service.exportText();

    assert.ok(text.indexOf('first') < text.indexOf('second'), 'the file reads oldest-first');
  });

  it('writes the same lines to the shared file, so the other container can read them', async () => {
    const file = path.join(directory, 'panel.log');
    process.env.SYSTEM_LOG_FILE = file;
    const service = new SystemLogsService();
    assert.equal(service.getLogFilePath(), file);

    service.log('worker-visible line', 'WorkerCtx');

    await waitFor(async () => {
      const tail = await service.getLogFileTail(50);
      return tail.available && tail.lines.some((line) => line.includes('worker-visible line'));
    });
    const tail = await service.getLogFileTail(50);
    assert.equal(tail.enabled, true);
    assert.match(tail.lines.join('\n'), /worker-visible line/u);
    assert.match(tail.lines.join('\n'), /WorkerCtx/u);
  });

  it('rotates the file instead of growing without a bound', async () => {
    const file = path.join(directory, 'rotate.log');
    process.env.SYSTEM_LOG_FILE = file;
    const service = new SystemLogsService();
    // One byte past the cap: the next line must roll the file over.
    await fsp.writeFile(file, 'x'.repeat(SYSTEM_LOG_FILE_MAX_BYTES + 1));

    service.log('after rotation', 'Ctx');

    // BOTH halves, not just the rotated one: the roll-over renames the file and
    // only then opens the new one, so a check that waits for `${file}.1` alone
    // can read `file` in the gap between the two — an ENOENT that has nothing
    // to do with the behaviour under test.
    await waitFor(async () => {
      try {
        await fsp.access(`${file}.1`);
        const written = await fsp.readFile(file, 'utf8');
        return written.includes('after rotation');
      } catch {
        return false;
      }
    });
    const current = await fsp.readFile(file, 'utf8');
    assert.match(current, /after rotation/u);
    const rotated = await fsp.stat(`${file}.1`);
    assert.ok(rotated.size > 0);
  });

  it('reports the file as unavailable when it is off, rather than inventing lines', async () => {
    delete process.env.SYSTEM_LOG_FILE;
    process.env.NODE_ENV = 'test';
    const service = new SystemLogsService();

    const tail = await service.getLogFileTail(10);

    assert.deepEqual(tail, { path: null, available: false, lines: [], enabled: false });
  });

  it('installs the same logger in the worker entrypoint', async () => {
    // The worker is a separate container: without `useLogger` its lines never
    // reach the shared file, and the page shows only the API's half.
    const workerSource = await fsp.readFile(
      path.join(__dirname, '..', 'src', 'worker.ts'),
      'utf8',
    );
    assert.match(workerSource, /useLogger\(applicationContext\.get\(SystemLogsService\)\)/u);
  });
});

describe('resolveSystemLogFilePath', () => {
  it('is off outside production unless a path is named', () => {
    assert.equal(resolveSystemLogFilePath({} as NodeJS.ProcessEnv), null);
    assert.equal(resolveSystemLogFilePath({ NODE_ENV: 'test' } as NodeJS.ProcessEnv), null);
  });

  it('follows the documented variables, explicit path first', () => {
    assert.equal(
      resolveSystemLogFilePath({ NODE_ENV: 'production' } as NodeJS.ProcessEnv),
      path.join('/app/data/logs', 'panel.log'),
    );
    assert.equal(
      resolveSystemLogFilePath({ SYSTEM_LOG_DIR: '/tmp/a' } as NodeJS.ProcessEnv),
      path.join(path.resolve('/tmp/a'), 'panel.log'),
    );
    assert.equal(
      resolveSystemLogFilePath({ SYSTEM_LOG_FILE: 'off' } as NodeJS.ProcessEnv),
      null,
    );
  });
});

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** Polls until `check` is true, or fails the test after ~2 s. */
async function waitFor(check: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail('the log file was not written within 2 s');
}

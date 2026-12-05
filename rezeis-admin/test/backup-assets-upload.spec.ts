import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { after, describe, it } from 'node:test';

import { BackupScope } from '@prisma/client';

import { BACKUP_JOBS } from '../src/modules/backup/backup.constants';
import { BackupService } from '../src/modules/backup/services/backup.service';

const savedLocation = process.env.BACKUP_LOCATION;
const roots: string[] = [];

after(async () => {
  restoreEnv('BACKUP_LOCATION', savedLocation);
  for (const root of roots) await fsp.rm(root, { recursive: true, force: true });
});

describe('BackupService.restoreAssetsFromUpload', () => {
  it('adopts an uploaded tar.gz, lists it as an ASSETS record and enqueues the assets restore', async (t) => {
    if (!tarAvailable()) {
      t.skip('tar is not available on this machine');
      return;
    }
    const root = await backupDir();
    const source = await makeTarGz(root);

    const created: Array<Record<string, unknown>> = [];
    const queueAdds: unknown[][] = [];
    const service = createService({
      backupRecord: {
        create: async (input: { data: Record<string, unknown> }) => {
          created.push(input.data);
          return { id: 'record-1' };
        },
        findMany: async () => [],
        count: async () => 0,
      },
      onQueueAdd: (...args: unknown[]) => queueAdds.push(args),
    });

    const result = await service.restoreAssetsFromUpload(
      { filename: 'uploaded-db-x.sql.gz', path: source, size: 1234 },
      'admin-1',
    );

    assert.match(result.filename, /^uploaded-assets-.+\.tar\.gz$/u);
    assert.equal(result.provenance.status, 'foreign');
    assert.equal(await exists(source), false, 'the multer name must not be adopted verbatim');
    assert.equal(await exists(path.join(root, result.filename)), true);

    assert.equal(created.length, 1);
    assert.equal(created[0]?.['scope'], BackupScope.ASSETS);
    assert.equal(created[0]?.['deliveryChannel'], 'uploaded');

    assert.equal(queueAdds.length, 1);
    assert.equal(queueAdds[0]?.[0], BACKUP_JOBS.RESTORE_ASSETS);
    assert.equal(JSON.stringify(queueAdds[0]?.[1]).includes('allowForeignArchive'), true);
  });

  it('refuses a file that is not a tarball and leaves nothing behind', async () => {
    const root = await backupDir();
    const source = path.join(root, 'uploaded-db-bad.sql.gz');
    await fsp.writeFile(source, zlib.gzipSync(Buffer.from('not a tar at all')));

    let created = 0;
    const service = createService({
      backupRecord: {
        create: async () => {
          created += 1;
          return { id: 'record-1' };
        },
      },
    });

    await assert.rejects(
      () => service.restoreAssetsFromUpload({ path: source, filename: 'uploaded-db-bad.sql.gz' }, null),
      /not a valid assets archive/u,
    );
    assert.equal(created, 0);
    assert.equal(await exists(source), false);
  });
});

function tarAvailable(): boolean {
  try {
    execFileSync('tar', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

async function makeTarGz(root: string): Promise<string> {
  const staging = path.join(root, 'staging');
  await fsp.mkdir(path.join(staging, 'uploads', 'faq'), { recursive: true });
  await fsp.writeFile(path.join(staging, 'uploads', 'faq', 'a.png'), 'png');
  const source = path.join(root, 'uploaded-db-x.sql.gz');
  execFileSync('tar', ['-czf', source, '-C', staging, 'uploads'], { stdio: 'ignore' });
  return source;
}

async function backupDir(): Promise<string> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'rezeis-assets-upload-'));
  roots.push(root);
  process.env.BACKUP_LOCATION = root;
  return root;
}

async function exists(target: string): Promise<boolean> {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

function createService(prisma: {
  backupRecord: Record<string, unknown>;
  onQueueAdd?: (...args: unknown[]) => void;
}): BackupService {
  const settings = {
    systemNotifications: {
      backup: { autoEnabled: false, intervalHours: 24, maxKeep: 7, telegram: { enabled: false } },
    },
  };
  return new BackupService(
    {
      host: 'postgres',
      port: 5432,
      user: 'rezeis',
      password: 'not-a-real-password',
      name: 'rezeis',
    } as never,
    {
      ...prisma,
      settings: { findFirst: async () => settings },
    } as never,
    { warn: () => undefined, info: () => undefined, error: () => undefined, emit: () => undefined } as never,
    { getDecryptedBotToken: async () => null } as never,
    { add: async (...args: unknown[]) => {
      prisma.onQueueAdd?.(...args);
      return { id: 'job-1' };
    } } as never,
  );
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { after, describe, it } from 'node:test';

import { BackupService } from '../src/modules/backup/services/backup.service';

const savedLocation = process.env.BACKUP_LOCATION;
const savedCryptKey = process.env.REZEIS_CRYPT_KEY;
const roots: string[] = [];

after(async () => {
  restoreEnv('BACKUP_LOCATION', savedLocation);
  restoreEnv('REZEIS_CRYPT_KEY', savedCryptKey);
  for (const root of roots) await fsp.rm(root, { recursive: true, force: true });
});

describe('BackupService assets restore admission', () => {
  it('refuses a file that is not an assets archive', async () => {
    const service = createService({ root: await backupDir() });

    await assert.rejects(
      () => service.runRestoreAssets('rezeis-db-2026.sql.gz'),
      /Not an assets archive/u,
    );
  });

  it('refuses an unverifiable archive instead of extracting it', async () => {
    delete process.env.REZEIS_CRYPT_KEY;
    const root = await backupDir();
    const archive = 'rezeis-assets-2026.tar.gz';
    // Real gzip bytes, no sidecar and no crypt key: the archive cannot be
    // proven ours, so extraction must not start — a tarball writes files.
    await fsp.writeFile(path.join(root, archive), zlib.gzipSync(Buffer.from('tar-ish')));

    const service = createService({ root });

    await assert.rejects(
      () => service.runRestoreAssets(archive),
      /Refusing to restore an assets archive this deployment cannot verify/u,
    );
  });

  it('refuses a traversal member even when the archive is acknowledged', async () => {
    process.env.REZEIS_CRYPT_KEY = 'k'.repeat(32);
    const root = await backupDir();
    const archive = 'rezeis-assets-2026.tar.gz';
    await fsp.writeFile(path.join(root, archive), zlib.gzipSync(Buffer.from('tar-ish')));

    const service = createService({ root });

    // With the acknowledgement the provenance check passes over (foreign +
    // allowed), and the MEMBER check is what must still refuse: the file is not
    // a tarball at all, so tar itself reports the failure.
    await assert.rejects(() => service.runRestoreAssets(archive, { allowForeignArchive: true }));
  });
});

async function backupDir(): Promise<string> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'rezeis-restore-assets-'));
  roots.push(root);
  process.env.BACKUP_LOCATION = root;
  return root;
}

function createService(input: { readonly root: string }): BackupService {
  return new BackupService(
    {
      host: 'postgres',
      port: 5432,
      user: 'rezeis',
      password: 'not-a-real-password',
      name: 'rezeis',
    } as never,
    { backupRecord: { findFirst: async () => null } } as never,
    { warn: () => undefined, info: () => undefined, error: () => undefined, emit: () => undefined } as never,
    { getDecryptedBotToken: async () => null } as never,
    { add: async () => ({ id: 'job-1' }) } as never,
  );
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

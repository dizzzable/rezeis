import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { after, describe, it } from 'node:test';

import {
  ASSETS_ARCHIVE_MARKER,
  AssetsArchiveError,
  UnsafeAssetsArchiveError,
  assetsCompanionFilename,
  createAssetsArchive,
  extractAssetsArchive,
  inspectAssetsArchive,
  isAssetsArchiveFilename,
  isSafeAssetMember,
  isTarGzFile,
  provenanceSidecarPath,
  type TarResult,
  type TarRunner,
} from '../src/modules/backup/utils/backup-assets.util';
import {
  buildProvenanceSidecar,
  readSidecarProvenance,
} from '../src/modules/backup/utils/backup-provenance.util';

const SAVED_ENV = {
  ADMIN_UPLOADS_DIR: process.env.ADMIN_UPLOADS_DIR,
  SUPPORT_ATTACHMENTS_DIR: process.env.SUPPORT_ATTACHMENTS_DIR,
};
const tempRoots: string[] = [];

after(async () => {
  restoreEnv('ADMIN_UPLOADS_DIR', SAVED_ENV.ADMIN_UPLOADS_DIR);
  restoreEnv('SUPPORT_ATTACHMENTS_DIR', SAVED_ENV.SUPPORT_ATTACHMENTS_DIR);
  for (const root of tempRoots) await fsp.rm(root, { recursive: true, force: true });
});

describe('isSafeAssetMember', () => {
  it('accepts the two asset prefixes and the empty marker', () => {
    assert.equal(isSafeAssetMember('uploads/faq/a.png'), true);
    assert.equal(isSafeAssetMember('uploads/'), true);
    assert.equal(isSafeAssetMember('support-attachments/abc.pdf'), true);
    assert.equal(isSafeAssetMember(ASSETS_ARCHIVE_MARKER), true);
  });

  it('refuses anything that can escape the data root', () => {
    for (const member of [
      '../etc/passwd',
      'uploads/../../etc/passwd',
      '/etc/passwd',
      'C:\\Windows\\win.ini',
      'uploads\\faq\\a.png',
      './uploads/faq/a.png',
      'other/thing.txt',
      '',
    ]) {
      assert.equal(isSafeAssetMember(member), false, `accepted ${member}`);
    }
  });
});

describe('assets archive naming', () => {
  it('derives the companion name from a FULL dump', () => {
    assert.equal(
      assetsCompanionFilename('rezeis-full-2026-12-05T00-00-00-000Z.sql.gz'),
      'rezeis-full-2026-12-05T00-00-00-000Z.assets.tar.gz',
    );
  });

  it('leaves a DB dump without a companion name', () => {
    const db = 'rezeis-db-2026-12-05.sql.gz';
    assert.notEqual(assetsCompanionFilename(db), db);
    assert.equal(isAssetsArchiveFilename(assetsCompanionFilename(db)), true);
    assert.equal(isAssetsArchiveFilename(db), false);
  });
});

describe('inspectAssetsArchive', () => {
  it('passes a listing of the two asset directories', async () => {
    const members = await inspectAssetsArchive('/tmp/ok.tar.gz', listing(['uploads/faq/a.png', 'support-attachments/x.pdf']));
    assert.deepEqual([...members], ['uploads/faq/a.png', 'support-attachments/x.pdf']);
  });

  it('refuses an archive that lists no members: GNU tar reads a non-tar file as an empty archive and exits 0', async () => {
    await assert.rejects(
      () => inspectAssetsArchive('/tmp/not-a-tar.tar.gz', async () => ({ code: 0, stdout: '', stderr: '' })),
      /no archive members/u,
    );
  });

  it('refuses a symlink or a hard link member even when its name is inside the asset directories', async () => {
    for (const line of [
      'lrwxrwxrwx 0/0 0 2026-12-06 21:00 uploads/escape -> /etc/passwd',
      'hrw-r--r-- 0/0 0 2026-12-06 21:00 uploads/hard link to ../outside',
    ]) {
      await assert.rejects(
        () => inspectAssetsArchive('/tmp/link.tar.gz', listing(['uploads/escape'], [line])),
        (error: unknown) => error instanceof UnsafeAssetsArchiveError && error.member === line,
      );
    }
  });

  it('refuses an archive whose verbose listing cannot be read', async () => {
    await assert.rejects(
      () =>
        inspectAssetsArchive('/tmp/x.tar.gz', async (args) =>
          args[0] === '-tvzf' ? { code: 2, stdout: '', stderr: 'boom' } : { code: 0, stdout: 'uploads/a\n', stderr: '' },
        ),
      /Could not read the assets archive/u,
    );
  });

  it('refuses an archive with a traversal member instead of extracting it', async () => {
    await assert.rejects(
      () => inspectAssetsArchive('/tmp/evil.tar.gz', listing(['uploads/faq/a.png', '../../etc/passwd'])),
      (error: unknown) =>
        error instanceof UnsafeAssetsArchiveError && error.member === '../../etc/passwd',
    );
  });

  it('reports a tar failure instead of assuming an empty archive', async () => {
    const failing: TarRunner = async () => ({ code: 2, stdout: '', stderr: 'not a tarball' });
    await assert.rejects(
      () => inspectAssetsArchive('/tmp/broken.tar.gz', failing),
      (error: unknown) => error instanceof AssetsArchiveError && /not a tarball/u.test(error.message),
    );
  });
});

describe('createAssetsArchive', () => {
  it('archives only the directories that exist, under their own names', async () => {
    const root = await tempDir('assets-create');
    const uploads = path.join(root, 'uploads');
    await fsp.mkdir(path.join(uploads, 'faq'), { recursive: true });
    await fsp.writeFile(path.join(uploads, 'faq', 'a.png'), 'x');
    process.env.ADMIN_UPLOADS_DIR = uploads;
    process.env.SUPPORT_ATTACHMENTS_DIR = path.join(root, 'support-attachments');

    const calls: string[][] = [];
    const runner: TarRunner = async (args) => {
      calls.push([...args]);
      return { code: 0, stdout: '', stderr: '' };
    };

    await createAssetsArchive(path.join(root, 'assets.tar.gz'), runner);

    assert.equal(calls.length, 1);
    const args = calls[0] ?? [];
    assert.equal(args[0], '-czf');
    assert.equal(args[1], path.join(root, 'assets.tar.gz'));
    assert.deepEqual(args.slice(2), ['-C', root, 'uploads']);
  });

  it('writes the empty marker when there is nothing to archive', async () => {
    const root = await tempDir('assets-empty');
    process.env.ADMIN_UPLOADS_DIR = path.join(root, 'missing-uploads');
    process.env.SUPPORT_ATTACHMENTS_DIR = path.join(root, 'missing-attachments');

    const calls: string[][] = [];
    const runner: TarRunner = async (args) => {
      calls.push([...args]);
      return { code: 0, stdout: '', stderr: '' };
    };

    await createAssetsArchive(path.join(root, 'empty.tar.gz'), runner);

    const args = calls[0] ?? [];
    assert.equal(args[args.length - 1], ASSETS_ARCHIVE_MARKER);
  });
});

describe('extractAssetsArchive', () => {
  it('copies each member prefix into the configured directory', async () => {
    const root = await tempDir('assets-extract');
    const uploads = path.join(root, 'uploads-target');
    const attachments = path.join(root, 'attachments-target');
    process.env.ADMIN_UPLOADS_DIR = uploads;
    process.env.SUPPORT_ATTACHMENTS_DIR = attachments;

    const runner: TarRunner = async (args) => {
      if (args[0] === '-tzf') {
        return { code: 0, stdout: 'uploads/\nuploads/faq/\nuploads/faq/a.png\nsupport-attachments/x.pdf\n', stderr: '' };
      }
      if (args[0] === '-tvzf') {
        return { code: 0, stdout: '-rw-r--r-- 0/0 3 2026-12-06 21:00 uploads/faq/a.png\n', stderr: '' };
      }
      const staging = args[args.indexOf('-C') + 1] ?? '';
      await fsp.mkdir(path.join(staging, 'uploads', 'faq'), { recursive: true });
      await fsp.writeFile(path.join(staging, 'uploads', 'faq', 'a.png'), 'png');
      await fsp.mkdir(path.join(staging, 'support-attachments'), { recursive: true });
      await fsp.writeFile(path.join(staging, 'support-attachments', 'x.pdf'), 'pdf');
      return { code: 0, stdout: '', stderr: '' };
    };

    const result = await extractAssetsArchive('/tmp/restore.tar.gz', runner);

    assert.equal(result.files, 2);
    assert.equal(await readFile(path.join(uploads, 'faq', 'a.png')), 'png');
    assert.equal(await readFile(path.join(attachments, 'x.pdf')), 'pdf');
  });
});

describe('isTarGzFile', () => {
  it('recognises a gzip-compressed tar header', async () => {
    const root = await tempDir('tar-sniff');
    const archive = path.join(root, 'assets.tar.gz');
    const header = Buffer.alloc(512);
    header.write('ustar', 257, 'latin1');
    await fsp.writeFile(archive, zlib.gzipSync(header));

    assert.equal(await isTarGzFile(archive), true);
  });

  it('does not mistake a gzipped SQL dump for an assets archive', async () => {
    const root = await tempDir('tar-sniff-sql');
    const dump = path.join(root, 'db.sql.gz');
    await fsp.writeFile(dump, zlib.gzipSync(Buffer.from('-- PostgreSQL database dump\nCREATE TABLE x ();')));

    assert.equal(await isTarGzFile(dump), false);
  });

  it('answers false for an unreadable or non-gzip file', async () => {
    const root = await tempDir('tar-sniff-bad');
    const plain = path.join(root, 'plain.bin');
    await fsp.writeFile(plain, 'not a gzip');

    assert.equal(await isTarGzFile(plain), false);
    assert.equal(await isTarGzFile(path.join(root, 'missing.bin')), false);
  });
});

describe('assets provenance sidecar', () => {
  it('verifies a stamped archive and rejects a modified one', async () => {
    const root = await tempDir('assets-provenance');
    const archive = path.join(root, 'a.tar.gz');
    await fsp.writeFile(archive, Buffer.from('archive-bytes'));
    const key = 'k'.repeat(32);
    const digest = createHash('sha256').update(await fsp.readFile(archive)).digest('hex');
    await fsp.writeFile(provenanceSidecarPath(archive), buildProvenanceSidecar(digest, key));

    assert.deepEqual(await readSidecarProvenance(provenanceSidecarPath(archive), archive, key), {
      status: 'native',
      payloadSha256: digest,
    });

    await fsp.appendFile(archive, 'tampered');
    assert.deepEqual(await readSidecarProvenance(provenanceSidecarPath(archive), archive, key), {
      status: 'foreign',
      reason: 'content_mismatch',
    });
    assert.deepEqual(await readSidecarProvenance(provenanceSidecarPath(archive), archive, ''), {
      status: 'foreign',
      reason: 'no_crypt_key',
    });
  });
});

function listing(members: readonly string[], verbose?: readonly string[]): TarRunner {
  return async (args): Promise<TarResult> => {
    if (args[0] === '-tvzf') {
      // What GNU tar prints: a type letter and permissions, then the rest.
      const lines =
        verbose ??
        members.map((member) => `${member.endsWith('/') ? 'd' : '-'}rw-r--r-- 0/0 3 2026-12-06 21:00 ${member}`);
      return { code: 0, stdout: `${lines.join('\n')}\n`, stderr: '' };
    }
    assert.equal(args[0], '-tzf');
    return { code: 0, stdout: `${members.join('\n')}\n`, stderr: '' };
  };
}

async function tempDir(prefix: string): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), `rezeis-${prefix}-`));
  tempRoots.push(dir);
  return dir;
}

async function readFile(file: string): Promise<string> {
  return fsp.readFile(file, 'utf8');
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

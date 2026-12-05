import 'reflect-metadata';

import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { after, describe, it } from 'node:test';

import { ForbiddenException } from '@nestjs/common';
import { GUARDS_METADATA } from '@nestjs/common/constants';

import { AdminJwtAuthGuard } from '../src/modules/auth/guards/admin-jwt-auth.guard';
import { AdminBackupController } from '../src/modules/backup/controllers/admin-backup.controller';
import { RbacGuard } from '../src/modules/rbac/guards/rbac.guard';
import { CurrentAdminInterface } from '../src/modules/auth/interfaces/current-admin.interface';
import { effectiveRoutePermissions } from './helpers/controller-routes';

/**
 * Uploading the uploads volume is not the same privilege as restoring a dump
 * ────────────────────────────────────────────────────────────────────────
 * `POST admin/backup/restore-upload` accepted a `.tar.gz` from any admin
 * holding `backups:run`. The archive is written over `uploads/` and
 * `support-attachments/` — branding, FAQ images, support attachments — and it
 * is `foreign` by definition, because this deployment cannot sign an archive it
 * did not produce. The same route feeding the same bytes to `psql` already
 * charged `admins:edit` for a foreign dump, so the files half was the cheaper
 * door to the same room: no permission, no acknowledgement, no provenance.
 *
 * The gate cannot be a second `@RequirePermission`, and that is asserted below
 * rather than assumed: multer names EVERY upload `uploaded-db-*.sql.gz`, so the
 * route only learns what it received after reading the file. What the route
 * declares is `backups:run`; the handler adds `admins:edit` when, and only
 * when, the bytes are a tarball.
 */

const ADMIN: CurrentAdminInterface = {
  id: 'admin-7',
  login: 'ops',
  email: null,
  name: null,
  role: 'ADMIN' as CurrentAdminInterface['role'],
  isActive: true,
  tokenVersion: 1,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  lastLoginAt: null,
  lastLoginIp: null,
  rbacRoleId: 'role-ops',
  mustChangePassword: false,
};

const ROOTS: string[] = [];
let uploadDir: string | null = null;

after(async () => {
  for (const root of ROOTS) await fsp.rm(root, { recursive: true, force: true });
});

async function uploadDirIsolated(): Promise<string> {
  if (uploadDir !== null) return uploadDir;
  uploadDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'rezeis-assets-perm-'));
  ROOTS.push(uploadDir);
  return uploadDir;
}

function fakeRequest(): Parameters<AdminBackupController['restoreUpload']>[2] {
  return {
    body: {},
    ip: '198.51.100.9',
    headers: { 'user-agent': 'curl/8', 'x-request-id': 'req-42' },
    socket: { remoteAddress: '198.51.100.9' },
  } as never;
}

/**
 * The 262 bytes `isTarGzFile` looks at: a tar header carries `ustar` at offset
 * 257. Real `tar` is not needed — the controller only SNIFFS here, and the
 * archive's member list is `BackupService`'s business (covered by
 * `backup-assets-util.spec.ts` / `backup-assets-upload.spec.ts`).
 */
function tarball(bytes = 512): Buffer {
  const header = Buffer.alloc(bytes);
  header.write('ustar', 257, 'latin1');
  return zlib.gzipSync(header);
}

async function landUpload(filename: string, payload: Buffer): Promise<{
  filename: string;
  path: string;
  size: number;
}> {
  const dir = await uploadDirIsolated();
  const full = path.join(dir, filename);
  await fsp.writeFile(full, payload);
  return { filename, path: full, size: payload.byteLength };
}

async function exists(target: string): Promise<boolean> {
  return fsp.access(target).then(
    () => true,
    () => false,
  );
}

interface Harness {
  readonly controller: AdminBackupController;
  /** Ordered log, so "refused before the service ran" is assertable. */
  readonly calls: string[];
  readonly handedAssets: Array<{ filename?: string; path?: string }>;
}

function buildHarness(options: {
  readonly heldPermissions?: readonly string[];
  readonly rbacError?: unknown;
} = {}): Harness {
  const calls: string[] = [];
  const handedAssets: Array<{ filename?: string; path?: string }> = [];

  const backupService = {
    restoreAssetsFromUpload: async (file: { filename?: string; path?: string }) => {
      calls.push('restoreAssetsFromUpload');
      handedAssets.push(file);
      return {
        jobId: 'job-assets-1',
        filename: 'uploaded-assets-2026-12-05.tar.gz',
        provenance: { status: 'foreign', reason: 'unstamped' },
      };
    },
    restoreFromUpload: async () => {
      calls.push('restoreFromUpload');
      return { jobId: 'job-1', provenance: { status: 'native', payloadSha256: 'a'.repeat(64) } };
    },
    restoreAssetsBackup: async () => {
      calls.push('restoreAssetsBackup');
      return { jobId: 'job-2', provenance: { status: 'foreign', reason: 'unstamped' } };
    },
  };

  const prismaService = {
    adminAuditLog: {
      create: async (input: { data: { action: string } }) => {
        calls.push(`audit:${input.data.action}`);
        return {};
      },
    },
  };

  const rbacService = {
    getEffectivePermissions: async () => {
      calls.push('rbac:getEffectivePermissions');
      if (options.rbacError !== undefined) throw options.rbacError;
      return (options.heldPermissions ?? []).map((token) => {
        const separator = token.indexOf(':');
        return { resource: token.slice(0, separator), action: token.slice(separator + 1) };
      });
    },
  };

  return {
    controller: new AdminBackupController(
      backupService as never,
      prismaService as never,
      rbacService as never,
    ),
    calls,
    handedAssets,
  };
}

describe('POST admin/backup/restore-upload — a .tar.gz needs admins:edit on top of backups:run', () => {
  it('refuses the archive from an admin holding backups:run alone, with a 403 naming admins:edit', async () => {
    const harness = buildHarness({ heldPermissions: ['backups:run'] });
    const file = await landUpload('uploaded-db-assets.sql.gz', tarball());

    await assert.rejects(
      () => harness.controller.restoreUpload(file as never, ADMIN, fakeRequest()),
      (err: unknown) => {
        assert.ok(err instanceof ForbiddenException, `expected 403, got ${String(err)}`);
        assert.match(err.message, /admins:edit/u);
        return true;
      },
    );

    assert.deepStrictEqual(
      harness.calls,
      ['rbac:getEffectivePermissions'],
      'the service must not be reached: nothing was extracted, no record was written, no job was enqueued',
    );
    assert.deepStrictEqual(harness.handedAssets, []);
  });

  it('discards the upload it refused, because nothing would ever name that file again', async () => {
    // Up to 2 GiB lands on disk through multer before the handler runs, and
    // until a `BackupRecord` exists no route lists it, no route deletes it and
    // retention never sees it. The refusal is the ONLY chance to reclaim it.
    const harness = buildHarness({ heldPermissions: ['backups:run'] });
    const bystander = await landUpload('rezeis-full-2026-01-01.sql.gz', Buffer.from('a real backup'));
    const file = await landUpload('uploaded-db-assets-refused.sql.gz', tarball());

    await assert.rejects(
      () => harness.controller.restoreUpload(file as never, ADMIN, fakeRequest()),
      ForbiddenException,
    );

    assert.equal(await exists(file.path), false, 'the refused assets upload is still on disk');
    assert.equal(
      await exists(bystander.path),
      true,
      'cleanup deleted a file it was not handed — an existing backup was destroyed by a refusal',
    );
  });

  it('discards it too when the permission lookup itself fails', async () => {
    const harness = buildHarness({ rbacError: new Error('connection terminated unexpectedly') });
    const file = await landUpload('uploaded-db-assets-rbac-down.sql.gz', tarball());

    await assert.rejects(
      () => harness.controller.restoreUpload(file as never, ADMIN, fakeRequest()),
      /connection terminated/u,
    );

    assert.equal(await exists(file.path), false);
  });

  it('accepts it from an admin holding both, and enqueues the ASSETS restore', async () => {
    const harness = buildHarness({ heldPermissions: ['backups:run', 'admins:edit'] });
    const file = await landUpload('uploaded-db-assets-ok.tar.gz', tarball());

    const result = await harness.controller.restoreUpload(file as never, ADMIN, fakeRequest());

    assert.equal(result.provenance, 'foreign');
    assert.deepStrictEqual(harness.calls, [
      'rbac:getEffectivePermissions',
      'restoreAssetsFromUpload',
      'audit:backup.restore_started',
    ]);
    assert.deepStrictEqual(
      harness.handedAssets.map((entry) => entry.path),
      [file.path],
      'the accepted archive must reach the service untouched',
    );
    assert.equal(
      await exists(file.path),
      true,
      'an accepted upload was deleted; the enqueued restore job has nothing left to read',
    );
  });

  it('leaves the .sql.gz disaster-recovery path on backups:run alone', async () => {
    // The narrowing is about the uploads volume only. A dump this deployment
    // produced and the operator downloaded comes back as `native`, restores
    // without `admins:edit`, and must keep doing so — it is the way a dead
    // server is brought back without going through the host.
    const harness = buildHarness({ heldPermissions: ['backups:run'] });
    const file = await landUpload(
      'uploaded-db-restored.sql.gz',
      zlib.gzipSync(Buffer.from('-- a pg_dump goes here\n')),
    );

    await harness.controller.restoreUpload(file as never, ADMIN, fakeRequest());

    assert.deepStrictEqual(
      harness.calls,
      ['restoreFromUpload', 'audit:backup.restore_started'],
      'a native dump upload must not consult RBAC or demand admins:edit',
    );
  });

  it('still charges admins:edit for a foreign dump the caller acknowledged', async () => {
    // Unchanged control for the pair: the second permission on this route was
    // never free, it was just only asked for on the SQL half.
    const harness = buildHarness({ heldPermissions: ['backups:run'] });
    const file = await landUpload(
      'uploaded-db-foreign.sql.gz',
      zlib.gzipSync(Buffer.from('-- a pg_dump goes here\n')),
    );

    await assert.rejects(
      () => harness.controller.restoreUpload(file as never, ADMIN, fakeRequest(), 'true'),
      (err: unknown) => {
        assert.ok(err instanceof ForbiddenException, `expected 403, got ${String(err)}`);
        assert.match(err.message, /admins:edit/u);
        return true;
      },
    );
    assert.deepStrictEqual(harness.calls, ['rbac:getEffectivePermissions']);
  });

  it('keeps the SECOND route to the same archive equally expensive', async () => {
    // An adopted upload is written as an ASSETS record with NO sidecar, so
    // `restore/:filename` reads it as `foreign` too and cannot tell it apart
    // from an archive somebody assembled. Pinned here so "upload is gated" does
    // not become "restore it again from the list is free".
    const refusing = buildHarness({ heldPermissions: ['backups:run'] });
    await assert.rejects(
      () => refusing.controller.restore('uploaded-assets-2026-12-05.tar.gz', ADMIN, fakeRequest(), 'true'),
      (err: unknown) => {
        assert.ok(err instanceof ForbiddenException, `expected 403, got ${String(err)}`);
        assert.match(err.message, /admins:edit/u);
        return true;
      },
    );
    assert.deepStrictEqual(
      refusing.calls,
      ['rbac:getEffectivePermissions'],
      'the assets restore must not be enqueued without the permission',
    );

    const accepting = buildHarness({ heldPermissions: ['backups:run', 'admins:edit'] });
    await accepting.controller.restore(
      'uploaded-assets-2026-12-05.tar.gz',
      ADMIN,
      fakeRequest(),
      'true',
    );
    assert.ok(accepting.calls.includes('restoreAssetsBackup'));
  });
});

describe('POST admin/backup/restore-upload — why the second gate is not in the decorator', () => {
  it('declares backups:run only, because the bytes decide whether admins:edit is also needed', () => {
    // `RbacGuard` reads this list and nothing else. Spelling `admins:edit` here
    // would refuse the `.sql.gz` disaster-recovery upload from an admin who has
    // every right to perform it, so the extra requirement lives in the handler
    // and is selected by `isTarGzFile`. This assertion exists so that "the
    // route only says run" stays a decision instead of looking like an omission.
    assert.deepStrictEqual(
      effectiveRoutePermissions(AdminBackupController, AdminBackupController.prototype.restoreUpload),
      [{ resource: 'backups', action: 'run' }],
    );
  });

  it('is guarded by admin JWT then RBAC, in that order, before any byte is read', () => {
    assert.deepStrictEqual(
      Reflect.getMetadata(GUARDS_METADATA, AdminBackupController),
      [AdminJwtAuthGuard, RbacGuard],
    );
  });
});

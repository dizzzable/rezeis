import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, describe, it } from 'node:test';

import { BackupService } from '../src/modules/backup/services/backup.service';

const savedUploads = process.env.ADMIN_UPLOADS_DIR;
const savedAttachments = process.env.SUPPORT_ATTACHMENTS_DIR;
const roots: string[] = [];

after(async () => {
  restoreEnv('ADMIN_UPLOADS_DIR', savedUploads);
  restoreEnv('SUPPORT_ATTACHMENTS_DIR', savedAttachments);
  for (const root of roots) await fsp.rm(root, { recursive: true, force: true });
});

describe('BackupService.countMissingAssetReferences', () => {
  it('counts only local references whose file is absent, per feature', async () => {
    const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'rezeis-missing-assets-'));
    roots.push(root);
    const uploads = path.join(root, 'uploads');
    const attachments = path.join(root, 'support-attachments');
    process.env.ADMIN_UPLOADS_DIR = uploads;
    process.env.SUPPORT_ATTACHMENTS_DIR = attachments;
    await fsp.mkdir(path.join(uploads, 'faq'), { recursive: true });
    await fsp.mkdir(path.join(uploads, 'bot-flow'), { recursive: true });
    await fsp.mkdir(attachments, { recursive: true });
    await fsp.writeFile(path.join(uploads, 'faq', 'present.png'), 'x');
    await fsp.writeFile(path.join(attachments, 'present.pdf'), 'x');

    const service = createService({
      faqItem: {
        findMany: async () => [
          {
            mediaUrls: [
              '/uploads/faq/present.png',
              '/uploads/faq/missing.png',
              // An external image is not this deployment's file.
              'https://cdn.example.com/x.png',
            ],
          },
        ],
      },
      botFlowScreen: {
        findMany: async () => [{ mediaUrl: '/uploads/bot-flow/missing.jpg' }],
      },
      supportAttachment: {
        findMany: async () => [{ storedName: 'present.pdf' }, { storedName: 'missing.pdf' }],
      },
    });

    const result = await service.countMissingAssetReferences();

    assert.equal(result.total, 3);
    assert.deepEqual(result.byFeature, {
      faq: 1,
      'bot-flow': 1,
      'support-attachments': 1,
    });
  });

  it('reports zero rather than failing a completed restore when the database query fails', async () => {
    const service = createService({
      faqItem: {
        findMany: async () => {
          throw new Error('database went away');
        },
      },
      // Present so the query array can be BUILT; the rejection above is the
      // only failure, and it must be reported as zero rather than thrown.
      botFlowScreen: { findMany: async () => [] },
      supportAttachment: { findMany: async () => [] },
    });

    const result = await service.countMissingAssetReferences();

    assert.deepEqual(result, { total: 0, byFeature: {} });
  });
});

function createService(prisma: Record<string, unknown>): BackupService {
  return new BackupService(
    {
      host: 'postgres',
      port: 5432,
      user: 'rezeis',
      password: 'not-a-real-password',
      name: 'rezeis',
    } as never,
    prisma as never,
    { warn: () => undefined, info: () => undefined, error: () => undefined, emit: () => undefined } as never,
    { getDecryptedBotToken: async () => null } as never,
    { add: async () => ({ id: 'job-1' }) } as never,
  );
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

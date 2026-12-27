import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';

import { PrismaService } from '../src/common/prisma/prisma.service';
import {
  archiveBranding,
  brandingRevision,
  listBrandingRevisions,
  loadBrandingRevision,
} from '../src/modules/settings/utils/branding-revisions';
import { readStoredBranding } from '../src/modules/settings/utils/branding-settings.util';
import { mutateSettingsRow } from '../src/modules/settings/utils/settings-row-write.util';

const testUrl = process.env.TEST_DATABASE_URL;
const run = testUrl === undefined ? describe.skip : describe;
const revisionTable = `branding_revision_spec_${process.pid}`;
const settingsTable = `branding_settings_spec_${process.pid}`;

run('cabinet appearance history under the existing settings lock', () => {
  let db: PrismaService;
  before(async () => {
    process.env.DATABASE_URL = testUrl;
    db = new PrismaService();
    await db.$connect();
    await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`CREATE TABLE "${settingsTable}" AS SELECT * FROM "settings"`);
      await tx.$executeRawUnsafe(
        `CREATE TABLE "${revisionTable}" AS SELECT * FROM "branding_revisions"`,
      );
      await tx.brandingRevision.deleteMany({});
      await tx.settings.deleteMany({});
      await tx.settings.create({
        data: { id: 1, brandingSettings: { brandName: 'First', adminPanelName: 'Private' } },
      });
    });
  });
  after(async () => {
    if (!db) return;
    try {
      await db.$transaction(async (tx) => {
        await tx.brandingRevision.deleteMany({});
        await tx.settings.deleteMany({});
        await tx.$executeRawUnsafe(`INSERT INTO "settings" SELECT * FROM "${settingsTable}"`);
        await tx.$executeRawUnsafe(
          `INSERT INTO "branding_revisions" SELECT * FROM "${revisionTable}"`,
        );
        await tx.$executeRawUnsafe(`DROP TABLE "${settingsTable}", "${revisionTable}"`);
      });
    } finally {
      await db.$disconnect();
    }
  });

  it('refuses a concurrent stale save, restores through the same gate, bounds history and rolls it back on failure', async () => {
    const expected = brandingRevision(readStoredBranding({ brandName: 'First' }));
    const save = (brandName: string, version?: string, fail = false) =>
      mutateSettingsRow(db, async ({ row, tx, write }) => {
        await archiveBranding(tx, row.brandingSettings, ['brandName'], version);
        await write({ brandingSettings: { brandName } });
        if (fail) throw new Error('test rollback');
      });
    const results = await Promise.allSettled([save('A', expected), save('B', expected)]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const rejected = results.find((r) => r.status === 'rejected');
    assert.ok(
      rejected?.status === 'rejected' && rejected.reason.message === 'branding_revision_changed',
    );
    const list = await listBrandingRevisions(db);
    assert.equal(list.length, 1);
    assert.deepEqual(list[0]!.fields, ['brandName']);
    assert.equal('snapshot' in list[0]!, false);
    const old = await loadBrandingRevision(db, list[0]!.id);
    assert.equal(old.brandName, 'First');
    assert.equal('adminPanelName' in old, false);
    await assert.rejects(save('bad', undefined, true), /test rollback/);
    assert.deepEqual(await listBrandingRevisions(db), list);
    await save(old.brandName);
    for (let i = 0; i < 12; i++) await save('History ' + i);
    assert.equal((await listBrandingRevisions(db)).length, 12);
    await assert.rejects(loadBrandingRevision(db, list[0]!.id));
  });
});

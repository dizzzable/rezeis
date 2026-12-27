import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  archiveBranding,
  brandingRevision,
  loadBrandingRevision,
} from '../src/modules/settings/utils/branding-revisions';
import { readStoredBranding } from '../src/modules/settings/utils/branding-settings.util';

describe('appearance snapshots', () => {
  it('ignores panel-only changes and canonicalizes key ordering without sorting arrays', () => {
    const version = (v: object) => brandingRevision(readStoredBranding(v));
    const a = { brandName: 'Cabinet', cardEffectProps: { amplitude: 1, speed: 2 } };
    assert.equal(
      version(a),
      version({ ...a, adminPanelName: 'Panel', cardEffectProps: { speed: 2, amplitude: 1 } }),
    );
    assert.notEqual(version(a), version({ ...a, brandName: 'Another brand' }));
    assert.notEqual(
      version({ ...a, cardEffectProps: { colorStops: ['#fafafa', '#111111'] } }),
      version({ ...a, cardEffectProps: { colorStops: ['#111111', '#fafafa'] } }),
    );
  });

  it('rejects stale changes before archiving, skips admin-only patches and evicts old oversized snapshots', async () => {
    const saved: unknown[] = [];
    const deleted: unknown[] = [];
    const tx = {
      brandingRevision: {
        create: async (args: unknown) => {
          saved.push(args);
          return { id: 8 };
        },
        deleteMany: async (args: unknown) => {
          deleted.push(args);
        },
        findMany: async () => [8, 7, 6, 5].map((id) => ({ id, byteSize: 9 * 1024 * 1024 })),
      },
    };
    const previous = {
      brandName: 'Public',
      adminPanelName: 'Private',
      profileNaming: { prefix: 'secret' },
    };
    await assert.rejects(
      archiveBranding(tx as never, previous, ['brandName'], 'stale'),
      /branding_revision_changed/,
    );
    await archiveBranding(tx as never, previous, ['adminPanelName']);
    assert.equal(saved.length, 0);
    await archiveBranding(tx as never, previous, ['brandName', 'adminPanelName']);
    assert.equal(saved.length, 1);
    assert.doesNotMatch(JSON.stringify(saved), /Private|adminPanelName|secret|profileNaming/);
    assert.deepEqual(deleted, [{ where: { id: { lte: 6 } } }]);
    await assert.rejects(loadBrandingRevision(tx as never, -1));
    await assert.rejects(loadBrandingRevision(tx as never, 2147483648));
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BlockedIdentityKind } from '@prisma/client';

import {
  BlocklistSyncService,
  type BlocklistSyncResult,
} from '../src/modules/blocked-identities/services/blocklist-sync.service';
import {
  RemoteBlocklistError,
  type RemoteBlocklistEntry,
} from '../src/modules/blocked-identities/services/remote-blocklist.client';

/**
 * The remote sync.
 *
 * The failure this file is about is the one that cannot be undone: a broken
 * upstream that looks like a list, and a panel that writes it. So the cases
 * below are the refusals — an empty list, a list that collapsed, a fetch that
 * failed — and the proof that none of them touched the table.
 */
function buildService(input: {
  readonly entries?: readonly RemoteBlocklistEntry[];
  readonly fetchError?: Error;
  readonly held?: number;
}) {
  const calls: string[] = [];
  const reconciled: Array<{ entries: readonly RemoteBlocklistEntry[]; dryRun?: boolean }> = [];
  const written: unknown[] = [];

  const prisma = {
    blockedIdentity: {
      count: async () => input.held ?? 0,
    },
    settings: {
      findFirst: async () => ({
        blacklistSyncSettings: { enabled: true, url: 'https://example.com/list.txt' },
      }),
    },
  };
  const cache = {
    get: async () => null,
    set: async (_key: string, value: unknown) => {
      written.push(value);
    },
  };
  const client = {
    fetchList: async (): Promise<{ entries: readonly RemoteBlocklistEntry[]; rejected: [] }> => {
      calls.push('fetch');
      if (input.fetchError !== undefined) throw input.fetchError;
      return { entries: input.entries ?? [], rejected: [] };
    },
  };
  const blocklist = {
    reconcileRemoteSet: async (args: {
      entries: readonly RemoteBlocklistEntry[];
      dryRun?: boolean;
    }) => {
      calls.push('reconcile');
      reconciled.push(args);
      return {
        added: args.entries.length,
        removed: 0,
        unchanged: 0,
        skipped: 0,
        rejected: [],
        reasonUpdates: 0,
        applied: args.dryRun !== true,
      };
    },
  };

  const service = new BlocklistSyncService(
    prisma as never,
    cache as never,
    client as never,
    blocklist as never,
  );
  return { service, calls, reconciled, written };
}

const ONE: RemoteBlocklistEntry = {
  kind: BlockedIdentityKind.TELEGRAM_ID,
  value: '2593769',
  reason: 'Шаринг',
};

describe('the remote blocklist sync', () => {
  it('applies the list it fetched', async () => {
    const { service, calls } = buildService({ entries: [ONE] });
    const result: BlocklistSyncResult = await service.run();

    assert.equal(result.status, 'applied');
    assert.equal(result.total, 1);
    assert.equal(result.added, 1);
    assert.deepStrictEqual(calls, ['fetch', 'reconcile']);
  });

  it('refuses an empty list and writes nothing', async () => {
    // A list with nothing in it means every remote entry is about to be
    // removed — which is what a failed download looks like.
    const { service, calls, reconciled } = buildService({ entries: [] });
    const result = await service.run();

    assert.equal(result.status, 'refused');
    assert.equal(result.added, 0);
    assert.equal(result.removed, 0);
    assert.deepStrictEqual(calls, ['fetch'], 'the reconciliation must not run at all');
    assert.deepStrictEqual(reconciled, []);
  });

  it('refuses a list that collapsed', async () => {
    // Upstream grows; it does not lose half its entries in a day. A download
    // that stopped halfway looks exactly like a list that shrank.
    const { service, calls } = buildService({ entries: [ONE], held: 100 });
    const result = await service.run();

    assert.equal(result.status, 'refused');
    assert.match(result.reason ?? '', /100/);
    assert.deepStrictEqual(calls, ['fetch']);
  });

  it('applies a list that shrank a little', async () => {
    const { service, calls } = buildService({
      entries: Array.from({ length: 60 }, (_, i) => ({ ...ONE, value: String(i + 1) })),
      held: 100,
    });
    const result = await service.run();

    assert.equal(result.status, 'applied');
    assert.deepStrictEqual(calls, ['fetch', 'reconcile']);
  });

  it('refuses a list it could not fetch, and keeps the old one', async () => {
    const { service, calls, reconciled } = buildService({
      fetchError: new RemoteBlocklistError('the blocklist could not be fetched: timeout'),
    });
    const result = await service.run();

    assert.equal(result.status, 'refused');
    assert.match(result.reason ?? '', /timeout/);
    assert.deepStrictEqual(calls, ['fetch']);
    assert.deepStrictEqual(reconciled, []);
  });

  it('writes nothing in a dry run', async () => {
    const { service, reconciled } = buildService({ entries: [ONE] });
    const result = await service.run({ dryRun: true });

    assert.equal(result.status, 'preview');
    assert.equal(reconciled[0]?.dryRun, true);
  });

  it('mirrors the result where the panel can read it', async () => {
    const { service, written } = buildService({ entries: [ONE] });
    await service.run();

    assert.equal(written.length, 1);
    assert.equal((written[0] as BlocklistSyncResult).status, 'applied');
  });
});

describe('the sync settings', () => {
  it('refuses a URL the outbound policy refuses', async () => {
    // Checked at SAVE time, not only at fetch time: a URL that can never work
    // should be refused while the operator is looking at the field, and not
    // discovered as a silent failure every night afterwards.
    const { service } = buildService({ entries: [ONE] });
    await assert.rejects(
      () => service.updateSettings({ url: 'http://127.0.0.1/list.txt' }),
      /refused/,
    );
    await assert.rejects(
      () => service.updateSettings({ url: 'http://169.254.169.254/latest/meta-data/' }),
      /refused/,
    );
  });

  it('refuses an empty URL', async () => {
    const { service } = buildService({ entries: [ONE] });
    await assert.rejects(() => service.updateSettings({ url: '   ' }), /empty/);
  });
});
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SubscriptionStatus } from '@prisma/client';

import { AddOnEntitlementService } from '../src/modules/add-on-entitlements/services/add-on-entitlement.service';
import { SubscriptionTermService } from '../src/modules/add-on-entitlements/services/subscription-term.service';
import type { PanelUserRef } from '../src/modules/remnawave/services/panel-user-address';
import { UserDeletionService } from '../src/modules/users/services/user-deletion.service';

/**
 * Deleting a customer deletes BOTH Remnawave profiles of a subscription of two
 * parts.
 *
 * This is the one deletion that calls the panel itself: the rows are gone (or
 * moved to the anonymous holder) by then, so no sync job of theirs will ever
 * remove the second profile the way a deleted subscription's DELETE job does.
 */

interface Row {
  readonly id: string;
  readonly userId: string;
  readonly remnawaveId: string | null;
  readonly remnawavePanelId: number | null;
  readonly remnawavePanelUsername: string | null;
  readonly configUrl: string | null;
  readonly secondRemnawaveId: string | null;
}

function subscription(overrides: Partial<Row> = {}): Row {
  return {
    id: 'sub-two',
    userId: 'user-1',
    remnawaveId: '4471',
    remnawavePanelId: 4471,
    remnawavePanelUsername: 'rz_bob_1',
    configUrl: 'https://sub.example.test/api/sub/aaa',
    secondRemnawaveId: '4472',
    ...overrides,
  };
}

/** The snapshot's own `where`, run for real: `userId` and an OR of `{ column: { not: null } }`. */
function selected(row: Row, where: { readonly userId: string; readonly OR: ReadonlyArray<Record<string, unknown>> }): boolean {
  return (
    row.userId === where.userId &&
    where.OR.some((branch) => Object.keys(branch).some((column) => (row as unknown as Record<string, unknown>)[column] !== null))
  );
}

function build(options: {
  readonly rows: readonly Row[];
  /** Panel refs whose deletion throws. */
  readonly panelFails?: readonly string[];
}) {
  const order: string[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  const moved: Array<Record<string, unknown>> = [];
  const model = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    count: async () => 0,
    updateMany: async () => ({ count: 0 }),
    deleteMany: async () => ({ count: 0 }),
    groupBy: async () => [],
    ...overrides,
  });
  const tx = {
    $queryRaw: async () => [],
    transaction: model(),
    promocodeActivation: model(),
    referralPointsExchange: model(),
    referralReward: model(),
    partnerTransaction: model(),
    partnerWithdrawal: model(),
    partner: model(),
    trialClaim: model(),
    subscription: model({
      count: async () => options.rows.length,
      findMany: async (args: { readonly where: Parameters<typeof selected>[1] }) => {
        order.push('snapshot');
        return options.rows.filter((row) => selected(row, args.where)).map(({ userId: _userId, ...row }) => row);
      },
      updateMany: async (args: { readonly data: Record<string, unknown> }) => {
        order.push('move');
        moved.push(args.data);
        return { count: options.rows.length };
      },
    }),
    user: {
      findUnique: async () => ({
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        language: 'ru',
        acquisitionPlacementId: null,
        acquisitionAt: null,
        acquisitionWindowDays: null,
        registrationChannel: null,
      }),
      create: async () => ({ id: 'holder-1' }),
      delete: async () => {
        order.push('delete:user');
        return { id: 'user-1' };
      },
    },
  };
  const remnawave = {
    deletePanelUser: async (ref: PanelUserRef) => {
      const name = typeof ref === 'string' ? `second:${ref}` : `first:${ref.remnawaveId}`;
      order.push(`panel:${name}`);
      const id = typeof ref === 'string' ? ref : ref.remnawaveId;
      if (options.panelFails?.includes(id) === true) throw new Error('panel unavailable');
      return { isDeleted: true };
    },
  };
  const service = new UserDeletionService(
    { $transaction: async (operation: (client: typeof tx) => Promise<unknown>) => operation(tx) } as never,
    remnawave as never,
    new AddOnEntitlementService(),
    new SubscriptionTermService(),
  );
  const logger = (service as unknown as { logger: Record<'warn' | 'error', (message: string) => void> }).logger;
  logger.warn = (message) => warnings.push(message);
  logger.error = (message) => errors.push(message);
  return { service, order, warnings, errors, moved };
}

describe('deleting a customer with a subscription of two parts', () => {
  it('deletes both profiles, after the account is gone', async () => {
    const { service, order, warnings } = build({ rows: [subscription()] });

    await service.deleteUser('user-1');

    // The second profile is named by its bare numeric id.
    assert.deepStrictEqual(order, ['snapshot', 'delete:user', 'panel:second:4472', 'panel:first:4471']);
    assert.deepStrictEqual(warnings, []);
  });

  it('deletes the first profile when the second cannot be deleted, and names the one left behind', async () => {
    const { service, order, warnings } = build({ rows: [subscription()], panelFails: ['4472'] });

    await assert.doesNotReject(() => service.deleteUser('user-1'));

    assert.deepStrictEqual(order.slice(-2), ['panel:second:4472', 'panel:first:4471']);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? '', /second panel profile 4472 of subscription sub-two/);
  });

  it('deletes the second profile even when the first is refused as a stale 2.x link', async () => {
    const { service, order, errors } = build({
      rows: [subscription({ remnawaveId: 'f47ac10b-58cc-4372-a567-0e02b2c3d479' })],
    });

    await service.deleteUser('user-1');

    // Its own id is a 3.x numeric id whatever the first profile's is.
    assert.deepStrictEqual(order, ['snapshot', 'delete:user', 'panel:second:4472']);
    assert.equal(errors.length, 1, 'the first profile is still reported for removal by hand');
  });

  it('snapshots a second profile whose first one is no longer linked', async () => {
    const { service, order } = build({
      rows: [
        subscription({
          id: 'sub-second-only',
          remnawaveId: null,
          remnawavePanelId: null,
          remnawavePanelUsername: null,
          configUrl: null,
        }),
        // Never provisioned, one part: still out of the snapshot.
        subscription({
          id: 'sub-none',
          remnawaveId: null,
          remnawavePanelId: null,
          remnawavePanelUsername: null,
          configUrl: null,
          secondRemnawaveId: null,
        }),
      ],
    });

    await service.deleteUser('user-1');

    assert.deepStrictEqual(order, ['snapshot', 'delete:user', 'panel:second:4472']);
  });

  it('deleting in full snapshots before the move, clears the second profile off the kept rows and deletes it', async () => {
    const { service, order, moved } = build({ rows: [subscription()] });

    const summary = await service.deleteUser('user-1', { mode: 'full' });

    assert.equal(summary.holderUserId, 'holder-1');
    assert.deepStrictEqual(order, ['snapshot', 'move', 'delete:user', 'panel:second:4472', 'panel:first:4471']);
    // The rows the holder keeps name no profile and no merged link any more.
    assert.deepStrictEqual(moved, [
      {
        userId: 'holder-1',
        status: SubscriptionStatus.DELETED,
        remnawaveId: null,
        remnawavePanelId: null,
        remnawavePanelUsername: null,
        secondRemnawaveId: null,
        secondConfigUrl: null,
        mergedLinkToken: null,
      },
    ]);
  });

  it('asks nothing new for a subscription of one part', async () => {
    const { service, order } = build({ rows: [subscription({ secondRemnawaveId: null })] });

    await service.deleteUser('user-1');

    assert.deepStrictEqual(order, ['snapshot', 'delete:user', 'panel:first:4471']);
  });
});

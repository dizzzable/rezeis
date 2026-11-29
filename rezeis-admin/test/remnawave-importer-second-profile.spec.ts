import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SubscriptionStatus } from '@prisma/client';

import { RemnawaveImporterService } from '../src/modules/imports/services/remnawave-importer.service';
import { strictOk } from '../src/modules/remnawave/interfaces/remnawave-strict-outcome.interface';

/**
 * THE REMNAWAVE IMPORT NEVER MAKES A CUSTOMER OUT OF A SECOND PROFILE.
 *
 * The second profile of a subscription of two parts carries no Telegram id, no
 * e-mail and no `reiwa_id` line, so to the importer it is a profile nobody
 * here owns: in import mode it gets an account of its own and a subscription
 * beside the one it is half of. It is skipped before anything is matched, on
 * either proof (`second-profile-ownership.util.ts`).
 */

type Row = Record<string, unknown>;

const PART = { internalSquads: ['squad-bypass'], trafficLimit: 100, primaryLabel: 'Обычные', serverLabel: 'Обход', shownInApp: 'secondary' };

function ownerRow(overrides: Row = {}): Row {
  return {
    id: 'sub-1',
    userId: 'user-1',
    createdAt: new Date('2026-11-01T00:00:00.000Z'),
    status: SubscriptionStatus.ACTIVE,
    remnawaveId: '41',
    remnawavePanelId: 41,
    remnawavePanelUsername: 'ivan',
    secondPart: PART,
    secondRemnawaveId: '77',
    ...overrides,
  };
}

function panelProfile(overrides: Row = {}): Row {
  return {
    uuid: '77',
    panelId: 77,
    username: 'ivan-2',
    status: 'ACTIVE',
    subscriptionUrl: 'https://sub.example.test/ivan-2',
    telegramId: null,
    email: null,
    expireAt: '2099-06-01T00:00:00.000Z',
    createdAt: '2026-11-01T00:00:00.000Z',
    lastTrafficResetAt: null,
    trafficLimitBytes: 100 * 1024 ** 3,
    hwidDeviceLimit: 3,
    trafficLimitStrategy: 'MONTH',
    tag: null,
    description: 'Rezeis: вторая часть ivan',
    activeInternalSquads: [],
    externalSquadUuid: null,
    ...overrides,
  };
}

/** An importer whose every read and write past the second-profile question is recorded. */
function importerOver(profile: Row, twoPartRows: readonly Row[]) {
  const touched: string[] = [];
  const touch = (name: string, answer: unknown) => async () => {
    touched.push(name);
    return answer;
  };
  const prisma = {
    user: {
      findUnique: touch('user.findUnique', null),
      findFirst: touch('user.findFirst', null),
      create: touch('user.create', { id: 'minted-user' }),
      update: touch('user.update', { id: 'minted-user' }),
      updateMany: touch('user.updateMany', { count: 0 }),
    },
    subscription: {
      // The one read the second-profile question makes.
      findMany: async () => twoPartRows,
      findFirst: touch('subscription.findFirst', null),
      create: touch('subscription.create', { id: 'minted-subscription' }),
      update: touch('subscription.update', { id: 'minted-subscription' }),
    },
    importRecord: { create: async () => ({ id: 'import-record-1' }) },
  };
  const api = {
    strictGetAllPanelUsers: async () => strictOk({ users: [profile], total: 1, complete: true }),
    updatePanelUser: touch('remnawave.updatePanelUser', {}),
  };
  return { service: new RemnawaveImporterService(prisma as never, api as never), touched };
}

describe('the Remnawave import and the second profile of a subscription of two parts', () => {
  it('skips the profile a subscription records as its second: no account, no subscription, nothing written to Remnawave', async () => {
    const { service, touched } = importerOver(panelProfile(), [ownerRow()]);

    const summary = await service.run({ mode: 'import', createdBy: null });

    assert.equal(summary.skipped, 1);
    assert.equal(summary.created, 0);
    assert.equal(summary.subscriptionsCreated, 0);
    assert.deepEqual(summary.errors, []);
    assert.deepEqual(touched, [], 'the profile was matched against customers before it was skipped');
  });

  it('skips it on the record alone, whatever its description was edited to', async () => {
    const { service, touched } = importerOver(panelProfile({ description: 'заметка оператора' }), [ownerRow()]);

    const summary = await service.run({ mode: 'import', createdBy: null });

    assert.equal(summary.skipped, 1);
    assert.deepEqual(touched, []);
  });

  it('skips it when only a DELETED subscription still records it', async () => {
    // Its removal failed or has not run: the profile is a leftover, not a customer.
    const { service, touched } = importerOver(panelProfile(), [ownerRow({ status: SubscriptionStatus.DELETED })]);

    const summary = await service.run({ mode: 'import', createdBy: null });

    assert.equal(summary.skipped, 1);
    assert.deepEqual(touched, []);
  });

  it('skips it on its description alone, when no row records its id', async () => {
    // Created in Remnawave, and the answer was lost before the link was written.
    const { service, touched } = importerOver(panelProfile(), [ownerRow({ secondRemnawaveId: null })]);

    const summary = await service.run({ mode: 'import', createdBy: null });

    assert.equal(summary.skipped, 1);
    assert.deepEqual(touched, []);
  });

  it('still imports a customer\'s own profile whose name merely ends the same way', async () => {
    // The other half: a third subscription under a `-` separator is `…-2` too.
    const own = panelProfile({ uuid: '90', panelId: 90, username: 'rz-ivan-sub-2', telegramId: 4242, description: null });
    const { service, touched } = importerOver(own, [ownerRow()]);

    const summary = await service.run({ mode: 'import', createdBy: null });

    assert.ok(touched.includes('user.create'), 'an ordinary profile was not imported');
    assert.equal(summary.created + summary.updated, 1);
  });
});

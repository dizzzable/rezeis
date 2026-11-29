import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SubscriptionStatus } from '@prisma/client';

import { AltshopImporterService } from '../src/modules/imports/services/altshop-importer.service';
import { RemnashopImporterService } from '../src/modules/imports/services/remnashop-importer.service';
import { StealthnetImporterService } from '../src/modules/imports/services/stealthnet-importer.service';
import { buildPanelLookup, namesSecondProfile } from '../src/modules/imports/utils/remnawave-overlay.util';
import { PointsWalletService } from '../src/modules/points/services/points-wallet.service';
import { SecondProfileIndex } from '../src/modules/profile-sync/second-profile-ownership.util';
import {
  strictOk,
  strictUnavailable,
} from '../src/modules/remnawave/interfaces/remnawave-strict-outcome.interface';
import type { RemnawavePanelUser } from '../src/modules/remnawave/services/remnawave-api.service';

/**
 * A BACKUP ROW IS NEVER LINKED TO THE SECOND PROFILE OF A SUBSCRIPTION HERE.
 *
 * The backup importers key a donor subscription on the Remnawave identifier
 * the donor recorded, and overlay whatever profile this panel has under it. A
 * number from another panel can be the number of anything on this one — and
 * the one ownership check the importers make is the profile's Telegram id,
 * which a second profile does not have. Unrefused, the backup row is written
 * with the second profile's id as its own link, and the next sync of that row
 * PATCHes, and later DELETEs, half of another customer's subscription.
 */

type Row = Record<string, unknown>;

const PART = { internalSquads: ['squad-bypass'], trafficLimit: 100, primaryLabel: 'Обычные', serverLabel: 'Обход', shownInApp: 'secondary' };

/** The subscription of two parts this install holds: profile 41 is its own, 77 its second. */
const OWNER: Row = {
  id: 'sub-two-parts',
  userId: 'user-owner',
  createdAt: new Date('2026-11-01T00:00:00.000Z'),
  status: SubscriptionStatus.ACTIVE,
  remnawaveId: '41',
  remnawavePanelId: 41,
  remnawavePanelUsername: 'ivan',
  secondPart: PART,
  secondRemnawaveId: '77',
};

function secondProfile(overrides: Partial<RemnawavePanelUser> = {}): RemnawavePanelUser {
  return {
    uuid: '77',
    username: 'ivan-2',
    status: 'ACTIVE',
    subscriptionUrl: 'https://panel.example/sub/77',
    telegramId: null,
    panelId: 77,
    email: null,
    expireAt: '2026-12-31T00:00:00.000Z',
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

const index = (rows: readonly Row[]): SecondProfileIndex => new SecondProfileIndex(rows as never);

describe('whether a backup row names a second profile', () => {
  it('by the id a row here records, whatever the panel answered', async () => {
    const lookup = await buildPanelLookup(
      async () => strictOk({ users: [], total: 0, complete: true }),
      async () => index([OWNER]),
    );
    assert.equal(namesSecondProfile(lookup, '77', null), true);
    assert.equal(namesSecondProfile(lookup, '41', null), false, "the subscription's own profile is not its second");
    assert.equal(namesSecondProfile(lookup, null, null), false);
  });

  it('by the description of the profile the panel returned, when no row records it', async () => {
    const lookup = await buildPanelLookup(
      async () => strictOk({ users: [secondProfile()], total: 1, complete: true }),
      async () => index([{ ...OWNER, secondRemnawaveId: null }]),
    );
    assert.equal(namesSecondProfile(lookup, '77', lookup.map.get('77') ?? null), true);
    assert.equal(
      namesSecondProfile(lookup, '77', secondProfile({ description: 'name: Ivan\nreiwa_id: user-1', telegramId: 4242 })),
      false,
    );
  });

  it('the rows are read even when the panel cannot be: the link must be refused all the same', async () => {
    const lookup = await buildPanelLookup(
      async () => strictUnavailable('panel down'),
      async () => index([OWNER]),
    );
    assert.equal(lookup.reachable, false);
    assert.equal(namesSecondProfile(lookup, '77', null), true);
  });

  it('a read of the rows that fails ends the run instead of importing blind', async () => {
    await assert.rejects(
      () =>
        buildPanelLookup(
          async () => strictOk({ users: [], total: 0, complete: true }),
          async () => {
            throw new Error('database unavailable');
          },
        ),
      /database unavailable/,
    );
  });

  it('a lookup built without the rows still refuses on the description', async () => {
    const lookup = await buildPanelLookup(async () => strictOk({ users: [], total: 0, complete: true }));
    assert.equal(namesSecondProfile(lookup, '77', null), false);
    assert.equal(namesSecondProfile(lookup, '77', secondProfile()), true);
  });
});

/** The two Remnashop-family donors share their row shapes. */
function donorUser(telegramId: number): Row {
  return {
    id: 1,
    telegram_id: telegramId,
    username: null,
    referral_code: null,
    name: 'Example user',
    role: 1,
    language: 'RU',
    personal_discount: 0,
    purchase_discount: 0,
    points: 0,
    is_blocked: false,
    is_bot_blocked: false,
    is_rules_accepted: true,
    is_trial_available: true,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

function donorSubscription(telegramId: number, remnaId: string): Row {
  return {
    id: 1,
    user_remna_id: remnaId,
    user_telegram_id: telegramId,
    status: 'ACTIVE',
    is_trial: false,
    traffic_limit: 0,
    device_limit: 1,
    traffic_limit_strategy: 'NO_RESET',
    tag: null,
    internal_squads: [],
    external_squad: null,
    expire_at: null,
    url: null,
    plan_snapshot: null,
    device_type: null,
    created_at: '2026-01-01T00:00:00.000Z',
  };
}

/** A Prisma fake that fails the test the moment a subscription is written. */
function prismaOver(twoPartRows: readonly Row[], summaries: Row[]) {
  return {
    user: { findUnique: async () => ({ id: 'user-donor', createdAt: new Date(0) }), update: async () => undefined, updateMany: async () => ({ count: 0 }) },
    subscription: {
      findMany: async () => twoPartRows,
      findFirst: async () => null,
      create: async () => assert.fail('a subscription was created on a second profile'),
      update: async () => assert.fail('a subscription was updated from a second profile'),
    },
    referral: { findUnique: async () => null },
    partnerReferral: { findFirst: async () => null },
    referralReward: { findUnique: async () => null },
    transaction: { findUnique: async () => null },
    importRecord: {
      create: async (input: { data: { result: Row } }) => {
        summaries.push(input.data.result);
        return { id: 'import-1' };
      },
    },
  };
}

const panelWith = (users: readonly RemnawavePanelUser[]) => ({
  strictGetAllPanelUsers: async () => strictOk({ users, total: users.length, complete: true }),
});

describe('the backup importers and a donor row that names a second profile', () => {
  it('Altshop refuses it as an owner mismatch and writes no subscription', async () => {
    const summaries: Row[] = [];
    const service = new AltshopImporterService(
      prismaOver([OWNER], summaries) as never,
      panelWith([secondProfile()]) as never,
      new PointsWalletService(),
    );

    await service.run({
      mode: 'import',
      createdBy: null,
      users: [donorUser(1)],
      subscriptions: [donorSubscription(1, '77')],
    } as never);

    assert.equal((summaries[0]['conflicts'] as Record<string, number>)['panelOwnerMismatch'], 1);
    assert.equal(summaries[0]['subscriptionsCreated'], 0);
  });

  it('Altshop refuses it on the record alone, when the panel does not hold the profile at all', async () => {
    const summaries: Row[] = [];
    const service = new AltshopImporterService(
      prismaOver([OWNER], summaries) as never,
      panelWith([]) as never,
      new PointsWalletService(),
    );

    await service.run({
      mode: 'import',
      createdBy: null,
      users: [donorUser(1)],
      subscriptions: [donorSubscription(1, '77')],
    } as never);

    assert.equal((summaries[0]['conflicts'] as Record<string, number>)['panelOwnerMismatch'], 1);
  });

  it('Remnashop refuses it as an owner mismatch and writes no subscription', async () => {
    const summaries: Row[] = [];
    const service = new RemnashopImporterService(
      prismaOver([OWNER], summaries) as never,
      panelWith([secondProfile()]) as never,
    );

    await service.run({
      mode: 'import',
      createdBy: null,
      users: [donorUser(100000001)],
      subscriptions: [donorSubscription(100000001, '77')],
    } as never);

    assert.equal((summaries[0]['conflictCounts'] as Record<string, number>)['panelOwnerMismatch'], 1);
  });

  it('STEALTHNET reports it and writes no subscription', async () => {
    const summaries: Row[] = [];
    const service = new StealthnetImporterService(
      prismaOver([OWNER], summaries) as never,
      panelWith([secondProfile()]) as never,
      {
        syncImport: async () => ({
          mappings: [], created: 0, existing: 0, skipped: 0,
          creditsCreated: 0, creditsExisting: 0, creditsSkipped: 0,
        }),
      } as never,
      new PointsWalletService(),
    );

    const summary = (await service.run({
      mode: 'import',
      createdBy: 'admin-1',
      clients: [{
        id: 'client-1', email: null, password_hash: null, role: 'user', remnawave_uuid: null,
        referral_code: null, referrer_id: null, balance: 0, preferred_lang: 'ru', preferred_currency: 'RUB',
        telegram_id: '123', telegram_username: null, is_blocked: false, block_reason: null, trial_used: false,
        current_tariff_id: null, bot_id: null, created_at: '2025-01-01T00:00:00.000Z', updated_at: '2025-01-01T00:00:00.000Z',
      }],
      subscriptions: [{
        id: 'source-sub-1', owner_id: 'client-1', remnawave_uuid: '77', subscription_index: 1,
        tariff_id: null, gift_status: null, gifted_to_client_id: null,
        created_at: '2025-01-01T00:00:00.000Z', updated_at: '2025-01-01T00:00:00.000Z',
        expire_at: '2030-01-01T00:00:00.000Z', extra_devices: 0, extra_devices_monthly_price: 0,
      }],
      tariffs: [], tariffCategories: [], tariffPriceOptions: [], payments: [], referralCredits: [],
    } as never)) as unknown as { readonly errors: readonly string[] };

    assert.equal(summary.errors.length, 1);
    assert.match(summary.errors[0], /second part of a subscription of this panel/);
  });

  it('ANTI-VACUITY: the same donor row is linked when no subscription here has that second profile', async () => {
    const summaries: Row[] = [];
    const created: Row[] = [];
    const prisma = prismaOver([], summaries);
    prisma.subscription.create = (async (input: { data: Row }) => {
      created.push(input.data);
      return { id: 'sub-new' };
    }) as never;
    const service = new AltshopImporterService(
      prisma as never,
      panelWith([secondProfile({ description: null, username: 'donor-user' })]) as never,
      new PointsWalletService(),
    );

    await service.run({
      mode: 'import',
      createdBy: null,
      users: [donorUser(1)],
      subscriptions: [donorSubscription(1, '77')],
    } as never);

    assert.equal(created.length, 1);
    assert.equal(created[0]['remnawaveId'], '77');
  });
});

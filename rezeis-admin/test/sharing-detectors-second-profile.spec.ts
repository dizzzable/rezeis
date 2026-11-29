import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { SubscriptionStatus } from '@prisma/client';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { SharingDetectors } from '../src/modules/anti-fraud/detectors/sharing-detectors';
import { strictOk } from '../src/modules/remnawave/interfaces/remnawave-strict-outcome.interface';
import { RemnawaveApiService } from '../src/modules/remnawave/services/remnawave-api.service';
import {
  hwidDeviceInventory,
  hwidTopUsersPage,
  panelDevicesDouble,
  panelInfraDouble,
  panelNode,
  panelOk,
} from './fixtures/anti-fraud-panel-clients';
import { tunablesFromEnv } from './fixtures/anti-fraud-tunables';
import { subscriptionFindManyDouble } from './fixtures/subscription-where';

/**
 * THE SHARING DETECTORS JUDGE A SUBSCRIPTION OF TWO PARTS ONCE.
 *
 * Such a subscription is one row with two Remnawave profiles, and the merged
 * link puts both in one app: each of the customer's devices registers on both
 * profiles, and their connections land on whichever part's server they chose.
 * Every list these detectors read keys a person by a panel profile, and the
 * second profile is one no subscription row links — so taken as it comes it is
 * a stranger carrying the customer's devices and addresses.
 */

const NOW = new Date('2026-11-28T12:00:00.000Z');

const PART = { internalSquads: ['squad-bypass'], trafficLimit: 100, primaryLabel: 'Обычные', serverLabel: 'Обход', shownInApp: 'secondary' };

interface PanelUser {
  readonly uuid: string;
  readonly panelId: number;
  readonly username: string;
  readonly hwidDeviceLimit: number;
  readonly description?: string | null;
  readonly telegramId?: number | null;
  readonly email?: string | null;
}

type SubRow = Record<string, unknown> & { readonly remnawaveId: string; readonly userId: string };

/** Ivan: profile 41 is his subscription's own, profile 77 its second. */
const IVAN: PanelUser = { uuid: '41', panelId: 41, username: 'ivan', hwidDeviceLimit: 2, telegramId: 4242 };
const IVAN_SECOND: PanelUser = { uuid: '77', panelId: 77, username: 'ivan-2', hwidDeviceLimit: 2, description: 'Rezeis: вторая часть ivan' };
const PETR: PanelUser = { uuid: '50', panelId: 50, username: 'petr', hwidDeviceLimit: 2, telegramId: 5151 };

function twoParts(overrides: Record<string, unknown> = {}): SubRow {
  return {
    id: 'sub-ivan',
    userId: 'user-ivan',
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

const PETR_ROW: SubRow = { id: 'sub-petr', userId: 'user-petr', remnawaveId: '50', remnawavePanelId: 50, status: SubscriptionStatus.ACTIVE };

interface Setup {
  readonly panelUsers: readonly PanelUser[];
  readonly subscriptions: readonly SubRow[];
  readonly topUsers?: ReadonlyArray<{ id: number; username: string; devicesCount: number }>;
  readonly devices?: ReadonlyArray<{ hwid: string; userId: number }>;
  /** Live connections on the one node: panel id → addresses seen just now. */
  readonly online?: ReadonlyArray<{ userId: number; ips: readonly string[] }>;
}

function harness(setup: Setup) {
  const subscriptions = subscriptionFindManyDouble([...setup.subscriptions]);
  const prisma = {
    subscription: { findMany: subscriptions.findMany },
    remnawaveMetricSample: { findMany: () => Promise.resolve([]) },
  } as unknown as PrismaService;
  const users = setup.panelUsers.map((user) => ({ description: null, telegramId: null, email: null, ...user }));
  const remnawave = {
    strictGetAllPanelUsers: () => Promise.resolve(strictOk({ users, total: users.length, complete: true })),
  } as unknown as RemnawaveApiService;
  const devices = panelDevicesDouble({
    topUsers: panelOk(hwidTopUsersPage([...(setup.topUsers ?? [])])),
    allDevices: panelOk(hwidDeviceInventory([...(setup.devices ?? [])])),
    nodeConnections: {
      n1: (setup.online ?? []).map((row) => ({
        userId: row.userId,
        ips: row.ips.map((ip) => ({ ip, lastSeen: new Date(NOW) })),
      })),
    } as never,
  });
  const infra = panelInfraDouble({
    nodes: panelOk([
      panelNode({ uuid: 'n1', name: 'N1', countryCode: 'DE', isConnected: true, isDisabled: false, lastStatusChange: new Date('2026-11-20T00:00:00.000Z') }),
    ]),
  });
  return {
    detectors: new SharingDetectors(prisma, remnawave, devices.client, infra.client, tunablesFromEnv()),
    subscriptionQueries: subscriptions.queries,
    secondPartReads: subscriptions.secondPartReads,
  };
}

describe('HWID overage and a subscription of two parts', () => {
  it('files the overage once, against the first profile and its customer', async () => {
    // Five devices, each registered on both profiles by the merged link.
    const { detectors } = harness({
      panelUsers: [IVAN, IVAN_SECOND],
      subscriptions: [twoParts()],
      topUsers: [
        { id: 41, username: 'ivan', devicesCount: 5 },
        { id: 77, username: 'ivan-2', devicesCount: 5 },
      ],
    });

    const candidates = await detectors.detectHwidOverage(NOW);

    assert.equal(candidates.length, 1, 'the second profile was judged as a customer of its own');
    assert.deepEqual(candidates[0].affectedUserIds, ['user-ivan']);
    assert.equal((candidates[0].metadata as { remnawaveUsername?: string }).remnawaveUsername ?? 'ivan', 'ivan');
  });

  it('a second profile alone over the limit raises nothing of its own', async () => {
    const { detectors } = harness({
      panelUsers: [IVAN, IVAN_SECOND],
      subscriptions: [twoParts()],
      topUsers: [{ id: 77, username: 'ivan-2', devicesCount: 5 }],
    });

    assert.deepEqual(await detectors.detectHwidOverage(NOW), []);
  });

  it('ANTI-VACUITY: the same row of a profile that is nobody\'s second profile is judged', async () => {
    const { detectors } = harness({
      panelUsers: [IVAN, { ...IVAN_SECOND, description: null, telegramId: 9090 }],
      subscriptions: [twoParts({ secondPart: null, secondRemnawaveId: null }), { id: 'sub-other', userId: 'user-other', remnawaveId: '77', remnawavePanelId: 77, status: SubscriptionStatus.ACTIVE }],
      topUsers: [{ id: 77, username: 'ivan-2', devicesCount: 5 }],
    });

    const candidates = await detectors.detectHwidOverage(NOW);

    assert.equal(candidates.length, 1);
    assert.deepEqual(candidates[0].affectedUserIds, ['user-other']);
  });
});

describe('one device on several accounts and a subscription of two parts', () => {
  it('the customer\'s own device on both of their profiles is not a finding, and costs no customer lookup', async () => {
    const { detectors, subscriptionQueries } = harness({
      panelUsers: [IVAN, IVAN_SECOND],
      subscriptions: [twoParts()],
      devices: [
        { hwid: 'ivan-phone', userId: 41 },
        { hwid: 'ivan-phone', userId: 77 },
      ],
    });

    assert.deepEqual(await detectors.detectSharedHwidAcrossAccounts(NOW), []);
    // Collapsed to one profile before anything is compared: no group is left
    // to resolve to customers.
    assert.deepEqual(subscriptionQueries, []);
  });

  it('a device on the second profile and on ANOTHER customer\'s profile is a finding naming both customers', async () => {
    // What the second profile hid: it names no subscription row, so it used to
    // fall out of its group and take the finding with it.
    const { detectors } = harness({
      panelUsers: [IVAN, IVAN_SECOND, PETR],
      subscriptions: [twoParts(), PETR_ROW],
      devices: [
        { hwid: 'shared-laptop', userId: 77 },
        { hwid: 'shared-laptop', userId: 50 },
      ],
    });

    const candidates = await detectors.detectSharedHwidAcrossAccounts(NOW);

    assert.equal(candidates.length, 1);
    assert.equal(candidates[0].code, 'SHARED_DEVICE_MULTI_ACCOUNT');
    assert.deepEqual(candidates[0].affectedUserIds, ['user-ivan', 'user-petr']);
    assert.equal((candidates[0].metadata as { accountCount: number }).accountCount, 2);
  });

  it('a second profile that cannot be given to one live subscription is left out, never judged', async () => {
    // Its subscription is DELETED and the profile's removal has not run.
    const { detectors } = harness({
      panelUsers: [IVAN, IVAN_SECOND, PETR],
      subscriptions: [twoParts({ status: SubscriptionStatus.DELETED }), PETR_ROW],
      devices: [
        { hwid: 'shared-laptop', userId: 77 },
        { hwid: 'shared-laptop', userId: 50 },
      ],
    });

    assert.deepEqual(await detectors.detectSharedHwidAcrossAccounts(NOW), []);
  });

  it('a recorded "second" profile carrying somebody\'s Telegram id is not counted for the subscription that recorded it', async () => {
    const { detectors } = harness({
      panelUsers: [IVAN, { ...IVAN_SECOND, telegramId: 9090 }, PETR],
      subscriptions: [twoParts(), PETR_ROW],
      devices: [
        { hwid: 'shared-laptop', userId: 77 },
        { hwid: 'shared-laptop', userId: 50 },
      ],
    });

    const candidates = await detectors.detectSharedHwidAcrossAccounts(NOW);

    assert.equal(
      candidates.some((candidate) => candidate.affectedUserIds.includes('user-ivan')),
      false,
      'Ivan was named for a device on a profile that is somebody else\'s own',
    );
  });
});

describe('concurrent networks and a subscription of two parts', () => {
  let previous: string | undefined;
  beforeEach(() => {
    previous = process.env.ANTIFRAUD_SHARING_IP_ENABLED;
    process.env.ANTIFRAUD_SHARING_IP_ENABLED = 'true';
  });
  afterEach(() => {
    if (previous === undefined) delete process.env.ANTIFRAUD_SHARING_IP_ENABLED;
    else process.env.ANTIFRAUD_SHARING_IP_ENABLED = previous;
  });

  it('the networks of both profiles are counted together, once, against the one limit', async () => {
    // Limit 2 + margin 1 tolerates three networks. Two on each profile is four.
    const { detectors } = harness({
      panelUsers: [IVAN, IVAN_SECOND],
      subscriptions: [twoParts()],
      online: [
        { userId: 41, ips: ['1.1.1.1', '2.2.2.2'] },
        { userId: 77, ips: ['3.3.3.3', '4.4.4.4'] },
      ],
    });

    const candidates = await detectors.detectConcurrentIpSharing(NOW);

    assert.equal(candidates.length, 1);
    assert.deepEqual(candidates[0].affectedUserIds, ['user-ivan']);
    assert.equal((candidates[0].metadata as { distinctNetworkCount: number }).distinctNetworkCount, 4);
  });

  it('the same network seen on both profiles is one network', async () => {
    // One phone, using a server of each part: the same address twice.
    const { detectors } = harness({
      panelUsers: [IVAN, IVAN_SECOND],
      subscriptions: [twoParts()],
      online: [
        { userId: 41, ips: ['1.1.1.1', '2.2.2.2', '3.3.3.3'] },
        { userId: 77, ips: ['1.1.1.1', '2.2.2.2', '3.3.3.3'] },
      ],
    });

    assert.deepEqual(await detectors.detectConcurrentIpSharing(NOW), []);
  });

  it('a second profile is never judged against the limit as a customer of its own', async () => {
    // Four networks on the second profile alone, its subscription DELETED.
    const { detectors } = harness({
      panelUsers: [IVAN, IVAN_SECOND],
      subscriptions: [twoParts({ status: SubscriptionStatus.DELETED })],
      online: [{ userId: 77, ips: ['1.1.1.1', '2.2.2.2', '3.3.3.3', '4.4.4.4'] }],
    });

    assert.deepEqual(await detectors.detectConcurrentIpSharing(NOW), []);
  });
});

describe('the cost of asking', () => {
  it('a panel where no profile could be a second one reads no subscription rows for it', async () => {
    const { detectors, secondPartReads } = harness({
      panelUsers: [IVAN, PETR],
      subscriptions: [twoParts(), PETR_ROW],
      topUsers: [{ id: 41, username: 'ivan', devicesCount: 1 }],
    });

    await detectors.detectHwidOverage(NOW);

    assert.deepEqual(secondPartReads, []);
  });

  it('one read of the rows with a second part serves a whole run of a detector', async () => {
    const { detectors, secondPartReads } = harness({
      panelUsers: [IVAN, IVAN_SECOND, PETR],
      subscriptions: [twoParts(), PETR_ROW],
      topUsers: [{ id: 41, username: 'ivan', devicesCount: 5 }],
    });

    await detectors.detectHwidOverage(NOW);

    assert.equal(secondPartReads.length, 1);
  });
});

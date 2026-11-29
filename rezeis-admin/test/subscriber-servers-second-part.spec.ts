import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { RemnawaveHostInterface } from '../src/modules/remnawave/interfaces/remnawave-host.interface';
import { RemnawaveNodeInterface } from '../src/modules/remnawave/interfaces/remnawave-node.interface';
import { RemnawaveInternalSquadDetailInterface } from '../src/modules/remnawave/interfaces/remnawave-squad-detail.interface';
import { SubscriberServerInterface } from '../src/modules/remnawave/interfaces/subscriber-server.interface';
import {
  SubscriberServersService,
  withSecondPartServers,
} from '../src/modules/remnawave/services/subscriber-servers.service';
import { labelServer } from '../src/modules/subscription-parts/utils/merge-subscription-lists.util';

/**
 * THE CABINET'S SERVER LIST SHOWS BOTH PARTS OF A SUBSCRIPTION OF TWO PARTS.
 *
 * Such a subscription reaches its own squads through its first Remnawave
 * profile and the second part's squads through the second, and the merged link
 * puts both in the customer's app. The list used to follow the first profile's
 * squads alone, so the globe showed half of what the app does.
 */

const host = (over: Partial<RemnawaveHostInterface> = {}): RemnawaveHostInterface => ({
  uuid: 'host-de',
  viewPosition: 1,
  remark: 'Frankfurt 🇩🇪',
  address: 'de1.internal.example',
  port: 443,
  isDisabled: false,
  isHidden: false,
  securityLayer: 'DEFAULT',
  tag: null,
  tags: [],
  configProfileUuid: 'profile-1',
  configProfileInboundUuid: 'inbound-de',
  nodes: ['node-de'],
  internalSquads: { mode: 'exclude', squads: [] },
  ...over,
});

const node = (over: Partial<RemnawaveNodeInterface> = {}): RemnawaveNodeInterface => ({
  uuid: 'node-de',
  name: 'de-1.hetzner',
  address: '10.0.0.1',
  port: 2222,
  isConnected: true,
  isDisabled: false,
  isConnecting: false,
  isTrafficTrackingActive: false,
  trafficResetDay: null,
  trafficLimitBytes: null,
  trafficUsedBytes: null,
  notifyPercent: null,
  viewPosition: 1,
  countryCode: 'DE',
  consumptionMultiplier: 1,
  tags: [],
  lastStatusChange: null,
  lastStatusMessage: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  xrayUptime: 3600,
  usersOnline: 4,
  activeConfigProfileUuid: 'profile-1',
  ips: [],
  ...over,
});

const squad = (
  over: Partial<RemnawaveInternalSquadDetailInterface> = {},
): RemnawaveInternalSquadDetailInterface => ({
  uuid: 'squad-eu',
  name: 'EU',
  viewPosition: 1,
  membersCount: 1,
  inboundsCount: 1,
  inboundUuids: ['inbound-de'],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  ...over,
});

const PART = {
  internalSquads: ['squad-bypass'],
  trafficLimit: 100,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary',
};

/** One ordinary server in the EU squad, one bypass server in the second part's squad. */
const PANEL = {
  hosts: [
    host(),
    host({
      uuid: 'host-bypass',
      viewPosition: 2,
      remark: 'Moscow 🇷🇺',
      configProfileInboundUuid: 'inbound-bypass',
      nodes: ['node-bypass'],
    }),
  ],
  nodes: [node(), node({ uuid: 'node-bypass', name: 'ru-1', countryCode: 'RU', usersOnline: 1 })],
  squads: [squad(), squad({ uuid: 'squad-bypass', name: 'Bypass', inboundUuids: ['inbound-bypass'] })],
};

function serviceOver(row: Record<string, unknown> | null, panel: typeof PANEL = PANEL): SubscriberServersService {
  return new SubscriberServersService(
    { subscription: { findFirst: async () => row } } as never,
    {
      getAllHosts: async () => panel.hosts,
      getAllNodes: async () => panel.nodes,
      getInternalSquadDetails: async () => panel.squads,
      getExternalSquadHostOverrides: async () => [],
    } as never,
    { get: async () => null, set: async () => undefined } as never,
  );
}

function subscription(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    internalSquads: ['squad-eu'],
    externalSquad: null,
    status: 'ACTIVE',
    expiresAt: new Date('2026-12-22T00:00:00.000Z'),
    remnawavePanelUsername: 'ivan',
    secondPart: PART,
    secondRemnawaveId: '77',
    ...over,
  };
}

describe('the server list of a subscription of two parts', () => {
  it("lists its own servers, then the second part's under the part's label", async () => {
    const answer = await serviceOver(subscription()).getForSubscription('user-1', 'sub-1');

    assert.deepEqual(
      answer.servers.map((server) => [server.id, server.name]),
      [
        ['host-de', 'Frankfurt 🇩🇪'],
        ['host-bypass', 'Обход · Moscow 🇷🇺'],
      ],
    );
    // The row is the same shape a subscription of one part gets: nothing but
    // the name says which part a server is in.
    assert.deepEqual(Object.keys(answer.servers[1]).sort(), Object.keys(answer.servers[0]).sort());
    assert.equal(answer.servers[1].countryCode, 'RU');
    assert.equal(answer.servers[1].status, 'online');
  });

  it("recommends one of its own servers even when the second part's is less busy", async () => {
    // The second part has a traffic limit of its own: "use this one now" must
    // not spend it while an ordinary server is up.
    const answer = await serviceOver(subscription()).getForSubscription('user-1', 'sub-1');

    assert.equal(answer.recommendedServerId, 'host-de');
  });

  it("recommends the second part's server when none of its own can be", async () => {
    const down = { ...PANEL, nodes: [node({ isConnected: false }), PANEL.nodes[1]] };

    const answer = await serviceOver(subscription(), down).getForSubscription('user-1', 'sub-1');

    assert.equal(answer.recommendedServerId, 'host-bypass');
  });

  it("does not list the second part's servers before its profile exists", async () => {
    // Until the sync has created the second profile the merged link carries
    // the first part alone.
    const answer = await serviceOver(subscription({ secondRemnawaveId: null })).getForSubscription('user-1', 'sub-1');

    assert.deepEqual(answer.servers.map((server) => server.id), ['host-de']);
  });

  it("lists the second part's servers for a subscription whose own squads are empty", async () => {
    const answer = await serviceOver(subscription({ internalSquads: [] })).getForSubscription('user-1', 'sub-1');

    assert.deepEqual(answer.servers.map((server) => server.name), ['Обход · Moscow 🇷🇺']);
  });

  it('a subscription of one part gets exactly the list it always did', async () => {
    const onePart = await serviceOver(subscription({ secondPart: null, secondRemnawaveId: null })).getForSubscription('user-1', 'sub-1');
    // A row read by a build that does not select the two columns at all.
    const bare = subscription();
    delete bare['secondPart'];
    delete bare['secondRemnawaveId'];
    const before = await serviceOver(bare).getForSubscription('user-1', 'sub-1');

    assert.deepEqual(onePart, before);
    assert.deepEqual(onePart.servers.map((server) => [server.id, server.name]), [['host-de', 'Frankfurt 🇩🇪']]);
    assert.equal(onePart.recommendedServerId, 'host-de');
  });

  it("renders a remark's {{USERNAME}} with the second profile's name, as the app shows it", async () => {
    const panel = {
      ...PANEL,
      hosts: [PANEL.hosts[0], { ...PANEL.hosts[1], remark: 'Moscow {{USERNAME}}' }],
    };

    const answer = await serviceOver(subscription(), panel).getForSubscription('user-1', 'sub-1');

    assert.equal(answer.servers[1].name, 'Обход · Moscow ivan-part2');
  });
});

describe('joining the two lists', () => {
  const row = (id: string, name: string, kind: 'server' | 'separator' = 'server'): SubscriberServerInterface => ({
    id,
    kind,
    name,
    description: null,
    flag: null,
    countryCode: null,
    status: kind === 'separator' ? 'unknown' : 'online',
    uptimeSeconds: null,
    usersOnline: null,
  });

  it('names a second-part server exactly as the merged link names it in the app', () => {
    const [labelled] = withSecondPartServers([], [row('b', 'Germany - 1')], 'Обход');
    const inApp = decodeURIComponent(labelServer('vless://id@host:443#Germany%20-%201', 'Обход').split('#')[1]);

    assert.equal(labelled.name, inApp);
    assert.equal(withSecondPartServers([], [row('b', '')], 'Обход')[0].name, 'Обход');
  });

  it('lists a host both parts reach once, as the first part\'s', () => {
    const joined = withSecondPartServers([row('shared', 'Frankfurt')], [row('shared', 'Frankfurt'), row('b', 'Moscow')], 'Обход');

    assert.deepEqual(
      joined.map((server) => [server.id, server.name]),
      [
        ['shared', 'Frankfurt'],
        ['b', 'Обход · Moscow'],
      ],
    );
  });

  it("labels the second part's section header too, and drops one left with no server of its own", () => {
    const kept = withSecondPartServers([row('a', 'Frankfurt')], [row('h', '⬇️ Обход ⬇️', 'separator'), row('b', 'Moscow')], 'Обход');
    assert.deepEqual(kept.map((server) => server.name), ['Frankfurt', 'Обход · ⬇️ Обход ⬇️', 'Обход · Moscow']);

    const emptied = withSecondPartServers([row('a', 'Frankfurt')], [row('h', '⬇️ Обход ⬇️', 'separator'), row('a', 'Frankfurt')], 'Обход');
    assert.deepEqual(emptied.map((server) => server.id), ['a']);
  });
});

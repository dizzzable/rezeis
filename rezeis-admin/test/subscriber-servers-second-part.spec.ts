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

/**
 * The service over the panel above, plus the reads that are about ONE
 * subscriber: `panelCalls` counts the second profile's own state reads, which
 * are the only panel call this screen makes per subscriber.
 */
function serviceOver(
  row: Record<string, unknown> | null,
  panel: typeof PANEL = PANEL,
  options: {
    /** The second profile's status as the panel reports it; `null` = no such profile. */
    readonly secondProfileStatus?: string | null;
    /** The panel cannot answer at all. */
    readonly panelUnavailable?: boolean;
  } = {},
): { readonly service: SubscriberServersService; readonly panelCalls: unknown[] } {
  const panelCalls: unknown[] = [];
  /** One cache for the whole call, as Redis is: the snapshot and the profile state both live in it. */
  const cache = new Map<string, unknown>();
  const service = new SubscriberServersService(
    { subscription: { findFirst: async () => row } } as never,
    {
      getAllHosts: async () => panel.hosts,
      getAllNodes: async () => panel.nodes,
      getInternalSquadDetails: async () => panel.squads,
      getExternalSquadHostOverrides: async () => [],
      getPanelUserOutcome: async (ref: unknown) => {
        panelCalls.push(ref);
        if (options.panelUnavailable === true) return { kind: 'unavailable' };
        if (options.secondProfileStatus === null) return { kind: 'missing' };
        return { kind: 'ok', user: { status: options.secondProfileStatus ?? 'ACTIVE' } };
      },
    } as never,
    {
      get: async (key: string) => (cache.has(key) ? cache.get(key) : null),
      set: async (key: string, value: unknown) => {
        cache.set(key, value);
      },
    } as never,
  );
  return { service, panelCalls };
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

/** The answer `GET .../servers` gives for a subscription, as the cabinet reads it. */
async function listFor(
  row: Record<string, unknown> | null,
  panel: typeof PANEL = PANEL,
  options: Parameters<typeof serviceOver>[2] = {},
) {
  return serviceOver(row, panel, options).service.getForSubscription('user-1', 'sub-1');
}

describe('the server list of a subscription of two parts', () => {
  it("lists its own servers, then the second part's under the part's label", async () => {
    const answer = await listFor(subscription());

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
    const answer = await listFor(subscription());

    assert.equal(answer.recommendedServerId, 'host-de');
  });

  it("recommends the second part's server when none of its own can be", async () => {
    const down = { ...PANEL, nodes: [node({ isConnected: false }), PANEL.nodes[1]] };

    const answer = await listFor(subscription(), down);

    assert.equal(answer.recommendedServerId, 'host-bypass');
  });

  it("does not list the second part's servers before its profile exists", async () => {
    // Until the sync has created the second profile the merged link carries
    // the first part alone.
    const answer = await listFor(subscription({ secondRemnawaveId: null }));

    assert.deepEqual(answer.servers.map((server) => server.id), ['host-de']);
  });

  it("lists the second part's servers for a subscription whose own squads are empty", async () => {
    const answer = await listFor(subscription({ internalSquads: [] }));

    assert.deepEqual(answer.servers.map((server) => server.name), ['Обход · Moscow 🇷🇺']);
  });

  it('a subscription of one part gets exactly the list it always did', async () => {
    const onePart = await listFor(subscription({ secondPart: null, secondRemnawaveId: null }));
    // A row read by a build that does not select the two columns at all.
    const bare = subscription();
    delete bare['secondPart'];
    delete bare['secondRemnawaveId'];
    const before = await listFor(bare);

    assert.deepEqual(onePart, before);
    assert.deepEqual(onePart.servers.map((server) => [server.id, server.name]), [['host-de', 'Frankfurt 🇩🇪']]);
    assert.equal(onePart.recommendedServerId, 'host-de');
  });

  it("renders a remark's {{USERNAME}} with the second profile's name, as the app shows it", async () => {
    const panel = {
      ...PANEL,
      hosts: [PANEL.hosts[0], { ...PANEL.hosts[1], remark: 'Moscow {{USERNAME}}' }],
    };

    const answer = await listFor(subscription(), panel);

    assert.equal(answer.servers[1].name, 'Обход · Moscow ivan-part2');
  });

  // The owner, 29.11: «LIMITED» on the second profile means its traffic is
  // spent and Remnawave refuses it — the servers are in the merged link, and
  // the app will try them and fail. The globe must not offer them as places to
  // use while that is true.
  it('leaves the second part out while its profile is LIMITED, and offers its own as before', async () => {
    const answer = await listFor(subscription(), PANEL, { secondProfileStatus: 'LIMITED' });

    assert.deepEqual(answer.servers.map((server) => server.id), ['host-de']);
    // The rows are untouched: nothing marks them, nothing new is on them.
    assert.deepEqual(Object.keys(answer.servers[0]).sort(), [
      'countryCode',
      'description',
      'flag',
      'id',
      'kind',
      'name',
      'status',
      'uptimeSeconds',
      'usersOnline',
    ]);
    assert.equal(answer.recommendedServerId, 'host-de');
  });

  it('recommends nothing rather than a limited second-part server when none of its own is up', async () => {
    const down = { ...PANEL, nodes: [node({ isConnected: false }), PANEL.nodes[1]] };

    const answer = await listFor(subscription(), down, { secondProfileStatus: 'LIMITED' });

    assert.deepEqual(answer.servers.map((server) => server.id), ['host-de']);
    assert.equal(answer.recommendedServerId, null);
  });

  it('lists the second part again as soon as the profile is not limited', async () => {
    for (const status of ['ACTIVE', 'DISABLED', 'EXPIRED']) {
      const answer = await listFor(subscription(), PANEL, { secondProfileStatus: status });
      assert.deepEqual(
        answer.servers.map((server) => server.id),
        ['host-de', 'host-bypass'],
        status,
      );
    }
  });

  it('hides nothing on a panel that cannot answer, and nothing when the profile is gone', async () => {
    // Fail open: an unanswered question must not take away places that may be
    // working. The second part is not marked limited by anything but the
    // panel's own LIMITED — a missing profile is the sync's business.
    for (const options of [{ panelUnavailable: true }, { secondProfileStatus: null }]) {
      const answer = await listFor(subscription(), PANEL, options);
      assert.deepEqual(
        answer.servers.map((server) => server.id),
        ['host-de', 'host-bypass'],
        JSON.stringify(options),
      );
    }
  });

  it('asks the panel for that state once per cache window — and never for a subscription of one part', async () => {
    const twoParts = serviceOver(subscription());
    await twoParts.service.getForSubscription('user-1', 'sub-1');
    await twoParts.service.getForSubscription('user-1', 'sub-1');
    assert.deepEqual(twoParts.panelCalls, ['77'], 'one read of the second profile, then the cache answers');

    const onePart = serviceOver(subscription({ secondPart: null, secondRemnawaveId: null }));
    await onePart.service.getForSubscription('user-1', 'sub-1');
    // The screen a subscription of one part has always had: not one call more.
    assert.deepEqual(onePart.panelCalls, []);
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

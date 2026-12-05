import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { of } from 'rxjs';

import { BadRequestException } from '@nestjs/common';

import { EVENT_TYPES } from '../src/common/services/system-events.service';
import {
  RemnawaveApiService,
  type RemnawaveDropConnectionsInput,
} from '../src/modules/remnawave/services/remnawave-api.service';
import { supportsSnippetSync } from '../src/modules/remnawave/services/remnawave-version.service';
import { forwardedWebhookEvent } from '../src/modules/remnawave/services/remnawave-webhook.service';
import { SubscriberServersService } from '../src/modules/remnawave/services/subscriber-servers.service';

/**
 * The write half of the Remnawave admin surface this wave added.
 *
 * Every case is about a distinction the old read-only screen could not make:
 *   • the panel's update verbs REPLACE (A1/D4) — a snippet's entries, a page's
 *     config and a host's tag list are the WHOLE value, so the adapter must
 *     send exactly what the operator confirmed;
 *   • a catalog name and a panel uuid are checked BEFORE a request, so a typo
 *     is a named 400 instead of "integration unavailable" (A1/D4);
 *   • snippet sync does not exist before panel 3.2.3 (A3);
 *   • a panel profile that belongs to no subscription previews an EMPTY list,
 *     not a failed lookup (C2);
 *   • the panel events that were stored but never forwarded now have a card
 *     (D6).
 */

interface Call {
  readonly method: string;
  readonly url: string;
  readonly data?: unknown;
}

const CONFIG = { host: 'remnawave', port: 3000, token: 'secret', webhookSecret: 'whsec' };

const UUID = '0f1f8a2e-1111-4c2b-9a3d-0b6b1f2c3d4e';
const INBOUND = '1a2b3c4d-1111-4222-8333-444455556666';

function serviceOver(routes: (input: Call) => unknown = () => ({ response: {} })): {
  service: RemnawaveApiService;
  calls: Call[];
} {
  const calls: Call[] = [];
  const service = new RemnawaveApiService(
    {
      request: (input: { readonly method?: string; readonly url: string; readonly data?: unknown }) => {
        const call: Call = {
          method: (input.method ?? 'get').toLowerCase(),
          url: input.url,
          data: input.data,
        };
        calls.push(call);
        return of({ data: routes(call) });
      },
    } as never,
    CONFIG,
  );
  return { service, calls };
}

describe('A1 — snippets are editable, and a snippet is replaced whole', () => {
  it('creates a snippet with its name and entries', async () => {
    const { service, calls } = serviceOver();
    const entries = [{ type: 'vless', tag: 'one' }];

    await service.createSnippet('my/snippet', entries);

    assert.deepStrictEqual(calls.map((call) => `${call.method} ${call.url}`), [
      'post /api/snippets/',
    ]);
    assert.deepStrictEqual(calls[0]?.data, { name: 'my/snippet', snippet: entries });
  });

  it('updates by sending the WHOLE entries array', async () => {
    const { service, calls } = serviceOver();

    await service.updateSnippet('one', [{ tag: 'a' }, { tag: 'b' }]);

    assert.equal(calls[0]?.method, 'patch');
    assert.deepStrictEqual(calls[0]?.data, { name: 'one', snippet: [{ tag: 'a' }, { tag: 'b' }] });
  });

  it('deletes by name, in the body', async () => {
    const { service, calls } = serviceOver();

    await service.deleteSnippet('one');

    assert.equal(calls[0]?.method, 'delete');
    assert.equal(calls[0]?.url, '/api/snippets/');
    assert.deepStrictEqual(calls[0]?.data, { name: 'one' });
  });

  it('refuses a bad name or a non-array snippet before spending a request', async () => {
    const { service, calls } = serviceOver();

    await assert.rejects(() => service.createSnippet('bad name!', []), BadRequestException);
    await assert.rejects(
      () => service.createSnippet('ok', { not: 'an array' }),
      BadRequestException,
    );
    assert.deepStrictEqual(calls, []);
  });
});

describe('A1 — config profiles and public pages', () => {
  it('creates a profile with its opaque config', async () => {
    const { service, calls } = serviceOver();
    const config = { inbounds: [] };

    await service.createConfigProfile('Main', config);

    assert.deepStrictEqual(calls[0], { method: 'post', url: '/api/config-profiles/', data: { name: 'Main', config } });
  });

  it('refuses a config that is not a JSON object', async () => {
    const { service, calls } = serviceOver();

    await assert.rejects(() => service.createConfigProfile('Main', []), BadRequestException);
    assert.deepStrictEqual(calls, []);
  });

  it('deletes a profile by its uuid in the path', async () => {
    const { service, calls } = serviceOver();

    await service.deleteConfigProfile(UUID);

    assert.deepStrictEqual(calls.map((call) => `${call.method} ${call.url}`), [
      `delete /api/config-profiles/${UUID}`,
    ]);
  });

  it('refuses an id that is not a uuid, under every write', async () => {
    const { service, calls } = serviceOver();

    await assert.rejects(() => service.deleteConfigProfile('nope'), BadRequestException);
    await assert.rejects(() => service.deleteSubscriptionPageConfig('../x'), BadRequestException);
    await assert.rejects(() => service.deleteNode('/api/users/1'), BadRequestException);
    assert.deepStrictEqual(calls, []);
  });

  it('updates a page name and config', async () => {
    const { service, calls } = serviceOver();

    await service.updateSubscriptionPageConfig(UUID, { name: 'Landing', config: { logo: 'x' } });

    assert.deepStrictEqual(calls[0], {
      method: 'patch',
      url: '/api/subscription-page-configs/',
      data: { uuid: UUID, name: 'Landing', config: { logo: 'x' } },
    });
  });

  it('refuses an update that would change nothing', async () => {
    const { service, calls } = serviceOver();

    await assert.rejects(
      () => service.updateConfigProfile(UUID, {}),
      BadRequestException,
    );
    assert.deepStrictEqual(calls, []);
  });

  it('renames a template, and never sends its body', async () => {
    const { service, calls } = serviceOver();

    await service.renameSubscriptionTemplate(UUID, 'Clash main');

    assert.deepStrictEqual(calls[0], {
      method: 'patch',
      url: '/api/subscription-templates/',
      data: { uuid: UUID, name: 'Clash main' },
    });
  });
});

describe('A3 — snippet sync is panel 3.2.3 and newer', () => {
  it('is refused on the panel that does not serve it', () => {
    assert.equal(supportsSnippetSync({ major: 3, minor: 2, patch: 1 }), false);
    assert.equal(supportsSnippetSync({ major: 2, minor: 8, patch: 0 }), false);
    assert.equal(supportsSnippetSync({ major: null, minor: null, patch: null }), false);
  });

  it('is offered from 3.2.3 on, including later minors', () => {
    assert.equal(supportsSnippetSync({ major: 3, minor: 2, patch: 3 }), true);
    assert.equal(supportsSnippetSync({ major: 3, minor: 4, patch: 4 }), true);
    assert.equal(supportsSnippetSync({ major: 3, minor: 3, patch: 0 }), true);
  });

  it('posts to the sync route once the controller has allowed it', async () => {
    const { service, calls } = serviceOver();

    await service.syncSnippets();

    assert.deepStrictEqual(calls.map((call) => `${call.method} ${call.url}`), [
      'post /api/snippets/actions/sync',
    ]);
  });
});

describe('D4 — nodes, hosts and squads are editable', () => {
  it('creates a node bound to a profile and its inbounds', async () => {
    const { service, calls } = serviceOver();

    await service.createNode({
      name: 'DE 01',
      address: 'node.example',
      port: 2222,
      countryCode: 'de',
      configProfileUuid: UUID,
      activeInbounds: [INBOUND],
      tags: [],
    });

    assert.equal(calls[0]?.method, 'post');
    assert.equal(calls[0]?.url, '/api/nodes/');
    assert.deepStrictEqual(calls[0]?.data, {
      name: 'DE 01',
      address: 'node.example',
      countryCode: 'DE',
      configProfile: { activeConfigProfileUuid: UUID, activeInbounds: [INBOUND] },
      port: 2222,
      tags: [],
    });
  });

  it('refuses an inbound that is not a uuid before spending a request', async () => {
    const { service, calls } = serviceOver();

    await assert.rejects(
      () =>
        service.createNode({
          name: 'DE 01',
          address: 'node.example',
          configProfileUuid: UUID,
          activeInbounds: ['inbound-1'],
        }),
      BadRequestException,
    );
    assert.deepStrictEqual(calls, []);
  });

  it('edits only the fields it was given, and leaves the profile alone', async () => {
    const { service, calls } = serviceOver();

    await service.updateNode(UUID, { name: 'DE 02', tags: ['PREMIUM'] });

    assert.deepStrictEqual(calls[0], {
      method: 'patch',
      url: '/api/nodes/',
      data: { uuid: UUID, name: 'DE 02', tags: ['PREMIUM'] },
    });
  });

  it('creates a host on one inbound and lets a hidden flag ride along', async () => {
    const { service, calls } = serviceOver();

    await service.createHost({
      remark: 'DE 01',
      address: 'sub.example',
      port: 443,
      configProfileUuid: UUID,
      configProfileInboundUuid: INBOUND,
      tags: ['PREMIUM'],
      isHidden: true,
    });

    assert.deepStrictEqual(calls[0]?.data, {
      inbound: { configProfileUuid: UUID, configProfileInboundUuid: INBOUND },
      remark: 'DE 01',
      address: 'sub.example',
      port: 443,
      tags: ['PREMIUM'],
      isHidden: true,
    });
  });

  it('replaces a host tag list whole — the panel does not merge it', async () => {
    const { service, calls } = serviceOver();

    await service.updateHost(UUID, { tags: ['A', 'B'] });

    assert.deepStrictEqual(calls[0]?.data, { uuid: UUID, tags: ['A', 'B'] });
  });

  it('refuses a tag the panel would reject, before sending', async () => {
    const { service, calls } = serviceOver();

    await assert.rejects(() => service.updateHost(UUID, { tags: ['lower-case'] }), BadRequestException);
    await assert.rejects(
      () => service.updateHost(UUID, { tags: Array.from({ length: 11 }, (_, i) => `T${i}`) }),
      BadRequestException,
    );
    assert.deepStrictEqual(calls, []);
  });

  it('creates and renames both squad families', async () => {
    const { service, calls } = serviceOver();

    await service.createInternalSquad('Main', [INBOUND]);
    await service.updateInternalSquad(UUID, { name: 'Main 2' });
    await service.createExternalSquad('Overrides');
    await service.renameExternalSquad(UUID, 'Overrides 2');
    await service.deleteInternalSquad(UUID);
    await service.deleteExternalSquad(UUID);

    assert.deepStrictEqual(calls.map((call) => `${call.method} ${call.url}`), [
      'post /api/internal-squads/',
      'patch /api/internal-squads/',
      'post /api/external-squads/',
      'patch /api/external-squads/',
      `delete /api/internal-squads/${UUID}`,
      `delete /api/external-squads/${UUID}`,
    ]);
    assert.deepStrictEqual(calls[0]?.data, { name: 'Main', inbounds: [INBOUND] });
    assert.deepStrictEqual(calls[2]?.data, { name: 'Overrides' });
  });
});

describe('C2 — the subscriber preview is the cabinet service, addressed by panel id', () => {
  it('answers an empty list for a non-numeric profile id, with no lookup at all', async () => {
    let looked = 0;
    const service = new SubscriberServersService(
      {
        subscription: {
          findFirst: async () => {
            looked += 1;
            return null;
          },
        },
      } as never,
      {} as never,
      {} as never,
    );

    assert.deepStrictEqual(await service.getForPanelProfile('abc'), {
      servers: [],
      recommendedServerId: null,
    });
    assert.equal(looked, 0);
  });

  it('joins the panel id to the subscription and asks the same service the cabinet uses', async () => {
    const calls: string[] = [];
    const service = new SubscriberServersService(
      {
        subscription: {
          findFirst: async (query: { where: Record<string, unknown> }) => {
            calls.push(JSON.stringify(query.where));
            return { id: 'sub-1', userId: 'user-1' };
          },
        },
      } as never,
      {} as never,
      {} as never,
    );
    const delegated: string[] = [];
    service.getForSubscription = async (userId: string, subscriptionId: string) => {
      delegated.push(`${userId}:${subscriptionId}`);
      return { servers: [], recommendedServerId: null };
    };

    await service.getForPanelProfile('77');

    assert.equal(calls.length, 1);
    assert.match(calls[0] ?? '', /"remnawaveId":"77"/);
    assert.match(calls[0] ?? '', /"secondRemnawaveId":"77"/);
    assert.deepStrictEqual(delegated, ['user-1:sub-1']);
  });
});

describe('D6 — the panel events the feed already labelled now reach the bus', () => {
  const EXPECTED: ReadonlyArray<readonly [string, string]> = [
    ['node.deleted', EVENT_TYPES.NODE_DELETED],
    ['service.login_attempt_failed', EVENT_TYPES.REMNAWAVE_PANEL_LOGIN_FAILED],
    ['service.login_attempt_success', EVENT_TYPES.REMNAWAVE_PANEL_LOGIN_SUCCESS],
    ['service.api_token_created', EVENT_TYPES.REMNAWAVE_API_TOKEN_CREATED],
    ['service.api_token_deleted', EVENT_TYPES.REMNAWAVE_API_TOKEN_DELETED],
    ['crm.infra_billing_node_payment_in_7_days', EVENT_TYPES.CRM_INFRA_BILLING_NODE_PAYMENT_IN_7_DAYS],
    ['crm.infra_billing_node_payment_in_48hrs', EVENT_TYPES.CRM_INFRA_BILLING_NODE_PAYMENT_IN_48HRS],
    ['crm.infra_billing_node_payment_in_24hrs', EVENT_TYPES.CRM_INFRA_BILLING_NODE_PAYMENT_IN_24HRS],
    ['crm.infra_billing_node_payment_due_today', EVENT_TYPES.CRM_INFRA_BILLING_NODE_PAYMENT_DUE_TODAY],
    ['crm.infra_billing_node_payment_overdue_24hrs', EVENT_TYPES.CRM_INFRA_BILLING_NODE_PAYMENT_OVERDUE_24HRS],
    ['crm.infra_billing_node_payment_overdue_48hrs', EVENT_TYPES.CRM_INFRA_BILLING_NODE_PAYMENT_OVERDUE_48HRS],
    ['crm.infra_billing_node_payment_overdue_7_days', EVENT_TYPES.CRM_INFRA_BILLING_NODE_PAYMENT_OVERDUE_7_DAYS],
    ['torrent_blocker.report', EVENT_TYPES.TORRENT_BLOCKER_REPORT],
    ['user_hwid_devices.added', EVENT_TYPES.USER_HWID_DEVICE_ADDED],
    ['user_hwid_devices.deleted', EVENT_TYPES.USER_HWID_DEVICE_DELETED],
  ];

  for (const [wire, expected] of EXPECTED) {
    it(`forwards ${wire} under a registered type`, () => {
      const mapped = forwardedWebhookEvent(wire);

      assert.notEqual(mapped, undefined, `${wire} is not in the forwarded map`);
      assert.equal(mapped?.type, expected);
      assert.ok(
        Object.values(EVENT_TYPES).includes(mapped?.type as never),
        `${mapped?.type} is not in EVENT_TYPES`,
      );
    });
  }

  it('leaves the noisy events unmapped, so the firehose stays quiet', () => {
    assert.equal(forwardedWebhookEvent('user.online'), undefined);
    assert.equal(forwardedWebhookEvent('user.created'), undefined);
  });
});

// A type reference kept honest by the compiler: the adapter's drop route input
// is exported and used by the controller.
const dropInput: RemnawaveDropConnectionsInput = {
  // The adapter names the two ways to drop by `ipAddresses` / `userUuids` —
  // numeric panel ids are not one of them, and this reference exists to keep
  // that honest.
  dropBy: { by: 'userUuids', userUuids: ['uuid-1'] },
  targetNodes: { target: 'allNodes' },
};
void dropInput;

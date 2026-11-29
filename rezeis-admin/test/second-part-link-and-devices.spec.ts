import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ServiceUnavailableException } from '@nestjs/common';

import { EVENT_TYPES, SystemEventsService } from '../src/common/services/system-events.service';
import { InternalUserDevicesController } from '../src/modules/internal-user/controllers/internal-user-devices.controller';
import {
  strictNotFound,
  strictOk,
  strictUnavailable,
  type RemnawaveStrictOutcome,
} from '../src/modules/remnawave/interfaces/remnawave-strict-outcome.interface';
import type { PanelUserRef } from '../src/modules/remnawave/services/panel-user-address';
import { RemnawaveApiService } from '../src/modules/remnawave/services/remnawave-api.service';
import {
  removeDeviceFromSecondPanelProfile,
  secondPanelProfileRef,
} from '../src/modules/remnawave/services/second-panel-profile';

/**
 * A subscription of two parts in the cabinet's link and device endpoints.
 *
 * The customer holds ONE link, `/sub/m/<token>`, and sees ONE device list, the
 * first profile's. So resetting the link has three things to rotate — the
 * first profile's link, the second's, and the token — and removing a device
 * has two profiles to unbind it from. What a subscription of one part does is
 * `internal-user-subscription-devices.service.spec.ts`'s, and must not change.
 */

const FIRST_ID = '4471';
const SECOND_ID = '4472';
const OLD_TOKEN = 'old-merged-token';
const NEW_FIRST_URL = 'https://remnawave.example/sub/first-new';
const NEW_SECOND_URL = 'https://remnawave.example/sub/second-new';

function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'subscription-1',
    userId: 'user-1',
    remnawaveId: FIRST_ID,
    remnawavePanelId: 4471,
    remnawavePanelUsername: 'rz_bob_1',
    configUrl: 'https://remnawave.example/sub/first-old',
    planSnapshot: { name: 'Two parts' },
    secondRemnawaveId: SECOND_ID,
    secondConfigUrl: 'https://remnawave.example/sub/second-old',
    mergedLinkToken: OLD_TOKEN,
    ...overrides,
  };
}

/** A row of one part, as it was before plans had a second one. */
function onePartRow(): Record<string, unknown> {
  return row({ secondRemnawaveId: null, secondConfigUrl: null, mergedLinkToken: null });
}

type Fail = 'throw';

interface PanelScript {
  /** Per profile id: the URL the revoke answers, `null` for none, or a throw. */
  readonly revoke?: Readonly<Record<string, string | null | Fail>>;
  /** Profile ids whose device wipe throws. */
  readonly wipeFails?: readonly string[];
  /** The strict single-device delete on the second profile. */
  readonly strictDelete?: RemnawaveStrictOutcome<{ readonly total: number }> | Fail;
}

interface Harness {
  readonly controller: InternalUserDevicesController;
  /** Panel calls and local writes, in the order they happened. */
  readonly trace: string[];
  readonly writes: Array<Record<string, unknown>>;
  readonly events: Array<{ severity: string; type: string; message: string; metadata: Record<string, unknown> }>;
}

const refId = (ref: PanelUserRef): string => (typeof ref === 'string' ? ref : ref.remnawaveId);

function harness(options: {
  readonly subscription: Record<string, unknown>;
  readonly panel?: PanelScript;
  /** Fails the write whose data carries this key. */
  readonly failWriteOf?: 'configUrl' | 'secondConfigUrl';
}): Harness {
  const trace: string[] = [];
  const writes: Array<Record<string, unknown>> = [];
  const events: Harness['events'] = [];
  const panel = options.panel ?? {};
  const prisma = {
    user: {
      findUnique: async (args: { readonly select?: Record<string, unknown> }) =>
        args.select !== undefined && 'telegramId' in args.select
          ? { telegramId: 123456789n, username: 'bob', name: 'Bob' }
          : { id: 'user-1' },
    },
    subscription: {
      findFirst: async () => options.subscription,
      update: async (args: { readonly data: Record<string, unknown> }) => {
        const key = 'secondConfigUrl' in args.data ? 'secondConfigUrl' : 'configUrl';
        trace.push(`persist:${key === 'configUrl' ? 'first' : 'second'}`);
        if (options.failWriteOf === key) throw new Error('database write failed');
        writes.push(args.data);
        return null;
      },
    },
  };
  const api = {
    regeneratePanelUserSubscription: async (ref: PanelUserRef) => {
      const id = refId(ref);
      trace.push(`regenerate:${id}`);
      const answer = panel.revoke?.[id];
      if (answer === 'throw') throw new ServiceUnavailableException('Remnawave integration is unavailable');
      return { subscriptionUrl: answer === undefined ? (id === FIRST_ID ? NEW_FIRST_URL : NEW_SECOND_URL) : answer };
    },
    deleteAllPanelUserDevices: async (ref: PanelUserRef) => {
      const id = refId(ref);
      trace.push(`delete-all:${id}`);
      if (panel.wipeFails?.includes(id) === true) throw new ServiceUnavailableException('unavailable');
      return { total: 0 };
    },
    deletePanelUserDevice: async (ref: PanelUserRef, hwid: string) => {
      trace.push(`delete:${refId(ref)}:${hwid}`);
      return { total: 2 };
    },
    strictDeleteUserDevice: async (ref: PanelUserRef, hwid: string) => {
      // The second profile is named by its bare numeric id, never an identity object.
      assert.equal(typeof ref, 'string');
      trace.push(`strict-delete:${refId(ref)}:${hwid}`);
      if (panel.strictDelete === 'throw') throw new Error('socket hang up');
      return panel.strictDelete ?? strictOk({ total: 1 });
    },
  };
  const record = (severity: string) => (type: string, _category: string, message: string, metadata: Record<string, unknown>) => {
    events.push({ severity, type, message, metadata });
  };
  const controller = new InternalUserDevicesController(
    prisma as never,
    api as unknown as RemnawaveApiService,
    { info: record('INFO'), error: record('ERROR') } as unknown as SystemEventsService,
  );
  return { controller, trace, writes, events };
}

const regenerate = (h: Harness) => h.controller.regenerateSubscription('123456789', 'subscription-1');

describe('resetting the link of a subscription of two parts', () => {
  it('rotates both profiles and replaces the merged token, the token with the first link', async () => {
    const h = harness({ subscription: row() });

    const answer = await regenerate(h);

    // The first link and the token are one write, made before the second
    // profile is touched; both profiles' devices go last.
    assert.deepStrictEqual(h.trace, [
      `regenerate:${FIRST_ID}`,
      'persist:first',
      `regenerate:${SECOND_ID}`,
      'persist:second',
      `delete-all:${FIRST_ID}`,
      `delete-all:${SECOND_ID}`,
    ]);
    const token = h.writes[0]?.['mergedLinkToken'];
    assert.deepStrictEqual(h.writes, [
      { configUrl: NEW_FIRST_URL, mergedLinkToken: token },
      { secondConfigUrl: NEW_SECOND_URL },
    ]);
    // A fresh token of the shape the first one was minted with, not the old one.
    assert.match(String(token), /^[A-Za-z0-9_-]{32}$/);
    assert.notEqual(token, OLD_TOKEN);
    assert.deepStrictEqual(answer, {
      regenerated: true,
      url: NEW_FIRST_URL,
      devicesCleared: true,
      secondPartLinkRotated: true,
      mergedLinkToken: token,
    });
    assert.deepStrictEqual(h.events, [
      {
        severity: 'INFO',
        type: EVENT_TYPES.SUBSCRIPTION_DEVICE_REVOKED,
        message: 'Subscription link regenerated by user (all devices revoked)',
        metadata: {
          userId: 'user-1',
          subscriptionId: 'subscription-1',
          planName: 'Two parts',
          remnawaveId: FIRST_ID,
          devicesCleared: true,
          secondPartLinkRotated: true,
        },
      },
    ]);
  });

  it('never hands out the same token twice', async () => {
    const tokens = new Set<unknown>();
    for (let run = 0; run < 5; run += 1) {
      const h = harness({ subscription: row() });
      tokens.add((await regenerate(h)).mergedLinkToken);
    }
    assert.equal(tokens.size, 5);
  });

  it('still rotates the first link and the token when the second profile cannot be rotated', async () => {
    const h = harness({ subscription: row(), panel: { revoke: { [SECOND_ID]: 'throw' } } });

    const answer = await regenerate(h);

    // Not a failed regeneration: the first link works and the old address is dead.
    assert.equal(answer.regenerated, true);
    assert.equal(answer.url, NEW_FIRST_URL);
    assert.equal(answer.secondPartLinkRotated, false);
    assert.equal(h.writes.length, 1, 'the second link is not rewritten with a guess');
    assert.equal(h.writes[0]?.['configUrl'], NEW_FIRST_URL);
    assert.notEqual(h.writes[0]?.['mergedLinkToken'], OLD_TOKEN);
    // The saved second link still stands, so the new address is the customer's link.
    assert.equal(answer.mergedLinkToken, h.writes[0]?.['mergedLinkToken']);
    // Both profiles' devices are still wiped.
    assert.deepStrictEqual(h.trace.slice(-2), [`delete-all:${FIRST_ID}`, `delete-all:${SECOND_ID}`]);
    // The operator is told, on the same card, in their language.
    assert.equal(h.events.length, 1);
    assert.equal(
      h.events[0]?.message,
      `Subscription link regenerated by user (all devices revoked) — the second part's link was NOT rotated`,
    );
    assert.equal(h.events[0]?.metadata['secondPartLinkRotated'], false);
    assert.match(String(h.events[0]?.metadata['note']), /Ссылка второй части тарифа не сброшена/);
  });

  it('reports a second link the panel rotated without returning, and one that could not be stored', async () => {
    const lost = [
      harness({ subscription: row(), panel: { revoke: { [SECOND_ID]: null } } }),
      harness({ subscription: row(), failWriteOf: 'secondConfigUrl' }),
    ];
    for (const h of lost) {
      const answer = await regenerate(h);

      assert.equal(answer.regenerated, true);
      assert.equal(answer.secondPartLinkRotated, false);
      assert.deepStrictEqual(Object.keys(h.writes[0] ?? {}).sort(), ['configUrl', 'mergedLinkToken']);
      assert.equal(h.writes.length, 1);
      assert.equal(h.events.length, 1);
      assert.equal(h.events[0]?.severity, 'INFO');
      assert.match(String(h.events[0]?.metadata['note']), /«Синхронизировать все»/);
    }
  });

  it('reports uncleared devices when the second profile keeps its own', async () => {
    const h = harness({ subscription: row(), panel: { wipeFails: [SECOND_ID] } });

    const answer = await regenerate(h);

    assert.equal(answer.devicesCleared, false);
    assert.equal(answer.secondPartLinkRotated, true);
    assert.equal(
      h.events[0]?.message,
      'Subscription link regenerated by user (devices NOT cleared — panel refused)',
    );
  });

  it('does not touch the second profile once the first link could not be stored', async () => {
    const h = harness({ subscription: row(), failWriteOf: 'configUrl' });

    await assert.rejects(() => regenerate(h), /database write failed/);

    assert.deepStrictEqual(h.trace, [`regenerate:${FIRST_ID}`, 'persist:first']);
    assert.deepStrictEqual(h.events.map((event) => event.severity), ['ERROR']);
  });

  it('replaces the token even when the panel rotated the first link without returning it', async () => {
    // The reset fails loudly, as for one part. But the repair of that state is a
    // panel sync that writes the new first link down — and with the old token
    // standing, the address the customer revoked would answer again.
    const h = harness({ subscription: row(), panel: { revoke: { [FIRST_ID]: null } } });

    await assert.rejects(() => regenerate(h), /did not return the new one/);

    assert.equal(h.writes.length, 1);
    assert.deepStrictEqual(Object.keys(h.writes[0] ?? {}), ['mergedLinkToken']);
    assert.notEqual(h.writes[0]?.['mergedLinkToken'], OLD_TOKEN);
    // Nothing else is touched once the first link is lost.
    assert.equal(h.trace.includes(`regenerate:${SECOND_ID}`), false);
    assert.deepStrictEqual(h.events.map((event) => event.severity), ['ERROR']);
  });

  it('replaces a token whose second profile is not linked now, and answers as for one part', async () => {
    // The token outlives the second profile (a plan that lost its second part,
    // a profile the panel lost): the address still answers with the first part.
    const h = harness({ subscription: row({ secondRemnawaveId: null, secondConfigUrl: null }) });

    const answer = await regenerate(h);

    assert.deepStrictEqual(h.trace, [`regenerate:${FIRST_ID}`, 'persist:first', `delete-all:${FIRST_ID}`]);
    assert.notEqual(h.writes[0]?.['mergedLinkToken'], OLD_TOKEN);
    assert.match(String(h.writes[0]?.['mergedLinkToken']), /^[A-Za-z0-9_-]{32}$/);
    // No second link to merge, so the token is not the customer's link.
    assert.deepStrictEqual(answer, { regenerated: true, url: NEW_FIRST_URL, devicesCleared: true });
  });

  it('leaves a subscription of one part exactly as it was', async () => {
    const h = harness({ subscription: onePartRow() });

    const answer = await regenerate(h);

    assert.deepStrictEqual(h.trace, [`regenerate:${FIRST_ID}`, 'persist:first', `delete-all:${FIRST_ID}`]);
    assert.deepStrictEqual(h.writes, [{ configUrl: NEW_FIRST_URL }]);
    assert.deepStrictEqual(answer, { regenerated: true, url: NEW_FIRST_URL, devicesCleared: true });
    assert.deepStrictEqual(Object.keys(h.events[0]?.metadata ?? {}).sort(), [
      'devicesCleared',
      'planName',
      'remnawaveId',
      'subscriptionId',
      'userId',
    ]);
  });
});

describe('removing a device of a subscription of two parts', () => {
  it('unbinds it from the second profile after the first, and answers with the first list', async () => {
    const h = harness({ subscription: row() });

    const answer = await h.controller.deleteSubscriptionDevice('123456789', 'subscription-1', 'hwid-1');

    assert.deepStrictEqual(h.trace, [`delete:${FIRST_ID}:hwid-1`, `strict-delete:${SECOND_ID}:hwid-1`]);
    // The list the customer sees is the first profile's; so is the count.
    assert.deepStrictEqual(answer, { revoked: true, remainingDevices: 2 });
    assert.equal(h.events[0]?.metadata['remainingDevices'], 2);
  });

  it('does the same for the current subscription', async () => {
    const h = harness({ subscription: row() });

    const answer = await h.controller.deleteDevice('123456789', 'hwid-1');

    assert.deepStrictEqual(h.trace, [`delete:${FIRST_ID}:hwid-1`, `strict-delete:${SECOND_ID}:hwid-1`]);
    assert.deepStrictEqual(answer, { revoked: true, remainingDevices: 2 });
  });

  it('removes the device even when the second profile never had it, is down, or the call blows up', async () => {
    const answers: ReadonlyArray<PanelScript['strictDelete']> = [strictNotFound(), strictUnavailable(), 'throw'];
    for (const strictDelete of answers) {
      const h = harness({ subscription: row(), panel: { strictDelete } });

      const answer = await h.controller.deleteSubscriptionDevice('123456789', 'subscription-1', 'hwid-1');

      assert.deepStrictEqual(answer, { revoked: true, remainingDevices: 2 });
      assert.equal(h.events.length, 1, 'the removal is still announced');
    }
  });

  it('asks nothing of a second profile for a subscription of one part', async () => {
    const h = harness({ subscription: onePartRow() });

    await h.controller.deleteSubscriptionDevice('123456789', 'subscription-1', 'hwid-1');
    await h.controller.deleteDevice('123456789', 'hwid-1');

    assert.deepStrictEqual(h.trace, [`delete:${FIRST_ID}:hwid-1`, `delete:${FIRST_ID}:hwid-1`]);
  });
});

describe('naming the second profile', () => {
  it('is the bare numeric id, and nothing else is a reference', () => {
    assert.equal(secondPanelProfileRef({ secondRemnawaveId: '4472' }), '4472');
    for (const secondRemnawaveId of [null, undefined, '', 'f47ac10b-58cc-4372-a567-0e02b2c3d479', '44 72', '-1']) {
      assert.equal(secondPanelProfileRef({ secondRemnawaveId }), null, String(secondRemnawaveId));
    }
    assert.equal(secondPanelProfileRef(null), null);
    assert.equal(secondPanelProfileRef({}), null);
  });

  it('tells a freed or never-taken slot from one that is still taken', async () => {
    const removal = (outcome: RemnawaveStrictOutcome<{ readonly total: number }>) =>
      removeDeviceFromSecondPanelProfile(
        { strictDeleteUserDevice: async () => outcome },
        { secondRemnawaveId: '4472' },
        'hwid-1',
      );

    assert.equal(await removal(strictOk({ total: 0 })), null);
    assert.equal(await removal(strictNotFound()), null);
    assert.equal(await removal(strictUnavailable()), 'unavailable');
    // No second profile: the panel is not asked at all.
    assert.equal(
      await removeDeviceFromSecondPanelProfile(
        {
          strictDeleteUserDevice: async () => {
            throw new Error('must not be called');
          },
        },
        { secondRemnawaveId: null },
        'hwid-1',
      ),
      null,
    );
  });
});

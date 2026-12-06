import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { REQUIRE_PERMISSION_KEY } from '../src/modules/rbac/decorators/require-permission.decorator';
import {
  SUBSCRIPTION_REGENERATE_STALE_PANEL_LINK_MESSAGE,
  staleRegenerateRefusalBody,
} from '../src/modules/remnawave/services/stale-panel-link';
import { AdminUserSubscriptionsController } from '../src/modules/users/controllers/admin-user-subscriptions.controller';

/**
 * «ПЕРЕВЫПУСТИТЬ ССЫЛКУ» IN THE USER CARD (completeness Remnawave C1).
 *
 * The button was meant to call `POST /admin/remnawave/users/:panelId/revoke`.
 * That route rotates ONE panel profile and stores nothing: the row kept the
 * dead link, and on a subscription of two parts the merged link the customer
 * holds kept answering. The card's route is the subscription's rotation — the
 * one the cabinet's «Сбросить ссылку» runs — minus the cabinet's device wipe.
 * Remnawave is a fake here; the live panel was not called.
 */

interface Row {
  id: string;
  userId: string;
  status: string;
  remnawaveId: string | null;
  configUrl: string | null;
  remnawavePanelId: number | null;
  remnawavePanelUsername: string | null;
  planSnapshot: Record<string, unknown>;
  secondRemnawaveId: string | null;
  secondConfigUrl: string | null;
  mergedLinkToken: string | null;
}

function harness(overrides: Partial<Row> = {}, panel: { secondFails?: boolean } = {}) {
  const row: Row = {
    id: 'sub-1',
    userId: 'user-1',
    status: 'ACTIVE',
    remnawaveId: '42',
    configUrl: 'https://sub.example/old-first',
    remnawavePanelId: 42,
    remnawavePanelUsername: 'rz_john_sub',
    planSnapshot: { name: 'Pro' },
    secondRemnawaveId: null,
    secondConfigUrl: null,
    mergedLinkToken: null,
    ...overrides,
  };
  const rotated: string[] = [];
  const wiped: string[] = [];
  const writes: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];
  const prisma = {
    subscription: {
      findUnique: async () => ({ ...row }),
      update: async (args: { data: Record<string, unknown> }) => {
        writes.push(args.data);
        Object.assign(row, args.data);
        return row;
      },
    },
    adminAuditLog: {
      create: async (args: { data: Record<string, unknown> }) => {
        audits.push(args.data);
        return args.data;
      },
    },
  };
  const remnawave = {
    regeneratePanelUserSubscription: async (ref: unknown) => {
      const key = typeof ref === 'string' ? ref : (ref as { remnawaveId: string }).remnawaveId;
      if (key === '77' && panel.secondFails === true) throw new Error('panel down');
      rotated.push(key);
      return { subscriptionUrl: `https://sub.example/new-${key}` };
    },
    deleteAllPanelUserDevices: async (ref: unknown) => void wiped.push(String(ref)),
  };
  const events = { info: () => undefined, warn: () => undefined, error: () => undefined };
  const controller = new AdminUserSubscriptionsController(
    prisma as never,
    remnawave as never,
    {} as never,
    events as never,
    {} as never,
    {} as never,
    {} as never,
  );
  const req = { headers: {}, ip: '127.0.0.1', socket: { remoteAddress: '127.0.0.1' } } as never;
  const reissue = () => controller.reissueLink('sub-1', { id: 'admin-7' } as never, req);
  return { reissue, row, rotated, wiped, writes, audits };
}

describe('the operator reissue of a subscription link', () => {
  it('needs both subscriptions:edit and remnawave:edit', () => {
    const required = Reflect.getMetadata(REQUIRE_PERMISSION_KEY, AdminUserSubscriptionsController.prototype.reissueLink);
    assert.deepEqual(required, [
      { resource: 'subscriptions', action: 'edit' },
      { resource: 'remnawave', action: 'edit' },
    ]);
  });

  it('rotates the link, stores the new one, audits it, and wipes no device', async () => {
    const h = harness();
    const answer = await h.reissue();
    assert.deepEqual(answer, { reissued: true });
    assert.deepEqual(h.rotated, ['42']);
    assert.equal(h.row.configUrl, 'https://sub.example/new-42', 'the row holds the live link, not the dead one');
    assert.deepEqual(h.wiped, [], 'the operator asked for a link, not a device wipe');
    assert.equal(h.audits.length, 1);
    assert.equal(h.audits[0]['action'], 'user.subscription.link_reissued');
    // A bearer link never goes into the audit row.
    assert.equal(JSON.stringify(h.audits[0]).includes('https://sub.example/new-42'), false);
  });

  it('on two parts rotates both profiles and the merged link, in the order the cabinet does', async () => {
    const h = harness({ secondRemnawaveId: '77', secondConfigUrl: 'https://sub.example/old-second', mergedLinkToken: 'old-token' });
    const answer = await h.reissue();
    assert.deepEqual(h.rotated, ['42', '77']);
    // The first link and the merged token are ONE write: the old /sub/m/<token> dies with it.
    assert.equal(h.writes[0]?.['configUrl'], 'https://sub.example/new-42');
    assert.equal(typeof h.writes[0]?.['mergedLinkToken'], 'string');
    assert.notEqual(h.writes[0]?.['mergedLinkToken'], 'old-token');
    assert.equal(h.row.secondConfigUrl, 'https://sub.example/new-77');
    assert.equal(answer.secondPartLinkRotated, true);
  });

  it('says so when the second part could not be rotated, with the operator’s next step', async () => {
    const h = harness(
      { secondRemnawaveId: '77', secondConfigUrl: 'https://sub.example/old-second', mergedLinkToken: 'old-token' },
      { secondFails: true },
    );
    const answer = await h.reissue();
    assert.equal(answer.secondPartLinkRotated, false);
    assert.match(String(answer.secondPartNote), /нажмите «Перевыпустить ссылку» ещё раз/);
    assert.equal(h.row.configUrl, 'https://sub.example/new-42', 'the first link is rotated and stored all the same');
  });

  it('refuses a deleted subscription and a subscription without a profile, rotating nothing', async () => {
    const deleted = harness({ status: 'DELETED' });
    await assert.rejects(() => deleted.reissue(), /Subscription not found/);
    assert.deepEqual(deleted.rotated, []);
    const unlinked = harness({ remnawaveId: null });
    await assert.rejects(() => unlinked.reissue(), /No subscription with a Remnawave profile/);
    assert.deepEqual(unlinked.rotated, []);
  });

  it('refuses a stale identity before the panel is called, in the operator’s words', async () => {
    const h = harness({ remnawaveId: '3f2a9c1e-0000-4000-8000-000000000000', remnawavePanelId: null });
    await assert.rejects(
      () => h.reissue(),
      (error: unknown) => {
        const body = (error as { getResponse?: () => unknown }).getResponse?.() as { code?: string; message?: string };
        return body?.code === staleRegenerateRefusalBody('operator').code && body.message === SUBSCRIPTION_REGENERATE_STALE_PANEL_LINK_MESSAGE;
      },
    );
    assert.deepEqual(h.rotated, []);
    assert.equal(h.audits.length, 0);
  });
});

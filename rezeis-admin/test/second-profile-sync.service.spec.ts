import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SubscriptionStatus } from '@prisma/client';

import { SecondProfileSyncService, secondProfileUsername } from '../src/modules/profile-sync/second-profile-sync.service';

const GB = 1024 ** 3;
const PART = {
  internalSquads: ['squad-bypass'],
  trafficLimit: 100,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary',
};

type Row = Record<string, unknown>;

function harness(
  row: Row,
  panel: Record<string, (...args: never[]) => unknown> = {},
  options: { readonly others?: readonly Row[]; readonly sweepRows?: readonly Row[] } = {},
) {
  const calls: Array<{ readonly method: string; readonly args: unknown }> = [];
  const state = { row: { ...row } };
  const prisma = {
    subscription: {
      findUnique: async () => ({ ...state.row }),
      // Another LIVE row recording the same second profile.
      findFirst: async ({ where }: { where: Row }) =>
        (options.others ?? []).find(
          (other) => other['secondRemnawaveId'] === where['secondRemnawaveId'] && other['status'] !== SubscriptionStatus.DELETED,
        ) ?? null,
      // The sweep's two lists, told apart by what they ask for.
      findMany: async ({ where }: { where: Row }) =>
        (options.sweepRows ?? []).filter((candidate) =>
          where['status'] === SubscriptionStatus.DELETED
            ? candidate['status'] === SubscriptionStatus.DELETED && candidate['secondRemnawaveId'] !== null
            : candidate['status'] !== SubscriptionStatus.DELETED && candidate['secondRemnawaveId'] === null,
        ),
      update: async ({ data }: { data: Row }) => {
        state.row = { ...state.row, ...data };
        calls.push({ method: 'db.update', args: data });
        return state.row;
      },
    },
  };
  const user = (id: number, extra: Row = {}) => ({
    kind: 'ok',
    data: { response: { id, username: 'ivan-part2', subscriptionUrl: `https://sub.example.com/${id}`, status: 'ACTIVE', ...extra } },
  });
  const panelUsers = {
    createUser: async (body: unknown) => (calls.push({ method: 'createUser', args: body }), user(77)),
    updateUser: async (body: unknown) => (calls.push({ method: 'updateUser', args: body }), user(77)),
    getUserById: async (id: number) => (calls.push({ method: 'getUserById', args: id }), user(id)),
    getUserByUsername: async (name: string) => (calls.push({ method: 'getUserByUsername', args: name }), user(77)),
    deleteUser: async (id: number) => (calls.push({ method: 'deleteUser', args: id }), { kind: 'ok', data: {} }),
    resetTraffic: async (id: number) => (calls.push({ method: 'resetTraffic', args: id }), user(id)),
    ...panel,
  };
  const service = new SecondProfileSyncService(prisma as never, panelUsers as never);
  return { service, calls, state };
}

const LINKED = {
  id: 'sub-1',
  status: SubscriptionStatus.ACTIVE,
  expiresAt: new Date('2026-12-22T00:00:00.000Z'),
  deviceLimit: 3,
  externalSquad: null,
  planSnapshot: { trafficLimitStrategy: 'MONTH' },
  remnawaveId: '41',
  remnawavePanelUsername: 'ivan',
  secondPart: PART,
  secondTrafficLimit: 100,
  secondRemnawaveId: null,
  secondRemnawaveProfileCreatedAt: null,
  secondConfigUrl: null,
  mergedLinkToken: null,
};

describe('the second Remnawave profile of a subscription', () => {
  it('is named after the first, within Remnawave\'s length', () => {
    assert.equal(secondProfileUsername('ivan'), 'ivan-part2');
    assert.equal(secondProfileUsername('x'.repeat(40)).length, 36);
    assert.equal(secondProfileUsername('a.b'), 'subab-part2');
  });

  it('is created once the first is linked: the second part\'s squads and limit, the same end and devices, no contacts', async () => {
    const { service, calls, state } = harness(LINKED);
    await service.sync('sub-1');
    const create = calls.find((call) => call.method === 'createUser')?.args as Row;
    assert.equal(create['username'], 'ivan-part2');
    assert.deepEqual(create['activeInternalSquads'], ['squad-bypass']);
    assert.equal(create['trafficLimitBytes'], 100 * GB);
    assert.equal(create['hwidDeviceLimit'], 3);
    assert.equal(create['trafficLimitStrategy'], 'MONTH');
    assert.equal('telegramId' in create, false);
    assert.equal('email' in create, false);
    assert.equal(state.row['secondRemnawaveId'], '77');
    assert.equal(state.row['secondConfigUrl'], 'https://sub.example.com/77');
    assert.equal(typeof state.row['mergedLinkToken'], 'string');
  });

  it('waits for the first profile, and does nothing for a plan of one part', async () => {
    const unlinked = harness({ ...LINKED, remnawaveId: null, remnawavePanelUsername: null });
    await unlinked.service.sync('sub-1');
    assert.equal(unlinked.calls.length, 0);
    const onePart = harness({ ...LINKED, secondPart: null });
    await onePart.service.sync('sub-1');
    assert.equal(onePart.calls.length, 0);
  });

  it('follows the subscription: limits every sync, DISABLED with it and ACTIVE again after', async () => {
    const disabled = harness({ ...LINKED, status: SubscriptionStatus.DISABLED, secondRemnawaveId: '77', mergedLinkToken: 'token' });
    await disabled.service.sync('sub-1');
    const patch = disabled.calls.find((call) => call.method === 'updateUser')?.args as Row;
    assert.equal(patch['id'], 77);
    assert.equal(patch['status'], 'DISABLED');
    assert.equal(patch['trafficLimitBytes'], 100 * GB);

    const back = harness({ ...LINKED, secondRemnawaveId: '77', mergedLinkToken: 'token' }, {
      getUserById: async (id: number) => ({ kind: 'ok', data: { response: { id, subscriptionUrl: 'u', status: 'DISABLED' } } }),
    });
    await back.service.sync('sub-1');
    assert.equal((back.calls.find((call) => call.method === 'updateUser')?.args as Row)['status'], 'ACTIVE');

    const limited = harness({ ...LINKED, secondRemnawaveId: '77', mergedLinkToken: 'token' }, {
      getUserById: async (id: number) => ({ kind: 'ok', data: { response: { id, subscriptionUrl: 'u', status: 'LIMITED' } } }),
    });
    await limited.service.sync('sub-1');
    assert.equal('status' in (limited.calls.find((call) => call.method === 'updateUser')?.args as Row), false);
  });

  it('is given the second part\'s EFFECTIVE limit — the column an add-on or an operator raises — not the one the plan issued', async () => {
    const raised = harness({ ...LINKED, secondTrafficLimit: 150, secondRemnawaveId: '77', mergedLinkToken: 'token' });
    await raised.service.sync('sub-1');
    assert.equal((raised.calls.find((call) => call.method === 'updateUser')?.args as Row)['trafficLimitBytes'], 150 * GB);

    // `null` is unlimited, which Remnawave spells as 0 bytes — whatever the snapshot says.
    const unlimited = harness({ ...LINKED, secondTrafficLimit: null });
    await unlimited.service.sync('sub-1');
    assert.equal((unlimited.calls.find((call) => call.method === 'createUser')?.args as Row)['trafficLimitBytes'], 0);
  });

  it('keeps the profile\'s own creation date — the day a rolling reset is counted from — and forgets it with the profile', async () => {
    const createdAt = '2026-11-05T10:00:04.000Z';
    const answer = (id: number) => ({
      kind: 'ok',
      data: { response: { id, username: 'ivan-part2', subscriptionUrl: `https://sub.example.com/${id}`, status: 'ACTIVE', createdAt } },
    });
    const created = harness(LINKED, { createUser: async () => answer(77) });
    await created.service.sync('sub-1');
    assert.deepEqual(created.state.row['secondRemnawaveProfileCreatedAt'], new Date(createdAt));

    // An answer without the date leaves the date of the same profile alone.
    const kept = harness({
      ...LINKED,
      secondRemnawaveId: '77',
      secondConfigUrl: 'https://sub.example.com/77',
      mergedLinkToken: 'token',
      secondRemnawaveProfileCreatedAt: new Date(createdAt),
    });
    await kept.service.sync('sub-1');
    assert.deepEqual(kept.state.row['secondRemnawaveProfileCreatedAt'], new Date(createdAt));
    assert.equal(kept.calls.some((call) => call.method === 'db.update'), false, 'nothing about the link changed');

    await kept.service.remove('sub-1');
    assert.equal(kept.state.row['secondRemnawaveProfileCreatedAt'], null);
  });

  it('is deleted when the plan loses its second part or the subscription is deleted', async () => {
    for (const row of [
      { ...LINKED, secondPart: null, secondRemnawaveId: '77' },
      { ...LINKED, status: SubscriptionStatus.DELETED, secondRemnawaveId: '77' },
    ]) {
      const { service, calls, state } = harness(row);
      await service.sync('sub-1');
      assert.deepEqual(calls.find((call) => call.method === 'deleteUser')?.args, 77);
      assert.equal(state.row['secondRemnawaveId'], null);
    }
  });

  it('has its traffic reset with the first', async () => {
    const { service, calls } = harness({ ...LINKED, secondRemnawaveId: '77' });
    await service.resetTraffic('sub-1');
    assert.deepEqual(calls.map((call) => call.method), ['resetTraffic']);
  });

  it('is not named like a customer\'s third subscription under a `-` separator', () => {
    // `rz-ivan-sub` is the first; the naming service calls the third `rz-ivan-sub-2`.
    assert.notEqual(secondProfileUsername('rz-ivan-sub'), 'rz-ivan-sub-2');
  });

  it('adopts a profile under its name only when the sync\'s description says it is this one\'s second part', async () => {
    const taken = { kind: 'rejected', status: 400, code: 'A019', detail: 'User username already exists' };
    const ours = harness(LINKED, {
      createUser: async () => taken,
      getUserByUsername: async () => ({
        kind: 'ok',
        data: { response: { id: 77, username: 'ivan-part2', subscriptionUrl: 'https://sub.example.com/77', status: 'ACTIVE', description: 'Rezeis: вторая часть ivan' } },
      }),
    });
    await ours.service.sync('sub-1');
    assert.equal(ours.state.row['secondRemnawaveId'], '77');

    // Somebody else's profile under the name — an import, a hand-made user, another
    // subscription's first: refused, nothing linked, nothing PATCHed.
    for (const description of [undefined, 'reiwa_id: user-9', 'Rezeis: вторая часть petr']) {
      const theirs = harness(LINKED, {
        createUser: async () => taken,
        getUserByUsername: async () => ({
          kind: 'ok',
          data: { response: { id: 90, username: 'ivan-part2', subscriptionUrl: 'https://sub.example.com/90', status: 'ACTIVE', description } },
        }),
      });
      await assert.rejects(() => theirs.service.sync('sub-1'), /not adopted/, String(description));
      assert.equal(theirs.state.row['secondRemnawaveId'], null, String(description));
      assert.equal(theirs.calls.some((call) => call.method === 'updateUser'), false, String(description));
    }
  });

  it('is kept when another live subscription records it too, and only this row lets go of it', async () => {
    const { service, calls, state } = harness(
      { ...LINKED, status: SubscriptionStatus.DELETED, secondRemnawaveId: '77' },
      {},
      { others: [{ id: 'sub-survivor', status: SubscriptionStatus.ACTIVE, secondRemnawaveId: '77' }] },
    );
    await service.remove('sub-1');
    assert.equal(calls.some((call) => call.method === 'deleteUser'), false);
    assert.equal(state.row['secondRemnawaveId'], null);
  });

  it('is asked again by the sweep: removed for a deleted subscription, created for one that has none', async () => {
    const orphan = { ...LINKED, status: SubscriptionStatus.DELETED, secondRemnawaveId: '77' };
    const swept = harness(orphan, {}, { sweepRows: [orphan] });
    await swept.service.sweep();
    assert.deepEqual(swept.calls.find((call) => call.method === 'deleteUser')?.args, 77);
    assert.equal(swept.state.row['secondRemnawaveId'], null);

    const unlinked = harness(LINKED, {}, { sweepRows: [LINKED] });
    await unlinked.service.sweep();
    assert.equal(unlinked.calls.some((call) => call.method === 'createUser'), true);
    assert.equal(unlinked.state.row['secondRemnawaveId'], '77');

    // A refusal is logged and the sweep goes on; it never throws.
    const refused = harness(LINKED, { createUser: async () => ({ kind: 'network', detail: 'down' }), getUserByUsername: async () => ({ kind: 'network', detail: 'down' }) }, { sweepRows: [LINKED] });
    await refused.service.sweep();
    assert.equal(refused.state.row['secondRemnawaveId'], null);
  });
});

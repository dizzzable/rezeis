import 'reflect-metadata';

/**
 * THE SECOND PROFILE ON THE OPERATOR'S USER CARD.
 *
 * A subscription of a plan of two parts has TWO Remnawave profiles. The card
 * named the first one — its live `username`, read by `remnawaveId` — and the
 * second only as a number inside the quick edits, so following the card into the
 * panel always led to the first profile, while the bot served both (the owner,
 * 04.12.2026).
 *
 * `GET /admin/users/:telegramId` now returns `secondPartInfo.profileName`,
 * `.profileDescription` and `.configUrl` beside `remnawaveId`, read exactly as
 * the first profile is: addressed as a full identity, live from Remnawave, and
 * `null` — never an error — when the panel cannot answer. A subscription of one
 * part gains no fields and costs no extra request.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PointsWalletService } from '../src/modules/points/services/points-wallet.service';
import { AdminUserManagementController } from '../src/modules/users/controllers/admin-user-management.controller';

/** The shape `readPlanSecondPart` accepts — a plan's second part as issued. */
const SECOND_PART = {
  internalSquads: ['squad-bypass'],
  trafficLimit: 50,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary',
};

const FIRST_PROFILE = {
  id: 'subscription-1',
  expiresAt: new Date('2099-01-01T00:00:00.000Z'),
  planSnapshot: {},
  // The first profile: a numeric 3.x id, recorded the way the card stores it.
  remnawaveId: '42',
  remnawavePanelId: 42,
  remnawavePanelUsername: 'rz_alice_sub',
  configUrl: 'https://sub.example/first-link',
};

const TWO_PARTS = {
  ...FIRST_PROFILE,
  secondPart: SECOND_PART,
  secondTrafficLimit: 70,
  secondRemnawaveId: '77',
  secondConfigUrl: 'https://sub.example/second-link',
  mergedLinkToken: null,
};

type PanelOutcome = { kind: string; user?: Record<string, unknown> };

interface PanelRef {
  readonly remnawaveId?: string;
  readonly panelId?: number | null;
  readonly panelUsername?: string | null;
  readonly panelShortUuid?: string | null;
}

function buildController(
  subscriptions: ReadonlyArray<Record<string, unknown>>,
  answer: (ref: PanelRef) => PanelOutcome,
) {
  const panelLookups: PanelRef[] = [];
  const controller = new AdminUserManagementController(
    {
      user: {
        findFirst: async () => ({
          id: 'user-1',
          telegramId: 123,
          acquisitionPlacementId: null,
          acquisitionAt: null,
          currentSubscriptionId: null,
          referralInviteSettings: null,
        }),
      },
      subscription: { findMany: async () => subscriptions },
      profileSyncJob: { findMany: async () => [] },
      transaction: { findMany: async () => [] },
      referral: { findFirst: async () => null, findMany: async () => [] },
      partner: { findUnique: async () => null },
      webAccount: { findFirst: async () => null },
      partnerReferral: { findFirst: async () => null },
      addOnEntitlement: { findMany: async () => [] },
      settings: { findUnique: async () => null },
    } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    { getEffectiveLimitsForUser: async () => ({}) } as never,
    {
      getPanelUserOutcome: async (ref: PanelRef) => {
        panelLookups.push(ref);
        return answer(ref);
      },
    } as never,
    {} as never,
    { hasPermission: async () => false } as never,
    {} as never,
    {} as never,
    {} as never, // PlansAdminService
    undefined as never, // UserBlockService
    { listForUser: async () => [], clear: async () => undefined } as never, // DeviceIntelligenceService
    new PointsWalletService(),
    { listForUser: async () => ({ items: [], nextCursor: null }) } as never,
  );
  return { controller, panelLookups };
}

const ADMIN = { id: 'admin-1', role: 'ADMIN', rbacRoleId: null } as never;

/** The first profile answers, the second one is asked about too. */
const answerBoth = (ref: PanelRef): PanelOutcome =>
  ref.remnawaveId === '42'
    ? { kind: 'ok', user: { username: 'rz_alice_sub', description: 'reiwa_id: user-1' } }
    : { kind: 'ok', user: { username: 'rz_alice_sub-part2', description: 'вторая часть: Обход' } };

describe('GET /admin/users/:telegramId — both profiles of a subscription of two parts', () => {
  it('names the second profile and links it, and asks the panel by its own recorded id', async () => {
    const { controller, panelLookups } = buildController([TWO_PARTS], answerBoth);

    const card = await controller.getUser('123', ADMIN);
    const info = card.subscriptions[0]!.secondPartInfo;

    assert.ok(info, 'a subscription of two parts carries secondPartInfo');
    // The second profile is addressed as a COMPLETE identity — the numeric id,
    // the name and the short uuid are the first profile's; the second has only
    // the recorded decimal id, and that is exactly what is passed.
    assert.deepStrictEqual(panelLookups, [
      { remnawaveId: '42', panelId: 42, panelUsername: 'rz_alice_sub', panelShortUuid: 'first-link' },
      { remnawaveId: '77', panelId: 77, panelUsername: null, panelShortUuid: null },
    ]);
    assert.equal(info.profileName, 'rz_alice_sub-part2');
    assert.equal(info.profileDescription, 'вторая часть: Обход');
    assert.equal(info.configUrl, 'https://sub.example/second-link');
    // What was already there is untouched.
    assert.equal(info.remnawaveId, '77');
    assert.equal(info.primaryLabel, 'Обычные');
    assert.equal(info.serverLabel, 'Обход');
    assert.equal(info.trafficLimit, 70);
  });

  it('leaves the second name null when the panel does not answer — and keeps the first name', async () => {
    const { controller, panelLookups } = buildController([TWO_PARTS], (ref) =>
      ref.remnawaveId === '42'
        ? { kind: 'ok', user: { username: 'rz_alice_sub', description: 'reiwa_id: user-1' } }
        : { kind: 'unavailable' },
    );

    const card = await controller.getUser('123', ADMIN);
    const subscription = card.subscriptions[0]!;

    // Not a 500: the card still answers, and the first profile is unaffected.
    assert.equal(subscription.remnawaveProfileName, 'rz_alice_sub');
    const info = subscription.secondPartInfo;
    assert.ok(info);
    assert.equal(info.profileName, null);
    assert.equal(info.profileDescription, null);
    // The link is the ROW's, not the panel's: an outage cannot hide a stored URL.
    assert.equal(info.configUrl, 'https://sub.example/second-link');
    assert.equal(panelLookups.length, 2, 'the second profile was asked about, and its failure absorbed');
  });

  it('asks nothing more for a subscription of one part, and carries no secondPartInfo', async () => {
    const { controller, panelLookups } = buildController([FIRST_PROFILE], () => ({
      kind: 'ok',
      user: { username: 'rz_alice_sub', description: 'reiwa_id: user-1' },
    }));

    const card = await controller.getUser('123', ADMIN);
    const subscription = card.subscriptions[0]!;

    assert.equal(panelLookups.length, 1, 'a one-part subscription costs exactly one panel read');
    assert.equal('secondPartInfo' in subscription, false);
  });

  it('names a second part the sync has not created yet without asking the panel about it', async () => {
    // `secondPart` is issued, but `secondRemnawaveId` is still empty: there is no
    // profile to read, so the block says so and spends no request.
    const { controller, panelLookups } = buildController(
      [{ ...TWO_PARTS, secondPart: SECOND_PART, secondRemnawaveId: null, secondConfigUrl: null }],
      () => ({ kind: 'ok', user: { username: 'rz_alice_sub', description: 'reiwa_id: user-1' } }),
    );

    const card = await controller.getUser('123', ADMIN);
    const info = card.subscriptions[0]!.secondPartInfo;

    assert.ok(info);
    assert.equal(info.remnawaveId, null);
    assert.equal(info.profileName, null);
    assert.equal(info.profileDescription, null);
    assert.equal(info.configUrl, null);
    assert.equal(panelLookups.length, 1, 'nothing was asked about a profile that does not exist yet');
  });
});

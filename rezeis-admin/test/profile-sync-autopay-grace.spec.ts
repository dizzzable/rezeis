import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ProviderSubscriptionStatus, SubscriptionStatus, SyncAction, SyncJobStatus } from '@prisma/client';

import { AutopayGraceService } from '../src/modules/autopay-grace/autopay-grace.service';
import {
  AUTOPAY_GRACE_CUT_LEAD_MS,
  AUTOPAY_GRACE_ENDED_SOURCE,
  AUTOPAY_GRACE_SENT_KEY,
  AUTOPAY_GRACE_WINDOW_MS,
} from '../src/modules/autopay-grace/autopay-grace.util';
import { ProfileSyncProcessor } from '../src/modules/profile-sync/profile-sync.processor';
import { SecondProfileSyncService } from '../src/modules/profile-sync/second-profile-sync.service';

/**
 * «Отсрочка отключения при автоплатеже» on the wire: every push of a
 * subscription's expiry — the CREATE and the UPDATE of its first profile, and
 * its second profile — sends what `AutopayGraceService` decides. Remnawave is
 * faked; nothing here reaches a live panel or a live payment gateway.
 */

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

type Row = Record<string, unknown>;

interface ProviderRow {
  readonly subscriptionId: string | null;
  readonly userId: string;
  readonly firstTransactionId: string;
  readonly status: ProviderSubscriptionStatus;
  readonly nextChargeAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly cancelledBy: string | null;
  readonly endsAt: Date | null;
}

function autopay(patch: Partial<ProviderRow> = {}): ProviderRow {
  return {
    subscriptionId: 'sub-1',
    userId: 'user-1',
    firstTransactionId: 'tx-first',
    status: ProviderSubscriptionStatus.ACTIVE,
    nextChargeAt: null,
    cancelledAt: null,
    cancelledBy: null,
    endsAt: null,
    ...patch,
  };
}

function panelOk(patch: Row = {}) {
  return {
    kind: 'ok' as const,
    data: { response: { id: 4711, username: 'rz_sub', subscriptionUrl: 'https://sub.example/rz_sub', ...patch } },
  };
}

function panelMissing() {
  return { kind: 'rejected' as const, status: 404, code: 'A063', detail: 'User with specified params not found', retryAfterMs: null };
}

/** The provider rows a fake Prisma serves to the grace, filtered as the service asks. */
function providerSubscriptions(rows: readonly ProviderRow[]) {
  return {
    findMany: async ({ where }: { where: { status: unknown; OR: Row[] } }) =>
      rows.filter(
        (row) =>
          row.status === where.status &&
          where.OR.some((arm) =>
            arm['subscriptionId'] === null
              ? row.subscriptionId === null && row.userId === arm['userId']
              : row.subscriptionId === arm['subscriptionId'],
          ),
      ),
  };
}

const SETTINGS_ON = {
  getRemnawaveCleanupSettings: async () => ({ deleteEnabled: true, graceDays: 3, autopayGrace: true, autopayGraceMinutes: 120 }),
};

function harness(options: {
  readonly action: SyncAction;
  readonly expiresAt: Date;
  readonly autopays?: readonly ProviderRow[];
  readonly payload?: Row;
  /** `false`: the processor built without the grace, as the older specs build it. */
  readonly withGrace?: boolean;
}) {
  const linked = options.action === SyncAction.UPDATE;
  const panelUpdates: Row[] = [];
  const panelCreates: Row[] = [];
  const jobWrites: Row[] = [];
  const job = {
    id: 'sync-job-grace',
    action: options.action,
    status: SyncJobStatus.PENDING,
    attempts: 0,
    supersededAt: null,
    createdAt: new Date(),
    payload: { source: 'PAYMENT_RENEWAL', ...(options.payload ?? {}) } as Row,
    subscription: {
      id: 'sub-1',
      userId: 'user-1',
      user: { isBlocked: false },
      remnawaveId: linked ? '4711' : null,
      remnawavePanelId: linked ? 4711 : null,
      remnawavePanelUsername: linked ? 'rz_sub' : null,
      remnawavePendingUsername: null,
      remnawavePendingOwnerId: null,
      configUrl: null,
      trafficLimit: 50,
      deviceLimit: 3,
      internalSquads: [],
      externalSquad: null,
      status: SubscriptionStatus.ACTIVE,
      expiresAt: options.expiresAt,
      planSnapshot: {},
      isTrial: false,
    },
  };
  const prisma = {
    profileSyncJob: {
      findUnique: async () => job,
      updateMany: async () => ({ count: 1 }),
      update: async ({ data }: { data: Row }) => {
        jobWrites.push(data);
        if (data['payload'] !== undefined) job.payload = data['payload'] as Row;
        return {};
      },
    },
    providerSubscription: providerSubscriptions(options.autopays ?? []),
    transaction: { findMany: async () => [] },
    subscription: {
      updateMany: async () => ({ count: 1 }),
      update: async () => undefined,
      findFirst: async () => null,
      findMany: async () => [],
    },
    $transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
      callback({
        $executeRaw: async () => 1,
        $queryRaw: async () => [{ status: SubscriptionStatus.ACTIVE, remnawaveId: job.subscription.remnawaveId }],
        subscription: { update: async () => undefined, updateMany: async () => ({ count: 1 }) },
        subscriptionTerm: { updateMany: async () => ({ count: 0 }) },
        profileSyncJob: { findMany: async () => [], create: async () => ({ id: 'unused' }) },
      }),
  };
  const panelUsers = {
    getUserByUsername: async () => panelMissing(),
    createUser: async (body: Row) => {
      panelCreates.push(body);
      return panelOk({ id: 902 });
    },
    updateUser: async (body: Row) => {
      panelUpdates.push(body);
      return panelOk({ id: body['id'] });
    },
  };
  const naming = {
    generateProfileName: async () => ({ username: 'rz_sub', description: 'reiwa_id: user-1' }),
    getContactInfo: async () => ({ email: null, telegramId: null }),
  };
  const events = { error: () => undefined, info: () => undefined, warn: () => undefined };
  const grace = options.withGrace === false ? undefined : new AutopayGraceService(prisma as never, SETTINGS_ON as never);
  const processor = new ProfileSyncProcessor(
    prisma as never,
    panelUsers as never,
    naming as never,
    events as never,
    undefined,
    undefined,
    undefined,
    undefined,
    grace,
  );
  return {
    run: () => processor.process({ data: { syncJobId: job.id } } as never),
    panelUpdates,
    panelCreates,
    jobWrites,
    job,
  };
}

describe('profile sync and the autopay grace', () => {
  it('a charge due at the end: the UPDATE tells Remnawave the moment the sweep gives up on it, and the job records it', async () => {
    const end = new Date(Date.now() + 5 * MINUTE);
    const due = new Date(end.getTime() - 10 * MINUTE);
    const run = harness({ action: SyncAction.UPDATE, expiresAt: end, autopays: [autopay({ nextChargeAt: due })] });

    await run.run();

    const until = new Date(due.getTime() + AUTOPAY_GRACE_WINDOW_MS).toISOString();
    assert.equal(run.panelUpdates.length, 1);
    assert.equal(run.panelUpdates[0]['expireAt'], until);
    assert.equal(run.job.payload[AUTOPAY_GRACE_SENT_KEY], until);
    assert.equal(run.job.payload['source'], 'PAYMENT_RENEWAL', 'the job keeps its own keys');
  });

  it('the CREATE of a new profile carries the grace too', async () => {
    const end = new Date(Date.now() + 30 * DAY);
    const due = new Date(end.getTime() - 3 * MINUTE);
    const run = harness({ action: SyncAction.CREATE, expiresAt: end, autopays: [autopay({ nextChargeAt: due })] });

    await run.run();

    const until = new Date(due.getTime() + AUTOPAY_GRACE_WINDOW_MS).toISOString();
    assert.equal(run.panelCreates.length, 1);
    assert.equal(run.panelCreates[0]['expireAt'], until);
    assert.equal(run.job.payload[AUTOPAY_GRACE_SENT_KEY], until);
  });

  it('paid: the renewal pushes the new end — the ordinary renewal', async () => {
    const renewedEnd = new Date(Date.now() + 31 * DAY);
    const run = harness({
      action: SyncAction.UPDATE,
      expiresAt: renewedEnd,
      // The provider's next charge, a day before the new end (`chargeCoverDays`).
      autopays: [autopay({ nextChargeAt: new Date(renewedEnd.getTime() - DAY) })],
    });

    await run.run();

    assert.equal(run.panelUpdates[0]['expireAt'], renewedEnd.toISOString());
    assert.deepEqual(run.jobWrites, [], 'nothing past the end to record');
  });

  it('paid, with the provider row still on the charge just made: the new end, not a grace', async () => {
    const charged = new Date(Date.now() - 20 * MINUTE);
    const renewedEnd = new Date(charged.getTime() + 30 * DAY);
    const run = harness({ action: SyncAction.UPDATE, expiresAt: renewedEnd, autopays: [autopay({ nextChargeAt: charged })] });

    await run.run();

    assert.equal(run.panelUpdates[0]['expireAt'], renewedEnd.toISOString());
  });

  for (const [why, row] of [
    ['the charge failed', autopay({ status: ProviderSubscriptionStatus.PAST_DUE })],
    ['the autopay was cancelled', autopay({ status: ProviderSubscriptionStatus.CANCELLED, cancelledAt: new Date() })],
    ['a cancel was asked for', autopay({ cancelledBy: 'OPERATOR' })],
  ] as const) {
    it(`${why}: the push that ends the grace goes back to the true end, and the record goes`, async () => {
      const end = new Date(Date.now() + 30 * MINUTE);
      const run = harness({
        action: SyncAction.UPDATE,
        expiresAt: end,
        autopays: [{ ...row, nextChargeAt: new Date(end.getTime() - 10 * MINUTE) }],
        payload: {
          source: AUTOPAY_GRACE_ENDED_SOURCE,
          [AUTOPAY_GRACE_SENT_KEY]: new Date(end.getTime() + 60 * MINUTE).toISOString(),
        },
      });

      await run.run();

      assert.equal(run.panelUpdates[0]['expireAt'], end.toISOString());
      assert.equal(AUTOPAY_GRACE_SENT_KEY in run.job.payload, false);
    });
  }

  it('the sweep gave up on the charge: the true end again', async () => {
    const end = new Date(Date.now() + 30 * MINUTE);
    const run = harness({
      action: SyncAction.UPDATE,
      expiresAt: end,
      autopays: [autopay({ nextChargeAt: new Date(Date.now() - AUTOPAY_GRACE_WINDOW_MS - MINUTE) })],
      payload: { source: AUTOPAY_GRACE_ENDED_SOURCE },
    });

    await run.run();

    assert.equal(run.panelUpdates[0]['expireAt'], end.toISOString());
  });

  it('a grace that ends after the end: Remnawave takes no past date, so the access ends in two minutes', async () => {
    const end = new Date(Date.now() - 15 * MINUTE);
    const before = Date.now();
    const run = harness({
      action: SyncAction.UPDATE,
      expiresAt: end,
      autopays: [autopay({ status: ProviderSubscriptionStatus.PAST_DUE, nextChargeAt: end })],
      payload: { source: AUTOPAY_GRACE_ENDED_SOURCE },
    });

    await run.run();

    const sent = Date.parse(run.panelUpdates[0]['expireAt'] as string);
    assert.ok(sent >= before + AUTOPAY_GRACE_CUT_LEAD_MS && sent <= Date.now() + AUTOPAY_GRACE_CUT_LEAD_MS);
    assert.equal(run.job.payload[AUTOPAY_GRACE_SENT_KEY], run.panelUpdates[0]['expireAt']);
  });

  it('no autopay: the row’s own end, exactly as before — with the grace or without it', async () => {
    const end = new Date(Date.now() + 5 * MINUTE);
    for (const withGrace of [true, false]) {
      const run = harness({ action: SyncAction.UPDATE, expiresAt: end, withGrace });
      await run.run();
      assert.equal(run.panelUpdates[0]['expireAt'], end.toISOString(), `withGrace=${withGrace}`);
      assert.deepEqual(run.jobWrites, []);
    }
  });

  it('a processor built without the grace never grants one', async () => {
    const end = new Date(Date.now() + 5 * MINUTE);
    const run = harness({
      action: SyncAction.UPDATE,
      expiresAt: end,
      autopays: [autopay({ nextChargeAt: end })],
      withGrace: false,
    });
    await run.run();
    assert.equal(run.panelUpdates[0]['expireAt'], end.toISOString());
  });
});

describe('the second profile and the autopay grace', () => {
  function second(options: { readonly expiresAt: Date; readonly autopays: readonly ProviderRow[] }) {
    const updates: Row[] = [];
    const prisma = {
      subscription: {
        findUnique: async () => ({
          id: 'sub-1',
          userId: 'user-1',
          status: SubscriptionStatus.ACTIVE,
          expiresAt: options.expiresAt,
          deviceLimit: 3,
          externalSquad: null,
          planSnapshot: {},
          remnawaveId: '4711',
          remnawavePanelUsername: 'rz_sub',
          secondPart: { internalSquads: ['squad-bypass'], trafficLimit: 100, primaryLabel: 'A', serverLabel: 'B', shownInApp: 'secondary' },
          secondTrafficLimit: 100,
          secondRemnawaveId: '77',
          secondRemnawaveProfileCreatedAt: null,
          secondConfigUrl: 'https://sub.example/77',
          mergedLinkToken: 'token',
        }),
        update: async () => ({}),
      },
      providerSubscription: providerSubscriptions(options.autopays),
      transaction: { findMany: async () => [] },
    };
    const panelUsers = {
      getUserById: async (id: number) => panelOk({ id, status: 'ACTIVE', subscriptionUrl: 'https://sub.example/77' }),
      updateUser: async (body: Row) => {
        updates.push(body);
        return panelOk({ id: 77, subscriptionUrl: 'https://sub.example/77' });
      },
    };
    const grace = new AutopayGraceService(prisma as never, SETTINGS_ON as never);
    return { service: new SecondProfileSyncService(prisma as never, panelUsers as never, grace), updates };
  }

  it('is told the same grace as the first', async () => {
    const end = new Date(Date.now() + 5 * MINUTE);
    const { service, updates } = second({ expiresAt: end, autopays: [autopay({ nextChargeAt: end })] });
    await service.sync('sub-1');
    assert.equal(updates[0]['expireAt'], new Date(end.getTime() + AUTOPAY_GRACE_WINDOW_MS).toISOString());
  });

  it('and ends it alike after the end', async () => {
    const end = new Date(Date.now() - 15 * MINUTE);
    const before = Date.now();
    const { service, updates } = second({
      expiresAt: end,
      autopays: [autopay({ status: ProviderSubscriptionStatus.CANCELLED, cancelledAt: new Date(), nextChargeAt: end })],
    });
    await service.sync('sub-1', { endsGrace: true });
    const sent = Date.parse(updates[0]['expireAt'] as string);
    assert.ok(sent >= before + AUTOPAY_GRACE_CUT_LEAD_MS && sent <= Date.now() + AUTOPAY_GRACE_CUT_LEAD_MS);
  });

  it('no autopay: its own end', async () => {
    const end = new Date(Date.now() + 5 * MINUTE);
    const { service, updates } = second({ expiresAt: end, autopays: [] });
    await service.sync('sub-1');
    assert.equal(updates[0]['expireAt'], end.toISOString());
  });
});

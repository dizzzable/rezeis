import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BadRequestException, NotFoundException } from '@nestjs/common';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { PointsWalletService } from '../src/modules/points/services/points-wallet.service';
import { SystemEventsService } from '../src/common/services/system-events.service';
import { AccountMergeService } from '../src/modules/account-merge/services/account-merge.service';

interface Call {
  readonly model: string;
  readonly op: string;
  readonly args: Record<string, unknown>;
}

interface MergeFixtures {
  readonly source?: Record<string, unknown> | null;
  readonly target?: Record<string, unknown> | null;
  readonly subCount?: number;
  readonly txCount?: number;
  readonly partnerTxCount?: number;
  readonly targetConv?: { id: string } | null;
  readonly targetReferred?: { id: string } | null;
  readonly remnawaveSubs?: Array<{ id: string }>;
  readonly currentSub?: { id: string } | null;
  readonly targetExchangeKeys?: string[];
  readonly targetQuestKeys?: Array<{ questId: string; periodKey: string }>;
  readonly sourceQuestRows?: Array<{ id: string; questId: string; periodKey: string }>;
  readonly sourceConsents?: Array<{ userId: string; documentKey: string; acceptedAt: Date }>;
  readonly targetConsents?: Array<{ userId: string; documentKey: string; acceptedAt: Date }>;
}

function createMergeMock(fx: MergeFixtures): { prisma: PrismaService; calls: Call[]; events: string[] } {
  const calls: Call[] = [];
  const events: string[] = [];
  const rec = (model: string, op: string, args: Record<string, unknown>): void => {
    calls.push({ model, op, args });
  };

  const rowById = (id: string): { points: number } | null => {
    if (id === (fx.source as { id?: string } | null)?.id) return fx.source as unknown as { points: number };
    if (id === (fx.target as { id?: string } | null)?.id) return fx.target as unknown as { points: number };
    return null;
  };

  const tx = {
    $queryRaw: async () => [{ id: 'locked-user' }],
    user: {
      // A COPY, the way a Prisma result is a copy of the row: the service keeps
      // the object it read at the top of the merge while the wallet's balance
      // write moves the fixture underneath, and the wallet's own read-back
      // must see the moved balance without the service's snapshot moving too.
      findUnique: async (a: { where: { id: string } }) => {
        if (a.where.id === (fx.source as { id?: string } | null)?.id) return fx.source ? { ...fx.source } : null;
        if (a.where.id === (fx.target as { id?: string } | null)?.id) return fx.target ? { ...fx.target } : null;
        return null;
      },
      update: async (a: Record<string, unknown>) => {
        rec('user', 'update', a);
        return { id: 'u' };
      },
      /**
       * The wallet's conditional balance write. Applies every clause of
       * `where` as the filter that selects the row, mutates the fixture so the
       * read-back sees the new balance, and answers with `count` — the only
       * signal the wallet gets from Postgres.
       */
      updateMany: async (a: {
        where: { id: string; points?: number | { gte?: number; equals?: number } };
        data: { points?: { increment?: number; decrement?: number } };
      }) => {
        rec('user', 'updateMany', a as unknown as Record<string, unknown>);
        const row = rowById(a.where.id);
        if (row === null) return { count: 0 };
        const cond = a.where.points;
        if (typeof cond === 'number' && row.points !== cond) return { count: 0 };
        if (typeof cond === 'object' && cond !== null) {
          if (cond.equals !== undefined && row.points !== cond.equals) return { count: 0 };
          if (cond.gte !== undefined && row.points < cond.gte) return { count: 0 };
        }
        row.points += (a.data.points?.increment ?? 0) - (a.data.points?.decrement ?? 0);
        return { count: 1 };
      },
      delete: async (a: Record<string, unknown>) => {
        rec('user', 'delete', a);
        return { id: 'u' };
      },
    },
    subscription: {
      updateMany: async (a: Record<string, unknown>) => {
        rec('subscription', 'updateMany', a);
        return { count: fx.subCount ?? 0 };
      },
      findMany: async () => fx.remnawaveSubs ?? [],
      findFirst: async () => fx.currentSub ?? null,
    },
    transaction: {
      updateMany: async (a: Record<string, unknown>) => {
        rec('transaction', 'updateMany', a);
        return { count: fx.txCount ?? 0 };
      },
    },
    referralPointsExchange: {
      findMany: async () => (fx.targetExchangeKeys ?? []).map((idempotencyKey) => ({ idempotencyKey })),
      updateMany: async (a: Record<string, unknown>) => { rec('referralPointsExchange', 'updateMany', a); return { count: 0 }; },
    },
    referralReward: { updateMany: async (a: Record<string, unknown>) => { rec('referralReward', 'updateMany', a); return { count: 0 }; } },
    pointsLedgerEntry: {
      findUnique: async () => null,
      create: async (a: Record<string, unknown>) => { rec('pointsLedgerEntry', 'create', a); return { id: `ledger-${calls.length}` }; },
    },
    userPendingDiscount: { updateMany: async (a: Record<string, unknown>) => { rec('userPendingDiscount', 'updateMany', a); return { count: 0 }; } },
    referralInvite: { updateMany: async (a: Record<string, unknown>) => { rec('referralInvite', 'updateMany', a); return { count: 0 }; } },
    userAvatar: { findUnique: async () => null },
    userNotificationEvent: { updateMany: async (a: Record<string, unknown>) => { rec('userNotificationEvent', 'updateMany', a); return { count: 0 }; } },
    webPushSubscription: { updateMany: async (a: Record<string, unknown>) => { rec('webPushSubscription', 'updateMany', a); return { count: 0 }; } },
    supportTicket: { updateMany: async (a: Record<string, unknown>) => { rec('supportTicket', 'updateMany', a); return { count: 0 }; } },
    adClick: { updateMany: async (a: Record<string, unknown>) => { rec('adClick', 'updateMany', a); return { count: 0 }; } },
    broadcastMessage: { updateMany: async (a: Record<string, unknown>) => { rec('broadcastMessage', 'updateMany', a); return { count: 0 }; } },
    userOAuthLink: { updateMany: async (a: Record<string, unknown>) => { rec('userOAuthLink', 'updateMany', a); return { count: 0 }; } },
    savedPaymentMethod: { updateMany: async (a: Record<string, unknown>) => { rec('savedPaymentMethod', 'updateMany', a); return { count: 0 }; } },
    paymentMethodSetup: { updateMany: async (a: Record<string, unknown>) => { rec('paymentMethodSetup', 'updateMany', a); return { count: 0 }; } },
    trialClaim: { updateMany: async (a: Record<string, unknown>) => { rec('trialClaim', 'updateMany', a); return { count: 0 }; } },
    questCompletion: {
      findMany: async (a: { where: { userId: string } }) => {
        // Target lookup returns taken (questId, periodKey); source lookup
        // returns the full source rows (with ids) to dedupe.
        if (a.where.userId === (fx.target as { id?: string } | null)?.id) {
          return fx.targetQuestKeys ?? [];
        }
        return fx.sourceQuestRows ?? [];
      },
      deleteMany: async (a: Record<string, unknown>) => { rec('questCompletion', 'deleteMany', a); return { count: 0 }; },
      updateMany: async (a: Record<string, unknown>) => { rec('questCompletion', 'updateMany', a); return { count: 0 }; },
    },
    userLegalConsent: {
      findMany: async (a: { where: { userId: string } }) =>
        a.where.userId === (fx.source as { id?: string } | null)?.id
          ? (fx.sourceConsents ?? [])
          : (fx.targetConsents ?? []),
      update: async (a: Record<string, unknown>) => { rec('userLegalConsent', 'update', a); return {}; },
      delete: async (a: Record<string, unknown>) => { rec('userLegalConsent', 'delete', a); return {}; },
    },
    promocodeActivation: {
      findMany: async () => [],
      deleteMany: async (a: Record<string, unknown>) => { rec('promocodeActivation', 'deleteMany', a); return { count: 0 }; },
      updateMany: async (a: Record<string, unknown>) => { rec('promocodeActivation', 'updateMany', a); return { count: 0 }; },
    },
    partnerTransaction: {
      updateMany: async (a: Record<string, unknown>) => { rec('partnerTransaction', 'updateMany', a); return { count: fx.partnerTxCount ?? 0 }; },
    },
    partnerReferral: {
      findMany: async () => [],
      deleteMany: async (a: Record<string, unknown>) => { rec('partnerReferral', 'deleteMany', a); return { count: 0 }; },
      updateMany: async (a: Record<string, unknown>) => { rec('partnerReferral', 'updateMany', a); return { count: 0 }; },
    },
    adConversion: {
      // Uniqueness is a partial index on ATTRIBUTED rows now, so the merge probes
      // the target with findFirst instead of a unique-key lookup.
      findFirst: async () => fx.targetConv ?? null,
      deleteMany: async (a: Record<string, unknown>) => { rec('adConversion', 'deleteMany', a); return { count: 0 }; },
      updateMany: async (a: Record<string, unknown>) => { rec('adConversion', 'updateMany', a); return { count: 0 }; },
    },
    referral: {
      deleteMany: async (a: Record<string, unknown>) => { rec('referral', 'deleteMany', a); return { count: 0 }; },
      findUnique: async () => fx.targetReferred ?? null,
      updateMany: async (a: Record<string, unknown>) => { rec('referral', 'updateMany', a); return { count: 0 }; },
    },
    partnerWithdrawal: { updateMany: async (a: Record<string, unknown>) => { rec('partnerWithdrawal', 'updateMany', a); return { count: 0 }; } },
    partner: {
      update: async (a: Record<string, unknown>) => { rec('partner', 'update', a); return { id: 'p' }; },
      delete: async (a: Record<string, unknown>) => { rec('partner', 'delete', a); return { id: 'p' }; },
    },
    trialGrant: {
      update: async (a: Record<string, unknown>) => { rec('trialGrant', 'update', a); return { id: 't' }; },
      delete: async (a: Record<string, unknown>) => { rec('trialGrant', 'delete', a); return { id: 't' }; },
    },
    webAccount: {
      update: async (a: Record<string, unknown>) => { rec('webAccount', 'update', a); return { id: 'w' }; },
      delete: async (a: Record<string, unknown>) => { rec('webAccount', 'delete', a); return { id: 'w' }; },
    },
    // The recovery hold moving to the kept web account before the other one is
    // deleted (the cascade itself is `account-merge-recovery-hold-postgres.spec.ts`).
    authChallenge: {
      updateMany: async (a: Record<string, unknown>) => { rec('authChallenge', 'updateMany', a); return { count: 0 }; },
    },
    // The tables the schema grew after the merge was written (17.10.2026).
    providerSubscription: {
      updateMany: async (a: Record<string, unknown>) => { rec('providerSubscription', 'updateMany', a); return { count: 0 }; },
    },
    wheelKey: {
      updateMany: async (a: Record<string, unknown>) => { rec('wheelKey', 'updateMany', a); return { count: 0 }; },
    },
    userHintDelivery: {
      updateMany: async (a: Record<string, unknown>) => { rec('userHintDelivery', 'updateMany', a); return { count: 0 }; },
    },
    fraudExemption: {
      updateMany: async (a: Record<string, unknown>) => { rec('fraudExemption', 'updateMany', a); return { count: 0 }; },
    },
    wheelSpin: {
      findMany: async () => [],
      update: async (a: Record<string, unknown>) => { rec('wheelSpin', 'update', a); return {}; },
      updateMany: async (a: Record<string, unknown>) => { rec('wheelSpin', 'updateMany', a); return { count: 0 }; },
    },
    contestEntry: {
      findMany: async () => [],
      deleteMany: async (a: Record<string, unknown>) => { rec('contestEntry', 'deleteMany', a); return { count: 0 }; },
      updateMany: async (a: Record<string, unknown>) => { rec('contestEntry', 'updateMany', a); return { count: 0 }; },
    },
    contestReplayView: {
      findMany: async () => [{contestId:'watched'}],
      deleteMany: async (a: Record<string, unknown>) => { rec('contestReplayView', 'deleteMany', a); return { count: 0 }; },
      updateMany: async (a: Record<string, unknown>) => { rec('contestReplayView', 'updateMany', a); return { count: 0 }; },
    },
    contestWinner: {
      findMany: async () => [],
      deleteMany: async (a: Record<string, unknown>) => { rec('contestWinner', 'deleteMany', a); return { count: 0 }; },
      updateMany: async (a: Record<string, unknown>) => { rec('contestWinner', 'updateMany', a); return { count: 0 }; },
    },
    contestNotice: {
      findMany: async () => [],
      deleteMany: async (a: Record<string, unknown>) => { rec('contestNotice', 'deleteMany', a); return { count: 0 }; },
      updateMany: async (a: Record<string, unknown>) => { rec('contestNotice', 'updateMany', a); return { count: 0 }; },
    },
    contestTrafficCounter: {
      updateMany: async (a: Record<string, unknown>) => { rec('contestTrafficCounter', 'updateMany', a); return { count: 0 }; },
    },
    deviceObservation: {
      findMany: async () => [],
      deleteMany: async (a: Record<string, unknown>) => { rec('deviceObservation', 'deleteMany', a); return { count: 0 }; },
      updateMany: async (a: Record<string, unknown>) => { rec('deviceObservation', 'updateMany', a); return { count: 0 }; },
    },
    userIpObservation: {
      findMany: async () => [],
      deleteMany: async (a: Record<string, unknown>) => { rec('userIpObservation', 'deleteMany', a); return { count: 0 }; },
      updateMany: async (a: Record<string, unknown>) => { rec('userIpObservation', 'updateMany', a); return { count: 0 }; },
    },
    userReviewFlag: {
      findMany: async () => [],
      deleteMany: async (a: Record<string, unknown>) => { rec('userReviewFlag', 'deleteMany', a); return { count: 0 }; },
      updateMany: async (a: Record<string, unknown>) => { rec('userReviewFlag', 'updateMany', a); return { count: 0 }; },
    },
  };

  const prisma = {
    $transaction: async <T>(cb: (t: typeof tx) => Promise<T>): Promise<T> => cb(tx),
    profileSyncJob: {
      create: async (a: Record<string, unknown>) => {
        rec('profileSyncJob', 'create', a);
        return { id: 'job-1' };
      },
    },
  } as unknown as PrismaService;

  const eventsService = {
    info: (type: string) => { events.push(type); },
    warn: () => undefined,
    error: () => undefined,
    emit: () => undefined,
  } as unknown as SystemEventsService;

  // Stash the events service on the returned object via closure below.
  (createMergeMock as unknown as { _last?: SystemEventsService })._last = eventsService;
  return { prisma, calls, events };
}

function service(prisma: PrismaService): AccountMergeService {
  const eventsService = (createMergeMock as unknown as { _last?: SystemEventsService })._last ?? ({
    info: () => undefined,
  } as unknown as SystemEventsService);
  const queue = { enqueue: async () => undefined } as unknown as import('../src/modules/profile-sync/profile-sync-queue.service').ProfileSyncQueueService;
  return new AccountMergeService(prisma, eventsService, queue, new PointsWalletService());
}

const baseSource = {
  id: 'SRC',
  telegramId: BigInt(111),
  email: 'src@example.com',
  points: 5,
  personalDiscount: 0,
  purchaseDiscount: 0,
  maxSubscriptions: 1,
  acquisitionPlacementId: null,
  acquisitionAt: null,
  partner: null,
  webAccount: null,
  trialGrant: null,
};
const baseTarget = {
  id: 'TGT',
  telegramId: null,
  email: null,
  points: 3,
  personalDiscount: 0,
  purchaseDiscount: 0,
  maxSubscriptions: 2,
  acquisitionPlacementId: null,
  acquisitionAt: null,
  partner: null,
  webAccount: null,
  trialGrant: null,
};

describe('AccountMergeService', () => {
  it('refuses an unconfirmed merge', async () => {
    const { prisma } = createMergeMock({});
    await assert.rejects(
      () => service(prisma).merge({ sourceId: 'SRC', targetId: 'TGT', choices: {}, confirm: false, actorAdminId: 'a' }),
      BadRequestException,
    );
  });

  it('refuses merging an account into itself', async () => {
    const { prisma } = createMergeMock({});
    await assert.rejects(
      () => service(prisma).merge({ sourceId: 'X', targetId: 'X', choices: {}, confirm: true, actorAdminId: 'a' }),
      BadRequestException,
    );
  });

  it('throws when an account is missing', async () => {
    const { prisma } = createMergeMock({ source: null, target: { ...baseTarget } });
    await assert.rejects(
      () => service(prisma).merge({ sourceId: 'SRC', targetId: 'TGT', choices: {}, confirm: true, actorAdminId: 'a' }),
      NotFoundException,
    );
  });

  /**
   * Legal consents survive the merge.
   *
   * The source user is deleted at the end, and the consent rows cascade with
   * them. Nothing stops working if they vanish — consent is asked once, at
   * sign-up, and never re-checked — so the loss is silent and purely
   * evidentiary: the surviving account simply has no record of having accepted
   * anything. That is the kind of loss noticed far too late to reconstruct.
   */
  it('re-points legal consents onto the surviving account', async () => {
    const { prisma, calls } = createMergeMock({
      source: { ...baseSource },
      target: { ...baseTarget },
      sourceConsents: [
        { userId: 'SRC', documentKey: 'USER_AGREEMENT', acceptedAt: new Date('2026-01-01T00:00:00Z') },
      ],
      targetConsents: [],
    });

    await service(prisma).merge({ sourceId: 'SRC', targetId: 'TGT', choices: {}, confirm: true, actorAdminId: 'a' });

    const moved = calls.filter((c) => c.model === 'userLegalConsent' && c.op === 'update');
    assert.equal(moved.length, 1);
    assert.deepEqual((moved[0]?.args as { data?: unknown }).data, { userId: 'TGT' });
  });

  /**
   * On a collision the EARLIER acceptance wins. Both accounts accepted the same
   * document; the date that matters is when this person first agreed, not which
   * of their two accounts happened to survive.
   */
  it('keeps the earlier acceptance date when both accounts accepted the same document', async () => {
    const { prisma, calls } = createMergeMock({
      source: { ...baseSource },
      target: { ...baseTarget },
      sourceConsents: [
        { userId: 'SRC', documentKey: 'OFFER', acceptedAt: new Date('2026-01-01T00:00:00Z') },
      ],
      targetConsents: [
        { userId: 'TGT', documentKey: 'OFFER', acceptedAt: new Date('2026-05-01T00:00:00Z') },
      ],
    });

    await service(prisma).merge({ sourceId: 'SRC', targetId: 'TGT', choices: {}, confirm: true, actorAdminId: 'a' });

    const updates = calls.filter((c) => c.model === 'userLegalConsent' && c.op === 'update');
    assert.equal(updates.length, 1);
    assert.deepEqual((updates[0]?.args as { data?: unknown }).data, {
      acceptedAt: new Date('2026-01-01T00:00:00Z'),
    });
    // The colliding source row is dropped rather than moved onto a taken key.
    assert.equal(
      calls.filter((c) => c.model === 'userLegalConsent' && c.op === 'delete').length,
      1,
    );
  });

  it('re-points children, deletes the source, and emits the merge event', async () => {
    const { prisma, calls, events } = createMergeMock({
      source: { ...baseSource },
      target: { ...baseTarget },
      subCount: 2,
      txCount: 4,
      remnawaveSubs: [{ id: 'sub-1' }],
    });
    const result = await service(prisma).merge({ sourceId: 'SRC', targetId: 'TGT', choices: {}, confirm: true, actorAdminId: 'admin-1' });

    assert.equal(result.mergedUserId, 'TGT');
    assert.equal(result.movedCounts.subscriptions, 2);
    assert.equal(result.movedCounts.transactions, 4);
    assert.deepStrictEqual(result.remnawaveSubscriptionIds, ['sub-1']);

    assert.deepEqual(calls.find(c => c.model === 'contestReplayView' && c.op === 'deleteMany')?.args,
      { where: { userId: 'SRC', contestId: { in: ['watched'] } } });
    assert.deepEqual(calls.find(c => c.model === 'contestReplayView' && c.op === 'updateMany')?.args,
      { where: { userId: 'SRC' }, data: { userId: 'TGT' } });
    // Source unique scalars nulled first.
    const firstUserUpdate = calls.find((c) => c.model === 'user' && c.op === 'update');
    assert.deepStrictEqual((firstUserUpdate?.args as { data: unknown }).data, {
      telegramId: null,
      email: null,
      currentSubscriptionId: null,
    });
    // Subscriptions + transactions re-pointed source→target.
    assert.ok(calls.some((c) => c.model === 'subscription' && c.op === 'updateMany'));
    assert.ok(calls.some((c) => c.model === 'transaction' && c.op === 'updateMany'));
    assert.ok(calls.some((c) => c.model === 'referralPointsExchange' && c.op === 'updateMany'));
    assert.ok(calls.some((c) => c.model === 'referralInvite' && c.op === 'updateMany'));
    // HIGH #14: OAuth links + saved cards + card setups re-pointed, not lost.
    assert.ok(calls.some((c) => c.model === 'userOAuthLink' && c.op === 'updateMany'));
    assert.ok(calls.some((c) => c.model === 'savedPaymentMethod' && c.op === 'updateMany'));
    assert.ok(calls.some((c) => c.model === 'paymentMethodSetup' && c.op === 'updateMany'));
    assert.ok(calls.some((c) => c.model === 'trialClaim' && c.op === 'updateMany'));
    assert.ok(calls.some((c) => c.model === 'questCompletion' && c.op === 'updateMany'));
    // Source user deleted.
    assert.ok(calls.some((c) => c.model === 'user' && c.op === 'delete'));
    assert.deepStrictEqual(events, ['user.accounts_merged']);
  });

  it('re-points OAuth links and saved payment instruments to the target (HIGH #14)', async () => {
    const { prisma, calls } = createMergeMock({ source: { ...baseSource }, target: { ...baseTarget } });
    await service(prisma).merge({ sourceId: 'SRC', targetId: 'TGT', choices: {}, confirm: true, actorAdminId: 'a' });

    for (const model of ['userOAuthLink', 'savedPaymentMethod', 'paymentMethodSetup']) {
      const move = calls.find((c) => c.model === model && c.op === 'updateMany');
      assert.ok(move, `${model} must be re-pointed`);
      assert.deepStrictEqual((move?.args as { where: unknown; data: unknown }), {
        where: { userId: 'SRC' },
        data: { userId: 'TGT' },
      });
    }
  });

  it('dedupes quest completions on (questId, periodKey): drops the source dupe, keeps target', async () => {
    const { prisma, calls } = createMergeMock({
      source: { ...baseSource },
      target: { ...baseTarget },
      // Target already completed quest Q1 for the empty default period.
      targetQuestKeys: [{ questId: 'Q1', periodKey: '' }],
      // Source has the same Q1 (collides → dropped) plus a unique Q2 (moves).
      sourceQuestRows: [
        { id: 'QC_SRC_1', questId: 'Q1', periodKey: '' },
        { id: 'QC_SRC_2', questId: 'Q2', periodKey: '' },
      ],
    });
    await service(prisma).merge({ sourceId: 'SRC', targetId: 'TGT', choices: {}, confirm: true, actorAdminId: 'a' });

    const del = calls.find((c) => c.model === 'questCompletion' && c.op === 'deleteMany');
    assert.deepStrictEqual((del?.args as { where: unknown }).where, { id: { in: ['QC_SRC_1'] } });
    const move = calls.find((c) => c.model === 'questCompletion' && c.op === 'updateMany');
    assert.deepStrictEqual((move?.args as { where: unknown; data: unknown }), {
      where: { userId: 'SRC' },
      data: { userId: 'TGT' },
    });
  });

  it('clears source exchange keys that would collide on the merged target', async () => {
    const { prisma, calls } = createMergeMock({
      source: { ...baseSource },
      target: { ...baseTarget },
      targetExchangeKeys: ['same-request'],
    });

    await service(prisma).merge({ sourceId: 'SRC', targetId: 'TGT', choices: {}, confirm: true, actorAdminId: 'a' });

    const exchangeUpdates = calls.filter(
      (call) => call.model === 'referralPointsExchange' && call.op === 'updateMany',
    );
    assert.deepStrictEqual(exchangeUpdates, [
      {
        model: 'referralPointsExchange',
        op: 'updateMany',
        args: {
          where: { userId: 'SRC', idempotencyKey: { in: ['same-request'] } },
          data: { idempotencyKey: null },
        },
      },
      {
        model: 'referralPointsExchange',
        op: 'updateMany',
        args: { where: { userId: 'SRC' }, data: { userId: 'TGT' } },
      },
    ]);
  });

  it('sums partner balances and deletes the source partner when both are partners', async () => {
    const { prisma, calls } = createMergeMock({
      source: { ...baseSource, partner: { id: 'P_SRC', balance: 700, totalEarned: 1000, totalWithdrawn: 300 } },
      target: { ...baseTarget, partner: { id: 'P_TGT' } },
    });
    await service(prisma).merge({ sourceId: 'SRC', targetId: 'TGT', choices: {}, confirm: true, actorAdminId: 'a' });

    const partnerUpdate = calls.find((c) => c.model === 'partner' && c.op === 'update');
    assert.deepStrictEqual((partnerUpdate?.args as { data: unknown }).data, {
      balance: { increment: 700 },
      totalEarned: { increment: 1000 },
      totalWithdrawn: { increment: 300 },
    });
    // Partner withdrawals re-pointed (Restrict) before deleting source partner.
    assert.ok(calls.some((c) => c.model === 'partnerWithdrawal' && c.op === 'updateMany'));
    assert.ok(calls.some((c) => c.model === 'partner' && c.op === 'delete'));
  });

  it('re-points a sole source partner to the target', async () => {
    const { prisma, calls } = createMergeMock({
      source: { ...baseSource, partner: { id: 'P_SRC', balance: 100, totalEarned: 100, totalWithdrawn: 0 } },
      target: { ...baseTarget, partner: null },
    });
    await service(prisma).merge({ sourceId: 'SRC', targetId: 'TGT', choices: {}, confirm: true, actorAdminId: 'a' });

    const partnerUpdate = calls.find((c) => c.model === 'partner' && c.op === 'update');
    assert.deepStrictEqual((partnerUpdate?.args as { data: unknown }).data, { userId: 'TGT' });
    assert.ok(!calls.some((c) => c.model === 'partner' && c.op === 'delete'));
  });

  it('keeps exactly one trial grant (deletes the source duplicate)', async () => {
    const { prisma, calls } = createMergeMock({
      source: { ...baseSource, trialGrant: { id: 'TG_SRC' } },
      target: { ...baseTarget, trialGrant: { id: 'TG_TGT' } },
    });
    await service(prisma).merge({ sourceId: 'SRC', targetId: 'TGT', choices: {}, confirm: true, actorAdminId: 'a' });

    assert.ok(calls.some((c) => c.model === 'trialGrant' && c.op === 'delete'));
    assert.ok(!calls.some((c) => c.model === 'trialGrant' && c.op === 'update'));
  });

  it('moves a sole source trial grant to the target', async () => {
    const { prisma, calls } = createMergeMock({
      source: { ...baseSource, trialGrant: { id: 'TG_SRC' } },
      target: { ...baseTarget, trialGrant: null },
    });
    await service(prisma).merge({ sourceId: 'SRC', targetId: 'TGT', choices: {}, confirm: true, actorAdminId: 'a' });

    const tgUpdate = calls.find((c) => c.model === 'trialGrant' && c.op === 'update');
    assert.deepStrictEqual((tgUpdate?.args as { data: unknown }).data, { userId: 'TGT' });
  });

  it('applies the source telegram/email to the target when keep=source', async () => {
    const { prisma, calls } = createMergeMock({ source: { ...baseSource }, target: { ...baseTarget } });
    await service(prisma).merge({
      sourceId: 'SRC',
      targetId: 'TGT',
      choices: { keepTelegram: 'source', keepEmail: 'source' },
      confirm: true,
      actorAdminId: 'a',
    });

    // The LAST user.update targets TGT with the survivors. The points are NOT
    // in it: the balance moves through the wallet, which leaves two ledger
    // rows behind — the source emptied, the target credited by the same
    // amount — and the summed balance is what the fixture rows now hold.
    const targetUpdate = [...calls].reverse().find(
      (c) => c.model === 'user' && c.op === 'update' && (c.args as { where: { id: string } }).where.id === 'TGT',
    );
    const data = (targetUpdate?.args as { data: Record<string, unknown> }).data;
    assert.equal(data.telegramId, BigInt(111));
    assert.equal(data.email, 'src@example.com');
    assert.equal('points' in data, false, 'the merge update must not write the balance by hand');
    assert.equal(data.maxSubscriptions, 2); // max(2,1)

    const ledgerRows = calls
      .filter((c) => c.model === 'pointsLedgerEntry' && c.op === 'create')
      .map((c) => (c.args as { data: Record<string, unknown> }).data);
    assert.deepEqual(
      ledgerRows.map((row) => [row.userId, row.delta, row.balanceAfter, row.source, row.referenceKey]),
      [
        ['SRC', -5, 0, 'ACCOUNT_MERGE', 'merge:SRC:out'],
        ['TGT', 5, 8, 'ACCOUNT_MERGE', 'merge:SRC:in'],
      ],
      'one row empties the source, one credits the survivor, and the survivor lands on 3 + 5',
    );
  });

  it('keeps the target login by default and deletes the source web account', async () => {
    const { prisma, calls } = createMergeMock({
      source: { ...baseSource, webAccount: { id: 'WA_SRC' } },
      target: { ...baseTarget, webAccount: { id: 'WA_TGT' } },
    });
    await service(prisma).merge({ sourceId: 'SRC', targetId: 'TGT', choices: {}, confirm: true, actorAdminId: 'a' });

    const waDelete = calls.find((c) => c.model === 'webAccount' && c.op === 'delete');
    assert.deepStrictEqual((waDelete?.args as { where: unknown }).where, { id: 'WA_SRC' });
    // A standing recovery hold on the deleted one moves to the kept one first.
    const carry = calls.findIndex((c) => c.model === 'authChallenge' && c.op === 'updateMany');
    assert.ok(carry >= 0 && carry < calls.indexOf(waDelete!), 'the hold was not carried over before the delete');
    const carried = calls[carry]?.args as { where: { webAccountId: string }; data: { webAccountId: string } };
    assert.equal(carried.where.webAccountId, 'WA_SRC');
    assert.equal(carried.data.webAccountId, 'WA_TGT');
  });

  it('keeps the source login when keepLogin=source (deletes target web account, re-points source)', async () => {
    const { prisma, calls } = createMergeMock({
      source: { ...baseSource, webAccount: { id: 'WA_SRC' } },
      target: { ...baseTarget, webAccount: { id: 'WA_TGT' } },
    });
    await service(prisma).merge({
      sourceId: 'SRC',
      targetId: 'TGT',
      choices: { keepLogin: 'source' },
      confirm: true,
      actorAdminId: 'a',
    });

    const waDelete = calls.find((c) => c.model === 'webAccount' && c.op === 'delete');
    assert.deepStrictEqual((waDelete?.args as { where: unknown }).where, { id: 'WA_TGT' });
    const carry = calls.findIndex((c) => c.model === 'authChallenge' && c.op === 'updateMany');
    assert.ok(carry >= 0 && carry < calls.indexOf(waDelete!), 'the hold was not carried over before the delete');
    const carried = calls[carry]?.args as { where: { webAccountId: string }; data: { webAccountId: string } };
    assert.equal(carried.where.webAccountId, 'WA_TGT');
    assert.equal(carried.data.webAccountId, 'WA_SRC');
    const waUpdate = calls.find((c) => c.model === 'webAccount' && c.op === 'update');
    assert.deepStrictEqual((waUpdate?.args as { data: unknown }).data, { userId: 'TGT' });
  });
});

import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import {
  PromocodeAvailability,
  PromocodeRewardType,
  ReferralRewardType,
  SubscriptionStatus,
  TrialClaimSource,
  TrialClaimStatus,
  WithdrawalStatus,
} from '@prisma/client';

import { AdminRewardsService } from '../src/modules/referrals/services/admin-rewards.service';
import { PartnersService } from '../src/modules/partners/services/partners.service';
import { AdminUserSubscriptionsController } from '../src/modules/users/controllers/admin-user-subscriptions.controller';

/**
 * ── THE COMMERCE SURFACES THAT WERE HALF-BUILT ────────────────────────────
 *
 * Four findings, four things that existed on one side and not on the other:
 *
 *   B3  `POST /admin/referrals/rewards/:id/revoke` had no UI, and the reward
 *       list filtered revoked rows out — so a revocation, once made, existed
 *       nowhere an operator could see.
 *   B5  `WithdrawalStatus.CANCELED` existed in the schema and in the panel's
 *       status list and NOTHING ever set it: a customer who changed their mind
 *       had to wait for an operator to reject the request while the money sat
 *       taken off their balance.
 *   B6  `TrialClaim` decided whether «Выдать триал» worked and was invisible:
 *       a full counter refused with no way to see what filled it or to clear a
 *       reservation that would never be paid.
 *   B7  «Выдать подписку» ignored `maxSubscriptions` — the cap the cabinet
 *       shows the customer and the checkout enforces.
 */

// ── B3: a revoked reward is part of the record ─────────────────────────────

function rewardRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'reward-1',
    referralId: 'ref-1',
    userId: 'user-1',
    type: ReferralRewardType.POINTS,
    amount: 500,
    isIssued: false,
    issuedAt: null,
    issuedBy: null,
    grantedBy: null,
    revokedAt: null,
    revokeReason: null,
    createdAt: new Date('2026-11-20T10:00:00.000Z'),
    user: {
      id: 'user-1',
      username: 'ivan',
      name: 'Иван',
      telegramId: BigInt('555000111'),
      email: null,
      webAccount: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    ...overrides,
  };
}

describe('B3: referral rewards — revoked rows are visible and mapped', () => {
  it('hides revoked rewards by default and shows them when asked', async () => {
    const wheres: unknown[] = [];
    const service = new AdminRewardsService(
      {
        referralReward: {
          findMany: async (args: { where: unknown }) => {
            wheres.push(args.where);
            return [];
          },
          count: async (args: { where: unknown }) => {
            wheres.push(args.where);
            return 0;
          },
        },
      } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await service.list({});
    // The default is unchanged: a revoked reward pays nothing, so listing it
    // beside live ones would invite an operator to issue it again.
    assert.deepStrictEqual(wheres[0], { revokedAt: null });

    await service.list({ revoked: 'true' });
    // The audit view: who called a reward back, and why.
    assert.deepStrictEqual(wheres[2], { revokedAt: { not: null } });
  });

  it('carries the revocation in the row the operator reads', async () => {
    const revokedAt = new Date('2026-11-25T12:00:00.000Z');
    const service = new AdminRewardsService(
      {
        referralReward: {
          findMany: async () => [
            rewardRecord({ revokedAt, revokeReason: 'Granted to the wrong customer' }),
          ],
          count: async () => 1,
        },
      } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const page = await service.list({ revoked: 'true' });

    assert.equal(page.items[0]?.revokedAt, revokedAt.toISOString());
    assert.equal(page.items[0]?.revokeReason, 'Granted to the wrong customer');
  });
});

// ── B5: the customer calls back a withdrawal ───────────────────────────────

describe('B5: a pending withdrawal can be called back by its owner', () => {
  function serviceWith(input: {
    readonly ownerId?: string;
    readonly status?: WithdrawalStatus;
    readonly transitionCount?: number;
    /** No row at all — the id names nothing. */
    readonly missing?: boolean;
  }) {
    const partnerUpdates: Array<{ where: unknown; data: unknown }> = [];
    const tx = {
      partnerWithdrawal: {
        updateMany: async () => ({ count: input.transitionCount ?? 1 }),
        findUnique: async () =>
          input.missing === true
            ? null
            : {
                id: 'withdrawal-1',
                partnerId: input.ownerId ?? 'partner-1',
                amount: 12_000,
                status: input.status ?? WithdrawalStatus.CANCELED,
                method: 'card',
                requisites: '4111',
                adminComment: null,
                processedBy: null,
                processedAt: new Date('2026-12-05T10:00:00.000Z'),
                createdAt: new Date('2026-12-01T10:00:00.000Z'),
                updatedAt: new Date('2026-12-05T10:00:00.000Z'),
                partner: { id: 'partner-1', isActive: true, user: null },
              },
      },
      partner: {
        update: async (args: { where: unknown; data: unknown }) => {
          partnerUpdates.push(args);
          return {};
        },
      },
    };
    const service = new PartnersService(
      { $transaction: async (run: (client: unknown) => Promise<unknown>) => run(tx) } as never,
      { info: () => undefined } as never,
      {} as never,
    );
    return { service, partnerUpdates };
  }

  it('moves PENDING to CANCELED, scoped to the owning partner, and credits the amount back', async () => {
    const { service, partnerUpdates } = serviceWith({});
    const result = await service.cancelWithdrawal({
      partnerId: 'partner-1',
      withdrawalId: 'withdrawal-1',
    });

    assert.equal(result.status, WithdrawalStatus.CANCELED);
    // The balance was debited at request time, exactly as the operator's
    // rejection restores it.
    assert.deepStrictEqual(partnerUpdates, [
      { where: { id: 'partner-1' }, data: { balance: { increment: 12_000 } } },
    ]);
  });

  it('refuses a withdrawal that is not the caller’s, as "not found"', async () => {
    const { service, partnerUpdates } = serviceWith({
      ownerId: 'someone-else',
      transitionCount: 0,
    });

    await assert.rejects(
      service.cancelWithdrawal({ partnerId: 'partner-1', withdrawalId: 'withdrawal-1' }),
      NotFoundException,
    );
    assert.deepStrictEqual(partnerUpdates, []);
  });

  it('refuses a withdrawal that is no longer pending, and says which case it is', async () => {
    const { service, partnerUpdates } = serviceWith({
      status: WithdrawalStatus.COMPLETED,
      transitionCount: 0,
    });

    await assert.rejects(
      service.cancelWithdrawal({ partnerId: 'partner-1', withdrawalId: 'withdrawal-1' }),
      (error: unknown) =>
        error instanceof BadRequestException && /Only pending withdrawals/.test(error.message),
    );
    // Money already paid is not minted back.
    assert.deepStrictEqual(partnerUpdates, []);
  });
});

// ── B6 and B7: the user card's subscription surface ────────────────────────

interface ControllerFixture {
  readonly claims?: readonly Record<string, unknown>[];
  readonly claimStatus?: TrialClaimStatus;
  readonly capacityAvailable?: boolean;
}

/**
 * A request the audit writer can read. `extractRequestMetadata` takes the
 * address off the socket, so a bare `{}` makes every audited path throw before
 * it can reach its assertion.
 */
function requestMock() {
  return {
    headers: {},
    ip: '127.0.0.1',
    socket: { remoteAddress: '127.0.0.1' },
    get: () => undefined,
  } as never;
}

function subscriptionsController(fixture: ControllerFixture = {}) {
  const auditRows: Array<{ action: string; metadata: Record<string, unknown> }> = [];
  const claimUpdates: Array<Record<string, unknown>> = [];
  const createdSubscriptions: Array<Record<string, unknown>> = [];

  const prismaService = {
    user: {
      findFirst: async () => ({
        id: 'user-1',
        telegramId: BigInt('555000111'),
        name: 'Иван',
        username: 'ivan',
      }),
      findUnique: async () => ({ id: 'user-1', telegramId: BigInt('555000111') }),
    },
    plan: {
      findUnique: async () => ({
        id: 'plan-1',
        name: 'Premium',
        type: 'TRAFFIC',
        trafficLimit: 100,
        deviceLimit: 3,
        trafficLimitStrategy: 'MONTH',
        internalSquads: [],
        externalSquad: null,
        secondPart: null,
        tag: null,
        icon: null,
      }),
    },
    trialClaim: {
      findMany: async () => fixture.claims ?? [],
      findFirst: async () =>
        fixture.claimStatus === undefined ? null : { id: 'claim-1', status: fixture.claimStatus },
      update: async (args: { data: Record<string, unknown> }) => {
        claimUpdates.push(args.data);
        return {
          id: 'claim-1',
          status: TrialClaimStatus.RELEASED,
          releasedAt: args.data['releasedAt'],
          releaseReason: args.data['releaseReason'],
        };
      },
      aggregate: async () => ({ _sum: { units: (fixture.claims ?? []).length } }),
    },
    subscription: {
      create: async (args: { data: Record<string, unknown> }) => {
        createdSubscriptions.push(args.data);
        return { id: 'sub-9', remnawaveId: null, ...args.data };
      },
      findUniqueOrThrow: async () => ({ id: 'sub-9' }),
    },
    $transaction: async (run: (client: unknown) => Promise<unknown>) =>
      run({
        subscription: {
          create: async (args: { data: Record<string, unknown> }) => {
            createdSubscriptions.push(args.data);
            return { id: 'sub-9', remnawaveId: null, ...args.data };
          },
        },
      }),
    adminAuditLog: {
      create: async (args: { data: { action: string; metadata: Record<string, unknown> } }) => {
        auditRows.push({ action: args.data.action, metadata: args.data.metadata });
        return {};
      },
    },
    // `enqueueSubscriptionSync` writes the job row itself before handing it to
    // the queue; without it the grant path throws after the subscription exists.
    profileSyncJob: {
      create: async () => ({ id: 'sync-job-1' }),
    },
  };

  const controller = new AdminUserSubscriptionsController(
    prismaService as never,
    { getDevices: async () => ({ devices: [] }) } as never,
    { enqueue: async () => undefined } as never,
    { info: () => undefined, error: () => undefined } as never,
    {} as never,
    {} as never,
    {
      readFlags: async () => ({}),
      enterNewSubscriptionInTransaction: async () => undefined,
    } as never,
    {
      getSubscriptionCapacity: async () =>
        fixture.capacityAvailable === false
          ? {
              activeSubscriptionCount: 3,
              effectiveMaxSubscriptions: 2,
              capacityAvailable: false,
              convertibleTrialId: null,
            }
          : {
              activeSubscriptionCount: 1,
              effectiveMaxSubscriptions: 2,
              capacityAvailable: true,
              convertibleTrialId: null,
            },
    } as never,
  );

  return { controller, auditRows, claimUpdates, createdSubscriptions };
}

describe('B6: the trial ledger the panel never showed', () => {
  it('lists every claim with the units the grant path counts', async () => {
    const { controller } = subscriptionsController({
      claims: [
        {
          id: 'claim-1',
          planId: 'plan-1',
          status: TrialClaimStatus.RESERVED,
          source: TrialClaimSource.PAID,
          units: 1,
          reservedAt: new Date('2026-12-01T10:00:00.000Z'),
          consumedAt: null,
          releasedAt: null,
          releaseReason: null,
          subscriptionId: null,
          transactionId: 'tx-1',
        },
        {
          id: 'claim-2',
          planId: 'plan-1',
          status: TrialClaimStatus.CONSUMED,
          source: TrialClaimSource.PAID,
          units: 1,
          reservedAt: null,
          consumedAt: new Date('2026-11-01T10:00:00.000Z'),
          releasedAt: null,
          releaseReason: null,
          subscriptionId: 'sub-1',
          transactionId: 'tx-2',
        },
      ],
    });

    const page = await controller.listTrialClaims('555000111');

    assert.equal(page.claims.length, 2);
    assert.equal(page.claims[0]?.reservedAt, '2026-12-01T10:00:00.000Z');
    // `null` when a row has no reservation date — the row exists for an
    // imported legacy claim too.
    assert.equal(page.claims[1]?.reservedAt, null);
    assert.equal(page.committedUnits, 2);
  });

  it('releases an unresolved reservation and leaves the trail behind it', async () => {
    const { controller, auditRows, claimUpdates } = subscriptionsController({
      claimStatus: TrialClaimStatus.RESERVED,
    });

    const released = await controller.releaseTrialClaim(
      '555000111',
      'claim-1',
      { id: 'admin-1' } as never,
      requestMock(),
    );

    assert.equal(released.status, TrialClaimStatus.RELEASED);
    assert.equal(claimUpdates[0]?.['releaseReason'], 'admin_release');
    // The row is not deleted: `releasedAt` + a reason say a human freed the
    // quota, and the payment path revives the claim if that draft is ever paid.
    assert.deepStrictEqual(auditRows.map((row) => row.action), ['user.trial_claim.released']);
    assert.equal(auditRows[0]?.metadata['claimId'], 'claim-1');
  });

  it('refuses to rewrite a consumed trial', async () => {
    const { controller, claimUpdates } = subscriptionsController({
      claimStatus: TrialClaimStatus.CONSUMED,
    });

    await assert.rejects(
      controller.releaseTrialClaim(
        '555000111',
        'claim-1',
        { id: 'admin-1' } as never,
        requestMock(),
      ),
      (error: unknown) =>
        error instanceof BadRequestException && /consumed trial is history/.test(error.message),
    );
    assert.deepStrictEqual(claimUpdates, []);
  });
});

describe('B7: giving a subscription respects the customer’s own cap', () => {
  it('refuses the grant that would exceed maxSubscriptions, naming both numbers', async () => {
    const { controller, createdSubscriptions } = subscriptionsController({
      capacityAvailable: false,
    });

    await assert.rejects(
      controller.giveSubscription(
        '555000111',
        { planId: 'plan-1', durationDays: 30 },
        { id: 'admin-1' } as never,
        requestMock(),
      ),
      (error: unknown) => {
        assert.ok(error instanceof ConflictException);
        const body = error.getResponse() as Record<string, unknown>;
        assert.equal(body['code'], 'SUBSCRIPTION_LIMIT_REACHED');
        assert.equal(body['activeSubscriptionCount'], 3);
        assert.equal(body['maxSubscriptions'], 2);
        return true;
      },
    );
    // Nothing was created, so the customer's cabinet keeps telling the truth.
    assert.deepStrictEqual(createdSubscriptions, []);
  });

  it('grants above the cap only with the operator’s explicit confirmation', async () => {
    const { controller, createdSubscriptions } = subscriptionsController({
      capacityAvailable: false,
    });

    const created = await controller.giveSubscription(
      '555000111',
      { planId: 'plan-1', durationDays: 30, confirmAboveLimit: true },
      { id: 'admin-1' } as never,
      requestMock(),
    );

    assert.equal(created.id, 'sub-9');
    assert.equal(createdSubscriptions.length, 1);
    assert.equal(createdSubscriptions[0]?.['status'], SubscriptionStatus.ACTIVE);
  });

  it('grants normally while the customer is under the cap', async () => {
    const { controller, createdSubscriptions } = subscriptionsController({
      capacityAvailable: true,
    });

    await controller.giveSubscription(
      '555000111',
      { planId: 'plan-1', durationDays: 30 },
      { id: 'admin-1' } as never,
      requestMock(),
    );

    assert.equal(createdSubscriptions.length, 1);
  });
});

// ── A1/A3: the promocode contract the SPA now relies on ────────────────────

describe('A1/A3: promocode availability cannot be ALLOWED with nobody on the list', () => {
  it('is the invariant the form and the API share', () => {
    // The service-level proof lives in `promocode-crud.service.spec.ts`; this
    // pins the enum value the form sends and the API validates against.
    assert.equal(PromocodeAvailability.ALLOWED, 'ALLOWED');
    assert.equal(PromocodeRewardType.DURATION, 'DURATION');
  });
});

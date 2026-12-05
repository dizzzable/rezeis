import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BadRequestException, ConflictException, NotFoundException, ValidationPipe } from '@nestjs/common';

import { AddOnsService } from '../src/modules/add-ons/services/add-ons.service';
import { PlanDeletionService } from '../src/modules/plans/services/plan-deletion.service';
import { InternalReferralsController } from '../src/modules/referrals/controllers/internal-referrals.controller';
import { AdminUserSubscriptionsController } from '../src/modules/users/controllers/admin-user-subscriptions.controller';
import { GiveSubscriptionDto } from '../src/modules/users/dto/give-subscription.dto';

/**
 * ── w2-commerce: the second half of the commerce domain ───────────────────
 *
 * Five surfaces that existed on one side of the wire and not the other:
 *
 *   B10  `AddOn.orderIndex` decided the cabinet's catalogue order and no route
 *        wrote it — the only way to reorder add-ons was recreating them.
 *   D2   A plan hidden by a SOFT delete was invisible everywhere and could not
 *        be restored, although the row (and its window until the 04:30 sweep)
 *        is still there.
 *   C2   A promocode's `UserPendingDiscount` grant is what the cabinet prices
 *        through, and no controller read or revoked one.
 *   C1   The cabinet's revoke-invite chain called a panel route that did not
 *        exist, so the whole chain answered 404.
 *   D1   `expiresAt: null` is a real state of a subscription and neither a
 *        grant nor the editor could write it.
 */

// ── B10: reorder writes orderIndex and nothing else ────────────────────────

function addOnRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'addon-1',
    name: 'Extra 50GB',
    description: null,
    type: 'EXTRA_TRAFFIC',
    lifetime: 'UNTIL_NEXT_RESET',
    freeUsesPerTerm: 0,
    cashbackMode: 'INHERIT',
    cashbackPercent: null,
    cashbackPoints: null,
    revision: 3,
    icon: null,
    value: 50,
    isActive: true,
    archivedAt: null,
    orderIndex: 7,
    applicablePlanIds: [],
    prices: [],
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...overrides,
  };
}

describe('B10: add-on reorder', () => {
  function buildAddOns(order: readonly ReturnType<typeof addOnRecord>[]) {
    const updates: Array<{ id: string; orderIndex: number; revision?: unknown }> = [];
    const prisma = {
      addOn: {
        findMany: async () => order.map((row) => ({ ...row })),
        update: async (args: { where: { id: string }; data: Record<string, unknown> }) => {
          updates.push({
            id: args.where.id,
            orderIndex: args.data.orderIndex as number,
            revision: args.data.revision,
          });
          return addOnRecord({ id: args.where.id });
        },
      },
      $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback(prisma),
    };
    return { service: new AddOnsService(prisma as never), updates };
  }

  it('writes each id to its position and skips an id that no longer exists', async () => {
    const { service, updates } = buildAddOns([
      addOnRecord({ id: 'a' }),
      addOnRecord({ id: 'b' }),
      addOnRecord({ id: 'c' }),
    ]);

    await service.reorder(['c', 'deleted-meanwhile', 'a', 'b']);

    assert.deepStrictEqual(
      updates.map((row) => [row.id, row.orderIndex]),
      [
        ['c', 0],
        // `deleted-meanwhile` takes no slot: 'a' is first after 'c'.
        ['a', 1],
        ['b', 2],
      ],
    );
  });

  it('never bumps the catalogue revision — a position is not part of the offer', async () => {
    const { service, updates } = buildAddOns([addOnRecord({ id: 'a' }), addOnRecord({ id: 'b' })]);

    await service.reorder(['b', 'a']);

    for (const update of updates) {
      assert.strictEqual(update.revision, undefined);
    }
  });
});

// ── D2: the undo window of a soft delete ───────────────────────────────────

describe('D2: deleted plans can be listed and restored', () => {
  const CONTEXT = {
    currentAdmin: { id: 'admin-1' } as never,
    requestMetadata: { requestId: 'req-1', remoteAddress: '203.0.113.7', userAgent: 'spec' },
  };

  function buildPlanDeletion(locked: Record<string, unknown> | null) {
    const planUpdates: Array<Record<string, unknown>> = [];
    let findFirstArgs: unknown = null;
    const audits: Array<{ action: string; metadata: Record<string, unknown> }> = [];
    const prisma = {
      plan: {
        findFirst: async (args: unknown) => {
          findFirstArgs = args;
          return { orderIndex: 4 };
        },
        update: async (args: { data: Record<string, unknown> }) => {
          planUpdates.push(args.data);
          return {
            id: 'plan-1',
            name: 'Старт',
            isActive: args.data.isActive,
            isArchived: args.data.isArchived,
            orderIndex: args.data.orderIndex,
          };
        },
        findMany: async () => [
          {
            id: 'plan-1',
            name: 'Старт',
            deletedAt: new Date('2026-12-01T10:00:00.000Z'),
            deletedWhileOnSale: true,
            isArchived: true,
          },
        ],
      },
      adminAuditLog: {
        create: async (args: { data: { action: string; metadata: Record<string, unknown> } }) => {
          audits.push({ action: args.data.action, metadata: args.data.metadata });
          return {};
        },
      },
      $queryRaw: async () => (locked === null ? [] : [locked]),
      $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback(prisma),
    };
    const service = new PlanDeletionService(prisma as never, {} as never);
    return { service, planUpdates, audits, findFirstArgs: () => findFirstArgs };
  }

  it('lists soft-deleted plans with the flag a restore writes back', async () => {
    const { service } = buildPlanDeletion(null);
    const rows = await service.listDeletedPlans();
    assert.deepStrictEqual(rows, [
      {
        id: 'plan-1',
        name: 'Старт',
        deletedAt: '2026-12-01T10:00:00.000Z',
        deletedWhileOnSale: true,
        isArchived: true,
      },
    ]);
  });

  it('restores a plan deleted while on sale back ON sale, at the end of the order', async () => {
    const { service, planUpdates, audits } = buildPlanDeletion({
      id: 'plan-1',
      name: 'Старт',
      deletedAt: new Date('2026-12-01T10:00:00.000Z'),
      isActive: false,
      isArchived: true,
      deletedWhileOnSale: true,
    });

    const restored = await service.restorePlan('plan-1', CONTEXT);

    assert.deepStrictEqual(planUpdates, [
      {
        deletedAt: null,
        deletedWhileOnSale: false,
        isArchived: false,
        isActive: true,
        orderIndex: 5,
      },
    ]);
    assert.strictEqual(restored.isActive, true);
    assert.strictEqual(audits[0]?.action, 'plans.restored');
    assert.strictEqual(audits[0]?.metadata['planId'], 'plan-1');
  });

  it('restores a plan deleted OFF sale visible but not on sale', async () => {
    const { service, planUpdates } = buildPlanDeletion({
      id: 'plan-1',
      name: 'Старт',
      deletedAt: new Date('2026-12-01T10:00:00.000Z'),
      isActive: false,
      isArchived: true,
      deletedWhileOnSale: false,
    });

    await service.restorePlan('plan-1', CONTEXT);

    assert.strictEqual(planUpdates[0]?.isActive, false);
    assert.strictEqual(planUpdates[0]?.isArchived, false);
  });

  it('refuses a plan that is not deleted and answers 404 for one the sweep already removed', async () => {
    const live = buildPlanDeletion({
      id: 'plan-1',
      name: 'Старт',
      deletedAt: null,
      isActive: true,
      isArchived: false,
      deletedWhileOnSale: false,
    });
    await assert.rejects(() => live.service.restorePlan('plan-1', CONTEXT), ConflictException);

    const swept = buildPlanDeletion(null);
    await assert.rejects(() => swept.service.restorePlan('plan-1', CONTEXT), NotFoundException);
  });
});

// ── C2: the discount the cabinet prices through ────────────────────────────

describe('C2: pending discounts are visible and revocable', () => {
  const ADMIN = { id: 'admin-1' } as never;
  const REQ = {
    headers: {},
    method: 'GET',
    url: '/admin/users/777/pending-discounts',
    ip: '203.0.113.7',
    get: () => undefined,
  } as never;

  function buildController(grants: readonly Record<string, unknown>[], updateFails = false) {
    const audits: Array<{ action: string; metadata: Record<string, unknown> }> = [];
    const updates: Array<Record<string, unknown>> = [];
    const prisma = {
      user: { findFirst: async () => ({ id: 'user-1' }), findUnique: async () => ({ id: 'user-1' }) },
      userPendingDiscount: {
        findMany: async () => [...grants],
        findFirst: async () => grants[0] ?? null,
        update: async (args: { data: Record<string, unknown> }) => {
          if (updateFails) throw new Error('write refused');
          updates.push(args.data);
          return { id: 'grant-1', expiresAt: args.data.expiresAt as Date };
        },
      },
      plan: { findMany: async () => [{ id: 'plan-1', name: 'Старт' }] },
      adminAuditLog: {
        create: async (args: { data: { action: string; metadata: Record<string, unknown> } }) => {
          audits.push({ action: args.data.action, metadata: args.data.metadata });
          return {};
        },
      },
    };
    const controller = new AdminUserSubscriptionsController(
      prisma as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      null as never,
      undefined,
    );
    return { controller, updates, audits };
  }

  it('lists grants newest-first with plan names and whether the checkout could spend them', async () => {
    const { controller } = buildController([
      {
        id: 'grant-1',
        percent: 15,
        allowedPlanIds: ['plan-1'],
        expiresAt: new Date(Date.now() + 86_400_000),
        consumedAt: null,
        sourcePromocodeId: 'promo-1',
        createdAt: new Date('2026-12-01T10:00:00.000Z'),
      },
      {
        id: 'grant-2',
        percent: 10,
        allowedPlanIds: [],
        expiresAt: null,
        consumedAt: new Date('2026-12-02T10:00:00.000Z'),
        sourcePromocodeId: null,
        createdAt: new Date('2026-12-01T09:00:00.000Z'),
      },
    ]);

    const answer = await controller.listPendingDiscounts('777');

    assert.strictEqual(answer.discounts.length, 2);
    assert.deepStrictEqual(answer.discounts[0]?.allowedPlans, [{ id: 'plan-1', name: 'Старт' }]);
    assert.strictEqual(answer.discounts[0]?.spendable, true);
    // A spent grant is listed, and is NOT spendable.
    assert.strictEqual(answer.discounts[1]?.spendable, false);
    assert.strictEqual(answer.discounts[1]?.consumedAt, '2026-12-02T10:00:00.000Z');
  });

  it('revokes an unspent grant by expiring it now, and records who did it', async () => {
    const { controller, updates, audits } = buildController([
      {
        id: 'grant-1',
        percent: 15,
        expiresAt: new Date(Date.now() + 86_400_000),
        consumedAt: null,
      },
    ]);

    const answer = await controller.revokePendingDiscount('777', 'grant-1', ADMIN, REQ);

    assert.strictEqual(updates.length, 1);
    assert.ok(updates[0]?.expiresAt instanceof Date);
    assert.strictEqual(typeof answer.expiresAt, 'string');
    assert.strictEqual(audits[0]?.action, 'user.pending_discount.revoked');
    assert.strictEqual(audits[0]?.metadata['percent'], 15);
  });

  it('refuses a spent grant — reversing that is a refund, not a discount edit', async () => {
    const { controller, updates } = buildController([
      {
        id: 'grant-1',
        percent: 15,
        expiresAt: null,
        consumedAt: new Date('2026-12-02T10:00:00.000Z'),
      },
    ]);

    await assert.rejects(
      () => controller.revokePendingDiscount('777', 'grant-1', ADMIN, REQ),
      BadRequestException,
    );
    assert.strictEqual(updates.length, 0);
  });
});

// ── C1: the cabinet's revoke-invite chain ──────────────────────────────────

describe('C1: internal referral invite revoke', () => {
  /**
   * The route's `:userRef` is a reiwa_id (CUID) or a numeric telegramId —
   * `parseUserReference` refuses anything else with a 400, so a fixture id like
   * `user-1` would answer that instead of the behaviour under test.
   */
  const CALLER = 'cmphfcr6i007v01jg0lcu653h';

  function buildController(invite: Record<string, unknown> | null) {
    const revoked: string[] = [];
    const prisma = {
      user: { findUnique: async () => ({ id: CALLER, points: 0 }) },
      referralInvite: { findUnique: async () => invite },
    };
    const referralsService = {
      revokeInvite: async (inviteId: string) => {
        revoked.push(inviteId);
        return { id: inviteId, token: 'tok', revokedAt: '2026-12-05T00:00:00.000Z' };
      },
    };
    const controller = new InternalReferralsController(
      prisma as never,
      referralsService as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { controller, revoked };
  }

  it('revokes the caller’s own invite', async () => {
    const { controller, revoked } = buildController({
      inviterId: CALLER,
      consumedAt: null,
    });

    const answer = (await controller.revokeInvite(CALLER, 'invite-1')) as { id: string };

    assert.deepStrictEqual(revoked, ['invite-1']);
    assert.strictEqual(answer.id, 'invite-1');
  });

  it('answers 404 for somebody else’s invite — the id is not a capability', async () => {
    const { controller, revoked } = buildController({
      inviterId: 'someone-else',
      consumedAt: null,
    });

    await assert.rejects(() => controller.revokeInvite(CALLER, 'invite-1'), NotFoundException);
    assert.deepStrictEqual(revoked, []);
  });

  it('refuses an invite somebody already spent', async () => {
    const { controller, revoked } = buildController({
      inviterId: CALLER,
      consumedAt: new Date('2026-12-01T10:00:00.000Z'),
    });

    // The message is asserted as well as the class: a 400 raised by anything
    // else on the way in (a malformed reference, say) must not pass for this.
    await assert.rejects(
      () => controller.revokeInvite(CALLER, 'invite-1'),
      (error: unknown) => {
        assert.ok(error instanceof BadRequestException);
        assert.match(String(error.message), /already been used/);
        return true;
      },
    );
    assert.deepStrictEqual(revoked, []);
  });
});

// ── D1: lifetime as a real write ───────────────────────────────────────────

describe('D1: a subscription without an end date', () => {
  it('accepts a grant with no term when lifetime is set, and still demands days otherwise', async () => {
    const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true });

    const lifetime = await pipe.transform(
      { planId: 'plan-1', lifetime: true },
      { type: 'body', metatype: GiveSubscriptionDto },
    );
    assert.strictEqual(lifetime.lifetime, true);

    await assert.rejects(() =>
      pipe.transform(
        { planId: 'plan-1' },
        { type: 'body', metatype: GiveSubscriptionDto },
      ),
    );
  });

  it('clears the expiry through the editor and lets the term model follow it', async () => {
    const updates: Array<Record<string, unknown>> = [];
    const followed: string[] = [];
    const sub = {
      id: 'sub-1',
      userId: 'user-1',
      status: 'ACTIVE',
      expiresAt: new Date('2027-01-01T00:00:00.000Z'),
      remnawaveId: null,
      planSnapshot: {},
      trafficLimit: 100,
      deviceLimit: 3,
      internalSquads: [],
      externalSquad: null,
      secondPart: null,
    };
    const prisma = {
      subscription: {
        findUnique: async () => sub,
        update: async (args: { data: Record<string, unknown> }) => {
          updates.push(args.data);
          return { ...sub, ...args.data };
        },
      },
      adminAuditLog: { create: async () => ({}) },
      $executeRaw: async () => 1,
      $transaction: async (callback: (tx: unknown) => Promise<unknown>) => callback(prisma),
    };
    const hooks = {
      followExpiryInTransaction: async (_tx: unknown, subscriptionId: string) => {
        followed.push(subscriptionId);
        return { outcome: 'ALIGNED' };
      },
    };
    const controller = new AdminUserSubscriptionsController(
      prisma as never,
      null as never,
      null as never,
      { warn: () => undefined, info: () => undefined } as never,
      null as never,
      null as never,
      hooks as never,
      undefined,
    );

    await controller.updateSubscription(
      'sub-1',
      { expiresAt: null },
      { id: 'admin-1' } as never,
      { headers: {}, method: 'PATCH', url: '/x', ip: '127.0.0.1', get: () => undefined } as never,
    );

    assert.strictEqual(updates.length, 1);
    assert.strictEqual(updates[0]?.expiresAt, null);
    assert.deepStrictEqual(followed, ['sub-1']);
  });
});

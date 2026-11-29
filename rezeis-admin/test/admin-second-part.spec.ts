import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BadRequestException, HttpException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import { AdminUserSubscriptionsController } from '../src/modules/users/controllers/admin-user-subscriptions.controller';
import {
  describeAdminSecondPart,
  summariseTrafficAddOns,
} from '../src/modules/users/utils/subscription-traffic-add-ons.util';
import { NOT_IN_TERM_MODEL } from './helpers/term-model-hooks';

/**
 * THE SECOND PART ON THE OPERATOR'S USER CARD (23.11.2026).
 *
 * A subscription of two parts has a second traffic limit and a second
 * Remnawave profile, and until now the card showed neither. The operator can
 * now see the second part, type its limit by the first part's rule, and reset
 * its traffic alone — while «Сбросить трафик» stays the whole subscription's.
 * The add-on line under each limit names the add-ons inside THAT limit.
 */

const ACTING_ADMIN = { id: 'admin-1' } as never;
const ACTING_REQUEST = {
  headers: { 'x-request-id': 'req-1', 'user-agent': 'node:test' },
  ip: '10.0.0.7',
  socket: { remoteAddress: null },
} as never;

const part = (trafficLimit: number | null, squad = 'squad-bypass') => ({
  internalSquads: [squad],
  trafficLimit,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary' as const,
});

const TWO_PARTS = {
  id: 'sub-1',
  userId: 'user-1',
  trafficLimit: 100,
  deviceLimit: 3,
  internalSquads: ['squad-a'],
  externalSquad: null,
  planSnapshot: { id: 'plan-old', trafficLimit: 100, deviceLimit: 3, internalSquads: ['squad-a'], externalSquad: null },
  remnawaveId: '42',
  remnawavePanelId: 42,
  remnawavePanelUsername: 'rz_first',
  configUrl: null,
  secondPart: part(50),
  secondTrafficLimit: 50,
  secondRemnawaveId: '77',
  expiresAt: new Date('2099-01-01T00:00:00.000Z'),
  user: { isBlocked: false },
};

function editor(stored: Record<string, unknown> = TWO_PARTS, plan: Record<string, unknown> | null = null) {
  const updates: Array<Record<string, unknown>> = [];
  const jobs: Array<Record<string, unknown>> = [];
  const audits: Array<{ action: string; metadata: Record<string, unknown> }> = [];
  const resets: unknown[] = [];
  let failSecondReset = false;
  const controller = new AdminUserSubscriptionsController(
    {
      subscription: { findUnique: async () => ({ ...stored }) },
      plan: { findUnique: async () => plan },
      $transaction: async (callback: (tx: unknown) => Promise<unknown>) =>
        callback({
          $executeRaw: async () => 1,
          $queryRaw: async () => [{ id: 'sub-1' }],
          subscription: {
            findUnique: async () => ({ ...stored }),
            update: async ({ data }: { data: Record<string, unknown> }) => {
              updates.push(data);
              return { ...stored, ...data };
            },
          },
          subscriptionEffectiveProjection: { findUnique: async () => null },
          profileSyncJob: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
              jobs.push(data);
              return { id: 'sync-1' };
            },
          },
        }),
      adminAuditLog: {
        create: async ({ data }: { data: { action: string; metadata: Record<string, unknown> } }) => {
          audits.push({ action: data.action, metadata: data.metadata });
          return {};
        },
      },
    } as never,
    {
      resetPanelUserTraffic: async (ref: unknown) => {
        if (ref === '77' && failSecondReset) throw new Error('Remnawave said no');
        resets.push(ref);
      },
      getPanelUserOutcome: async () => ({ kind: 'missing' }),
    } as never,
    { enqueue: async () => undefined } as never,
    { warn: () => undefined } as never,
    {} as never,
    {} as never,
    NOT_IN_TERM_MODEL as never,
  );
  const patch = (body: Record<string, unknown>) =>
    controller.updateSubscription('sub-1', body, ACTING_ADMIN, ACTING_REQUEST);
  const reset = (body?: Record<string, unknown>) => controller.resetTraffic('sub-1', ACTING_ADMIN, ACTING_REQUEST, body);
  return {
    patch,
    reset,
    updates,
    jobs,
    audits,
    resets,
    refuseSecondReset: () => {
      failSecondReset = true;
    },
  };
}

function isBadRequest(error: unknown): boolean {
  return error instanceof BadRequestException && (error as HttpException).getStatus() === 400;
}

describe('PATCH /admin/users/subscriptions/:id — the second part\'s limit', () => {
  it('writes the effective limit, pushes it, and records who moved it', async () => {
    const env = editor();

    await env.patch({ secondTrafficLimit: 80 });

    assert.deepEqual(env.updates, [{ secondTrafficLimit: 80 }]);
    assert.equal(env.jobs.length, 1, 'the sync job that carries it to the second profile');
    assert.equal(env.jobs[0]?.['action'], 'UPDATE');
    const audit = env.audits.find((entry) => entry.action === 'user.subscription.second_part_limit_changed');
    assert.deepEqual(audit?.metadata['change'], { from: 50, to: 80 });
    // What the plan issued is not the operator's to edit here.
    assert.equal('secondPart' in (env.updates[0] ?? {}), false);
  });

  it('`null` is unlimited, as for the first part', async () => {
    const env = editor();

    await env.patch({ secondTrafficLimit: null });

    assert.deepEqual(env.updates, [{ secondTrafficLimit: null }]);
  });

  it('refuses what the first part\'s limit refuses: zero, a fraction, a word — a 400 that names the field', async () => {
    for (const bad of [0, -5, 1.5, 'abc']) {
      const env = editor();
      await assert.rejects(
        () => env.patch({ secondTrafficLimit: bad }),
        (error: unknown) => isBadRequest(error) && /secondTrafficLimit/.test((error as Error).message),
        String(bad),
      );
      assert.deepEqual(env.updates, [], String(bad));
    }
  });

  it('refuses it on a subscription of one part: there is no second profile for the number to reach', async () => {
    const env = editor({ ...TWO_PARTS, secondPart: null, secondTrafficLimit: null, secondRemnawaveId: null });

    await assert.rejects(() => env.patch({ secondTrafficLimit: 80 }), isBadRequest);
    assert.deepEqual(env.updates, []);
  });

  it('records nothing for a save that re-sends the limit the part already has', async () => {
    const env = editor();

    await env.patch({ secondTrafficLimit: 50 });

    assert.equal(env.audits.some((entry) => entry.action === 'user.subscription.second_part_limit_changed'), false);
  });
});

describe('«Назначить план» gives the subscription the plan\'s second part', () => {
  const PLAN = {
    id: 'plan-new',
    name: 'Premium',
    type: 'BOTH',
    trafficLimit: 200,
    deviceLimit: 5,
    trafficLimitStrategy: 'NO_RESET',
    internalSquads: ['squad-b'],
    externalSquad: null,
    duration: 30,
  };

  it('the assigned plan\'s part, with what the second part held above the old plan\'s carried', async () => {
    // 50 issued, 70 held: +20 above the old plan carries onto the new plan's 80.
    const env = editor({ ...TWO_PARTS, secondTrafficLimit: 70 }, { ...PLAN, secondPart: part(80, 'squad-new') });

    await env.patch({ planId: 'plan-new' });

    assert.deepEqual(env.updates[0]?.['secondPart'], part(80, 'squad-new'));
    assert.equal(env.updates[0]?.['secondTrafficLimit'], 100);
  });

  it('a plan of one part takes the second part away', async () => {
    const env = editor(TWO_PARTS, { ...PLAN, secondPart: null });

    await env.patch({ planId: 'plan-new' });

    assert.equal(env.updates[0]?.['secondPart'], Prisma.DbNull);
    assert.equal(env.updates[0]?.['secondTrafficLimit'], null);
  });

  it('writes nothing about a second part between two plans of one part', async () => {
    const env = editor({ ...TWO_PARTS, secondPart: null, secondTrafficLimit: null, secondRemnawaveId: null }, { ...PLAN, secondPart: null });

    await env.patch({ planId: 'plan-new' });

    assert.equal('secondPart' in (env.updates[0] ?? {}), false);
  });
});

describe('POST /admin/users/subscriptions/:id/reset-traffic — the parts', () => {
  it('«Сбросить трафик» is the subscription\'s traffic: both profiles, the first first', async () => {
    const env = editor();

    const answer = await env.reset();

    assert.equal(env.resets.length, 2);
    assert.equal((env.resets[0] as { remnawaveId: string }).remnawaveId, '42');
    assert.equal(env.resets[1], '77');
    assert.deepEqual(answer, { reset: true, secondPartReset: true });
  });

  it('says so, and still answers reset, when Remnawave would not reset the second profile', async () => {
    const env = editor();
    env.refuseSecondReset();

    const answer = await env.reset();

    assert.deepEqual(answer, { reset: true, secondPartReset: false });
    assert.equal(env.resets.length, 1, 'the first profile was reset');
  });

  it('«Сбросить трафик второй части» resets the second profile and only it', async () => {
    const env = editor();

    const answer = await env.reset({ part: 'secondary' });

    assert.deepEqual(env.resets, ['77']);
    assert.deepEqual(answer, { reset: true, part: 'secondary' });
    const audit = env.audits.find((entry) => entry.action === 'user.subscription.traffic_reset');
    assert.equal(audit?.metadata['part'], 'secondary');
  });

  it('a subscription of one part answers as it always did, and has no second part to reset', async () => {
    const onePart = { ...TWO_PARTS, secondPart: null, secondTrafficLimit: null, secondRemnawaveId: null };

    const whole = editor(onePart);
    assert.deepEqual(await whole.reset(), { reset: true });
    assert.equal(whole.resets.length, 1);

    const second = editor(onePart);
    assert.deepEqual(await second.reset({ part: 'secondary' }), { reset: false, message: 'No second Remnawave profile linked' });
    assert.deepEqual(second.resets, []);
  });

  it('refuses a part that is not one', async () => {
    const env = editor();

    await assert.rejects(() => env.reset({ part: 'primary' }), isBadRequest);
    assert.deepEqual(env.resets, []);
  });
});

describe('the add-on share of each part\'s limit', () => {
  const GIB = 1024n * 1024n * 1024n;
  const row = (gb: bigint, targetPart?: 'primary' | 'secondary') => ({
    subscriptionId: 'sub-1',
    totalValue: gb * GIB,
    lifetime: 'UNTIL_SUBSCRIPTION_END' as const,
    expiresAt: new Date('2026-12-31T00:00:00.000Z'),
    expiryEpoch: null,
    applicabilitySnapshot: targetPart === undefined ? {} : { targetPart },
  });
  const rows = [row(50n), row(30n, 'primary'), row(20n, 'secondary')];

  it('counts an add-on bought for the second part under the second limit, not the first', () => {
    assert.equal(summariseTrafficAddOns(rows).get('sub-1')?.totalGb, 80, 'the first part: everything not bought for the second');
    assert.equal(summariseTrafficAddOns(rows, 'secondary').get('sub-1')?.totalGb, 20);
    assert.equal(summariseTrafficAddOns([row(50n)], 'secondary').get('sub-1'), undefined);
  });

  it('describes the second part for the card — and nothing for a subscription of one part', () => {
    const shares = summariseTrafficAddOns(rows, 'secondary');
    assert.deepEqual(describeAdminSecondPart({ ...TWO_PARTS, secondTrafficLimit: 70 }, shares), {
      primaryLabel: 'Обычные',
      serverLabel: 'Обход',
      internalSquads: ['squad-bypass'],
      issuedTrafficLimit: 50,
      trafficLimit: 70,
      remnawaveId: '77',
      trafficAddOns: shares.get('sub-1'),
    });
    assert.equal(
      describeAdminSecondPart({ id: 'sub-1', secondPart: null, secondTrafficLimit: null, secondRemnawaveId: null }, shares),
      null,
    );
  });
});

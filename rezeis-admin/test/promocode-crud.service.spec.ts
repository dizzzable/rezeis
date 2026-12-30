import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma, PromocodeAvailability, PromocodeRewardType } from '@prisma/client';

import { PromocodeLifecycleService } from '../src/modules/promocodes/services/promocode-lifecycle.service';

function createRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'promo-1',
    code: 'PROMO',
    isActive: true,
    availability: PromocodeAvailability.ALL,
    rewardType: PromocodeRewardType.DURATION,
    reward: 7,
    plan: null,
    lifetime: null,
    maxActivations: null,
    allowedTelegramIds: [],
    allowedPlanIds: [],
    createdAt: new Date('2026-04-20T10:00:00.000Z'),
    updatedAt: new Date('2026-04-20T10:00:00.000Z'),
    _count: { activations: 0 },
    ...overrides,
  };
}

function createService(
  prismaService: object,
  events: object = { info: () => undefined, error: () => undefined, emit: () => undefined },
): PromocodeLifecycleService {
  return new PromocodeLifecycleService(
    prismaService as never,
    {} as never,
    {} as never,
    events as never,
    { enqueue: async () => undefined } as never,
  );
}

describe('PromocodeLifecycleService', () => {
  it('raises «Промокод создан», naming the operator who created it', async () => {
    // The type was registered with a title, an emoji, a webhook line and a
    // tick-box, and nothing raised it: an operator could tick it, make a code
    // and conclude the panel was broken.
    const cards: unknown[] = [];
    const service = createService(
      {
        promocode: {
          create: async () => createRecord({ code: 'SUMMER', maxActivations: 50 }),
        },
      },
      {
        info: () => undefined,
        error: () => undefined,
        emit: (event: unknown) => cards.push(event),
      },
    );

    await service.create(
      {
        code: 'summer',
        availability: PromocodeAvailability.ALL,
        rewardType: PromocodeRewardType.DURATION,
        reward: 7,
      } as never,
      'adm-1',
    );

    assert.equal(cards.length, 1);
    const card = cards[0] as {
      type: string;
      adminId: string | null;
      metadata: Record<string, unknown>;
    };
    assert.equal(card.type, 'promocode.created');
    // The whole point of threading the id through the controller: without it
    // the card cannot name who created the code.
    assert.equal(card.adminId, 'adm-1');
    assert.equal(card.metadata['code'], 'SUMMER');
    assert.equal(card.metadata['maxActivations'], 50);
  });

  it('raises no card when the create fails', async () => {
    // Anti-vacuity, and the reason the emit sits AFTER the write: a unique
    // collision rolls the row back, and a card would announce a code that does
    // not exist.
    const cards: unknown[] = [];
    const service = createService(
      {
        promocode: {
          create: async () => {
            throw new Prisma.PrismaClientKnownRequestError('dup', {
              code: 'P2002',
              clientVersion: 'test',
            });
          },
        },
      },
      { info: () => undefined, error: () => undefined, emit: (e: unknown) => cards.push(e) },
    );

    await assert.rejects(
      () =>
        service.create(
          {
            code: 'summer',
            availability: PromocodeAvailability.ALL,
            rewardType: PromocodeRewardType.DURATION,
            reward: 7,
          } as never,
          'adm-1',
        ),
      ConflictException,
    );
    assert.deepStrictEqual(cards, []);
  });

  it('creates promocodes with normalized codes and wire-safe BigInt allow lists', async () => {
    let createArgs: unknown;
    const service = createService({
      promocode: {
        create: async (args: unknown) => {
          createArgs = args;
          return createRecord({ code: 'PROMO-1', allowedTelegramIds: [BigInt('123456789')] });
        },
      },
    });

    const result = await service.create({
      code: ' promo-1 ',
      availability: PromocodeAvailability.ALLOWED,
      rewardType: PromocodeRewardType.DURATION,
      reward: 14,
      allowedTelegramIds: ['123456789'],
      allowedPlanIds: ['plan-1'],
    });

    const actualCreateArgs = createArgs as { data: { plan: unknown } };
    assert.equal(actualCreateArgs.data.plan, Prisma.JsonNull);
    assert.deepStrictEqual(createArgs, {
      data: {
        code: 'PROMO-1',
        isActive: true,
        availability: PromocodeAvailability.ALLOWED,
        // Mirrors of the FIRST action, written FROM the resolved list rather
        // than beside it — the only arrangement where the two cannot end up
        // describing different offers.
        rewardType: PromocodeRewardType.DURATION,
        reward: 14,
        plan: Prisma.JsonNull,
        // A request that sends only the legacy fields is read as one action.
        // An older panel sends exactly this, and so does every donor import.
        actions: {
          create: [{ type: PromocodeRewardType.DURATION, value: 14, payload: undefined }],
        },
        lifetime: null,
        expiresAt: null,
        maxActivations: null,
        allowedTelegramIds: [BigInt('123456789')],
        allowedPlanIds: ['plan-1'],
      },
      include: {
        _count: { select: { activations: true } },
        // ORDERED: the activation result pairs the mirror's TYPE with the
        // first action's VALUE, so a reordering between two reads would make
        // those describe two different actions.
        actions: { orderBy: { createdAt: 'asc' } },
      },
    });
    assert.equal(result.code, 'PROMO-1');
    assert.deepStrictEqual(result.allowedTelegramIds, ['123456789']);
  });

  it('requires a plan snapshot for subscription promocodes', async () => {
    const service = createService({
      promocode: { create: async () => assert.fail('must not create') },
    });

    await assert.rejects(
      service.create({
        code: 'SUBSCRIPTION-PROMO',
        availability: PromocodeAvailability.ALL,
        rewardType: PromocodeRewardType.SUBSCRIPTION,
      }),
      BadRequestException,
    );
  });

  it('maps duplicate-code persistence errors to a bounded conflict', async () => {
    const service = createService({
      promocode: {
        create: async () => {
          throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
            code: 'P2002',
            clientVersion: 'test',
          });
        },
      },
    });

    await assert.rejects(
      service.create({
        code: 'promo',
        availability: PromocodeAvailability.ALL,
        rewardType: PromocodeRewardType.DURATION,
      }),
      ConflictException,
    );
  });

  it('archives promocodes instead of deleting their activation history', async () => {
    let updateArgs: unknown;
    const eventCalls: unknown[][] = [];
    const service = createService(
      {
        promocode: {
          update: async (args: unknown) => {
            updateArgs = args;
            return { id: 'promo-1', code: 'GIFT-ABC', _count: { activations: 1 } };
          },
        },
      },
      { info: (...args: unknown[]) => eventCalls.push(args), error: () => undefined },
    );

    await service.delete('promo-1');

    const archivedAt = (updateArgs as { data: { archivedAt: unknown } }).data.archivedAt;
    assert.ok(archivedAt instanceof Date);
    assert.deepStrictEqual(updateArgs, {
      where: { id: 'promo-1', archivedAt: null, ownerUserId: null },
      data: { isActive: false, archivedAt },
      select: { id: true, code: true, _count: { select: { activations: true } } },
    });
    assert.deepStrictEqual(eventCalls, [
      [
        'promocode.archived',
        'PROMOCODE',
        'Promocode GIFT-ABC archived',
        { promocodeId: 'promo-1', code: 'GIFT-ABC', activationsCount: 1 },
      ],
    ]);
  });

  it('treats an already archived promocode as an idempotent delete success', async () => {
    const service = createService({
      promocode: {
        update: async () => {
          throw new Prisma.PrismaClientKnownRequestError('Record not found', {
            code: 'P2025',
            clientVersion: 'test',
          });
        },
        findUnique: async () => ({ archivedAt: new Date('2026-07-11T00:00:00.000Z') }),
      },
    });

    await service.delete('promo-1');
  });

  it('keeps player rewards outside admin lookup and archive even by known id', async () => {
    const service = createService({
      promocode: {
        findFirst: async ({ where }: { where: { ownerUserId?: string | null } }) =>
          where.ownerUserId === null ? null : createRecord({ ownerUserId: 'player' }),
        update: async ({ where }: { where: { ownerUserId?: string | null } }) => {
          assert.equal(where.ownerUserId, null);
          throw new Prisma.PrismaClientKnownRequestError('Record not found', {
            code: 'P2025', clientVersion: 'test',
          });
        },
        findUnique: async ({ where }: { where: { ownerUserId?: string | null } }) =>
          where.ownerUserId === null ? null : { archivedAt: new Date() },
      },
    });
    await assert.rejects(service.getById('private-reward'), NotFoundException);
    await assert.rejects(service.delete('private-reward'), NotFoundException);
  });

  it('lists only non-archived promocodes', async () => {
    let findManyArgs: unknown;
    const service = createService({
      promocode: {
        findMany: async (args: unknown) => {
          findManyArgs = args;
          return [createRecord({ id: 'promo-a' })];
        },
      },
    });

    assert.equal((await service.list())[0]?.id, 'promo-a');
    assert.deepStrictEqual(findManyArgs, {
      where: { archivedAt: null, ownerUserId: null },
      include: {
        _count: { select: { activations: true } },
        // ORDERED: the activation result pairs the mirror's TYPE with the
        // first action's VALUE, so a reordering between two reads would make
        // those describe two different actions.
        actions: { orderBy: { createdAt: 'asc' } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  });

  it('does not resolve archived promocodes by code', async () => {
    let findFirstArgs: unknown;
    const service = createService({
      promocode: {
        findFirst: async (args: unknown) => {
          findFirstArgs = args;
          return null;
        },
      },
    });

    assert.equal(await service.getByCode(' promo '), null);
    assert.deepStrictEqual(findFirstArgs, {
      where: { code: 'PROMO', archivedAt: null },
      include: {
        _count: { select: { activations: true } },
        // ORDERED: the activation result pairs the mirror's TYPE with the
        // first action's VALUE, so a reordering between two reads would make
        // those describe two different actions.
        actions: { orderBy: { createdAt: 'asc' } },
      },
    });
  });

  it('rejects updates to archived promocodes', async () => {
    const service = createService({
      promocode: { findFirst: async () => null },
    });

    await assert.rejects(service.update('archived-promo', { isActive: true }), NotFoundException);
  });

  it('reads non-archived promocodes and rejects missing ids', async () => {
    let findFirstArgs: unknown;
    const service = createService({
      promocode: {
        findFirst: async (args: unknown) => {
          findFirstArgs = args;
          return null;
        },
      },
    });

    await assert.rejects(service.getById('missing-promo'), NotFoundException);
    assert.deepStrictEqual(findFirstArgs, {
      where: { id: 'missing-promo', archivedAt: null, ownerUserId: null },
      include: {
        _count: { select: { activations: true } },
        // ORDERED: the activation result pairs the mirror's TYPE with the
        // first action's VALUE, so a reordering between two reads would make
        // those describe two different actions.
        actions: { orderBy: { createdAt: 'asc' } },
      },
    });
  });

  /**
   * ── «ДОСТУПЕН: ТОЛЬКО ИЗ СПИСКА» NEEDS A LIST ───────────────────────────
   *
   * `PromocodeAvailability.ALLOWED` gates activation on
   * `record.allowedTelegramIds.some(...)`, and `[].some(...)` is `false`. The
   * panel offered the option with no field to say WHO, so an operator could
   * create a campaign that refused every customer — including their own test
   * account — with no error anywhere.
   */
  it('refuses to create an ALLOWED promocode with an empty allow list', async () => {
    const service = createService({
      promocode: { create: async () => assert.fail('must not reach the database') },
    });

    await assert.rejects(
      service.create({
        code: 'NOBODY',
        availability: PromocodeAvailability.ALLOWED,
        rewardType: PromocodeRewardType.DURATION,
        reward: 7,
        allowedTelegramIds: [],
      }),
      (error: unknown) =>
        error instanceof BadRequestException &&
        /at least one allowed Telegram id/.test(error.message),
    );
  });

  it('creates an ALLOWED promocode when the list names somebody', async () => {
    let createArgs: { data: { allowedTelegramIds: unknown } } | undefined;
    const service = createService({
      promocode: {
        create: async (args: { data: { allowedTelegramIds: unknown } }) => {
          createArgs = args;
          return createRecord({ availability: PromocodeAvailability.ALLOWED });
        },
      },
    });

    await service.create({
      code: 'SOMEONE',
      availability: PromocodeAvailability.ALLOWED,
      rewardType: PromocodeRewardType.DURATION,
      reward: 7,
      allowedTelegramIds: ['123456789'],
    });

    assert.deepStrictEqual(createArgs?.data.allowedTelegramIds, [BigInt('123456789')]);
  });

  it('refuses a PATCH that would leave an ALLOWED promocode without its list', async () => {
    const service = createService({
      promocode: {
        findFirst: async () =>
          createRecord({
            availability: PromocodeAvailability.ALLOWED,
            allowedTelegramIds: [BigInt('123456789')],
          }),
      },
    });

    // Emptying the list while the code stays ALLOWED: the state after the
    // PATCH is one nobody can redeem.
    await assert.rejects(
      service.update('promo-1', { allowedTelegramIds: [] }),
      BadRequestException,
    );
    // Moving it to ALLOWED with no list at all — the state before has ids, but
    // the request never sends them.
    await assert.rejects(
      service.update('promo-1', { availability: PromocodeAvailability.ALLOWED, allowedTelegramIds: [] }),
      BadRequestException,
    );
  });

  it('does not judge a legacy broken row when the PATCH touches neither field', async () => {
    // A row already stored as ALLOWED with no ids must stay editable — turning
    // it off is how an operator notices it.
    let updateArgs: { data: Record<string, unknown> } | undefined;
    const service = createService({
      promocode: {
        findFirst: async () =>
          createRecord({ availability: PromocodeAvailability.ALLOWED, allowedTelegramIds: [] }),
        update: async (args: { data: Record<string, unknown> }) => {
          updateArgs = args;
          return createRecord();
        },
      },
    });

    await service.update('promo-1', { isActive: false });
    assert.equal(updateArgs?.data['isActive'], false);
  });

  it('narrows the activation history by customer, by code, or by both', async () => {
    // One query answers the user card ("what has this customer redeemed") and
    // the promocode card's drawer ("who redeemed this code").
    const calls: Array<Record<string, unknown>> = [];
    const service = createService({
      promocodeActivation: {
        count: async (args: { where: Record<string, unknown> }) => {
          calls.push(args.where);
          return 0;
        },
        findMany: async (args: { where: Record<string, unknown> }) => {
          calls.push(args.where);
          return [];
        },
      },
    });

    await service.listActivations({ userId: 'user-1', limit: 10, offset: 0 });
    await service.listActivations({ promocodeId: 'promo-1', limit: 10, offset: 0 });
    await service.listActivations({
      userId: 'user-1',
      promocodeId: 'promo-1',
      limit: 10,
      offset: 0,
    });

    assert.deepStrictEqual(calls, [
      { userId: 'user-1' },
      { userId: 'user-1' },
      { promocodeId: 'promo-1' },
      { promocodeId: 'promo-1' },
      { userId: 'user-1', promocodeId: 'promo-1' },
      { userId: 'user-1', promocodeId: 'promo-1' },
    ]);
  });
});

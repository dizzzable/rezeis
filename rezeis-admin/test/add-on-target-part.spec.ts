import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AddOnLifetime, AddOnType, TrafficLimitStrategy } from '@prisma/client';

import { resolveAddOnRolloutFlags } from '../src/modules/add-on-entitlements/add-on-rollout.config';
import {
  ADD_ON_TARGET_PART_REFUSALS,
  addOnSourceLineKey,
  addressableParts,
  describeSubscriptionParts,
  resolveAddOnTargetPart,
  type SubscriptionPartsView,
} from '../src/modules/add-on-entitlements/domain/add-on-target-part';
import { AddOnEligibilityService } from '../src/modules/add-ons/services/add-on-eligibility.service';
import { AddOnPurchaseService } from '../src/modules/payments/services/addon-purchase.service';
import { buildAddOnCheckoutFingerprint } from '../src/modules/payments/utils/checkout-fingerprint.util';
import { CabinetView } from '../src/modules/reiwa-peers/cabinet-capabilities';

/**
 * ADD-ONS ADDRESS A PART OF A SUBSCRIPTION OF TWO PARTS (23.11.2026).
 *
 * The owner: no «Докупить трафик» button of its own — a top-up of the second
 * part goes through «Доп. услуги», which therefore has to say which part it is
 * for. What is held here is the wire contract the cabinet is written against:
 *
 *  - the offer names the parts (`parts`) and, per traffic add-on and traffic
 *    reset, the parts it can address (`targetParts`);
 *  - the checkout takes `targetPart`, infers it when there is one choice,
 *    refuses `ADDON_TARGET_PART_REQUIRED` when there are two and none is named
 *    and `ADDON_TARGET_PART_UNAVAILABLE` for a part the add-on cannot take;
 *  - a subscription of ONE part sees none of it: no new key on the offer, the
 *    marker or the fingerprint.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const GIB = 1024n * 1024n * 1024n;
const ENDS_AT = new Date(Date.now() + 20 * DAY_MS);
const STARTED_AT = new Date(Date.now() - 10 * DAY_MS);

const PART = {
  internalSquads: ['squad-bypass'],
  trafficLimit: 50,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary',
};

const BOTH_FINITE: SubscriptionPartsView = {
  primary: { label: 'Обычные', finite: true },
  secondary: { label: 'Обход', finite: true },
};

describe('the part of a subscription an add-on is for', () => {
  it('exists only on a subscription of two parts, each part finite by its own limit', () => {
    assert.equal(describeSubscriptionParts({ secondPart: null, secondTrafficLimit: null, primaryFinite: true }), null);
    assert.deepEqual(
      describeSubscriptionParts({ secondPart: PART, secondTrafficLimit: 50, primaryFinite: true }),
      BOTH_FINITE,
    );
    // The EFFECTIVE limit decides, not the one the plan issued: an operator's
    // «без ограничений» on the second part withholds its top-up.
    assert.deepEqual(
      describeSubscriptionParts({ secondPart: PART, secondTrafficLimit: null, primaryFinite: false }),
      { primary: { label: 'Обычные', finite: false }, secondary: { label: 'Обход', finite: false } },
    );
    assert.equal(
      describeSubscriptionParts({ secondPart: PART, secondTrafficLimit: 0, primaryFinite: true })?.secondary.finite,
      false,
    );
  });

  it('is addressed by extra traffic and a reset, first part first; devices address none', () => {
    const ask = (
      type: AddOnType,
      over: Partial<Parameters<typeof addressableParts>[0]> = {},
    ): readonly string[] =>
      addressableParts({
        parts: BOTH_FINITE,
        type,
        lifetime: AddOnLifetime.UNTIL_SUBSCRIPTION_END,
        trafficResetStrategy: TrafficLimitStrategy.MONTH,
        resetAnchorAt: null,
        second: { secondRemnawaveId: '77', secondRemnawaveProfileCreatedAt: null },
        ...over,
      });
    assert.deepEqual(ask(AddOnType.EXTRA_TRAFFIC), ['primary', 'secondary']);
    assert.deepEqual(ask(AddOnType.RESET_TRAFFIC), ['primary', 'secondary']);
    assert.deepEqual(ask(AddOnType.EXTRA_DEVICES), []);
    assert.deepEqual(
      ask(AddOnType.EXTRA_TRAFFIC, { parts: { ...BOTH_FINITE, primary: { label: 'Обычные', finite: false } } }),
      ['secondary'],
    );
    assert.deepEqual(
      ask(AddOnType.EXTRA_TRAFFIC, { parts: { ...BOTH_FINITE, secondary: { label: 'Обход', finite: false } } }),
      ['primary'],
    );
  });

  it('withholds from the second part what could not be delivered to it', () => {
    const anchor = new Date('2026-11-05T10:00:00.000Z');
    const second = (createdAt: string | null) => ({
      secondRemnawaveId: '77',
      secondRemnawaveProfileCreatedAt: createdAt === null ? null : new Date(createdAt),
    });
    const base = {
      parts: BOTH_FINITE,
      lifetime: AddOnLifetime.UNTIL_NEXT_RESET,
      trafficResetStrategy: TrafficLimitStrategy.MONTH_ROLLING,
      resetAnchorAt: anchor,
      second: second('2026-11-05T10:00:04.000Z'),
    };
    // «До сброса» on a rolling plan ends on the FIRST profile's day: sold for
    // the second part when its profile was made on that same UTC date…
    assert.deepEqual(addressableParts({ ...base, type: AddOnType.EXTRA_TRAFFIC }), ['primary', 'secondary']);
    // …and not when it was made on another day, in another month, or nobody knows when.
    for (const createdAt of ['2026-11-06T00:00:01.000Z', '2026-12-05T10:00:00.000Z', null]) {
      assert.deepEqual(
        addressableParts({ ...base, type: AddOnType.EXTRA_TRAFFIC, second: second(createdAt) }),
        ['primary'],
        String(createdAt),
      );
    }
    assert.deepEqual(addressableParts({ ...base, type: AddOnType.EXTRA_TRAFFIC, resetAnchorAt: null }), ['primary']);
    // A calendar reset happens to both profiles at once, whenever they were made.
    assert.deepEqual(
      addressableParts({
        ...base,
        type: AddOnType.EXTRA_TRAFFIC,
        trafficResetStrategy: TrafficLimitStrategy.MONTH,
        second: second(null),
      }),
      ['primary', 'secondary'],
    );
    // «До конца подписки» on a rolling plan has no reset to miss.
    assert.deepEqual(
      addressableParts({
        ...base,
        type: AddOnType.EXTRA_TRAFFIC,
        lifetime: AddOnLifetime.UNTIL_SUBSCRIPTION_END,
        second: second(null),
      }),
      ['primary', 'secondary'],
    );
    // A reset of a profile that is not there yet.
    assert.deepEqual(
      addressableParts({
        ...base,
        type: AddOnType.RESET_TRAFFIC,
        second: { secondRemnawaveId: null, secondRemnawaveProfileCreatedAt: null },
      }),
      ['primary'],
    );
  });

  it('is inferred from one choice, required between two, and never quietly swapped', () => {
    const { required, unavailable } = ADD_ON_TARGET_PART_REFUSALS;
    const both = ['primary', 'secondary'] as const;
    assert.deepEqual(resolveAddOnTargetPart({ targetParts: both, requested: null }), { kind: 'REFUSED', code: required });
    assert.deepEqual(resolveAddOnTargetPart({ targetParts: both, requested: 'secondary' }), { kind: 'PART', part: 'secondary' });
    assert.deepEqual(resolveAddOnTargetPart({ targetParts: ['secondary'], requested: null }), { kind: 'PART', part: 'secondary' });
    assert.deepEqual(resolveAddOnTargetPart({ targetParts: ['primary'], requested: 'secondary' }), { kind: 'REFUSED', code: unavailable });
    assert.deepEqual(resolveAddOnTargetPart({ targetParts: [], requested: null }), { kind: 'REFUSED', code: unavailable });
    // One part, or devices: nothing to address — and `secondary` is refused.
    assert.deepEqual(resolveAddOnTargetPart({ targetParts: undefined, requested: null }), { kind: 'WHOLE' });
    assert.deepEqual(resolveAddOnTargetPart({ targetParts: undefined, requested: 'primary' }), { kind: 'WHOLE' });
    assert.deepEqual(resolveAddOnTargetPart({ targetParts: undefined, requested: 'secondary' }), { kind: 'REFUSED', code: unavailable });
  });

  it('keeps the entitlement line key of the first part as it was, and gives the second its own', () => {
    assert.equal(addOnSourceLineKey('addon-1', null), 'addon-1');
    assert.equal(addOnSourceLineKey('addon-1', 'primary'), 'addon-1');
    assert.equal(addOnSourceLineKey('addon-1', 'secondary'), 'addon-1:secondary');
  });
});

// ── The offer ────────────────────────────────────────────────────────────────

interface World {
  /** The first part's limit in GB; `null` = unlimited. */
  readonly trafficLimit?: number | null;
  /** `undefined` = a subscription of one part. */
  readonly secondPart?: typeof PART | null;
  readonly secondTrafficLimit?: number | null;
  readonly secondRemnawaveId?: string | null;
}

function subscriptionRow(world: World): Record<string, unknown> {
  const trafficLimit = world.trafficLimit === undefined ? 100 : world.trafficLimit;
  return {
    id: 'sub-1',
    userId: 'user-1',
    status: 'ACTIVE',
    trafficLimit,
    deviceLimit: 3,
    planSnapshot: { id: 'plan-a', trafficLimitStrategy: 'MONTH', trafficLimit, deviceLimit: 3 },
    createdAt: STARTED_AT,
    expiresAt: ENDS_AT,
    remnawaveProfileCreatedAt: null,
    secondPart: world.secondPart ?? null,
    secondTrafficLimit: world.secondPart == null ? null : world.secondTrafficLimit === undefined ? 50 : world.secondTrafficLimit,
    secondRemnawaveId: world.secondPart == null ? null : world.secondRemnawaveId === undefined ? '77' : world.secondRemnawaveId,
    secondRemnawaveProfileCreatedAt: null,
  };
}

function termRow(world: World): Record<string, unknown> {
  const trafficLimit = world.trafficLimit === undefined ? 100 : world.trafficLimit;
  return {
    id: 'term-1',
    planId: 'plan-a',
    startsAt: STARTED_AT,
    endsAt: ENDS_AT,
    baseTrafficLimitBytes: trafficLimit === null ? null : BigInt(trafficLimit) * GIB,
    baseDeviceLimit: 3,
    trafficResetStrategy: 'MONTH',
    resetAnchorAt: STARTED_AT,
  };
}

const CATALOG = [
  { id: 'a-traffic', type: 'EXTRA_TRAFFIC', value: 50, freeUsesPerTerm: 0 },
  { id: 'a-reset', type: 'RESET_TRAFFIC', value: 0, freeUsesPerTerm: 1 },
  { id: 'a-device', type: 'EXTRA_DEVICES', value: 1, freeUsesPerTerm: 0 },
].map((row) => ({
  ...row,
  revision: 1,
  name: row.id,
  description: null,
  icon: null,
  lifetime: 'UNTIL_SUBSCRIPTION_END',
  applicablePlanIds: [] as string[],
  prices: [{ currency: 'RUB', price: '99' }],
}));

/** The switches as the panel ships them — all on — whatever the process environment says. */
const SWITCHES = { flags: async () => resolveAddOnRolloutFlags({}, {}) };

async function offer(world: World) {
  const prisma = {
    subscription: { findUnique: async () => subscriptionRow(world) },
    subscriptionTerm: { findFirst: async () => termRow(world) },
    subscriptionEffectiveProjection: { findUnique: async () => null },
    addOn: { findMany: async () => CATALOG },
  };
  const service = new AddOnEligibilityService(
    prisma as never,
    { describeAllowance: async () => ({ freeUsesPerTerm: 1, usedThisTerm: 0, freeRemaining: 1, isFree: true }) } as never,
    SWITCHES as never,
  );
  const result = await service.listForSubscription('sub-1', undefined, CabinetView.all());
  const item = (id: string) => result.addOns.find((addOn) => addOn.id === id);
  return { result, item };
}

describe('the add-on offer of a subscription of two parts', () => {
  it('says nothing new for a subscription of one part', async () => {
    const { result, item } = await offer({});
    assert.equal('parts' in result, false);
    assert.deepEqual(result.addOns.map((addOn) => addOn.id), ['a-traffic', 'a-reset', 'a-device']);
    for (const addOn of result.addOns) assert.equal('targetParts' in addOn, false, addOn.id);
    assert.equal(item('a-traffic')?.type, 'EXTRA_TRAFFIC');
  });

  it('names both parts and lets traffic and a reset address either when both have a limit', async () => {
    const { result, item } = await offer({ secondPart: PART });
    assert.deepEqual(result.parts, BOTH_FINITE);
    assert.deepEqual(item('a-traffic')?.targetParts, ['primary', 'secondary']);
    assert.deepEqual(item('a-reset')?.targetParts, ['primary', 'secondary']);
    // Devices are the subscription's: both profiles share the device limit.
    assert.equal('targetParts' in (item('a-device') ?? {}), false);
  });

  it('offers traffic for the one part that has a limit — an unlimited first part no longer withholds it', async () => {
    const second = await offer({ secondPart: PART, trafficLimit: null });
    assert.deepEqual(second.result.parts, {
      primary: { label: 'Обычные', finite: false },
      secondary: { label: 'Обход', finite: true },
    });
    assert.deepEqual(second.item('a-traffic')?.targetParts, ['secondary']);
    assert.deepEqual(second.item('a-reset')?.targetParts, ['secondary']);

    const first = await offer({ secondPart: PART, secondTrafficLimit: null });
    assert.deepEqual(first.item('a-traffic')?.targetParts, ['primary']);
    assert.deepEqual(first.item('a-reset')?.targetParts, ['primary']);
  });

  it('offers neither traffic nor a reset when no part has a limit; devices stay', async () => {
    const { result } = await offer({ secondPart: PART, trafficLimit: null, secondTrafficLimit: null });
    assert.deepEqual(result.addOns.map((addOn) => addOn.id), ['a-device']);
    assert.equal(result.parts?.primary.finite, false);
    assert.equal(result.parts?.secondary.finite, false);
  });

  it('does not offer a reset of a second profile that is not linked yet', async () => {
    const { item } = await offer({ secondPart: PART, secondRemnawaveId: null });
    assert.deepEqual(item('a-reset')?.targetParts, ['primary']);
    assert.deepEqual(item('a-traffic')?.targetParts, ['primary', 'secondary']);

    const onlySecond = await offer({ secondPart: PART, trafficLimit: null, secondRemnawaveId: null });
    assert.equal(onlySecond.item('a-reset'), undefined, 'no part it could reset');
    assert.deepEqual(onlySecond.item('a-traffic')?.targetParts, ['secondary']);
  });
});

// ── The checkout ─────────────────────────────────────────────────────────────

function checkout(world: World, addOnType: 'EXTRA_TRAFFIC' | 'EXTRA_DEVICES' | 'RESET_TRAFFIC' = 'EXTRA_TRAFFIC') {
  const drafts: Array<Record<string, unknown>> = [];
  const prisma = {
    $transaction: async (run: (tx: unknown) => Promise<unknown>) => run({}),
    user: {
      findFirst: async () => ({ isBlocked: false }),
      findUnique: async () => ({ language: 'RU', telegramId: null }),
    },
    paymentGateway: {
      findUnique: async () => ({ type: 'YOOKASSA', isActive: true, currency: 'RUB', settings: { shopId: 'shop', apiKey: 'key' } }),
    },
    subscription: { findUnique: async () => subscriptionRow(world) },
    subscriptionTerm: { findFirst: async () => termRow(world) },
    subscriptionEffectiveProjection: { findUnique: async () => null },
    addOn: {
      findUnique: async () => ({
        id: 'addon-1',
        revision: 1,
        name: 'add-on',
        type: addOnType,
        value: addOnType === 'EXTRA_TRAFFIC' ? 50 : 1,
        lifetime: 'UNTIL_SUBSCRIPTION_END',
        isActive: true,
        applicablePlanIds: [] as string[],
        prices: [{ currency: 'RUB', price: { toString: () => '99' } }],
      }),
    },
    transaction: {
      findFirst: async () => null,
      create: async (args: { data: Record<string, unknown> }) => {
        drafts.push(args.data);
        return { id: 'tx-1', paymentId: 'pay-1', createdAt: new Date(), ...args.data };
      },
      // The draft with the provider's link on it.
      update: async (args: { data: Record<string, unknown> }) => ({
        id: 'tx-1',
        paymentId: 'pay-1',
        createdAt: new Date(),
        ...drafts[0],
        ...args.data,
      }),
    },
  };
  const service = new AddOnPurchaseService(
    prisma as never,
    { buildSnapshot: () => ({ price: '99' }) } as never,
    { createCheckout: async () => ({ gatewayId: 'g-1', gatewayData: {}, checkoutUrl: 'https://pay.example/1', providerMode: 'REDIRECT' }) } as never,
    { applyCompletedTransaction: async () => ({ syncJobs: [] }) } as never,
    { enqueue: async () => undefined } as never,
    { getInternalPlatformPolicy: async () => ({ accessMode: 'PUBLIC' }) } as never,
    { evaluate: () => null } as never,
    { info: () => undefined, warn: () => undefined, error: () => undefined, emit: () => undefined } as never,
    { alignTailToExpiryInTransaction: async () => ({ outcome: 'NOT_IN_MODEL' }) } as never,
    SWITCHES as never,
  );
  const buy = (targetPart?: 'primary' | 'secondary') =>
    service.checkout({
      userId: 'user-1',
      addOnId: 'addon-1',
      subscriptionId: 'sub-1',
      gatewayType: 'YOOKASSA',
      contractVersion: 2,
      audience: CabinetView.all(),
      ...(targetPart === undefined ? {} : { targetPart }),
    });
  const marker = (): Record<string, unknown> => drafts[0]?.['planSnapshot'] as Record<string, unknown>;
  return { buy, drafts, marker };
}

/** The refusal as the filter forwards it: 400 with `{ code, message }`. */
function refusedWith(code: string): (error: unknown) => boolean {
  return (error: unknown) => {
    const refusal = error as { getStatus?: () => number; getResponse?: () => unknown };
    const body = refusal.getResponse?.() as { code?: unknown; message?: unknown } | undefined;
    return refusal.getStatus?.() === 400 && body?.code === code && typeof body.message === 'string';
  };
}

describe('the add-on checkout of a subscription of two parts', () => {
  it('refuses a purchase that names no part when both can take it, before any draft', async () => {
    const { buy, drafts } = checkout({ secondPart: PART });
    await assert.rejects(() => buy(), refusedWith('ADDON_TARGET_PART_REQUIRED'));
    assert.deepEqual(drafts, []);
  });

  it('drafts for the part named: the marker carries it, and the second part has its own line key', async () => {
    const second = checkout({ secondPart: PART });
    await second.buy('secondary');
    assert.equal(second.marker()['targetPart'], 'secondary');
    assert.equal(second.marker()['sourceLineKey'], 'addon-1:secondary');
    assert.equal(second.marker()['targetSubscriptionId'], 'sub-1');

    const first = checkout({ secondPart: PART });
    await first.buy('primary');
    assert.equal(first.marker()['targetPart'], 'primary');
    assert.equal(first.marker()['sourceLineKey'], 'addon-1');
  });

  it('infers the part when only one has a limit, and refuses the other', async () => {
    const onlyFirst = checkout({ secondPart: PART, secondTrafficLimit: null });
    await onlyFirst.buy();
    assert.equal(onlyFirst.marker()['targetPart'], 'primary');
    await assert.rejects(
      () => checkout({ secondPart: PART, secondTrafficLimit: null }).buy('secondary'),
      refusedWith('ADDON_TARGET_PART_UNAVAILABLE'),
    );

    // The first part is unlimited: refused outright before the parts existed.
    const onlySecond = checkout({ secondPart: PART, trafficLimit: null });
    await onlySecond.buy();
    assert.equal(onlySecond.marker()['targetPart'], 'secondary');
    assert.equal(onlySecond.marker()['sourceLineKey'], 'addon-1:secondary');
    await assert.rejects(
      () => checkout({ secondPart: PART, trafficLimit: null }).buy('primary'),
      refusedWith('ADDON_TARGET_PART_UNAVAILABLE'),
    );
  });

  it('still refuses traffic when no part has a limit, as it always refused an unlimited subscription', async () => {
    const { buy, drafts } = checkout({ secondPart: PART, trafficLimit: null, secondTrafficLimit: null });
    await assert.rejects(() => buy('secondary'), /unlimited traffic/);
    assert.deepEqual(drafts, []);
  });

  it('a paid reset of the second part needs its profile', async () => {
    await assert.rejects(
      () => checkout({ secondPart: PART, secondRemnawaveId: null }, 'RESET_TRAFFIC').buy('secondary'),
      refusedWith('ADDON_TARGET_PART_UNAVAILABLE'),
    );
    const linked = checkout({ secondPart: PART }, 'RESET_TRAFFIC');
    await linked.buy('secondary');
    assert.equal(linked.marker()['targetPart'], 'secondary');
  });

  it('changes nothing for a subscription of one part, and refuses `secondary` there', async () => {
    const plain = checkout({});
    await plain.buy();
    assert.equal('targetPart' in plain.marker(), false);
    assert.equal(plain.marker()['sourceLineKey'], 'addon-1');

    const named = checkout({});
    await named.buy('primary');
    assert.equal('targetPart' in named.marker(), false, 'the first part of one part is the subscription');

    await assert.rejects(() => checkout({}).buy('secondary'), refusedWith('ADDON_TARGET_PART_UNAVAILABLE'));
  });

  it('devices are for the whole subscription: no part on the marker, `secondary` refused', async () => {
    const devices = checkout({ secondPart: PART }, 'EXTRA_DEVICES');
    await devices.buy();
    assert.equal('targetPart' in devices.marker(), false);
    await assert.rejects(
      () => checkout({ secondPart: PART }, 'EXTRA_DEVICES').buy('secondary'),
      refusedWith('ADDON_TARGET_PART_UNAVAILABLE'),
    );
  });

  it('the same idempotency key asked for the other part is another checkout', () => {
    const base = {
      contractVersion: 2,
      userId: 'user-1',
      subscriptionId: 'sub-1',
      termId: null,
      addOnId: 'addon-1',
      addOnRevision: 1,
      type: 'EXTRA_TRAFFIC',
      value: 50,
      lifetime: 'UNTIL_SUBSCRIPTION_END',
      gatewayType: 'YOOKASSA',
      channel: 'WEB',
      currency: 'RUB',
      amount: '99',
    };
    const onePart = buildAddOnCheckoutFingerprint(base);
    // A fingerprint made before the parts existed still matches its replay.
    assert.equal(buildAddOnCheckoutFingerprint({ ...base, targetPart: undefined }), onePart);
    const first = buildAddOnCheckoutFingerprint({ ...base, targetPart: 'primary' });
    const second = buildAddOnCheckoutFingerprint({ ...base, targetPart: 'secondary' });
    assert.notEqual(first, second);
    assert.notEqual(first, onePart);
  });
});

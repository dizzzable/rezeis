import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  Currency,
  PaymentGatewayType,
  PlanAvailability,
  PlanType,
  PurchaseChannel,
  PurchaseType,
  SubscriptionStatus,
} from '@prisma/client';

import { SubscriptionQuoteService } from '../src/modules/subscriptions/services/subscription-quote.service';
import { PricingService } from '../src/modules/plans/services/pricing.service';

describe('SubscriptionQuoteService', () => {
  it('raises the effective subscription cap from the global multi-subscription default', async () => {
    // User column default is 1; a single active subscription would normally
    // block ADDITIONAL. With the global policy enabled (default 3) the
    // effective cap rises so the user can buy more.
    const service = createService({
      user: createUser({ maxSubscriptions: 1 }),
      subscriptions: [createSubscription({ id: 'sub-1', isTrial: false, planId: 'plan-a' })],
      plans: [createPlan({ id: 'plan-a', availability: PlanAvailability.ALL })],
      multiSubscriptionSettings: { enabled: true, defaultMaxSubscriptions: 3 },
    });

    const actualPolicy = await service.getActionPolicy({
      userId: 'user-1',
      channel: PurchaseChannel.WEB,
    });

    assert.equal(actualPolicy.actions.ADDITIONAL, true);
    assert.equal(actualPolicy.maxSubscriptions, 3);
    assert.equal(
      actualPolicy.warnings.some((warning) => warning.code === 'SUBSCRIPTION_LIMIT_REACHED'),
      false,
    );
  });

  it('keeps the per-user cap when the global multi-subscription policy is disabled', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 1 }),
      subscriptions: [createSubscription({ id: 'sub-1', isTrial: false, planId: 'plan-a' })],
      plans: [createPlan({ id: 'plan-a', availability: PlanAvailability.ALL })],
      multiSubscriptionSettings: { enabled: false, defaultMaxSubscriptions: 3 },
    });

    const actualPolicy = await service.getActionPolicy({
      userId: 'user-1',
      channel: PurchaseChannel.WEB,
    });

    assert.equal(actualPolicy.actions.ADDITIONAL, false);
    assert.equal(actualPolicy.maxSubscriptions, 1);
  });

  it('allows NEW and ADDITIONAL while capacity is available and returns catalog plans', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [],
      plans: [createPlan({ id: 'plan-new', availability: PlanAvailability.ALL })],
    });

    const actualPolicy = await service.getActionPolicy({
      userId: 'user-1',
      channel: PurchaseChannel.WEB,
    });

    assert.deepStrictEqual(actualPolicy.actions, {
      NEW: true,
      ADDITIONAL: true,
      RENEW: false,
      UPGRADE: false,
      TRIAL: false,
    });
    assert.deepStrictEqual(
      actualPolicy.availablePlans.map((plan) => plan.id),
      ['plan-new'],
    );
  });

  it('blocks NEW when an active trial requires upgrade and exposes upgrade candidates', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [createSubscription({ id: 'trial-sub', isTrial: true, planId: 'trial-plan' })],
      trialGrant: { id: 'trial-grant-1' },
      plans: [
        createPlan({
          id: 'trial-plan',
          availability: PlanAvailability.TRIAL,
          upgradeToPlanIds: ['paid-plan'],
        }),
        createPlan({ id: 'paid-plan', availability: PlanAvailability.ALL }),
      ],
    });

    const actualPolicy = await service.getActionPolicy({
      userId: 'user-1',
      subscriptionId: 'trial-sub',
      channel: PurchaseChannel.WEB,
    });

    assert.equal(actualPolicy.actions.NEW, false);
    // A slot is free (cap 2), and still no second subscription: the purchase
    // converts the trial.
    assert.equal(actualPolicy.actions.ADDITIONAL, false);
    assert.equal(actualPolicy.actions.UPGRADE, true);
    assert.deepStrictEqual(
      actualPolicy.warnings.map((warning) => warning.code),
      [
        'TRIAL_NOT_RENEWABLE',
        'UPGRADE_RESETS_EXPIRY',
        'TRIAL_UPGRADE_REQUIRED',
        'TRIAL_ALREADY_USED',
      ],
    );
  });

  // Multi-subscription left ADDITIONAL open beside a trial, so a subscriber who
  // pressed «Купить» next to it came away holding the trial and a second
  // subscription with a second link.
  for (const status of [SubscriptionStatus.ACTIVE, SubscriptionStatus.LIMITED, SubscriptionStatus.EXPIRED]) {
    it(`closes ADDITIONAL beside a ${status} trial with multi-subscription on, and says the trial is upgraded`, async () => {
      const service = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [
          createSubscription({ id: 'paid-sub', isTrial: false, planId: 'paid-plan' }),
          createSubscription({ id: 'trial-sub', isTrial: true, planId: 'trial-plan', status }),
        ],
        plans: [
          createPlan({ id: 'trial-plan', availability: PlanAvailability.TRIAL }),
          createPlan({ id: 'paid-plan', availability: PlanAvailability.ALL }),
        ],
        multiSubscriptionSettings: { enabled: true, defaultMaxSubscriptions: 5 },
      });

      const policy = await service.getActionPolicy({ userId: 'user-1', channel: PurchaseChannel.WEB });
      const capacity = await service.getSubscriptionCapacity('user-1');

      assert.equal(policy.actions.ADDITIONAL, false);
      assert.equal(policy.actions.NEW, false);
      assert.ok(policy.warnings.some((warning) => warning.code === 'TRIAL_UPGRADE_REQUIRED'));
      // The draft guard reads the same answer.
      assert.equal(capacity.capacityAvailable, true);
      assert.equal(capacity.convertibleTrialId, 'trial-sub');
    });
  }

  it('leaves ADDITIONAL open beside a DISABLED trial, which no upgrade may lift', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 1 }),
      subscriptions: [
        createSubscription({
          id: 'trial-sub',
          isTrial: true,
          planId: 'trial-plan',
          status: SubscriptionStatus.DISABLED,
        }),
      ],
      plans: [
        createPlan({ id: 'trial-plan', availability: PlanAvailability.TRIAL }),
        createPlan({ id: 'paid-plan', availability: PlanAvailability.ALL }),
      ],
      multiSubscriptionSettings: { enabled: true, defaultMaxSubscriptions: 5 },
    });

    const policy = await service.getActionPolicy({ userId: 'user-1', channel: PurchaseChannel.WEB });
    const capacity = await service.getSubscriptionCapacity('user-1');

    assert.equal(policy.actions.ADDITIONAL, true);
    assert.ok(!policy.warnings.some((warning) => warning.code === 'TRIAL_UPGRADE_REQUIRED'));
    assert.equal(capacity.convertibleTrialId, null);
  });

  it('lets a trial without configured upgrade targets upgrade to any non-trial plan (fallback)', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [createSubscription({ id: 'trial-sub', isTrial: true, planId: 'trial-plan' })],
      trialGrant: { id: 'trial-grant-1' },
      plans: [
        // No upgradeToPlanIds configured on the trial plan.
        createPlan({ id: 'trial-plan', availability: PlanAvailability.TRIAL }),
        createPlan({ id: 'paid-plan', availability: PlanAvailability.ALL }),
      ],
    });

    const actualPolicy = await service.getActionPolicy({
      userId: 'user-1',
      subscriptionId: 'trial-sub',
      channel: PurchaseChannel.WEB,
    });

    // Fallback: trial → any active non-trial catalog plan.
    assert.equal(actualPolicy.actions.UPGRADE, true);
  });

  it('keeps an UPGRADE quote eligible despite the informational reset-expiry warning', async () => {
    // Regression: UPGRADE_RESETS_EXPIRY is attached to every upgrade quote.
    // Treating it as a blocking warning made `isEligible` false, so
    // createDraft rejected the checkout with PAYMENT_DRAFT_QUOTE_NOT_ELIGIBLE
    // (a 400 BAD_REQUEST) — the "payment on trial upgrade doesn't go through"
    // bug. The informational warning must NOT block eligibility.
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [createSubscription({ id: 'trial-sub', isTrial: true, planId: 'trial-plan' })],
      trialGrant: { id: 'trial-grant-1' },
      plans: [
        createPlan({ id: 'trial-plan', availability: PlanAvailability.TRIAL }),
        createPlan({ id: 'paid-plan', availability: PlanAvailability.ALL }),
      ],
    });

    const actualQuote = await service.getQuote({
      userId: 'user-1',
      subscriptionId: 'trial-sub',
      purchaseType: PurchaseType.UPGRADE,
      planId: 'paid-plan',
      durationDays: 30,
      channel: PurchaseChannel.WEB,
    });

    assert.equal(actualQuote.isEligible, true);
    assert.equal(actualQuote.price?.price, '10');
    assert.deepStrictEqual(
      actualQuote.warnings.map((warning) => warning.code),
      ['UPGRADE_RESETS_EXPIRY'],
    );
  });

  describe('what an UPGRADE keeps above the new plan', () => {
    /** On plan A (1024 GB, 1 device) with 50 GB and 2 devices above it. */
    function holderOfExtras(columns = { trafficLimit: 1074, deviceLimit: 3 }): Record<string, unknown> {
      return {
        ...createSubscription({ id: 'paid-sub', isTrial: false, planId: 'plan-a' }),
        planSnapshot: { id: 'plan-a', trafficLimit: 1024, deviceLimit: 1 },
        ...columns,
      };
    }
    const PLANS = [
      createPlan({ id: 'plan-a', availability: PlanAvailability.ALL, upgradeToPlanIds: ['plan-b'] }),
      { ...createPlan({ id: 'plan-b', availability: PlanAvailability.ALL }), trafficLimit: 2048, deviceLimit: 5 },
    ];
    const quote = (service: SubscriptionQuoteService, purchaseType: PurchaseType = PurchaseType.UPGRADE) =>
      service.getQuote({
        userId: 'user-1',
        subscriptionId: 'paid-sub',
        purchaseType,
        planId: purchaseType === PurchaseType.UPGRADE ? 'plan-b' : 'plan-a',
        durationDays: 30,
        channel: PurchaseChannel.WEB,
      });

    it('names what carries — beside the warnings, never blocking eligibility', async () => {
      const service = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [holderOfExtras()],
        plans: PLANS,
      });

      const actualQuote = await quote(service);

      assert.deepStrictEqual(actualQuote.carriedAbovePlan, {
        deviceLimit: 2,
        trafficLimitGb: 50,
        unlimitedDevices: false,
        unlimitedTraffic: false,
      });
      assert.equal(actualQuote.isEligible, true);
      assert.deepStrictEqual(
        actualQuote.warnings.map((warning) => warning.code),
        ['UPGRADE_RESETS_EXPIRY'],
      );
    });

    it('reads the recorded add-on share as the fulfilment does — and tells those add-ons apart, not twice', async () => {
      // A base cut below the plan with live add-ons on top. Read without the
      // recorded share, the column's raw excess — 26 GB and 1 device — would be
      // announced. With it, nothing sits above the OLD plan (a cut does not
      // carry), and the live add-ons are listed with their own end dates
      // instead of being named a second time in this line.
      const service = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [
          {
            ...holderOfExtras({ trafficLimit: 1050, deviceLimit: 4 }),
            planSnapshot: { id: 'plan-a', trafficLimit: 1024, deviceLimit: 3 },
            effectiveProjection: {
              activeTrafficContributionBytes: 50n * 1024n * 1024n * 1024n,
              activeDeviceContribution: 2,
            },
          },
        ],
        plans: PLANS,
        activeAddOns: [
          { type: 'EXTRA_TRAFFIC', totalValue: 50n * 1024n * 1024n * 1024n, expiresAt: new Date(Date.now() + 10 * 86_400_000) },
          { type: 'EXTRA_DEVICES', totalValue: 2n, expiresAt: new Date(Date.now() + 12 * 86_400_000) },
        ],
      });

      const actualQuote = await quote(service);

      assert.equal(actualQuote.carriedAbovePlan, null);
      assert.deepStrictEqual(
        actualQuote.activeAddOns?.map((addOn) => [addOn.type, addOn.value]),
        [
          ['EXTRA_TRAFFIC', 50],
          ['EXTRA_DEVICES', 2],
        ],
      );
    });

    it('keeps an above-plan raise and a live add-on apart: each told once', async () => {
      // 1 device above the old plan (an operator's raise) under a live +2.
      const service = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [
          {
            ...holderOfExtras({ trafficLimit: 1024, deviceLimit: 6 }),
            planSnapshot: { id: 'plan-a', trafficLimit: 1024, deviceLimit: 3 },
            effectiveProjection: { activeTrafficContributionBytes: 0n, activeDeviceContribution: 2 },
          },
        ],
        plans: PLANS,
        activeAddOns: [{ type: 'EXTRA_DEVICES', totalValue: 2n, expiresAt: new Date(Date.now() + 5 * 86_400_000) }],
      });

      const actualQuote = await quote(service);

      assert.deepStrictEqual(actualQuote.carriedAbovePlan, {
        deviceLimit: 1,
        trafficLimitGb: 0,
        unlimitedDevices: false,
        unlimitedTraffic: false,
      });
      assert.deepStrictEqual(actualQuote.activeAddOns?.map((addOn) => [addOn.type, addOn.value]), [['EXTRA_DEVICES', 2]]);
    });

    it('says nothing when nothing carries, and nothing on any other action', async () => {
      const onPlan = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [holderOfExtras({ trafficLimit: 1024, deviceLimit: 1 })],
        plans: PLANS,
      });
      assert.equal((await quote(onPlan)).carriedAbovePlan, null);

      const renewing = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [holderOfExtras()],
        plans: PLANS,
      });
      const renewal = await quote(renewing, PurchaseType.RENEW);
      assert.equal(renewal.isEligible, true, 'the renewal quote itself was priced');
      assert.equal(renewal.carriedAbovePlan, null);
    });

    it('names what carries under a durable term as well: the durable upgrade carries it too', async () => {
      const previous = process.env.ADDON_ENTITLEMENT_SHADOW;
      process.env.ADDON_ENTITLEMENT_SHADOW = 'true';
      try {
        const durable = createService({
          user: createUser({ maxSubscriptions: 1 }),
          subscriptions: [holderOfExtras()],
          plans: PLANS,
          activeTerm: { id: 'term-1' },
        });
        assert.equal((await quote(durable)).carriedAbovePlan?.deviceLimit, 2);

        const cutOverLater = createService({
          user: createUser({ maxSubscriptions: 1 }),
          subscriptions: [holderOfExtras()],
          plans: PLANS,
          activeTerm: null,
        });
        assert.equal((await quote(cutOverLater)).carriedAbovePlan?.deviceLimit, 2);
      } finally {
        if (previous === undefined) delete process.env.ADDON_ENTITLEMENT_SHADOW;
        else process.env.ADDON_ENTITLEMENT_SHADOW = previous;
      }
    });

    it('names what the SECOND part carries above the new plan, and never a «+0 ГБ»', async () => {
      // Owner, 04.12.2026: «если он меняет где у него докупка есть сверх лимита
      // то ему показать что доп трафик который он взял сверху он переносится на
      // новый». A plan of two parts keeps the part, and what sat above the old
      // plan's issued limit for it carries by the first part's own rule.
      const PART = {
        internalSquads: ['squad-bypass'],
        trafficLimit: 50,
        primaryLabel: 'Обычные',
        serverLabel: 'Обход',
        shownInApp: 'secondary',
      } as const;
      const SECOND_PLANS = [
        createPlan({ id: 'plan-a', availability: PlanAvailability.ALL, upgradeToPlanIds: ['plan-b'] }),
        { ...createPlan({ id: 'plan-b', availability: PlanAvailability.ALL }), trafficLimit: 2048, deviceLimit: 5, secondPart: PART },
      ];
      // On plan A's part of 50 GB, raised to 70: 20 GB above what the plan
      // issued, and five devices above its one — the first part carries too.
      const withSecondPart = (columns: Record<string, unknown>): Record<string, unknown> => ({
        ...holderOfExtras(),
        secondPart: { ...PART, trafficLimit: 50 },
        secondTrafficLimit: 70,
        ...columns,
      });
      const quoteOf = (source: Record<string, unknown>, plans = SECOND_PLANS) =>
        quote(
          createService({
            user: createUser({ maxSubscriptions: 1 }),
            subscriptions: [source],
            plans,
          }),
        );

      const raised = await quoteOf(withSecondPart({}));
      assert.equal(raised.carriedAbovePlan?.secondTrafficLimitGb, 20);
      assert.equal(raised.carriedAbovePlan?.trafficLimitGb, 50, 'the first part’s own number is untouched');

      // A live durable add-on of the second part is that part's `activeAddOns`
      // entry, not «Сверх тарифа»: the recorded share comes off first, exactly
      // as `withRecordedSecondTraffic` put it on. 70 − 20 recorded = the plan's
      // own 50, so nothing carries.
      const withRecordedAddOn = await quoteOf(
        withSecondPart({
          effectiveProjection: { activeTrafficContributionBytes: 0n, activeDeviceContribution: 0, activeSecondTrafficContributionBytes: 20n * 1024n ** 3n },
        }),
      );
      assert.equal(withRecordedAddOn.carriedAbovePlan?.secondTrafficLimitGb, undefined);

      // The new plan takes the second part away: nothing carries onto nothing,
      // and the review must not promise it.
      const onePart = await quoteOf(withSecondPart({}), [
        SECOND_PLANS[0]!,
        { ...SECOND_PLANS[1]!, secondPart: null },
      ]);
      assert.equal(onePart.carriedAbovePlan?.secondTrafficLimitGb, undefined);

      // A part an operator made unlimited over the finite limit its plan issued
      // stays unlimited: said as a line, not as gigabytes.
      const madeUnlimited = await quoteOf(withSecondPart({ secondTrafficLimit: null }));
      assert.equal(madeUnlimited.carriedAbovePlan?.secondUnlimitedTraffic, true);
      assert.equal(madeUnlimited.carriedAbovePlan?.secondTrafficLimitGb, undefined);

      // Nothing above the plan's own part: no field at all, so no line.
      const onPlan = await quoteOf(withSecondPart({ secondTrafficLimit: 50 }));
      assert.equal(onPlan.carriedAbovePlan?.secondTrafficLimitGb, undefined);
      assert.equal(onPlan.carriedAbovePlan?.secondUnlimitedTraffic, undefined);
    });
  });

  describe('the live add-ons an UPGRADE keeps, each with the end it will have', () => {
    const DAY = 24 * 60 * 60 * 1000;
    function holder(): Record<string, unknown> {
      return {
        ...createSubscription({ id: 'paid-sub', isTrial: false, planId: 'plan-a' }),
        planSnapshot: { id: 'plan-a', trafficLimit: 1024, deviceLimit: 1 },
        trafficLimit: 1074,
        deviceLimit: 3,
        effectiveProjection: { activeTrafficContributionBytes: 50n * 1024n * 1024n * 1024n, activeDeviceContribution: 2 },
      };
    }
    const plans = (target: { readonly trafficLimit: number | null; readonly deviceLimit: number }) => [
      createPlan({ id: 'plan-a', availability: PlanAvailability.ALL, upgradeToPlanIds: ['plan-b'] }),
      { ...createPlan({ id: 'plan-b', availability: PlanAvailability.ALL }), ...target },
    ];
    const upgradeQuote = (service: SubscriptionQuoteService, purchaseType: PurchaseType = PurchaseType.UPGRADE) =>
      service.getQuote({
        userId: 'user-1',
        subscriptionId: 'paid-sub',
        purchaseType,
        planId: purchaseType === PurchaseType.UPGRADE ? 'plan-b' : 'plan-a',
        durationDays: 30,
        channel: PurchaseChannel.WEB,
      });

    it('keeps each one’s own date, never later than the new end — `now` plus the 30 days bought', async () => {
      const ownEarly = new Date(Date.now() + 10 * DAY);
      const service = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [holder()],
        plans: plans({ trafficLimit: 2048, deviceLimit: 5 }),
        activeAddOns: [
          { type: 'EXTRA_TRAFFIC', totalValue: 50n * 1024n * 1024n * 1024n, expiresAt: ownEarly },
          { type: 'EXTRA_DEVICES', totalValue: 2n, expiresAt: new Date(Date.now() + 90 * DAY) },
        ],
      });

      const before = Date.now();
      const actualQuote = await upgradeQuote(service);
      const after = Date.now();

      assert.equal(actualQuote.isEligible, true, 'informational only');
      const [traffic, devices] = actualQuote.activeAddOns ?? [];
      assert.deepStrictEqual(traffic, { type: 'EXTRA_TRAFFIC', value: 50, expiresAt: ownEarly.toISOString() });
      assert.equal(devices?.type, 'EXTRA_DEVICES');
      assert.equal(devices?.value, 2);
      const clamped = Date.parse(devices?.expiresAt ?? '');
      assert.ok(clamped >= before + 30 * DAY && clamped <= after + 30 * DAY, 'clamped to the new end');
    });

    it('leaves out an add-on the new plan makes meaningless: unlimited on its resource', async () => {
      const service = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [holder()],
        plans: plans({ trafficLimit: null, deviceLimit: 5 }),
        activeAddOns: [
          { type: 'EXTRA_TRAFFIC', totalValue: 50n * 1024n * 1024n * 1024n, expiresAt: new Date(Date.now() + 10 * DAY) },
          { type: 'EXTRA_DEVICES', totalValue: 2n, expiresAt: new Date(Date.now() + 10 * DAY) },
        ],
      });

      assert.deepStrictEqual(
        (await upgradeQuote(service)).activeAddOns?.map((addOn) => addOn.type),
        ['EXTRA_DEVICES'],
      );
    });

    it('judges a top-up of the SECOND part against the second part, never the first', async () => {
      const GIB = 1024n ** 3n;
      // Bought for the second part: the entitlement records the part.
      const secondary = (gb: bigint) => ({
        type: 'EXTRA_TRAFFIC',
        totalValue: gb * GIB,
        expiresAt: new Date(Date.now() + 10 * DAY),
        applicabilitySnapshot: { targetPart: 'secondary' },
      });
      const PART = {
        internalSquads: ['squad-bypass'],
        trafficLimit: 50,
        primaryLabel: 'Обычные',
        serverLabel: 'Обход',
        shownInApp: 'secondary',
      };
      const quoteFor = (
        target: {
          readonly trafficLimit: number | null;
          readonly deviceLimit: number;
          readonly secondPart?: Record<string, unknown>;
        },
        rows: readonly Record<string, unknown>[],
        /** The source's own two second-part columns; the plan's by default. */
        sourcePart: Record<string, unknown> = { secondPart: PART },
      ) =>
        createService({
          user: createUser({ maxSubscriptions: 1 }),
          // The source is a subscription OF TWO PARTS: only such a one can hold
          // an entitlement addressed to the second part.
          subscriptions: [{ ...holder(), ...sourcePart }],
          plans: plans(target),
          activeAddOns: rows,
        });

      // The new plan's FIRST part is unlimited; its second part stays finite.
      // The +20 GB is kept, and is named as the second part's so the cabinet
      // does not drop it for the first part's unlimited traffic.
      const kept = await upgradeQuote(quoteFor({ trafficLimit: null, deviceLimit: 5, secondPart: PART }, [secondary(20n)]));
      assert.deepStrictEqual(
        kept.activeAddOns?.map((addOn) => [addOn.type, addOn.value, addOn.part]),
        [['EXTRA_TRAFFIC', 20, 'secondary']],
      );

      // A plan of one part takes the second part away: the top-up delivers
      // nothing and is not promised as kept.
      assert.equal(
        (await upgradeQuote(quoteFor({ trafficLimit: 500, deviceLimit: 5 }, [secondary(20n)]))).activeAddOns,
        null,
      );
      // A plan that issues the second part unlimited absorbs it too.
      assert.equal(
        (await upgradeQuote(quoteFor({ trafficLimit: 500, deviceLimit: 5, secondPart: { ...PART, trafficLimit: null } }, [secondary(20n)])))
          .activeAddOns,
        null,
      );
      // A second part an OPERATOR raised above the finite limit its plan issued
      // and made unlimited: `carrySecondPartOntoPlan` keeps that override even
      // onto this plan whose second part is finite, so the top-up delivers
      // nothing there and is not promised as kept either.
      assert.equal(
        (await upgradeQuote(
          quoteFor({ trafficLimit: 500, deviceLimit: 5, secondPart: PART }, [secondary(20n)], {
            secondPart: PART,
            secondTrafficLimit: null,
          }),
        )).activeAddOns,
        null,
      );
      // The same source with an effective number on the part — the plan's own or
      // a raise below unlimited — keeps it, so the override is what is judged,
      // not the source's shape.
      const raised = await upgradeQuote(
        quoteFor({ trafficLimit: 500, deviceLimit: 5, secondPart: PART }, [secondary(20n)], {
          secondPart: PART,
          secondTrafficLimit: 70,
        }),
      );
      assert.deepStrictEqual(
        raised.activeAddOns?.map((addOn) => [addOn.value, addOn.part]),
        [[20, 'secondary']],
      );

      // Byte-for-byte what the old rule does for the first part on the same plan:
      // doubled, the first part absorbable and the second not.
      const both = await upgradeQuote(
        quoteFor({ trafficLimit: null, deviceLimit: 5, secondPart: PART }, [
          { ...secondary(20n), applicabilitySnapshot: {} },
          secondary(20n),
        ]),
      );
      assert.deepStrictEqual(
        both.activeAddOns?.map((addOn) => [addOn.value, addOn.part]),
        [[20, 'secondary']],
      );
    });

    it('is null with none, on any other action, and when they cannot be read — never a failed quote', async () => {
      const none = createService({ user: createUser({ maxSubscriptions: 1 }), subscriptions: [holder()], plans: plans({ trafficLimit: 2048, deviceLimit: 5 }) });
      assert.equal((await upgradeQuote(none)).activeAddOns, null);

      const renewing = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [holder()],
        plans: plans({ trafficLimit: 2048, deviceLimit: 5 }),
        activeAddOns: [{ type: 'EXTRA_DEVICES', totalValue: 2n, expiresAt: new Date(Date.now() + 10 * DAY) }],
      });
      assert.equal((await upgradeQuote(renewing, PurchaseType.RENEW)).activeAddOns, null);

      const broken = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [holder()],
        plans: plans({ trafficLimit: 2048, deviceLimit: 5 }),
        activeAddOns: new Error('connection reset'),
      });
      const quoted = await upgradeQuote(broken);
      assert.equal(quoted.activeAddOns, null);
      assert.equal(quoted.isEligible, true);
    });
  });

  describe('the paid remainder of an UPGRADE, estimated before the customer pays', () => {
    const DAY = 24 * 60 * 60 * 1000;
    /** A target priced per day in roubles for the remainder, and at 10 USD for the gateway the quote prices with. */
    function target(id: string, roublesFor30Days: string): Record<string, unknown> {
      return {
        ...createPlan({ id, availability: PlanAvailability.ALL }),
        durations: [
          {
            id: `${id}-duration-30`,
            planId: id,
            days: 30,
            isActive: true,
            prices: [
              { id: `${id}-rub`, currency: Currency.RUB, price: { toString: () => roublesFor30Days } },
              { id: `${id}-usd`, currency: Currency.USD, price: { toString: () => '10' } },
            ],
          },
        ],
      };
    }
    const PLANS = [
      createPlan({ id: 'plan-a', availability: PlanAvailability.ALL, upgradeToPlanIds: ['plan-b', 'plan-c'] }),
      target('plan-b', '650'),
      target('plan-c', '300'),
    ];
    /** 200 ₽ for 30 days, ten days ago: twenty left. */
    const PAID = {
      id: 'tx-a',
      subscriptionId: 'paid-sub',
      purchaseType: PurchaseType.NEW,
      status: 'COMPLETED',
      fulfilledAt: new Date(Date.now() - 10 * DAY),
      amount: '200',
      currency: Currency.RUB,
      planSnapshot: { id: 'plan-a', selectedDurationDays: 30 },
      gatewayData: {},
      items: [],
    };
    const holder = () =>
      createSubscription({
        id: 'paid-sub',
        isTrial: false,
        planId: 'plan-a',
        expiresAt: new Date(Date.now() + 20 * DAY),
      });
    const quote = (service: SubscriptionQuoteService, input: { planId?: string; purchaseType?: PurchaseType } = {}) =>
      service.getQuote({
        userId: 'user-1',
        subscriptionId: 'paid-sub',
        purchaseType: input.purchaseType ?? PurchaseType.UPGRADE,
        planId: input.planId,
        durationDays: 30,
        channel: PurchaseChannel.WEB,
      });

    it('names the days for the chosen target — beside the warnings, never blocking eligibility', async () => {
      const service = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [holder()],
        plans: PLANS,
        payments: [PAID],
      });

      const actualQuote = await quote(service, { planId: 'plan-b' });

      // 133.33 ₽ at 650 / 30 ₽ a day.
      assert.equal(actualQuote.paidRemainderDays, 6);
      assert.equal(actualQuote.isEligible, true);
      // Kept for a cabinet that predates the field.
      assert.deepStrictEqual(
        actualQuote.warnings.map((warning) => warning.code),
        ['UPGRADE_RESETS_EXPIRY'],
      );
    });

    it('is counted against each target’s own dearest day', async () => {
      const service = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [holder()],
        plans: PLANS,
        payments: [PAID],
      });

      // 133.33 ₽ at 10 ₽ a day.
      assert.equal((await quote(service, { planId: 'plan-c' })).paidRemainderDays, 13);
    });

    it('leaves out a plan change only claimed since the subscription started, as fulfilment does', async () => {
      const service = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [{ ...holder(), startedAt: new Date(Date.now() - 10 * DAY) }],
        plans: PLANS,
        payments: [
          PAID,
          // Another tab's upgrade: claimed a second ago, not applied.
          {
            ...PAID,
            id: 'tx-claimed',
            purchaseType: PurchaseType.UPGRADE,
            fulfilledAt: new Date(Date.now() - 1000),
            amount: '650',
            planSnapshot: { id: 'plan-b', selectedDurationDays: 30 },
          },
        ],
      });

      // Read as applied, its 650 ₽ would price all twenty days: 19, not 6.
      assert.equal((await quote(service, { planId: 'plan-b' })).paidRemainderDays, 6);
    });

    it('says 0 when nothing paid is left, and nothing at all on another action or with no target chosen', async () => {
      const service = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [holder()],
        plans: PLANS,
        payments: [],
      });
      assert.equal((await quote(service, { planId: 'plan-b' })).paidRemainderDays, 0);

      const paid = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [holder()],
        plans: PLANS,
        payments: [PAID],
      });
      assert.equal((await quote(paid)).paidRemainderDays, null, 'no target chosen');
      assert.equal(
        (await quote(paid, { planId: 'plan-a', purchaseType: PurchaseType.RENEW })).paidRemainderDays,
        null,
      );
    });

    it('turns a failure to estimate into no estimate — the quote itself still prices and stays eligible', async () => {
      const service = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [holder()],
        plans: PLANS,
        payments: new Error('database went away'),
      });

      const actualQuote = await quote(service, { planId: 'plan-b' });

      assert.equal(actualQuote.paidRemainderDays, null);
      assert.equal(actualQuote.isEligible, true);
      assert.equal(actualQuote.price?.price, '10');
    });
  });

  it('blocks RENEW for a free trial source and steers the user to upgrade', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [createSubscription({ id: 'trial-sub', isTrial: true, planId: 'trial-plan' })],
      plans: [
        createPlan({
          id: 'trial-plan',
          availability: PlanAvailability.TRIAL,
          upgradeToPlanIds: ['paid-plan'],
          trialSettings: { free: true },
        }),
        createPlan({ id: 'paid-plan', availability: PlanAvailability.ALL }),
      ],
    });

    const actualPolicy = await service.getActionPolicy({
      userId: 'user-1',
      subscriptionId: 'trial-sub',
      channel: PurchaseChannel.WEB,
    });

    assert.equal(actualPolicy.actions.RENEW, false);
    assert.equal(actualPolicy.actions.UPGRADE, true);
    assert.equal(
      actualPolicy.warnings.some((warning) => warning.code === 'TRIAL_NOT_RENEWABLE'),
      true,
    );
  });

  it('blocks RENEW for an expired paid trial so maxClaims cannot be bypassed', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [
        createSubscription({
          id: 'paid-trial-sub',
          isTrial: true,
          planId: 'paid-trial-plan',
          status: SubscriptionStatus.EXPIRED,
        }),
      ],
      plans: [
        createPlan({
          id: 'paid-trial-plan',
          availability: PlanAvailability.TRIAL,
          trialSettings: { free: false },
        }),
        createPlan({ id: 'regular-plan', availability: PlanAvailability.ALL }),
      ],
    });

    const actualPolicy = await service.getActionPolicy({
      userId: 'user-1',
      subscriptionId: 'paid-trial-sub',
      channel: PurchaseChannel.WEB,
    });

    assert.equal(actualPolicy.actions.RENEW, false);
    assert.equal(actualPolicy.actions.UPGRADE, true);
    assert.equal(
      actualPolicy.warnings.some((warning) => warning.code === 'TRIAL_NOT_RENEWABLE'),
      true,
    );
  });

  // The owner, 24.09.2026: a subscription with no end date stays without one,
  // so nothing offers to renew it. The renewal list, the draft and the cabinet
  // all read this warning.
  describe('a subscription with no end date', () => {
    const lifetimeService = (status: SubscriptionStatus = SubscriptionStatus.ACTIVE) =>
      createService({
        user: createUser({ maxSubscriptions: 2 }),
        subscriptions: [
          createSubscription({ id: 'lifetime-sub', isTrial: false, planId: 'regular-plan', status, expiresAt: null }),
          createSubscription({ id: 'dated-sub', isTrial: false, planId: 'regular-plan' }),
        ],
        plans: [createPlan({ id: 'regular-plan', availability: PlanAvailability.ALL, upgradeToPlanIds: ['bigger-plan'] }), createPlan({ id: 'bigger-plan', availability: PlanAvailability.ALL })],
      });

    it('is offered neither RENEW nor UPGRADE, and the policy says why (the owner, 24.09.2026)', async () => {
      const policy = await lifetimeService().getActionPolicy({
        userId: 'user-1',
        subscriptionId: 'lifetime-sub',
        channel: PurchaseChannel.WEB,
      });

      assert.equal(policy.actions.RENEW, false);
      assert.equal(policy.actions.UPGRADE, false, 'an upgrade restarts the term and would give it an end date');
      assert.deepStrictEqual(
        policy.warnings.filter((warning) => warning.code.endsWith('RENEWABLE') || warning.code === 'SUBSCRIPTION_IS_LIFETIME').map((warning) => warning.code),
        ['SUBSCRIPTION_IS_LIFETIME'],
      );
    });

    it('control: the dated subscription beside it is offered RENEW and UPGRADE', async () => {
      const policy = await lifetimeService().getActionPolicy({
        userId: 'user-1',
        subscriptionId: 'dated-sub',
        channel: PurchaseChannel.WEB,
      });

      assert.equal(policy.actions.RENEW, true);
      assert.equal(policy.actions.UPGRADE, true);
      assert.equal(policy.warnings.some((warning) => warning.code === 'SUBSCRIPTION_IS_LIFETIME'), false);
    });

    it('gets no eligible UPGRADE quote, and the refusal names the reason', async () => {
      const quote = await lifetimeService().getQuote({
        userId: 'user-1',
        subscriptionId: 'lifetime-sub',
        purchaseType: PurchaseType.UPGRADE,
        planId: 'bigger-plan',
        durationDays: 30,
        channel: PurchaseChannel.WEB,
      });

      assert.equal(quote.isEligible, false);
      assert.deepStrictEqual(quote.availablePlans, []);
      assert.equal(quote.warnings[0]?.code, 'SUBSCRIPTION_IS_LIFETIME', 'named first, ahead of PLAN_NOT_AVAILABLE');
    });

    it('a trial with no end date is still upgraded: that is how a trial is left', async () => {
      const service = createService({
        user: createUser({ maxSubscriptions: 2 }),
        subscriptions: [createSubscription({ id: 'trial-sub', isTrial: true, planId: 'trial-plan', expiresAt: null })],
        plans: [
          createPlan({ id: 'trial-plan', availability: PlanAvailability.TRIAL, upgradeToPlanIds: ['regular-plan'] }),
          createPlan({ id: 'regular-plan', availability: PlanAvailability.ALL }),
        ],
      });

      const policy = await service.getActionPolicy({ userId: 'user-1', subscriptionId: 'trial-sub', channel: PurchaseChannel.WEB });

      assert.equal(policy.actions.UPGRADE, true);
      assert.equal(policy.warnings.some((warning) => warning.code === 'SUBSCRIPTION_IS_LIFETIME'), false);
    });

    it('gets no eligible RENEW quote on its own plan', async () => {
      const quote = await lifetimeService().getQuote({
        userId: 'user-1',
        subscriptionId: 'lifetime-sub',
        purchaseType: PurchaseType.RENEW,
        planId: 'regular-plan',
        durationDays: 30,
        channel: PurchaseChannel.WEB,
      });

      assert.equal(quote.isEligible, false);
      assert.deepStrictEqual(quote.availablePlans, []);
      assert.equal(quote.warnings.some((warning) => warning.code === 'SUBSCRIPTION_IS_LIFETIME'), true);
    });

    it('disabled as well: named for having no end date, not sent to a switch that changes nothing', async () => {
      const quote = await lifetimeService(SubscriptionStatus.DISABLED).getQuote({
        userId: 'user-1',
        subscriptionId: 'lifetime-sub',
        purchaseType: PurchaseType.RENEW,
        planId: 'regular-plan',
        durationDays: 30,
        channel: PurchaseChannel.WEB,
      });

      const codes = quote.warnings.map((warning) => warning.code);
      assert.equal(codes.includes('SUBSCRIPTION_IS_LIFETIME'), true);
      assert.equal(codes.includes('SUBSCRIPTION_DISABLED_NOT_RENEWABLE'), false);
    });

    // R1-08: a period bought without an end is queued, and an operator moved
    // the date to or before its start. Fulfilment has nowhere to put a renewal
    // after it, and an upgrade would cancel it.
    describe('with a date, but its paid periods end in a queued one without an end', () => {
      const DAY = 86_400_000;
      const queuedAt = new Date(Date.now() + 20 * DAY);
      const queuedService = (expiresAt: Date, queuedEndsAt: Date | null = null) =>
        createService({
          user: createUser({ maxSubscriptions: 2 }),
          subscriptions: [createSubscription({ id: 'queued-sub', isTrial: false, planId: 'regular-plan', expiresAt })],
          plans: [
            createPlan({ id: 'regular-plan', availability: PlanAvailability.ALL, upgradeToPlanIds: ['bigger-plan'] }),
            createPlan({ id: 'bigger-plan', availability: PlanAvailability.ALL }),
          ],
          terms: [
            { id: 'term-1', status: 'ACTIVE', generation: 1, startsAt: new Date(Date.now() - 10 * DAY), endsAt: queuedAt },
            { id: 'term-2', status: 'SCHEDULED', generation: 2, startsAt: queuedAt, endsAt: queuedEndsAt },
          ],
        });
      const policyOf = (service: SubscriptionQuoteService) =>
        service.getActionPolicy({ userId: 'user-1', subscriptionId: 'queued-sub', channel: PurchaseChannel.WEB });

      it('is offered neither RENEW nor UPGRADE while the date is at or before that period, and says why', async () => {
        for (const expiresAt of [new Date(Date.now() + 5 * DAY), queuedAt]) {
          const policy = await policyOf(queuedService(expiresAt));
          assert.equal(policy.actions.RENEW, false, `RENEW with the date at ${expiresAt.toISOString()}`);
          assert.equal(policy.actions.UPGRADE, false, `UPGRADE with the date at ${expiresAt.toISOString()}`);
          assert.equal(policy.warnings.some((warning) => warning.code === 'SUBSCRIPTION_IS_LIFETIME'), true);
        }
      });

      it('control: a date after its start renews and upgrades, since the renewal ends the queued period there', async () => {
        const policy = await policyOf(queuedService(new Date(queuedAt.getTime() + DAY)));

        assert.equal(policy.actions.RENEW, true);
        assert.equal(policy.actions.UPGRADE, true);
      });

      it('control: a queued period WITH an end is renewed after', async () => {
        const policy = await policyOf(queuedService(new Date(Date.now() + 5 * DAY), new Date(queuedAt.getTime() + 30 * DAY)));

        assert.equal(policy.actions.RENEW, true);
        assert.equal(policy.warnings.some((warning) => warning.code === 'SUBSCRIPTION_IS_LIFETIME'), false);
      });
    });
  });

  it('blocks RENEW for a disabled regular subscription', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [
        createSubscription({
          id: 'disabled-sub',
          isTrial: false,
          planId: 'regular-plan',
          status: SubscriptionStatus.DISABLED,
        }),
      ],
      plans: [createPlan({ id: 'regular-plan', availability: PlanAvailability.ALL })],
    });

    const quote = await service.getQuote({
      userId: 'user-1',
      subscriptionId: 'disabled-sub',
      purchaseType: PurchaseType.RENEW,
      planId: 'regular-plan',
      durationDays: 30,
      channel: PurchaseChannel.WEB,
    });

    assert.equal(quote.isEligible, false);
    assert.equal(
      quote.warnings.some(
        (warning) => warning.code === 'SUBSCRIPTION_DISABLED_NOT_RENEWABLE',
      ),
      true,
    );
  });

  it('blocks self-renew before payment when the live source plan became TRIAL', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [
        createSubscription({
          id: 'regular-sub',
          isTrial: false,
          planId: 'reclassified-plan',
        }),
      ],
      plans: [
        createPlan({
          id: 'reclassified-plan',
          availability: PlanAvailability.TRIAL,
        }),
      ],
    });

    const quote = await service.getQuote({
      userId: 'user-1',
      subscriptionId: 'regular-sub',
      purchaseType: PurchaseType.RENEW,
      planId: 'reclassified-plan',
      durationDays: 30,
      channel: PurchaseChannel.WEB,
    });

    assert.equal(quote.isEligible, false);
    assert.deepStrictEqual(quote.availablePlans, []);
    assert.equal(
      quote.warnings.some((warning) => warning.code === 'TRIAL_PLAN_NOT_RENEWAL_TARGET'),
      true,
    );
  });

  it('allows the second paid-trial claim when maxClaims is 2', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 3 }),
      subscriptions: [
        createSubscription({
          id: 'first-paid-trial',
          isTrial: true,
          planId: 'paid-trial-plan',
          status: SubscriptionStatus.EXPIRED,
        }),
      ],
      trialGrant: { id: 'legacy-marker-does-not-imply-exhaustion' },
      plans: [
        createPlan({
          id: 'paid-trial-plan',
          availability: PlanAvailability.TRIAL,
          trialSettings: { free: false, maxClaims: 2 },
        }),
      ],
    });

    const quote = await service.getQuote({
      userId: 'user-1',
      purchaseType: PurchaseType.ADDITIONAL,
      planId: 'paid-trial-plan',
      durationDays: 30,
      channel: PurchaseChannel.WEB,
    });

    assert.equal(quote.isEligible, true);
    assert.equal(quote.selectedPlan?.id, 'paid-trial-plan');
  });

  it('keeps an exhausted paid trial out of NEW checkout quotes', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [
        createSubscription({
          id: 'paid-trial-sub',
          isTrial: true,
          planId: 'paid-trial-plan',
          status: SubscriptionStatus.EXPIRED,
        }),
      ],
      trialGrant: { id: 'trial-grant-1' },
      plans: [
        createPlan({
          id: 'paid-trial-plan',
          availability: PlanAvailability.TRIAL,
          trialSettings: { free: false, maxClaims: 1 },
        }),
      ],
    });

    const actualQuote = await service.getQuote({
      userId: 'user-1',
      purchaseType: PurchaseType.ADDITIONAL,
      planId: 'paid-trial-plan',
      durationDays: 30,
      channel: PurchaseChannel.WEB,
    });

    assert.equal(actualQuote.isEligible, false);
    assert.deepStrictEqual(actualQuote.availablePlans, []);
    assert.equal(
      actualQuote.warnings.some((warning) => warning.code === 'TRIAL_ALREADY_USED'),
      true,
    );
  });

  it('uses subscription claim count instead of the legacy TrialGrant marker', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [],
      trialGrant: { id: 'trial-grant-1' },
      plans: [createPlan({ id: 'trial-plan', availability: PlanAvailability.TRIAL })],
    });

    const actualPolicy = await service.getActionPolicy({
      userId: 'user-1',
      channel: PurchaseChannel.WEB,
    });

    assert.equal(actualPolicy.actions.TRIAL, true);
    assert.deepStrictEqual(
      actualPolicy.warnings.map((warning) => warning.code),
      ['SOURCE_SUBSCRIPTION_REQUIRED'],
    );
  });

  it('keeps a free trial claimable when only the legacy TrialGrant marker exists', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [],
      trialGrant: { id: 'trial-grant-1' },
      plans: [createPlan({ id: 'trial-plan', availability: PlanAvailability.TRIAL })],
    });

    const actualQuote = await service.getQuote({
      userId: 'user-1',
      purchaseType: 'TRIAL',
      planId: 'trial-plan',
      durationDays: 30,
      channel: PurchaseChannel.WEB,
    });

    assert.equal(actualQuote.isEligible, true);
    assert.equal(actualQuote.selectedPlan?.id, 'trial-plan');
    assert.deepStrictEqual(actualQuote.warnings, []);
  });

  // «Сменить тариф» (the owner, 15.10.2026): up or down, at any time.
  describe('the plans a paid plan may change to', () => {
    const changeTargets = async (upgradeToPlanIds: string[], extra: Parameters<typeof createPlan>[0][] = []) => {
      const service = createService({
        user: createUser({ maxSubscriptions: 2 }),
        subscriptions: [createSubscription({ id: 'sub-1', isTrial: false, planId: 'plan-mid' })],
        plans: [
          createPlan({ id: 'plan-mid', availability: PlanAvailability.ALL, upgradeToPlanIds }),
          createPlan({ id: 'plan-cheap', availability: PlanAvailability.ALL }),
          createPlan({ id: 'plan-dear', availability: PlanAvailability.ALL }),
          createPlan({ id: 'plan-trial', availability: PlanAvailability.TRIAL }),
          ...extra.map((plan) => createPlan(plan)),
        ],
      });
      const policy = await service.getActionPolicy({ userId: 'user-1', subscriptionId: 'sub-1', channel: PurchaseChannel.WEB });
      const quote = await service.getQuote({
        userId: 'user-1',
        subscriptionId: 'sub-1',
        purchaseType: PurchaseType.UPGRADE,
        channel: PurchaseChannel.WEB,
      });
      return { open: policy.actions.UPGRADE, targets: quote.availablePlans.map((plan) => plan.id).sort() };
    };

    // «в рамках выбранного изначально в конфигураторе тарифов» (the owner):
    // nothing listed on a paid plan is no plan change at all.
    it('stays closed when the operator listed none', async () => {
      assert.deepEqual(await changeTargets([]), { open: false, targets: [] });
    });

    it('keeps to the plans the operator listed, a cheaper one included', async () => {
      assert.deepEqual(await changeTargets(['plan-cheap']), { open: true, targets: ['plan-cheap'] });
      assert.deepEqual(await changeTargets(['plan-cheap', 'plan-dear']), {
        open: true,
        targets: ['plan-cheap', 'plan-dear'],
      });
    });

    it('stays closed when every listed plan has gone off sale', async () => {
      assert.deepEqual(
        await changeTargets(['plan-gone'], [{ id: 'plan-gone', availability: PlanAvailability.ALL, deleted: true }]),
        { open: false, targets: [] },
      );
    });
  });

  it('filters TRIAL plans out of configured upgrade targets', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [createSubscription({ id: 'sub-1', isTrial: false, planId: 'plan-1' })],
      plans: [
        createPlan({
          id: 'plan-1',
          availability: PlanAvailability.ALL,
          upgradeToPlanIds: ['trial-target', 'regular-target'],
        }),
        createPlan({ id: 'trial-target', availability: PlanAvailability.TRIAL }),
        createPlan({ id: 'regular-target', availability: PlanAvailability.ALL }),
      ],
    });

    const policy = await service.getActionPolicy({
      userId: 'user-1',
      subscriptionId: 'sub-1',
      channel: PurchaseChannel.WEB,
    });

    assert.equal(policy.actions.UPGRADE, true);
    const quote = await service.getQuote({
      userId: 'user-1',
      subscriptionId: 'sub-1',
      purchaseType: PurchaseType.UPGRADE,
      planId: 'trial-target',
      durationDays: 30,
      channel: PurchaseChannel.WEB,
    });
    assert.equal(quote.isEligible, false);
    assert.equal(quote.availablePlans.some((plan) => plan.id === 'trial-target'), false);
  });

  it('returns replacement renew options for archived replace-on-renew source plans', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [createSubscription({ id: 'sub-1', isTrial: false, planId: 'old-plan' })],
      plans: [
        createPlan({
          id: 'old-plan',
          availability: PlanAvailability.ALL,
          isArchived: true,
          archivedRenewMode: 'REPLACE_ON_RENEW',
          replacementPlanIds: ['new-plan'],
        }),
        createPlan({ id: 'new-plan', availability: PlanAvailability.ALL }),
      ],
    });

    const actualQuote = await service.getQuote({
      userId: 'user-1',
      subscriptionId: 'sub-1',
      purchaseType: PurchaseType.RENEW,
      planId: 'new-plan',
      durationDays: 30,
      channel: PurchaseChannel.WEB,
    });

    // ARCHIVED_PLAN_REPLACEMENT is an informational notice (the renewal moves
    // onto the valid replacement plan), so the quote stays ELIGIBLE — otherwise
    // archived REPLACE_ON_RENEW subscriptions could never be renewed.
    assert.equal(actualQuote.isEligible, true);
    assert.deepStrictEqual(
      actualQuote.availablePlans.map((plan) => plan.id),
      ['new-plan'],
    );
    assert.deepStrictEqual(
      actualQuote.warnings.map((warning) => warning.code),
      ['ARCHIVED_PLAN_REPLACEMENT'],
    );
  });

  // The editor refuses an archived REPLACE_ON_RENEW plan with no replacements,
  // so an empty list only ever means the replacements were deleted (the delete
  // strips them) or taken off sale. Offering nothing turned the subscriber away;
  // the active catalogue is offered to choose from, as for a deleted plan.
  it('offers the active catalogue when no replacement of an archived replace-on-renew plan is left on sale', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [createSubscription({ id: 'sub-1', isTrial: false, planId: 'old-plan' })],
      plans: [
        createPlan({
          id: 'old-plan',
          availability: PlanAvailability.ALL,
          isArchived: true,
          archivedRenewMode: 'REPLACE_ON_RENEW',
          replacementPlanIds: ['retired-replacement'],
        }),
        createPlan({ id: 'retired-replacement', availability: PlanAvailability.ALL, isArchived: true }),
        createPlan({ id: 'catalog-a', availability: PlanAvailability.ALL }),
        createPlan({ id: 'catalog-b', availability: PlanAvailability.ALL }),
        createPlan({ id: 'trial-plan', availability: PlanAvailability.TRIAL }),
      ],
    });

    const discovery = await service.getQuote({
      userId: 'user-1',
      subscriptionId: 'sub-1',
      purchaseType: PurchaseType.RENEW,
      channel: PurchaseChannel.WEB,
    });

    assert.deepStrictEqual(
      discovery.availablePlans.map((plan) => plan.id),
      ['catalog-a', 'catalog-b'],
    );
  });

  // A deleted plan is switched off as it is stamped, but an older image running
  // on the same database can switch the flags back on. `TRANSITION_TARGET_WHERE`
  // reads the stamp too, so such a row is no replacement to renew onto — the
  // same answer `SubscriptionRenewalService` and the delete dialog's
  // `replacementOrphans` read from that one object.
  it('does not offer a deleted replacement whose flags were turned back on', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [createSubscription({ id: 'sub-1', isTrial: false, planId: 'old-plan' })],
      plans: [
        createPlan({
          id: 'old-plan',
          availability: PlanAvailability.ALL,
          isArchived: true,
          archivedRenewMode: 'REPLACE_ON_RENEW',
          replacementPlanIds: ['stamped-replacement'],
        }),
        {
          ...createPlan({ id: 'stamped-replacement', availability: PlanAvailability.ALL }),
          deletedAt: new Date('2026-09-01T00:00:00.000Z'),
        },
        createPlan({ id: 'catalog-a', availability: PlanAvailability.ALL }),
      ],
    });

    const discovery = await service.getQuote({
      userId: 'user-1',
      subscriptionId: 'sub-1',
      purchaseType: PurchaseType.RENEW,
      channel: PurchaseChannel.WEB,
    });

    assert.deepStrictEqual(
      discovery.availablePlans.map((plan) => plan.id),
      ['catalog-a'],
      'a deleted plan was offered as the replacement to renew onto',
    );
  });

  it('calculates discount-aware quote pricing without creating transactions', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2, purchaseDiscount: 20 }),
      subscriptions: [],
      plans: [createPlan({ id: 'plan-1', availability: PlanAvailability.ALL })],
    });

    const actualQuote = await service.getQuote({
      userId: 'user-1',
      purchaseType: PurchaseType.NEW,
      planId: 'plan-1',
      durationDays: 30,
      channel: PurchaseChannel.WEB,
    });

    assert.equal(actualQuote.isEligible, true);
    assert.deepStrictEqual(actualQuote.price, {
      gatewayType: PaymentGatewayType.YOOKASSA,
      currency: Currency.USD,
      originalPrice: '10',
      price: '8',
      discountPercent: 20,
      discountSource: 'PURCHASE',
    });
  });

  // ── A retired term is not for sale, and not quotable ──────────────────────
  //
  // `PlanDuration.isActive` is written by the plan editor now. The catalogue
  // card drops such a term; a quote that still priced it would let the panel —
  // and then the cabinet — buy a term an operator had switched off, which is
  // the whole reason the flag exists instead of a delete. Both halves are
  // pinned: the plan projection leaves the term out, and asking for it by its
  // days is refused by name (`DURATION_NOT_AVAILABLE`) rather than priced.
  it('leaves a retired term out of the quote and refuses it by name when asked for', async () => {
    const planWithTerms = {
      ...createPlan({ id: 'plan-1', availability: PlanAvailability.ALL }),
      durations: [
        {
          id: 'term-retired',
          planId: 'plan-1',
          days: 7,
          isActive: false,
          prices: [
            { id: 'price-retired', planDurationId: 'term-retired', currency: Currency.USD, price: { toString: () => '3' } },
          ],
        },
        {
          id: 'term-live',
          planId: 'plan-1',
          days: 30,
          isActive: true,
          prices: [
            { id: 'price-live', planDurationId: 'term-live', currency: Currency.USD, price: { toString: () => '10' } },
          ],
        },
      ],
    };
    const quoteFor = async (durationDays: number) => {
      const service = createService({
        user: createUser({ maxSubscriptions: 1 }),
        subscriptions: [],
        plans: [planWithTerms],
      });
      return service.getQuote({
        userId: 'user-1',
        purchaseType: PurchaseType.NEW,
        planId: 'plan-1',
        durationDays,
        channel: PurchaseChannel.WEB,
      });
    };

    const live = await quoteFor(30);
    assert.equal(live.isEligible, true);
    assert.equal(live.selectedDuration?.days, 30);
    // One term in the projection, the one on sale: a picker built from it
    // cannot offer the retired one at all.
    assert.deepStrictEqual(
      live.availablePlans.find((plan) => plan.id === 'plan-1')?.durations.map((duration) => duration.days),
      [30],
    );

    const retired = await quoteFor(7);
    assert.equal(retired.selectedDuration, null);
    assert.equal(retired.price, null);
    assert.equal(retired.isEligible, false);
    assert.deepStrictEqual(
      retired.warnings.map((warning) => warning.code),
      ['DURATION_NOT_AVAILABLE'],
    );
  });

  it("keeps the trial offered while the buyer's own attempt is unpaid", async () => {
    // The reported bug: an abandoned checkout holds a RESERVED claim, the quota
    // counter treats RESERVED as spent, and the buyer was told the trial was
    // already used — for an attempt they had not paid for and could still
    // finish. That reservation is theirs to resolve, so it must not hide the plan.
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [],
      trialClaimUnits: 1,
      resumableTrialTransactionId: 'tx-pending',
      plans: [
        createPlan({
          id: 'paid-trial-plan',
          availability: PlanAvailability.TRIAL,
          trialSettings: { free: false, maxClaims: 1 },
        }),
      ],
    });

    const actualQuote = await service.getQuote({
      userId: 'user-1',
      purchaseType: PurchaseType.ADDITIONAL,
      planId: 'paid-trial-plan',
      durationDays: 30,
      channel: PurchaseChannel.WEB,
    });

    assert.equal(
      actualQuote.warnings.some((warning) => warning.code === 'TRIAL_ALREADY_USED'),
      false,
      'the buyer must not be told the trial is used while their own draft is unpaid',
    );
    assert.equal(actualQuote.isEligible, true);
  });

  it('still blocks the trial once it was genuinely consumed', async () => {
    // Same spent count, nothing resumable behind it — this one must keep blocking.
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [],
      trialClaimUnits: 1,
      plans: [
        createPlan({
          id: 'paid-trial-plan',
          availability: PlanAvailability.TRIAL,
          trialSettings: { free: false, maxClaims: 1 },
        }),
      ],
    });

    const actualQuote = await service.getQuote({
      userId: 'user-1',
      purchaseType: PurchaseType.ADDITIONAL,
      planId: 'paid-trial-plan',
      durationDays: 30,
      channel: PurchaseChannel.WEB,
    });

    assert.equal(
      actualQuote.warnings.some((warning) => warning.code === 'TRIAL_ALREADY_USED'),
      true,
    );
  });

  // ── A paid trial the buyer cannot claim is not a reason to refuse other plans ─
  //
  // The catalogue lists a paid trial that requires a linked Telegram account to
  // a web-only subscriber, so the NEW/ADDITIONAL quote met it on every request —
  // and its claim warning rode on the quote for WHATEVER plan was chosen. The
  // warning is blocking, so a regular plan quoted with a price and was then
  // refused at checkout (PAYMENT_DRAFT_QUOTE_NOT_ELIGIBLE): while that trial was
  // on sale, such a subscriber could buy nothing at all.
  for (const purchaseType of [PurchaseType.NEW, PurchaseType.ADDITIONAL]) {
    it(`keeps a regular plan eligible beside a paid trial the buyer cannot claim (${purchaseType})`, async () => {
      const service = createService({
        // No telegramId: a subscriber who registered on the web.
        user: createUser({ maxSubscriptions: 2 }),
        subscriptions: [],
        plans: [
          createPlan({
            id: 'telegram-trial',
            availability: PlanAvailability.TRIAL,
            trialSettings: { free: false, requireTelegramLink: true },
          }),
          createPlan({ id: 'regular-plan', availability: PlanAvailability.ALL }),
        ],
      });

      const quote = await service.getQuote({
        userId: 'user-1',
        purchaseType,
        planId: 'regular-plan',
        durationDays: 30,
        channel: PurchaseChannel.WEB,
      });

      assert.equal(quote.isEligible, true, 'a regular plan was refused over a trial nobody picked');
      assert.equal(quote.selectedPlan?.id, 'regular-plan');
      assert.deepStrictEqual(quote.warnings, []);
    });
  }

  it('still refuses the unclaimable paid trial itself, and says why', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [],
      plans: [
        createPlan({
          id: 'telegram-trial',
          availability: PlanAvailability.TRIAL,
          trialSettings: { free: false, requireTelegramLink: true },
        }),
        createPlan({ id: 'regular-plan', availability: PlanAvailability.ALL }),
      ],
    });

    const quote = await service.getQuote({
      userId: 'user-1',
      purchaseType: PurchaseType.NEW,
      planId: 'telegram-trial',
      durationDays: 30,
      channel: PurchaseChannel.WEB,
    });

    assert.equal(quote.isEligible, false);
    // The reason first: it is what a client shows, ahead of the bare "not available".
    assert.deepStrictEqual(
      quote.warnings.map((warning) => warning.code),
      ['TRIAL_REQUIRES_TELEGRAM', 'PLAN_NOT_AVAILABLE'],
    );
  });

  it('still names the unclaimable paid trial while no plan is chosen', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [],
      plans: [
        createPlan({
          id: 'telegram-trial',
          availability: PlanAvailability.TRIAL,
          trialSettings: { free: false, requireTelegramLink: true },
        }),
        createPlan({ id: 'regular-plan', availability: PlanAvailability.ALL }),
      ],
    });

    const discovery = await service.getQuote({
      userId: 'user-1',
      purchaseType: PurchaseType.NEW,
      channel: PurchaseChannel.WEB,
    });

    assert.deepStrictEqual(
      discovery.warnings.map((warning) => warning.code),
      ['TRIAL_REQUIRES_TELEGRAM', 'PLAN_SELECTION_REQUIRED'],
    );
  });

  // ── A soft-deleted source plan (plan-deletion contract v2) ────────────────
  //
  // The row is kept for obligations already taken, but for a RENEWAL it is
  // gone: the subscriber is offered the active catalogue to choose from — the
  // same answer a plan whose row is missing gets — never the deleted plan and
  // never silently its own replacement list. UPGRADE from it is unchanged: the
  // row still exists to reprice against.
  it('offers the active catalogue, not the deleted plan, when a RENEW source plan is soft-deleted', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [createSubscription({ id: 'sub-1', isTrial: false, planId: 'deleted-plan' })],
      plans: [
        createPlan({ id: 'deleted-plan', availability: PlanAvailability.ALL, deleted: true }),
        createPlan({ id: 'catalog-a', availability: PlanAvailability.ALL }),
        createPlan({ id: 'catalog-b', availability: PlanAvailability.ALL }),
        createPlan({ id: 'trial-plan', availability: PlanAvailability.TRIAL }),
      ],
    });

    const discovery = await service.getQuote({
      userId: 'user-1',
      subscriptionId: 'sub-1',
      purchaseType: PurchaseType.RENEW,
      channel: PurchaseChannel.WEB,
    });
    const onDeleted = await service.getQuote({
      userId: 'user-1',
      subscriptionId: 'sub-1',
      purchaseType: PurchaseType.RENEW,
      planId: 'deleted-plan',
      durationDays: 30,
      channel: PurchaseChannel.WEB,
    });
    const onChosen = await service.getQuote({
      userId: 'user-1',
      subscriptionId: 'sub-1',
      purchaseType: PurchaseType.RENEW,
      planId: 'catalog-b',
      durationDays: 30,
      channel: PurchaseChannel.WEB,
    });

    assert.deepStrictEqual(
      discovery.availablePlans.map((plan) => plan.id),
      ['catalog-a', 'catalog-b'],
    );
    assert.equal(onDeleted.isEligible, false, 'a renewal was quoted onto the deleted plan');
    assert.ok(onDeleted.warnings.some((warning) => warning.code === 'PLAN_NOT_AVAILABLE'));
    assert.equal(onChosen.isEligible, true, 'the plan the subscriber chose could not be renewed onto');
  });

  it('still renews a LIVE archived SELF_RENEW plan onto itself — the case the one above differs from only by the delete', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [createSubscription({ id: 'sub-1', isTrial: false, planId: 'old-plan' })],
      plans: [
        createPlan({ id: 'old-plan', availability: PlanAvailability.ALL, isArchived: true }),
        createPlan({ id: 'catalog-a', availability: PlanAvailability.ALL }),
      ],
    });

    const discovery = await service.getQuote({
      userId: 'user-1',
      subscriptionId: 'sub-1',
      purchaseType: PurchaseType.RENEW,
      channel: PurchaseChannel.WEB,
    });

    assert.deepStrictEqual(
      discovery.availablePlans.map((plan) => plan.id),
      ['old-plan'],
    );
  });

  it('does not fall back to a soft-deleted plan’s own replacement list', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [createSubscription({ id: 'sub-1', isTrial: false, planId: 'deleted-plan' })],
      plans: [
        createPlan({
          id: 'deleted-plan',
          availability: PlanAvailability.ALL,
          deleted: true,
          archivedRenewMode: 'REPLACE_ON_RENEW',
          replacementPlanIds: ['replacement'],
        }),
        createPlan({ id: 'replacement', availability: PlanAvailability.ALL }),
        createPlan({ id: 'catalog-a', availability: PlanAvailability.ALL }),
      ],
    });

    const discovery = await service.getQuote({
      userId: 'user-1',
      subscriptionId: 'sub-1',
      purchaseType: PurchaseType.RENEW,
      channel: PurchaseChannel.WEB,
    });

    assert.deepStrictEqual(
      discovery.availablePlans.map((plan) => plan.id),
      ['replacement', 'catalog-a'],
    );
  });

  it('keeps UPGRADE from a soft-deleted plan working against its upgrade targets', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [createSubscription({ id: 'sub-1', isTrial: false, planId: 'deleted-plan' })],
      plans: [
        createPlan({
          id: 'deleted-plan',
          availability: PlanAvailability.ALL,
          deleted: true,
          upgradeToPlanIds: ['bigger'],
        }),
        createPlan({ id: 'bigger', availability: PlanAvailability.ALL }),
        createPlan({ id: 'catalog-a', availability: PlanAvailability.ALL }),
      ],
    });

    const quote = await service.getQuote({
      userId: 'user-1',
      subscriptionId: 'sub-1',
      purchaseType: PurchaseType.UPGRADE,
      channel: PurchaseChannel.WEB,
    });

    assert.deepStrictEqual(
      quote.availablePlans.map((plan) => plan.id),
      ['bigger'],
    );
  });

  it('returns a missing source plan warning for legacy subscription snapshots', async () => {
    const service = createService({
      user: createUser({ maxSubscriptions: 2 }),
      subscriptions: [createSubscription({ id: 'sub-1', isTrial: false, planId: null })],
      plans: [],
    });

    const actualQuote = await service.getQuote({
      userId: 'user-1',
      subscriptionId: 'sub-1',
      purchaseType: PurchaseType.RENEW,
      channel: PurchaseChannel.WEB,
    });

    assert.equal(actualQuote.isEligible, false);
    assert.deepStrictEqual(
      actualQuote.warnings.map((warning) => warning.code),
      ['SOURCE_PLAN_MISSING', 'PLAN_SELECTION_REQUIRED'],
    );
  });
});

function createService(input: {
  readonly user: Record<string, unknown>;
  readonly subscriptions: readonly Record<string, unknown>[];
  readonly trialGrant?: Record<string, unknown> | null;
  readonly trialClaimUnits?: number;
  /** A RESERVED claim on a still-PENDING draft — the buyer's own unfinished
   *  attempt, which quoting must not count against them. */
  readonly resumableTrialTransactionId?: string;
  readonly plans: readonly Record<string, unknown>[];
  readonly multiSubscriptionSettings?: Record<string, unknown> | null;
  /** The ACTIVE durable term an upgrade quote looks for when the durable model is on. */
  readonly activeTerm?: { readonly id: string } | null;
  /**
   * A whole term chain, read by status and newest generation first — for the
   * queued period without an end (`findOpenEndedQueuedTerm`). Replaces
   * `activeTerm` when given.
   */
  readonly terms?: ReadonlyArray<{
    readonly id: string;
    readonly status: 'ACTIVE' | 'SCHEDULED';
    readonly generation: number;
    readonly startsAt: Date;
    readonly endsAt: Date | null;
  }>;
  /**
   * The fulfilled payments an upgrade quote weighs for the paid remainder —
   * or an error the read fails with.
   */
  readonly payments?: readonly Record<string, unknown>[] | Error;
  /** The live durable add-ons an upgrade quote lists — or an error the read fails with. */
  readonly activeAddOns?: readonly Record<string, unknown>[] | Error;
}): SubscriptionQuoteService {
  const prismaService = {
    subscriptionTerm: {
      findFirst: async (args?: { readonly where?: { readonly status?: unknown } }) =>
        input.terms === undefined
          ? (input.activeTerm ?? null)
          : ([...input.terms]
              .filter((term) => args?.where?.status === undefined || term.status === args.where.status)
              .sort((left, right) => right.generation - left.generation)[0] ?? null),
      count: async (args?: { readonly where?: { readonly status?: unknown } }) =>
        (input.terms ?? []).filter((term) => term.status === args?.where?.status).length,
    },
    addOnEntitlement: {
      findMany: async () => {
        if (input.activeAddOns instanceof Error) throw input.activeAddOns;
        return input.activeAddOns ?? [];
      },
    },
    settings: {
      findFirst: async () => ({
        multiSubscriptionSettings: input.multiSubscriptionSettings ?? null,
      }),
    },
    user: {
      findUnique: async () => input.user,
    },
    subscription: {
      findMany: async () => input.subscriptions,
      count: async () =>
        input.subscriptions.filter((subscription) => subscription.isTrial === true).length,
    },
    trialGrant: {
      findUnique: async () => input.trialGrant ?? null,
    },
    trialClaim: {
      aggregate: async (args: { where?: { transactionId?: { not?: string } } }) => {
        const base =
          input.trialClaimUnits ??
          input.subscriptions.filter((subscription) => subscription.isTrial === true).length;
        // Mirror the real exclusion: skipping the buyer's own resumable draft
        // removes exactly its one unit from the total.
        const excluded = args?.where?.transactionId?.not;
        const skips =
          excluded !== undefined && excluded === input.resumableTrialTransactionId ? 1 : 0;
        return { _sum: { units: Math.max(0, base - skips) } };
      },
      findMany: async () =>
        input.resumableTrialTransactionId === undefined
          ? []
          : [{ transactionId: input.resumableTrialTransactionId }],
    },
    transaction: {
      findFirst: async () =>
        input.resumableTrialTransactionId === undefined
          ? null
          : { id: input.resumableTrialTransactionId },
      findMany: async () => {
        if (input.payments instanceof Error) throw input.payments;
        return input.payments ?? [];
      },
    },
    paymentGateway: {
      findMany: async () => [
        {
          id: 'gateway-1',
          type: PaymentGatewayType.YOOKASSA,
          currency: Currency.USD,
          isActive: true,
          orderIndex: 1,
        },
      ],
    },
    referral: {
      findFirst: async () => null,
    },
    plan: {
      findMany: async (
        args: {
          readonly where?: {
            readonly id?: { readonly in?: readonly string[] };
            readonly isActive?: boolean;
            readonly isArchived?: boolean;
            readonly deletedAt?: null;
          };
        } = {},
      ) => {
        const ids = args.where?.id?.in;
        return input.plans.filter((plan) => {
          const id = plan.id as string;
          if (ids !== undefined && !ids.includes(id)) {
            return false;
          }
          if (args.where?.isActive === true && plan.isActive === false) {
            return false;
          }
          if (args.where?.isArchived === false && plan.isArchived === true) {
            return false;
          }
          // Honoured only when the query asks, as SQL would: a query that stops
          // asking for live plans must get the deleted one back.
          if (args.where !== undefined && 'deletedAt' in args.where && args.where.deletedAt === null && plan.deletedAt != null) {
            return false;
          }
          return true;
        });
      },
      findUnique: async (args: { readonly where: { readonly id: string } }) =>
        input.plans.find((plan) => plan.id === args.where.id) ?? null,
    },
  };
  const planCatalogService = {
    getCatalogPlans: async () =>
      input.plans
        // The real catalogue filters `deletedAt: null` beside the flags.
        .filter((plan) => plan.isActive !== false && plan.isArchived !== true && plan.deletedAt == null)
        .map((plan) => ({
          id: plan.id,
        })),
  };
  return new SubscriptionQuoteService(
    prismaService as never,
    planCatalogService as never,
    new PricingService(),
  );
}

function createUser(input: {
  readonly maxSubscriptions: number;
  readonly purchaseDiscount?: number;
  readonly personalDiscount?: number;
}): Record<string, unknown> {
  return {
    id: 'user-1',
    maxSubscriptions: input.maxSubscriptions,
    purchaseDiscount: input.purchaseDiscount ?? 0,
    personalDiscount: input.personalDiscount ?? 0,
    // Unspent discount GRANTS. The quote prices with the SAME choice the
    // catalog displays, so it needs the same input — reading the bare column
    // alone charged whatever the most recent grant happened to be, ignoring the
    // plans it was restricted to.
    pendingDiscounts: [],
  };
}

function createSubscription(input: {
  readonly id: string;
  readonly isTrial: boolean;
  readonly planId: string | null;
  readonly status?: SubscriptionStatus;
  readonly expiresAt?: Date | null;
}): Record<string, unknown> {
  return {
    id: input.id,
    userId: 'user-1',
    status: input.status ?? SubscriptionStatus.ACTIVE,
    isTrial: input.isTrial,
    planSnapshot: input.planId === null ? {} : { id: input.planId },
    createdAt: new Date('2026-04-19T12:00:00.000Z'),
    // A date unless a case asks for none: `null` is a subscription that never
    // expires, and one of those is never renewed (`SUBSCRIPTION_IS_LIFETIME`).
    // The default used to be `null`, so every renewal case here renewed a
    // lifetime subscription by accident.
    expiresAt: input.expiresAt === undefined ? new Date(Date.now() + 20 * 86_400_000) : input.expiresAt,
  };
}

function createPlan(input: {
  readonly id: string;
  readonly availability: PlanAvailability;
  readonly isArchived?: boolean;
  readonly archivedRenewMode?: 'SELF_RENEW' | 'REPLACE_ON_RENEW';
  readonly replacementPlanIds?: readonly string[];
  readonly upgradeToPlanIds?: readonly string[];
  readonly trialSettings?: Record<string, unknown>;
  /** Soft-deleted: stamped, archived and inactive, as `PlanDeletionService` leaves it. */
  readonly deleted?: boolean;
}): Record<string, unknown> {
  return {
    id: input.id,
    orderIndex: 1,
    name: input.id,
    description: null,
    tag: null,
    isActive: input.deleted !== true,
    deletedAt: input.deleted === true ? new Date('2026-09-01T00:00:00.000Z') : null,
    isArchived: input.deleted === true ? true : (input.isArchived ?? false),
    archivedRenewMode: input.archivedRenewMode ?? 'SELF_RENEW',
    type: PlanType.BOTH,
    availability: input.availability,
    trafficLimit: 1024,
    deviceLimit: 1,
    trafficLimitStrategy: 'NO_RESET',
    internalSquads: [],
    externalSquad: null,
    upgradeToPlanIds: [...(input.upgradeToPlanIds ?? [])],
    replacementPlanIds: [...(input.replacementPlanIds ?? [])],
    allowedUserIds: [],
    trialSettings: input.trialSettings ?? {},
    createdAt: new Date('2026-04-19T12:00:00.000Z'),
    updatedAt: new Date('2026-04-19T12:00:00.000Z'),
    durations: [
      {
        id: `${input.id}-duration-1`,
        planId: input.id,
        days: 30,
        // `PlanDuration.isActive` became meaningful when the plan editor learned
        // to write it: the quote's plan projection and its duration selection
        // now skip a retired term, exactly as the catalog card does. A fixture
        // without the column is a term the quote cannot price — the column is
        // NOT NULL with a default of ON in the database, so a real row always
        // carries `true` here unless an operator switched that term off.
        isActive: true,
        prices: [
          {
            id: `${input.id}-price-1`,
            planDurationId: `${input.id}-duration-1`,
            currency: Currency.USD,
            price: { toString: () => '10' },
          },
        ],
      },
    ],
  };
}

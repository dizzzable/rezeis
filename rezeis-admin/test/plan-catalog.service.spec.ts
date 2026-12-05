import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Currency, PaymentGatewayType, PlanAvailability, PlanType, PurchaseChannel } from '@prisma/client';

import { PlanCatalogService } from '../src/modules/plans/services/plan-catalog.service';
import { PricingService } from '../src/modules/plans/services/pricing.service';

describe('PlanCatalogService', () => {
  it('returns only ALL plans for anonymous web catalog reads and excludes Telegram Stars on WEB', async () => {
    let actualPlanWhere: unknown;
    const prismaService = {
      paymentGateway: {
        findMany: async () => [
          { id: 'gateway-1', type: PaymentGatewayType.YOOKASSA, currency: Currency.USD, isActive: true, orderIndex: 1 },
          { id: 'gateway-2', type: PaymentGatewayType.TELEGRAM_STARS, currency: Currency.USD, isActive: true, orderIndex: 2 },
        ],
      },
      plan: {
        findMany: async (...args: readonly unknown[]) => {
          actualPlanWhere = (args[0] as { readonly where: unknown }).where;
          return [
            createPlanRecord({
              id: 'plan-all',
              availability: PlanAvailability.ALL,
            }),
          ];
        },
      },
      user: { findUnique: async () => null },
      subscription: { findFirst: async () => null },
      referral: { findFirst: async () => null },
      // An active partner earns money, not points, so the catalog asks
      // before it advertises a cashback badge. No partner here.
      partner: { findUnique: async () => null },
      // Unspent discount GRANTS. A grant may be restricted to certain plans,
      // so the discount is a property of the pair (user, plan) now, and the
      // catalog prices every plan — it loads them once per request.
      userPendingDiscount: { findMany: async () => [] },
    };

    const service = new PlanCatalogService(prismaService as never, new PricingService(), { loadConfig: async () => ({ enabled: false, percent: 0, defaultCurrency: 'RUB' }) } as never);
    const actual = await service.getCatalogPlans({ channel: PurchaseChannel.WEB });

    assert.deepStrictEqual(actualPlanWhere, {
      isActive: true,
      isArchived: false,
      // A deleted plan is never sold, whatever its flags say — defence in depth
      // behind the delete, which switches them off.
      deletedAt: null,
      availability: PlanAvailability.ALL,
    });
    assert.equal(actual.length, 1);
    assert.deepStrictEqual(actual[0]?.durations[0]?.prices, [
      {
        gatewayType: PaymentGatewayType.YOOKASSA,
        currency: Currency.USD,
        originalPrice: '9.99',
        price: '9.99',
        discountPercent: 0,
        discountSource: 'NONE',
        supportedPaymentAssets: null,
      },
    ]);
    assert.equal(actual[0]?.trafficLimitStrategy, 'NO_RESET');
    // Gateway-independent display prices expose every configured duration
    // price so the catalog card can render "от X" without an active gateway.
    assert.deepStrictEqual(actual[0]?.displayPrices, [
      { currency: Currency.USD, price: '9.99', days: 30 },
      { currency: Currency.USDT, price: '12.49', days: 30 },
    ]);
  });

  it('filters plans by authenticated user context and applies discounts to gateway-aware prices', async () => {
    let actualPlanWhere: unknown;
    const prismaService = {
      paymentGateway: {
        findMany: async () => [
          { id: 'gateway-1', type: PaymentGatewayType.YOOKASSA, currency: Currency.USD, isActive: true, orderIndex: 1 },
          { id: 'gateway-2', type: PaymentGatewayType.HELEKET, currency: Currency.USDT, isActive: true, orderIndex: 2 },
        ],
      },
      plan: {
        findMany: async (...args: readonly unknown[]) => {
          actualPlanWhere = (args[0] as { readonly where: unknown }).where;
          return [
            createPlanRecord({ id: 'plan-all', availability: PlanAvailability.ALL }),
            createPlanRecord({ id: 'plan-new', availability: PlanAvailability.NEW }),
            createPlanRecord({ id: 'plan-invited', availability: PlanAvailability.INVITED }),
            createPlanRecord({ id: 'plan-allowed', availability: PlanAvailability.ALLOWED, allowedUserIds: ['user-1'] }),
            createPlanRecord({ id: 'plan-trial', availability: PlanAvailability.TRIAL }),
            createPlanRecord({ id: 'plan-existing', availability: PlanAvailability.EXISTING }),
          ];
        },
      },
      user: {
        findUnique: async () => ({
          id: 'user-1',
          purchaseDiscount: 20,
          personalDiscount: 5,
        }),
      },
      subscription: { findFirst: async () => null, count: async () => 0 },
      trialClaim: {
        aggregate: async () => ({ _sum: { units: 0 } }),
        // The catalog discounts the buyer's own still-open trial attempt, the
        // same way quoting does — otherwise a reservation the buyer could still
        // finish removes the trial plan from the list they would finish it from.
        findMany: async () => [],
      },
      transaction: { findFirst: async () => null },
      referral: { findFirst: async () => ({ id: 'ref-1' }) },
      // An active partner earns money, not points, so the catalog asks before
      // it advertises a cashback badge. No partner here.
      partner: { findUnique: async () => null },
      userPendingDiscount: { findMany: async () => [] },
      partnerReferral: { findFirst: async () => null },
    };

    const service = new PlanCatalogService(prismaService as never, new PricingService(), { loadConfig: async () => ({ enabled: false, percent: 0, defaultCurrency: 'RUB' }) } as never);
    const actual = await service.getCatalogPlans({
      channel: PurchaseChannel.WEB,
      userId: 'user-1',
    });

    assert.deepStrictEqual(actualPlanWhere, { isActive: true, isArchived: false, deletedAt: null });
    assert.deepStrictEqual(
      actual.map((plan) => plan.id),
      ['plan-all', 'plan-new', 'plan-invited', 'plan-allowed', 'plan-trial'],
    );
    assert.deepStrictEqual(actual[0]?.durations[0]?.prices, [
      {
        gatewayType: PaymentGatewayType.YOOKASSA,
        currency: Currency.USD,
        originalPrice: '9.99',
        price: '7.99',
        discountPercent: 20,
        discountSource: 'PURCHASE',
        supportedPaymentAssets: null,
      },
      {
        gatewayType: PaymentGatewayType.HELEKET,
        currency: Currency.USDT,
        originalPrice: '12.49',
        price: '9.99',
        discountPercent: 20,
        discountSource: 'PURCHASE',
        supportedPaymentAssets: ['USDT', 'TON', 'BTC', 'ETH'],
      },
    ]);
    assert.equal(actual[0]?.trafficLimitStrategy, 'NO_RESET');
  });

  /**
   * ── A RETIRED TERM IS NOT FOR SALE ──────────────────────────────────────
   *
   * `PlanDuration.isActive` is written by the plan editor now, so the catalog
   * has to honour it: a term switched off leaves the card — and its prices leave
   * `displayPrices`, which is what the "from X" line is computed from. The row
   * keeps its prices, which is the whole point of retiring instead of deleting.
   */
  it('drops a retired duration from the card and from the display prices', async () => {
    const prismaService = {
      paymentGateway: {
        findMany: async () => [
          { id: 'gateway-1', type: PaymentGatewayType.YOOKASSA, currency: Currency.USD, isActive: true, orderIndex: 1 },
        ],
      },
      plan: {
        findMany: async () => {
          const record = createPlanRecord({ id: 'plan-all', availability: PlanAvailability.ALL });
          return [
            {
              ...record,
              durations: [
                // The first one is retired, the second is on sale: the card
                // must show one term, the one an operator left on.
                {
                  ...record.durations[0],
                  id: 'retired-duration',
                  days: 7,
                  isActive: false,
                  prices: [
                    {
                      id: 'retired-price',
                      planDurationId: 'retired-duration',
                      currency: Currency.USD,
                      price: { toString: (): string => '1.99' },
                    },
                  ],
                },
                { ...record.durations[0], id: 'live-duration', days: 30 },
              ],
            },
          ];
        },
      },
      user: { findUnique: async () => null },
      subscription: { findFirst: async () => null },
      referral: { findFirst: async () => null },
      partner: { findUnique: async () => null },
      userPendingDiscount: { findMany: async () => [] },
    };

    const service = new PlanCatalogService(
      prismaService as never,
      new PricingService(),
      { loadConfig: async () => ({ enabled: false, percent: 0, defaultCurrency: 'RUB' }) } as never,
    );
    const actual = await service.getCatalogPlans({ channel: PurchaseChannel.WEB });

    assert.deepStrictEqual(
      actual[0]?.durations.map((duration) => duration.id),
      ['live-duration'],
    );
    // The retired term's price is out of the "от X" line too. One entry per
    // price row, so the surviving term appears once per currency it is priced
    // in — what matters is that the retired one's `1.99` is nowhere.
    assert.deepStrictEqual(
      [...new Set(actual[0]?.displayPrices.map((price) => price.days))],
      [30],
    );
    assert.deepStrictEqual(
      actual[0]?.displayPrices.some((price) => price.price === '1.99'),
      false,
    );
  });

  it('keeps every duration when all of them are on sale', async () => {
    // Anti-vacuity for the filter above: a catalog that dropped durations for
    // some other reason would pass the test above by accident.
    const prismaService = {
      paymentGateway: { findMany: async () => [] },
      plan: {
        findMany: async () => [createPlanRecord({ id: 'plan-all', availability: PlanAvailability.ALL })],
      },
      user: { findUnique: async () => null },
      subscription: { findFirst: async () => null },
      referral: { findFirst: async () => null },
      partner: { findUnique: async () => null },
      userPendingDiscount: { findMany: async () => [] },
    };
    const service = new PlanCatalogService(
      prismaService as never,
      new PricingService(),
      { loadConfig: async () => ({ enabled: false, percent: 0, defaultCurrency: 'RUB' }) } as never,
    );

    const actual = await service.getCatalogPlans({ channel: PurchaseChannel.WEB });
    assert.equal(actual[0]?.durations.length, 1);
  });

  /**
   * The reported bug, at the layer above quoting.
   *
   * A paid-trial draft holds a RESERVED claim and the quota counter treats
   * RESERVED as spent, so a buyer who abandoned a checkout was told their trial
   * was used up. Quoting was taught to discount the buyer's own still-open
   * attempt — but the catalog gates first, and it still counted that
   * reservation, so the trial plan never appeared in the list and the buyer
   * never reached the quote that would have let them back in.
   *
   * A CONSUMED claim, by contrast, is a genuinely spent trial and must keep
   * hiding the plan.
   */
  for (const scenario of [
    {
      name: 'keeps the trial plan visible while the buyer has an unfinished attempt of their own',
      reservedUnits: 1,
      pendingTransaction: { id: 'tx-1' } as { id: string } | null,
      expectTrial: true,
    },
    {
      name: 'still hides the trial plan once the quota is genuinely spent',
      reservedUnits: 1,
      pendingTransaction: null,
      expectTrial: false,
    },
  ]) {
    it(scenario.name, async () => {
      const prismaService = {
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
        plan: {
          findMany: async () => [
            createPlanRecord({ id: 'plan-all', availability: PlanAvailability.ALL }),
            createPlanRecord({ id: 'plan-trial', availability: PlanAvailability.TRIAL }),
          ],
        },
        user: { findUnique: async () => ({ id: 'user-1', purchaseDiscount: 0, personalDiscount: 0 }) },
        subscription: { findFirst: async () => null, count: async () => 0 },
        trialClaim: {
          // The exclusion is expressed as `transactionId: { not: <resumable> }`,
          // so mirror the real semantics: the unit disappears from the sum only
          // when the resumable draft is the one being excluded.
          aggregate: async (args: { where?: { transactionId?: { not?: string } } }) => ({
            _sum: {
              units:
                args.where?.transactionId?.not === 'tx-1' ? 0 : scenario.reservedUnits,
            },
          }),
          findMany: async () => [{ transactionId: 'tx-1' }],
        },
        transaction: { findFirst: async () => scenario.pendingTransaction },
        referral: { findFirst: async () => null },
        // An active partner earns money, not points, so the catalog asks
        // before it advertises a cashback badge. No partner here.
        partner: { findUnique: async () => null },
        // Unspent discount GRANTS. A grant may be restricted to certain plans,
        // so the discount is a property of the pair (user, plan) now, and the
        // catalog prices every plan — it loads them once per request.
        userPendingDiscount: { findMany: async () => [] },
        partnerReferral: { findFirst: async () => null },
      };

      const service = new PlanCatalogService(prismaService as never, new PricingService(), { loadConfig: async () => ({ enabled: false, percent: 0, defaultCurrency: 'RUB' }) } as never);
      const actual = await service.getCatalogPlans({
        channel: PurchaseChannel.WEB,
        userId: 'user-1',
      });

      assert.equal(
        actual.some((plan) => plan.id === 'plan-trial'),
        scenario.expectTrial,
      );
      // The rest of the catalog is unaffected either way.
      assert.ok(actual.some((plan) => plan.id === 'plan-all'));
    });
  }

  it('never puts the operator\'s squad identifiers in the public catalog', async () => {
    /*
     * THE CATALOG IS PUBLIC. The cabinet serves it at `/api/v1/plans` behind an
     * OPTIONAL session, so this payload reaches anyone who opens the site,
     * signed in or not. It used to carry `internalSquads` and `externalSquad`
     * straight off the plan row — the operator's own Remnawave squad
     * identifiers — and nothing anywhere read them.
     *
     * Two assertions rather than one, because they fail on different mistakes.
     * The key set catches the field coming back under its own name, including
     * by autocomplete when someone adds the next field to the mapper. The value
     * scan catches it coming back under a DIFFERENT name, which the key set
     * cannot see and which is exactly what a well-meaning rename would do.
     */
    const squads = ['8f1c0a3e-0000-4000-8000-000000000001', '8f1c0a3e-0000-4000-8000-000000000002'];
    const external = '8f1c0a3e-0000-4000-8000-0000000000ff';
    const prismaService = {
      paymentGateway: { findMany: async () => [] },
      plan: {
        findMany: async () => [
          createPlanRecord({
            id: 'plan-all',
            availability: PlanAvailability.ALL,
            internalSquads: squads,
            externalSquad: external,
          }),
        ],
      },
      user: { findUnique: async () => null },
      subscription: { findFirst: async () => null },
      referral: { findFirst: async () => null },
      partner: { findUnique: async () => null },
      userPendingDiscount: { findMany: async () => [] },
    };

    const service = new PlanCatalogService(prismaService as never, new PricingService(), {
      loadConfig: async () => ({ enabled: false, percent: 0, defaultCurrency: 'RUB' }),
    } as never);
    const actual = await service.getCatalogPlans({ channel: PurchaseChannel.WEB });

    assert.equal(actual.length, 1, 'the plan itself must still be served');
    assert.deepStrictEqual(
      Object.keys(actual[0] ?? {}).sort(),
      [
        'availability',
        'description',
        'deviceLimit',
        'displayPrices',
        'durations',
        'icon',
        'id',
        'isTrial',
        'name',
        'orderIndex',
        'secondPart',
        'tag',
        'trafficLimit',
        'trafficLimitStrategy',
        'trialFree',
        'type',
      ],
      'a new field in the public catalog is a decision, not an accident — if you meant it, add it here',
    );

    const serialized = JSON.stringify(actual);
    for (const secret of [...squads, external]) {
      assert.ok(
        !serialized.includes(secret),
        `squad identifier ${secret} reached the public catalog payload`,
      );
    }
  });

  it('publishes the second part of a plan without its squad identifiers', async () => {
    /*
     * A subscription of two parts counts its traffic twice, and the card that
     * showed only the first allowance was telling the buyer half of what they
     * get. The part's own servers, captions and limit are what the cabinet
     * needs — and nothing else: `internalSquads` on the stored part are the
     * operator's Remnawave identifiers, and this payload is PUBLIC.
     */
    const squad = '8f1c0a3e-0000-4000-8000-0000000000aa';
    const prismaService = {
      paymentGateway: { findMany: async () => [] },
      plan: {
        findMany: async () => [
          createPlanRecord({
            id: 'plan-two-parts',
            availability: PlanAvailability.ALL,
            secondPart: {
              internalSquads: [squad],
              trafficLimit: 200,
              primaryLabel: 'Обычные',
              serverLabel: 'Обход',
              shownInApp: 'primary',
            },
          }),
        ],
      },
      user: { findUnique: async () => null },
      subscription: { findFirst: async () => null },
      referral: { findFirst: async () => null },
      partner: { findUnique: async () => null },
      userPendingDiscount: { findMany: async () => [] },
    };

    const service = new PlanCatalogService(prismaService as never, new PricingService(), {
      loadConfig: async () => ({ enabled: false, percent: 0, defaultCurrency: 'RUB' }),
    } as never);
    const actual = await service.getCatalogPlans({ channel: PurchaseChannel.WEB });

    assert.deepStrictEqual(actual[0]?.secondPart, {
      trafficLimit: 200,
      primaryLabel: 'Обычные',
      serverLabel: 'Обход',
      shownInApp: 'primary',
    });
    assert.ok(
      !JSON.stringify(actual).includes(squad),
      'the second part\'s squad identifier reached the public catalog payload',
    );
  });

  it('sends no second part for a plan of one part', async () => {
    const prismaService = {
      paymentGateway: { findMany: async () => [] },
      plan: {
        findMany: async () => [createPlanRecord({ id: 'plan-one-part', availability: PlanAvailability.ALL })],
      },
      user: { findUnique: async () => null },
      subscription: { findFirst: async () => null },
      referral: { findFirst: async () => null },
      partner: { findUnique: async () => null },
      userPendingDiscount: { findMany: async () => [] },
    };

    const service = new PlanCatalogService(prismaService as never, new PricingService(), {
      loadConfig: async () => ({ enabled: false, percent: 0, defaultCurrency: 'RUB' }),
    } as never);
    const actual = await service.getCatalogPlans({ channel: PurchaseChannel.WEB });

    assert.equal(actual[0]?.secondPart, null);
  });
});

function createPlanRecord(input: {
  readonly id: string;
  readonly availability: PlanAvailability;
  readonly allowedUserIds?: readonly string[];
  /** Set by the leak guard below. Every other case leaves the plan squadless. */
  readonly internalSquads?: readonly string[];
  readonly externalSquad?: string | null;
  /** The plan's second part as stored (one squad at least, or `readPlanSecondPart` refuses it). */
  readonly secondPart?: {
    readonly internalSquads: readonly string[];
    readonly trafficLimit: number | null;
    readonly primaryLabel: string;
    readonly serverLabel: string;
    readonly shownInApp: 'primary' | 'secondary';
  } | null;
}) {
  return {
    id: input.id,
    orderIndex: 1,
    name: input.id,
    description: `${input.id} description`,
    tag: null,
    isActive: true,
    isArchived: false,
    archivedRenewMode: 'SELF_RENEW',
    type: PlanType.BOTH,
    availability: input.availability,
    trafficLimit: 1024,
    deviceLimit: 1,
    trafficLimitStrategy: 'NO_RESET',
    internalSquads: [...(input.internalSquads ?? [])],
    externalSquad: input.externalSquad ?? null,
    secondPart: input.secondPart ?? null,
    upgradeToPlanIds: [],
    replacementPlanIds: [],
    allowedUserIds: [...(input.allowedUserIds ?? [])],
    createdAt: new Date('2026-04-19T10:00:00.000Z'),
    updatedAt: new Date('2026-04-19T10:00:00.000Z'),
    durations: [
      {
        id: `${input.id}-duration-1`,
        planId: input.id,
        days: 30,
        // The term is on sale. `PlanDuration.isActive` is NOT NULL with a
        // default of true, and the catalog now drops a retired term — see the
        // "retired duration" case below.
        isActive: true,
        cashbackPoints: null,
        prices: [
          {
            id: `${input.id}-price-1`,
            planDurationId: `${input.id}-duration-1`,
            currency: Currency.USD,
            price: { toString: (): string => '9.99' },
          },
          {
            id: `${input.id}-price-2`,
            planDurationId: `${input.id}-duration-1`,
            currency: Currency.USDT,
            price: { toString: (): string => '12.49' },
          },
        ],
      },
    ],
  };
}

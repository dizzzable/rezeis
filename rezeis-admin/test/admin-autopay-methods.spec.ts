import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { PaymentGatewayType, UserRole } from '@prisma/client';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { CurrentAdminInterface } from '../src/modules/auth/interfaces/current-admin.interface';
import { RequestMetadataInterface } from '../src/modules/auth/interfaces/request-metadata.interface';
import {
  AdminAutopayService,
  describeOperatorYookassaDisable,
} from '../src/modules/payments/services/admin-autopay.service';
import { ProviderSubscriptionService } from '../src/modules/payments/services/provider-subscription.service';
import { SavedPaymentMethodService } from '../src/modules/payments/services/saved-payment-method.service';

/**
 * The per-method autopay switch and «Отвязать» from the panel's user card.
 *
 * The cabinet has had both since «Способы оплаты» was built; the panel had a
 * single "turn off YooKassa autopay on every method" button, so a customer
 * asking to stop ONE card was told to go and do it in the cabinet. These are
 * the same two local switches, thrown by an operator — and the operator's own
 * card (`payment.autopay_stopped_by_operator`) is raised, never the customer's
 * `payment.method_unbound` / `payment.method_autopay_updated`, which rules,
 * outbound webhooks and letters act on.
 */

const CURRENT_ADMIN: CurrentAdminInterface = {
  id: 'admin-1',
  login: 'operator',
  email: 'operator@example.com',
  name: 'Operator',
  role: UserRole.ADMIN,
  isActive: true,
  tokenVersion: 1,
  createdAt: new Date('2026-04-01T00:00:00.000Z'),
  lastLoginAt: null,
  lastLoginIp: null,
  rbacRoleId: null,
  mustChangePassword: false,
};

const REQUEST_METADATA: RequestMetadataInterface = {
  requestId: 'request-1',
  remoteAddress: '203.0.113.5',
  userAgent: 'rezeis-admin-panel/1.0',
};

const USER_ID = 'cmfk2x9pq0000abcd1234efgh';
const METHOD_ID = 'cmfk2x9pq0030abcd1234efgh';

interface MethodRow {
  readonly id: string;
  readonly title: string | null;
  readonly methodType: string;
  readonly gatewayType: PaymentGatewayType;
  readonly cardLast4: string | null;
  readonly autopayEnabled: boolean;
}

function method(overrides: Partial<MethodRow> = {}): MethodRow {
  return {
    id: METHOD_ID,
    title: 'Карта ···· 4242',
    methodType: 'bank_card',
    gatewayType: PaymentGatewayType.YOOKASSA,
    cardLast4: '4242',
    autopayEnabled: true,
    ...overrides,
  };
}

function harness(input: { readonly row?: MethodRow | null } = {}) {
  const audits: Array<{ readonly action: string; readonly metadata: Record<string, unknown> }> = [];
  const events: Array<{ readonly type: string; readonly message: string; readonly metadata: Record<string, unknown> }> = [];
  const switched: Array<{ readonly methodId: string; readonly autopayEnabled: boolean }> = [];
  const unbound: string[] = [];
  const customerEvents: string[] = [];

  const prisma = {
    savedPaymentMethod: {
      findFirst: async (): Promise<MethodRow | null> => (input.row === undefined ? method() : input.row),
    },
    adminAuditLog: {
      create: async (args: {
        readonly data: { readonly action: string; readonly metadata: Record<string, unknown> };
      }) => {
        audits.push({ action: args.data.action, metadata: args.data.metadata });
        return {};
      },
    },
  };

  const savedPaymentMethods = {
    setAutopayEnabledByOperator: async (
      userId: string,
      methodId: string,
      autopayEnabled: boolean,
    ): Promise<{ id: string; autopayEnabled: boolean }> => {
      assert.equal(userId, USER_ID);
      switched.push({ methodId, autopayEnabled });
      return { id: methodId, autopayEnabled };
    },
    unbindByOperator: async (userId: string, methodId: string): Promise<{ unbound: true; id: string }> => {
      assert.equal(userId, USER_ID);
      unbound.push(methodId);
      return { unbound: true, id: methodId };
    },
    // Present only so a regression that reached for the CUSTOMER's switch would
    // show up as a call here instead of passing silently.
    setAutopayEnabledForUser: async (): Promise<never> => {
      customerEvents.push('setAutopayEnabledForUser');
      throw new Error('the operator went through the customer’s switch');
    },
    unbindForUser: async (): Promise<never> => {
      customerEvents.push('unbindForUser');
      throw new Error('the operator went through the customer’s unbind');
    },
  };

  const systemEvents = {
    info: (type: string): void => {
      customerEvents.push(`info:${type}`);
    },
    warn: (type: string, _scope: string, message: string, metadata: Record<string, unknown>): void => {
      events.push({ type, message, metadata });
    },
  };

  const service = new AdminAutopayService(
    prisma as unknown as PrismaService,
    {} as ProviderSubscriptionService,
    savedPaymentMethods as unknown as SavedPaymentMethodService,
    systemEvents as never,
  );
  return { service, audits, events, switched, unbound, customerEvents };
}

describe('AdminAutopayService per-method controls', () => {
  it('switches one method’s autopay off, audits it and raises the OPERATOR card only', async () => {
    const { service, audits, events, switched, customerEvents } = harness();

    const result = await service.setMethodAutopay({
      userId: USER_ID,
      methodId: METHOD_ID,
      autopayEnabled: false,
      currentAdmin: CURRENT_ADMIN,
      requestMetadata: REQUEST_METADATA,
    });

    assert.deepStrictEqual(result, { id: METHOD_ID, autopayEnabled: false });
    assert.deepStrictEqual(switched, [{ methodId: METHOD_ID, autopayEnabled: false }]);
    assert.deepStrictEqual(audits.map((entry) => entry.action), ['payments.autopay.method_autopay_changed']);
    assert.equal(audits[0]?.metadata.previousAutopayEnabled, true);
    assert.equal(audits[0]?.metadata.autopayEnabled, false);
    assert.deepStrictEqual(events.map((entry) => entry.type), ['payment.autopay_stopped_by_operator']);
    assert.match(String(events[0]?.metadata.note), /одном способе оплаты/);
    // Nothing a rule, a letter or an outbound webhook would read as the
    // customer's own doing.
    assert.deepStrictEqual(customerEvents, []);
  });

  it('switches one method’s autopay on: audited, and no "autopay stopped" card', async () => {
    const { service, audits, events, switched } = harness({ row: method({ autopayEnabled: false }) });

    const result = await service.setMethodAutopay({
      userId: USER_ID,
      methodId: METHOD_ID,
      autopayEnabled: true,
      currentAdmin: CURRENT_ADMIN,
      requestMetadata: REQUEST_METADATA,
    });

    assert.deepStrictEqual(result, { id: METHOD_ID, autopayEnabled: true });
    assert.deepStrictEqual(switched, [{ methodId: METHOD_ID, autopayEnabled: true }]);
    assert.deepStrictEqual(audits.map((entry) => entry.action), ['payments.autopay.method_autopay_changed']);
    // The card is about autopay being STOPPED; turning it on is the opposite.
    assert.deepStrictEqual(events, []);
  });

  it('unbinds one method and raises the operator card naming what the cabinet will show', async () => {
    const { service, audits, events, unbound, customerEvents } = harness();

    const result = await service.unbindMethod({
      userId: USER_ID,
      methodId: METHOD_ID,
      currentAdmin: CURRENT_ADMIN,
      requestMetadata: REQUEST_METADATA,
    });

    assert.deepStrictEqual(result, { unbound: true, id: METHOD_ID });
    assert.deepStrictEqual(unbound, [METHOD_ID]);
    assert.deepStrictEqual(audits.map((entry) => entry.action), ['payments.autopay.method_unbound']);
    assert.deepStrictEqual(events.map((entry) => entry.type), ['payment.autopay_stopped_by_operator']);
    // Local only: the note says the card is not deleted at the provider.
    assert.match(String(events[0]?.metadata.note), /у провайдера карта не удаляется/i);
    assert.deepStrictEqual(customerEvents, []);
  });

  it('refuses a method that is not this customer’s', async () => {
    const { service, audits, unbound } = harness({ row: null });

    await assert.rejects(
      () =>
        service.unbindMethod({
          userId: USER_ID,
          methodId: METHOD_ID,
          currentAdmin: CURRENT_ADMIN,
          requestMetadata: REQUEST_METADATA,
        }),
      /Saved payment method not found/,
    );
    assert.deepStrictEqual(unbound, []);
    assert.deepStrictEqual(audits, []);
  });

  it('keeps the bulk switch’s own words — the per-method ones are new, not a replacement', () => {
    assert.match(
      describeOperatorYookassaDisable([], { failed: false, interrupted: false }),
      /Автосписание через ЮKassa уже было выключено/,
    );
  });
});

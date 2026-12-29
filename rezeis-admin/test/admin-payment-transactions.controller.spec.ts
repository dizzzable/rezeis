import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import {
  Currency,
  PaymentGatewayType,
  PurchaseChannel,
  PurchaseType,
  TransactionStatus,
  UserRole,
} from '@prisma/client';
import { Request } from 'express';

import { AdminJwtAuthGuard } from '../src/modules/auth/guards/admin-jwt-auth.guard';
import { CurrentAdminInterface } from '../src/modules/auth/interfaces/current-admin.interface';
import { RequestMetadataInterface } from '../src/modules/auth/interfaces/request-metadata.interface';
import { AdminPaymentTransactionsController } from '../src/modules/payments/controllers/admin-payment-transactions.controller';
import { PaymentRefundService } from '../src/modules/payments/services/payment-refund.service';
import { PaymentPendingExpiryService } from '../src/modules/payments/services/payment-pending-expiry.service';
import { PaymentsCheckoutService } from '../src/modules/payments/services/payments-checkout.service';
import { PlategaRefundStatusService } from '../src/modules/payments/services/platega-refund-status.service';
import { PaymentsTransactionsService } from '../src/modules/payments/services/payments-transactions.service';
import { RbacGuard } from '../src/modules/rbac/guards/rbac.guard';
import {
  assertEveryRouteGuarded,
  assertRoute,
  assertRouteHandlers,
  assertRoutePermission,
  routeLabel,
} from './helpers/controller-routes';

/** Where the controller answers — stated once, checked below and used in labels. */
const BASE_PATH = 'admin/payments/transactions';

/**
 * The argument `PaymentRefundService.refundTransaction` actually declares, read
 * off the service rather than re-typed here.
 *
 * The stub used to declare a narrower `{ transactionId, amount }` and reach the
 * controller through `as unknown as PaymentRefundService`. That cast was not a
 * formality: it is precisely what let a stub blind to `currentAdmin` and
 * `requestMetadata` stand in for a service that requires both, so deleting the
 * audit trail from the controller would have left this spec green. Deriving the
 * type keeps stub and service in step — a field the service adds has to be
 * answered here instead of being silently dropped.
 */
type RefundInput = Parameters<PaymentRefundService['refundTransaction']>[0];
type WithheldRefundInput = Parameters<PaymentRefundService['recordWithheldRefund']>[0];
type ProviderRefundInput = Parameters<PaymentRefundService['recordProviderRefund']>[0];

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

/**
 * What `extractRequestMetadata` must derive from the request built below.
 * Typed as the real interface so that a field added to it fails to compile here
 * rather than quietly going unasserted.
 */
const EXPECTED_REQUEST_METADATA: RequestMetadataInterface = {
  requestId: 'request-1',
  remoteAddress: '203.0.113.5',
  userAgent: 'rezeis-admin-panel/1.0',
};

describe('AdminPaymentTransactionsController', () => {
  it('exposes transaction admin routes behind explicit payment RBAC', () => {
    assert.equal(
      Reflect.getMetadata(PATH_METADATA, AdminPaymentTransactionsController),
      BASE_PATH,
    );
    assert.deepStrictEqual(
      Reflect.getMetadata(GUARDS_METADATA, AdminPaymentTransactionsController),
      [AdminJwtAuthGuard, RbacGuard],
    );
    // Read off the class instead of remembered here: a fifth endpoint — a
    // cancel, a re-capture, a status override — otherwise joins a money-moving
    // controller past the one test that claims every route on it is gated.
    assertRouteHandlers(AdminPaymentTransactionsController, [
      'listTransactions',
      'createDraft',
      'exportTransactionsCsv',
      'getRefundEligibility',
      'cancelTransaction',
      'invoiceHistory',
      'releaseAuthorization',
      'checkoutTransaction',
      'recheckTransaction',
      'recheckRefund',
      'refundTransaction',
      'recordWithheldRefund',
      'recordProviderRefund',
    ]);

    const listRoute = `${routeLabel(BASE_PATH, RequestMethod.GET, '/')} (list transactions)`;
    assertRoute(
      AdminPaymentTransactionsController.prototype.listTransactions,
      { method: RequestMethod.GET, path: '/' },
      listRoute,
    );
    assertRoutePermission(
      AdminPaymentTransactionsController.prototype.listTransactions,
      { resource: 'payments', action: 'view' },
      listRoute,
    );

    const draftRoute = `${routeLabel(BASE_PATH, RequestMethod.POST, 'draft')} (create draft)`;
    assertRoute(
      AdminPaymentTransactionsController.prototype.createDraft,
      { method: RequestMethod.POST, path: 'draft' },
      draftRoute,
    );
    assertRoutePermission(
      AdminPaymentTransactionsController.prototype.createDraft,
      { resource: 'payments', action: 'create' },
      draftRoute,
    );

    const eligibilityRoute = `${routeLabel(
      BASE_PATH,
      RequestMethod.GET,
      ':transactionId/refund-eligibility',
    )} (refund eligibility)`;
    assertRoute(
      AdminPaymentTransactionsController.prototype.getRefundEligibility,
      { method: RequestMethod.GET, path: ':transactionId/refund-eligibility' },
      eligibilityRoute,
    );
    assertRoutePermission(
      AdminPaymentTransactionsController.prototype.getRefundEligibility,
      { resource: 'payments', action: 'view' },
      eligibilityRoute,
    );

    // The CSV export is the Finance role's `payments:export` — the permission
    // that had no endpoint under it until this route existed.
    const exportRoute = `${routeLabel(BASE_PATH, RequestMethod.GET, 'export.csv')} (export transactions as CSV)`;
    assertRoute(
      AdminPaymentTransactionsController.prototype.exportTransactionsCsv,
      { method: RequestMethod.GET, path: 'export.csv' },
      exportRoute,
    );
    assertRoutePermission(
      AdminPaymentTransactionsController.prototype.exportTransactionsCsv,
      { resource: 'payments', action: 'export' },
      exportRoute,
    );

    // «Отменить счёт» — an unpaid checkout cleared by an operator, which no
    // money moved by: `edit`, like the recheck beside it. The cabinet has had
    // the same action for the payer all along (`abandon`).
    const cancelRoute = `${routeLabel(BASE_PATH, RequestMethod.POST, ':transactionId/cancel')} (cancel an unpaid invoice)`;
    assertRoute(
      AdminPaymentTransactionsController.prototype.cancelTransaction,
      { method: RequestMethod.POST, path: ':transactionId/cancel' },
      cancelRoute,
    );
    assertRoutePermission(
      AdminPaymentTransactionsController.prototype.cancelTransaction,
      { resource: 'payments', action: 'edit' },
      cancelRoute,
    );

    assertRoutePermission(AdminPaymentTransactionsController.prototype.invoiceHistory,
      { resource: 'payments', action: 'view' }, 'view invoice history');
    assertRoutePermission(AdminPaymentTransactionsController.prototype.releaseAuthorization,
      { resource: 'payments', action: 'refund' }, 'release provider authorization');

    // «Выставить счёт» CREATES a checkout — the same permission as `draft`, and
    // deliberately not `edit`: nothing about an existing row is changed by it.
    const checkoutRoute = `${routeLabel(BASE_PATH, RequestMethod.POST, ':transactionId/checkout')} (issue a payable link)`;
    assertRoute(
      AdminPaymentTransactionsController.prototype.checkoutTransaction,
      { method: RequestMethod.POST, path: ':transactionId/checkout' },
      checkoutRoute,
    );
    assertRoutePermission(
      AdminPaymentTransactionsController.prototype.checkoutTransaction,
      { resource: 'payments', action: 'create' },
      checkoutRoute,
    );

    // «Перепросить статус» moves no money of its own: asking is `edit`, while
    // what the provider answers runs its normal path (fulfilment or a
    // cancellation on the provider's own authority).
    const recheckRoute = `${routeLabel(BASE_PATH, RequestMethod.POST, ':transactionId/recheck')} (re-ask the provider)`;
    assertRoute(
      AdminPaymentTransactionsController.prototype.recheckTransaction,
      { method: RequestMethod.POST, path: ':transactionId/recheck' },
      recheckRoute,
    );
    assertRoutePermission(
      AdminPaymentTransactionsController.prototype.recheckTransaction,
      { resource: 'payments', action: 'edit' },
      recheckRoute,
    );

    // «Перепросить у провайдера» for a refund — the same permission for the
    // same reason: asking changes nothing by itself.
    const refundCheckRoute = `${routeLabel(
      BASE_PATH,
      RequestMethod.POST,
      ':transactionId/refund-recheck',
    )} (re-ask the provider about a refund)`;
    assertRoute(
      AdminPaymentTransactionsController.prototype.recheckRefund,
      { method: RequestMethod.POST, path: ':transactionId/refund-recheck' },
      refundCheckRoute,
    );
    assertRoutePermission(
      AdminPaymentTransactionsController.prototype.recheckRefund,
      { resource: 'payments', action: 'edit' },
      refundCheckRoute,
    );

    // Issuing money back is gated on its own permission, NOT on `edit` — a role
    // that may correct transaction metadata must not inherit the ability to
    // refund.
    const refundRoute = `${routeLabel(BASE_PATH, RequestMethod.POST, ':transactionId/refund')} (issue refund)`;
    assertRoute(
      AdminPaymentTransactionsController.prototype.refundTransaction,
      { method: RequestMethod.POST, path: ':transactionId/refund' },
      refundRoute,
    );
    assertRoutePermission(
      AdminPaymentTransactionsController.prototype.refundTransaction,
      { resource: 'payments', action: 'refund' },
      refundRoute,
    );

    // «Отметить возврат» books a withheld payment's money as returned: the same
    // permission as issuing a refund, not `view` or `edit`.
    const withheldRefundRoute = `${routeLabel(
      BASE_PATH,
      RequestMethod.POST,
      ':transactionId/withheld-refund',
    )} (record a withheld payment's refund)`;
    assertRoute(
      AdminPaymentTransactionsController.prototype.recordWithheldRefund,
      { method: RequestMethod.POST, path: ':transactionId/withheld-refund' },
      withheldRefundRoute,
    );
    assertRoutePermission(
      AdminPaymentTransactionsController.prototype.recordWithheldRefund,
      { resource: 'payments', action: 'refund' },
      withheldRefundRoute,
    );
    // «Отметить возврат» for any payment the panel does not refund itself:
    // the same permission — it books money as returned, and reverses the
    // commission and the cashback with it (the panel files «Мой налог» receipts
    // for ЮKassa payments only).
    const providerRefundRoute = `${routeLabel(
      BASE_PATH,
      RequestMethod.POST,
      ':transactionId/provider-refund',
    )} (record a refund made at the provider)`;
    assertRoute(
      AdminPaymentTransactionsController.prototype.recordProviderRefund,
      { method: RequestMethod.POST, path: ':transactionId/provider-refund' },
      providerRefundRoute,
    );
    assertRoutePermission(
      AdminPaymentTransactionsController.prototype.recordProviderRefund,
      { resource: 'payments', action: 'refund' },
      providerRefundRoute,
    );
    // The rows above say what each LISTED route costs; this says no route
    // escaped having a cost at all. The two are not the same check: the
    // enumeration forces a new route to be noticed, but it is satisfied by
    // adding a name to it — and a route that never gets a row here is one
    // `RbacGuard` waves through (`rbac.guard.ts:41`), open to any signed-in
    // admin rather than refused. On this controller that is the ledger and the
    // refund button. No route here is exempt, hence no list.
    assertEveryRouteGuarded(AdminPaymentTransactionsController);
  });

  it('delegates current transaction list and draft endpoints', async () => {
    const calls: unknown[] = [];
    // Recorded separately from `calls` as well, so the audit-trail assertions
    // below can name what went missing instead of only reporting a diff.
    const refundInputs: RefundInput[] = [];
    const transactionsService: Pick<PaymentsTransactionsService, 'listTransactions' | 'createDraft'> = {
      listTransactions: async (query: unknown) => {
        calls.push(['list', query]);
        return { items: [], total: 0 };
      },
      createDraft: async (input: unknown) => {
        calls.push(['createDraft', input]);
        return {
          id: 'transaction-1',
          paymentId: 'payment-1',
          userId: 'user-1',
          userTelegramId: null,
          userUsername: null,
          userName: null,
          userEmail: null,
          subscriptionId: null,
          status: TransactionStatus.PENDING,
          purchaseType: PurchaseType.NEW,
          channel: PurchaseChannel.WEB,
          gatewayType: PaymentGatewayType.YOOKASSA,
          currency: Currency.USD,
          amount: '8',
          paymentAsset: null,
          gatewayId: null,
          planSnapshot: {},
          createdAt: '2026-04-19T12:00:00.000Z',
          updatedAt: '2026-04-19T12:00:00.000Z',
        };
      },
    };
    const refundService: Pick<
      PaymentRefundService,
      'getEligibility' | 'refundTransaction' | 'recordWithheldRefund' | 'recordProviderRefund'
    > = {
      getEligibility: async (transactionId: string) => {
        calls.push(['refundEligibility', transactionId]);
        return {
          refundable: true,
          reason: null,
          refundableAmount: '8.00',
          currency: 'USD',
          refundedAmount: '0.00',
        };
      },
      refundTransaction: async (input: RefundInput) => {
        // The WHOLE input is recorded. Recording only `transactionId` and
        // `amount` is how the audit trail stopped being watched: the controller
        // could have dropped who refunded and from where, and nothing here
        // would have noticed.
        refundInputs.push(input);
        calls.push(['refund', input]);
        return {
          transactionId: input.transactionId,
          refundId: 'refund-1',
          amount: '8.00',
          currency: 'USD',
          providerStatus: 'succeeded',
        };
      },
      recordWithheldRefund: async (input: WithheldRefundInput) => {
        calls.push(['withheldRefund', input]);
        return { transactionId: input.transactionId, recorded: true, refundedAt: '2026-09-23T12:00:00.000Z' };
      },
      recordProviderRefund: async (input: ProviderRefundInput) => {
        calls.push(['providerRefund', input]);
        return { transactionId: input.transactionId, recorded: true, refundedAt: '2026-09-24T12:00:00.000Z' };
      },
    };
    // Both services are classes with private members, so no structural stub can
    // ever be assignable to them. These assertions are the narrowest ones that
    // compile — from the picked members, never through `unknown` — so every
    // signature the stubs claim to implement is still compiler-checked.
    const recheckService: Pick<
      PaymentPendingExpiryService,
      'recheckPendingPayment' | 'cancelPendingPayment' | 'recordOperation'
    > = {
      recordOperation: async (_id, actorId, _action, run) => {
        assert.equal(actorId, CURRENT_ADMIN.id);
        return run();
      },
      recheckPendingPayment: async (transactionId: string) => {
        calls.push(['recheck', transactionId]);
        return {
          outcome: 'STILL_PENDING',
          status: TransactionStatus.PENDING,
          providerStatus: 'pending',
        };
      },
      cancelPendingPayment: async (transactionId: string) => {
        calls.push(['cancel', transactionId]);
        return { canceled: true, status: TransactionStatus.CANCELED };
      },
    };
    // «Выставить счёт»: the checkout the panel issues is the cabinet's own path,
    // so the stub answers with what that path returns.
    const checkoutService: Pick<PaymentsCheckoutService, 'adminCheckout'> = {
      adminCheckout: async (input: { transactionId: string; gatewayType?: PaymentGatewayType }) => {
        calls.push(['checkout', input]);
        return {
          paymentId: 'payment-reissued',
          transactionStatus: TransactionStatus.PENDING,
          gatewayType: PaymentGatewayType.YOOKASSA,
          purchaseType: PurchaseType.NEW,
          amount: '299',
          currency: Currency.RUB,
          checkoutUrl: 'https://yoomoney.example/checkout/1',
          providerMode: 'REDIRECT',
          createdAt: '2026-12-05T12:00:00.000Z',
        };
      },
    };
    const refundCheckService: Pick<PlategaRefundStatusService, 'recheckRefund'> = {
      recheckRefund: async (transactionId: string) => {
        calls.push(['refundCheck', transactionId]);
        return {
          outcome: 'WAITING',
          refundId: 'refund-op-1',
          providerStatus: 'CONFIRMED',
          checkedAt: '2026-09-23T12:00:00.000Z',
          declinedAt: null,
        };
      },
    };
    const controller = new AdminPaymentTransactionsController(
      transactionsService as PaymentsTransactionsService,
      refundService as PaymentRefundService,
      recheckService as PaymentPendingExpiryService,
      refundCheckService as PlategaRefundStatusService,
      checkoutService as PaymentsCheckoutService,
    );
    const query = {
      userSearch: 'alice',
      status: TransactionStatus.PENDING,
      gatewayType: PaymentGatewayType.YOOKASSA,
      purchaseType: PurchaseType.NEW,
      limit: 25,
      offset: 5,
    } as Parameters<AdminPaymentTransactionsController['listTransactions']>[0];
    const draft = {
      userId: 'user-1',
      purchaseType: PurchaseType.NEW,
      planId: 'plan-1',
      durationDays: 30,
      gatewayType: PaymentGatewayType.YOOKASSA,
      channel: PurchaseChannel.WEB,
    } as Parameters<AdminPaymentTransactionsController['createDraft']>[0];

    assert.deepStrictEqual(await controller.listTransactions(query), { items: [], total: 0 });
    assert.equal((await controller.createDraft(draft)).id, 'transaction-1');
    assert.equal((await controller.getRefundEligibility('transaction-1')).refundable, true);
    assert.equal(
      (
        await controller.refundTransaction(
          'transaction-1',
          { amount: '5.00', reason: 'duplicate charge' },
          CURRENT_ADMIN,
          buildRefundRequest(),
        )
      ).refundId,
      'refund-1',
    );
    assert.equal(
      (await controller.recordWithheldRefund('transaction-2', CURRENT_ADMIN, buildRefundRequest())).recorded,
      true,
    );
    assert.equal(
      (await controller.recordProviderRefund('transaction-3', CURRENT_ADMIN, buildRefundRequest())).recorded,
      true,
    );
    assert.equal((await controller.recheckTransaction('transaction-1', CURRENT_ADMIN)).outcome, 'STILL_PENDING');
    assert.equal((await controller.recheckRefund('transaction-1')).outcome, 'WAITING');
    assert.equal((await controller.cancelTransaction('transaction-9', CURRENT_ADMIN)).canceled, true);
    assert.equal(
      (await controller.checkoutTransaction('transaction-9', { gatewayType: PaymentGatewayType.YOOKASSA }))
        .checkoutUrl,
      'https://yoomoney.example/checkout/1',
    );

    // Refunds move real money, so the audit trail is asserted on its own and
    // BEFORE the delegation array below: a controller that stops forwarding one
    // of the two halves has to say WHICH half it lost, not hand back a diff of
    // every call the test made.
    assert.equal(
      refundInputs.length,
      1,
      'the refund endpoint must call PaymentRefundService.refundTransaction exactly once',
    );
    const [refundInput] = refundInputs;
    assert.deepStrictEqual(
      refundInput.currentAdmin,
      CURRENT_ADMIN,
      'the refund reached the service without the acting admin: the money would go back with nobody recorded behind it',
    );
    assert.deepStrictEqual(
      refundInput.requestMetadata,
      EXPECTED_REQUEST_METADATA,
      'the refund reached the service without its request metadata: the audit log would lose the origin of the refund',
    );

    assert.deepStrictEqual(calls, [
      ['list', query],
      ['createDraft', draft],
      ['refundEligibility', 'transaction-1'],
      [
        'refund',
        {
          transactionId: 'transaction-1',
          amount: '5.00',
          reason: 'duplicate charge',
          cancelPurchase: null,
          currentAdmin: CURRENT_ADMIN,
          requestMetadata: EXPECTED_REQUEST_METADATA,
        },
      ],
      // Who recorded it, and from where: the audit row the service writes is
      // built from exactly these two.
      [
        'withheldRefund',
        {
          transactionId: 'transaction-2',
          currentAdmin: CURRENT_ADMIN,
          requestMetadata: EXPECTED_REQUEST_METADATA,
        },
      ],
      [
        'providerRefund',
        {
          transactionId: 'transaction-3',
          currentAdmin: CURRENT_ADMIN,
          requestMetadata: EXPECTED_REQUEST_METADATA,
        },
      ],
      ['recheck', 'transaction-1'],
      ['refundCheck', 'transaction-1'],
      ['cancel', 'transaction-9'],
      ['checkout', { transactionId: 'transaction-9', gatewayType: PaymentGatewayType.YOOKASSA }],
    ]);
  });
});

/**
 * The refund endpoint takes the raw express request and hands it straight to
 * `extractRequestMetadata`, so the stub only carries what that function reads.
 *
 * `Pick` keeps both fields checked against the real `Request`; the assertion
 * back to `Request` is the narrowest one that compiles (a full express request
 * cannot be built here) and, unlike `as unknown as`, still breaks if either
 * member disappears or changes type.
 */
function buildRefundRequest(): Request {
  const request: Pick<Request, 'headers' | 'ip'> = {
    headers: {
      'x-request-id': 'request-1',
      'user-agent': 'rezeis-admin-panel/1.0',
      // `req.ip` (trust-proxy resolved) is the only trusted source; a spoofable
      // X-Forwarded-For is deliberately ignored. It carries a DIFFERENT address
      // on purpose, so the metadata assertions fail the moment anyone starts
      // trusting the header again.
      'x-forwarded-for': '198.51.100.9',
    },
    ip: '203.0.113.5',
  };
  return request as Request;
}

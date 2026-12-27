import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { TransactionStatus } from '@prisma/client';

import { InternalUserEdgeService } from '../src/modules/internal-user/services/internal-user-edge.service';

/**
 * The subscriber's payment history, as the cabinet reads it.
 *
 * Three things it now carries that it did not:
 *
 *   - PAGES. `take: 50` was the whole of pagination: a customer with fifty-one
 *     payments had a history that simply ended. `page`/`limit` are the cabinet's,
 *     `total` says how many rows the FILTER matches, and the values are clamped
 *     here so no caller can ask for a whole ledger in one read;
 *   - `checkoutUrl`, the provider's own invoice link kept on an unpaid draft.
 *     It is the only way back into a checkout once the tab that started it is
 *     gone, and the payment status is not where the history can find it;
 *   - `receiptUuid`, the «Мой налог» receipt filed for the payment — and NOT one
 *     that a refund voided, which is no longer a document about paid money.
 *
 * The prisma double records what the service asked for, because the shape of the
 * query IS the behaviour being tested here.
 */

const STUB_SETTINGS_SERVICE = {
  getInternalPlatformPolicy: async () => ({ accessMode: 'PUBLIC' as const }),
};
const STUB_ACCESS_MODE_GUARD = { evaluate: () => null };

/** A canonical reiwa_id: the identity every web-session read resolves. */
const USER = 'cmphfcr6i007v01jg0lcu653h';

interface FindManyArgs {
  readonly where?: Record<string, unknown>;
  readonly skip?: number;
  readonly take?: number;
  readonly orderBy?: unknown;
}

function buildService(rows: readonly unknown[], total = rows.length) {
  const calls: { findMany?: FindManyArgs; countWhere?: unknown } = {};
  const prisma = {
    user: {
      findUnique: async () => ({ id: 'user-1' }),
    },
    transaction: {
      findMany: async (args: FindManyArgs) => {
        calls.findMany = args;
        return rows;
      },
      count: async (args: { readonly where?: unknown }) => {
        calls.countWhere = args.where;
        return total;
      },
    },
  };
  const service = new InternalUserEdgeService(
    prisma as never,
    STUB_SETTINGS_SERVICE as never,
    STUB_ACCESS_MODE_GUARD as never,
    { info: () => undefined } as never,
    { attachReferrerManually: async () => undefined } as never,
  );
  return { service, calls };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'tx-1',
    paymentId: 'pay-1',
    status: TransactionStatus.PENDING,
    purchaseType: 'NEW',
    channel: 'WEB',
    gatewayType: 'YOOKASSA',
    currency: 'USD',
    amount: { toString: (): string => '9.99' },
    planSnapshot: { name: 'Basic' },
    checkoutUrl: 'https://pay.example/invoice/pay-1',
    gatewayData: null,
    createdAt: new Date('2026-10-01T10:00:00.000Z'),
    updatedAt: new Date('2026-10-01T10:05:00.000Z'),
    ...overrides,
  };
}

describe('InternalUserEdgeService.listTransactions', () => {
  it('asks for one page and answers with the total the filter matches', async () => {
    const { service, calls } = buildService([row()], 57);

    const page = await service.listTransactions({ reference: USER });

    assert.deepStrictEqual(calls.findMany?.where, { userId: 'user-1' });
    // No `page` in the request is page one of the size this endpoint always
    // answered with, so nothing that already calls it changes behaviour.
    assert.equal(calls.findMany?.skip, 0);
    assert.equal(calls.findMany?.take, 51);
    assert.deepStrictEqual(calls.findMany?.orderBy, [{ createdAt: 'desc' }, { id: 'desc' }]);
    assert.equal(page.total, 57);
    assert.equal(page.page, 1);
    assert.equal(page.limit, 50);
    assert.equal(page.transactions.length, 1);
  });

  it('skips to the requested page and takes the requested size', async () => {
    const { service, calls } = buildService([], 0);

    const page = await service.listTransactions({ reference: USER, page: 3, limit: 20 });

    assert.equal(calls.findMany?.skip, 40);
    assert.equal(calls.findMany?.take, 21);
    assert.equal(page.page, 3);
    assert.equal(page.limit, 20);
  });

  it('uses the last returned row, not the lookahead, and preserves filters for continuations', async () => {
    const { service, calls } = buildService([row({ id: 'c' }), row({ id: 'b' }), row({ id: 'a' })], 3);
    const input = { reference: USER, limit: 2, status: TransactionStatus.PENDING };
    const first = await service.listTransactions(input);
    assert.deepEqual(first.transactions.map(tx => tx.id), ['c', 'b']);
    assert.equal(first.nextCursor, 'next|2026-10-01T10:00:00.000Z|b');
    await service.listTransactions({ ...input, page: 201, cursor: first.nextCursor });
    assert.equal(calls.findMany?.skip, 0);
    assert.deepEqual(calls.countWhere, { userId: 'user-1', status: TransactionStatus.PENDING });
    assert.deepEqual(calls.findMany?.where?.OR, [
      { createdAt: { lt: row().createdAt } }, { id: { lt: 'b' } },
    ]);
  });

  it('refuses malformed and reverse boundaries rather than skipping history', async () => {
    const { service, calls } = buildService([]);
    for (const cursor of ['', 'bad', 'prev|2026-10-01T10:00:00.000Z|b', 'next|2026-25-01T10:00:00.000Z|b']) {
      await assert.rejects(service.listTransactions({ reference: USER, page: 2, cursor }), /Invalid/);
    }
    assert.equal(calls.findMany, undefined);
  });

  it('filters by state, in the query as well as the count', async () => {
    const { service, calls } = buildService([], 0);

    await service.listTransactions({ reference: USER, status: TransactionStatus.REFUNDED });

    assert.deepStrictEqual(calls.findMany?.where, {
      userId: 'user-1',
      status: TransactionStatus.REFUNDED,
    });
    assert.deepStrictEqual(calls.countWhere, {
      userId: 'user-1',
      status: TransactionStatus.REFUNDED,
    });
  });

  it('clamps a page and a size the panel would never honour', async () => {
    // The DTO validates the route, but the service is callable from the bot and
    // from tests: an unbounded `take` here would read a whole ledger.
    const { service, calls } = buildService([], 0);

    const big = await service.listTransactions({ reference: USER, page: 9_999, limit: 100_000 });
    assert.equal(calls.findMany?.take, 101);
    assert.equal(big.limit, 100);
    assert.equal(big.page, 200);

    const zero = await service.listTransactions({ reference: USER, page: 0, limit: 0 });
    assert.equal(calls.findMany?.take, 51);
    assert.equal(zero.page, 1);
  });

  it('carries the invoice link of an unpaid payment', async () => {
    const { service } = buildService([row()]);
    const page = await service.listTransactions({ reference: USER });

    assert.equal(page.transactions[0]?.checkoutUrl, 'https://pay.example/invoice/pay-1');
    // A payment with no redirect of its own says so rather than carrying an
    // empty string the screen would render as a working button.
    const withoutUrl = buildService([row({ checkoutUrl: null })]).service;
    const plain = await withoutUrl.listTransactions({ reference: USER });
    assert.equal(plain.transactions[0]?.checkoutUrl, null);
  });

  it('carries a filed receipt, and not a voided one', async () => {
    const filed = buildService([
      row({ gatewayData: { moyNalogReceiptUuid: 'receipt-uuid-1', moyNalogRegisteredAt: '2026-10-01T10:01:00.000Z' } }),
    ]).service;
    const withReceipt = await filed.listTransactions({ reference: USER });
    assert.equal(withReceipt.transactions[0]?.receiptUuid, 'receipt-uuid-1');

    // A refund cancels the receipt with the money: the row is history, not a
    // document the customer can point at.
    const cancelled = buildService([
      row({
        gatewayData: {
          moyNalogReceiptUuid: 'receipt-uuid-1',
          moyNalogCancelledAt: '2026-10-02T10:00:00.000Z',
        },
      }),
    ]).service;
    const afterRefund = await cancelled.listTransactions({ reference: USER });
    assert.equal(afterRefund.transactions[0]?.receiptUuid, null);

    // A provider that files no receipts, and a payload of the wrong shape,
    // both read as "no receipt" rather than throwing on the history screen.
    const none = buildService([row({ gatewayData: { some: 'provider data' } }), row({ gatewayData: 'text' })]).service;
    const withoutReceipt = await none.listTransactions({ reference: USER });
    assert.deepStrictEqual(
      withoutReceipt.transactions.map((transaction) => transaction.receiptUuid),
      [null, null],
    );
  });
});

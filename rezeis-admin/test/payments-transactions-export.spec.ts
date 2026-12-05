import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  Currency,
  PaymentGatewayType,
  Prisma,
  PurchaseChannel,
  PurchaseType,
  TransactionStatus,
} from '@prisma/client';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { PaymentsTransactionsService } from '../src/modules/payments/services/payments-transactions.service';
import { SubscriptionQuoteService } from '../src/modules/subscriptions/services/subscription-quote.service';
import { CSV_BOM, csvLine } from '../src/modules/payments/utils/payments-csv.util';

/**
 * `GET admin/payments/transactions/export.csv` — the Payments list as a file.
 *
 * The permission `payments:export` was granted to the Finance role and checked
 * nowhere (`INERT_PERMISSIONS`, the catalogue's "has no effect yet"), because
 * neither an endpoint nor a button existed. Both do now; this spec holds the
 * two things that make the file trustworthy: it is built from the SAME `where`
 * the page uses, and every row can be opened by a spreadsheet without a formula
 * running.
 */

const USER_ID = 'cmfk2x9pq0000abcd1234efgh';

function listedRow(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    id: 'cmfk2x9pq0040abcd1234efgh',
    paymentId: 'payment-1',
    userId: USER_ID,
    subscriptionId: 'cmfk2x9pq0041abcd1234efgh',
    status: TransactionStatus.COMPLETED,
    purchaseType: PurchaseType.NEW,
    channel: PurchaseChannel.WEB,
    gatewayType: PaymentGatewayType.PLATEGA,
    gatewayId: 'platega-1',
    currency: Currency.RUB,
    amount: { toString: (): string => '299.00' },
    paymentAsset: null,
    planSnapshot: { name: 'Pro', selectedDurationDays: 30 },
    fulfilledAt: new Date('2026-12-05T10:00:05.000Z'),
    gatewayData: { providerStatus: 'CONFIRMED' },
    createdAt: new Date('2026-12-05T10:00:00.000Z'),
    updatedAt: new Date('2026-12-05T10:00:06.000Z'),
    user: {
      id: USER_ID,
      telegramId: 777n,
      username: 'alice',
      name: 'Alice, the "buyer"',
      email: 'alice@example.com',
    },
    items: [],
    ...overrides,
  };
}

async function readStream(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: string[] = [];
  for await (const chunk of stream) chunks.push(String(chunk));
  return chunks.join('');
}

function harness(rows: readonly Record<string, unknown>[]) {
  const calls: Prisma.TransactionFindManyArgs[] = [];
  const prisma = {
    transaction: {
      findMany: async (args: Prisma.TransactionFindManyArgs): Promise<readonly Record<string, unknown>[]> => {
        calls.push(args);
        return rows;
      },
    },
    transactionItem: { findMany: async (): Promise<never[]> => [] },
    user: { findMany: async (): Promise<never[]> => [] },
  };
  const quote = {} as unknown as SubscriptionQuoteService;
  const service = new PaymentsTransactionsService(
    prisma as unknown as PrismaService,
    quote,
  );
  return { service, calls };
}

describe('csvLine', () => {
  it('quotes a comma, a quote and a line break, and defuses a formula', () => {
    const line = csvLine(['a,b', 'say "hi"', 'two\nlines', '=SUM(A1:A2)']);
    assert.equal(line, '"a,b","say ""hi""","two\nlines",\'=SUM(A1:A2)\r\n');
  });

  it('starts the file with a BOM so Excel reads UTF-8 names', () => {
    assert.equal(CSV_BOM, '\ufeff');
  });
});

describe('PaymentsTransactionsService.streamTransactionsCsv', () => {
  it('writes the same rows the list holds, in the export’s columns', async () => {
    const { service, calls } = harness([listedRow()]);

    const csv = await readStream(await service.streamTransactionsCsv({}));
    const lines = csv.replace(CSV_BOM, '').split('\r\n').filter((line) => line !== '');

    assert.match(lines[0] ?? '', /^record_id,payment_id,gateway_id,gateway,status,purchase_type,channel/);
    assert.match(lines[0] ?? '', /refunded_at,refunded_total,needs_review$/);
    // The name carries a comma and quotes: it must survive as one cell.
    assert.match(lines[1] ?? '', /"Alice, the ""buyer"""/);
    assert.match(lines[1] ?? '', /PLATEGA/);
    assert.match(lines[1] ?? '', /299\.00/);
    assert.match(lines[1] ?? '', /Pro/);
    // No page was asked for: the file is every matching row.
    assert.deepStrictEqual(calls[0]?.where, {});
    assert.equal(calls[0]?.take, 500);
  });

  it('exports the page’s filters, including the refund and the operator-review marks', async () => {
    const { service, calls } = harness([]);

    await readStream(await service.streamTransactionsCsv({ refunded: true, needsReview: true }));

    assert.deepStrictEqual(calls[0]?.where, {
      AND: [
        { gatewayData: { path: ['refundReversedAt'], not: '' } },
        { gatewayData: { path: ['paymentNeedsManualReview'], equals: true } },
      ],
    });
  });

  it('writes the header alone when the filter matches nobody without asking Postgres', async () => {
    const { service, calls } = harness([]);

    const csv = await readStream(
      await service.streamTransactionsCsv({ userSearch: '99999999999999999999' }),
    );

    assert.equal(calls.length, 0);
    assert.equal(csv.replace(CSV_BOM, '').startsWith('record_id,'), true);
    assert.equal(csv.includes('\r\n\r\n'), false);
  });

  it('writes the refund stamp and the review reason, or leaves them empty', async () => {
    const { service } = harness([
      listedRow({
        status: TransactionStatus.CANCELED,
        gatewayData: { refundReversedAt: '2026-12-06T09:00:00.000Z', refundedAmountTotal: '299.00' },
      }),
      listedRow({
        id: 'cmfk2x9pq0042abcd1234efgh',
        paymentId: 'payment-2',
        status: TransactionStatus.PENDING,
        gatewayData: { paymentNeedsManualReview: true, amountMismatchAt: '2026-12-06T10:00:00.000Z' },
      }),
    ]);

    const csv = await readStream(await service.streamTransactionsCsv({}));
    const lines = csv.replace(CSV_BOM, '').split('\r\n').filter((line) => line !== '');

    assert.match(lines[1] ?? '', /2026-12-06T09:00:00\.000Z,299\.00,$/);
    assert.match(lines[2] ?? '', /,,AMOUNT_MISMATCH$/);
  });
});

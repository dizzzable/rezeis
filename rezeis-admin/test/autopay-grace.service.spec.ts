import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ProviderSubscriptionStatus, TransactionStatus } from '@prisma/client';

import { AutopayGraceService, panelExpiryOf } from '../src/modules/autopay-grace/autopay-grace.service';
import {
  AUTOPAY_GRACE_CUT_LEAD_MS,
  AUTOPAY_GRACE_SENT_KEY,
  AUTOPAY_GRACE_WINDOW_MS,
} from '../src/modules/autopay-grace/autopay-grace.util';
import { PANEL_NO_END_EXPIRE_AT } from '../src/modules/remnawave/services/panel-expiry';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

type Row = Record<string, unknown>;

interface ProviderRow {
  readonly subscriptionId: string | null;
  readonly userId: string | null;
  readonly firstTransactionId: string;
  readonly status: ProviderSubscriptionStatus;
  readonly nextChargeAt: Date | null;
  readonly cancelledAt: Date | null;
  readonly cancelledBy: string | null;
  readonly endsAt: Date | null;
}

function providerRow(patch: Partial<ProviderRow> = {}): ProviderRow {
  return {
    subscriptionId: 'sub-1',
    userId: 'user-1',
    firstTransactionId: 'tx-first',
    status: ProviderSubscriptionStatus.ACTIVE,
    nextChargeAt: null,
    cancelledAt: null,
    cancelledBy: null,
    endsAt: null,
    ...patch,
  };
}

/** Prisma, as far as the grace reads it: provider subscriptions, first payments, sync jobs. */
function harness(
  options: {
    readonly rows?: readonly ProviderRow[];
    readonly transactions?: readonly Row[];
    readonly enabled?: boolean;
    readonly jobPayload?: Row;
    readonly failingReads?: boolean;
  } = {},
) {
  const jobWrites: Row[] = [];
  const reads: string[] = [];
  const prisma = {
    providerSubscription: {
      findMany: async ({ where }: { where: { status: unknown; OR: Array<Row> } }) => {
        reads.push('providerSubscription.findMany');
        if (options.failingReads === true) throw new Error('database unavailable');
        return (options.rows ?? []).filter(
          (row) =>
            row.status === where.status &&
            where.OR.some((arm) =>
              arm['subscriptionId'] === null
                ? row.subscriptionId === null && row.userId === arm['userId']
                : row.subscriptionId === arm['subscriptionId'],
            ),
        );
      },
    },
    transaction: {
      findMany: async ({ where }: { where: { id: { in: string[] }; subscriptionId: string; status: unknown } }) => {
        reads.push('transaction.findMany');
        return (options.transactions ?? []).filter(
          (transaction) =>
            where.id.in.includes(transaction['id'] as string) &&
            transaction['subscriptionId'] === where.subscriptionId &&
            transaction['status'] === where.status &&
            transaction['fulfilledAt'] !== null,
        );
      },
    },
    profileSyncJob: {
      findUnique: async () => ({ payload: { ...(options.jobPayload ?? {}) } }),
      update: async ({ data }: { data: Row }) => {
        jobWrites.push(data);
        return {};
      },
    },
  };
  const settings = {
    getRemnawaveCleanupSettings: async () => ({
      deleteEnabled: true,
      graceDays: 3,
      autopayGrace: options.enabled ?? true,
      autopayGraceMinutes: 120,
    }),
  };
  const service = new AutopayGraceService(prisma as never, settings as never);
  return { service, jobWrites, reads };
}

describe('AutopayGraceService: what a push sends', () => {
  it('a due charge: the profile is told the moment the sweep gives up on it', async () => {
    const end = new Date(Date.now() + 5 * MINUTE);
    const due = new Date(end.getTime() - 10 * MINUTE);
    const { service } = harness({ rows: [providerRow({ nextChargeAt: due })] });

    const expiry = await service.panelExpiry({ id: 'sub-1', userId: 'user-1', expiresAt: end });

    const until = new Date(due.getTime() + AUTOPAY_GRACE_WINDOW_MS);
    assert.deepEqual(expiry, { expireAt: until.toISOString(), sentPastEnd: until });
  });

  it('a sign-up the provider sync has not linked yet keeps a grace for the subscription its first charge delivered', async () => {
    const end = new Date(Date.now() + 5 * MINUTE);
    const row = providerRow({ subscriptionId: null, firstTransactionId: 'tx-first', nextChargeAt: end });
    const delivered = { id: 'tx-first', subscriptionId: 'sub-1', status: TransactionStatus.COMPLETED, fulfilledAt: new Date() };

    const linked = harness({ rows: [row], transactions: [delivered] });
    const graced = await linked.service.panelExpiry({ id: 'sub-1', userId: 'user-1', expiresAt: end });
    assert.ok(graced.sentPastEnd !== null);

    // The same sign-up, delivered to ANOTHER subscription of the same customer.
    const elsewhere = harness({ rows: [row], transactions: [{ ...delivered, subscriptionId: 'sub-2' }] });
    const plain = await elsewhere.service.panelExpiry({ id: 'sub-1', userId: 'user-1', expiresAt: end });
    assert.deepEqual(plain, { expireAt: end.toISOString(), sentPastEnd: null });
  });

  it('no autopay: the row’s own end, and the sentinel for a row with none', async () => {
    const end = new Date(Date.now() + 5 * MINUTE);
    const { service, reads } = harness();
    assert.deepEqual(await service.panelExpiry({ id: 'sub-1', userId: 'user-1', expiresAt: end }), {
      expireAt: end.toISOString(),
      sentPastEnd: null,
    });
    reads.length = 0;
    assert.deepEqual(await service.panelExpiry({ id: 'sub-1', userId: 'user-1', expiresAt: null }), {
      expireAt: PANEL_NO_END_EXPIRE_AT,
      sentPastEnd: null,
    });
    assert.deepEqual(reads, [], 'a subscription with no end asks nothing');
  });

  it('the operator’s switch off: the row’s own end, and no provider read', async () => {
    const end = new Date(Date.now() + 5 * MINUTE);
    const { service, reads } = harness({ enabled: false, rows: [providerRow({ nextChargeAt: end })] });
    const expiry = await service.panelExpiry({ id: 'sub-1', userId: 'user-1', expiresAt: end });
    assert.deepEqual(expiry, { expireAt: end.toISOString(), sentPastEnd: null });
    assert.deepEqual(reads, []);
  });

  it('a failed charge, a cancel, a given-up charge: the row’s own end', async () => {
    const end = new Date(Date.now() + 5 * MINUTE);
    for (const row of [
      providerRow({ status: ProviderSubscriptionStatus.PAST_DUE, nextChargeAt: end }),
      providerRow({ status: ProviderSubscriptionStatus.CANCELLED, nextChargeAt: end, cancelledAt: new Date() }),
      providerRow({ nextChargeAt: end, cancelledBy: 'OPERATOR' }),
      providerRow({ nextChargeAt: new Date(Date.now() - AUTOPAY_GRACE_WINDOW_MS - MINUTE) }),
    ]) {
      const { service } = harness({ rows: [row] });
      const expiry = await service.panelExpiry({ id: 'sub-1', userId: 'user-1', expiresAt: end });
      assert.deepEqual(expiry, { expireAt: end.toISOString(), sentPastEnd: null }, JSON.stringify(row));
    }
  });

  it('the push that ends a grace after the end: the access ends in two minutes', async () => {
    const end = new Date(Date.now() - 20 * MINUTE);
    const before = Date.now();
    const { service } = harness({ rows: [providerRow({ status: ProviderSubscriptionStatus.PAST_DUE, nextChargeAt: end })] });
    const expiry = await service.panelExpiry({ id: 'sub-1', userId: 'user-1', expiresAt: end }, { endsGrace: true });
    assert.ok(expiry.sentPastEnd !== null && expiry.expireAt === expiry.sentPastEnd.toISOString());
    const at = expiry.sentPastEnd.getTime();
    assert.ok(at >= before + AUTOPAY_GRACE_CUT_LEAD_MS && at <= Date.now() + AUTOPAY_GRACE_CUT_LEAD_MS);
  });

  it('…and leaves the date alone once the grace has run out by itself', async () => {
    const end = new Date(Date.now() - 3 * HOUR);
    const { service } = harness();
    const expiry = await service.panelExpiry({ id: 'sub-1', userId: 'user-1', expiresAt: end }, { endsGrace: true });
    assert.deepEqual(expiry, { expireAt: undefined, sentPastEnd: null });
  });

  it('a read that fails gives no grace, and the push still goes out', async () => {
    const end = new Date(Date.now() + 5 * MINUTE);
    const { service } = harness({ failingReads: true });
    const expiry = await service.panelExpiry({ id: 'sub-1', userId: 'user-1', expiresAt: end });
    assert.deepEqual(expiry, { expireAt: end.toISOString(), sentPastEnd: null });
  });

  it('a caller built without the service sends the row’s own end', async () => {
    const end = new Date(Date.now() + 5 * MINUTE);
    assert.deepEqual(await panelExpiryOf(undefined, { id: 'sub-1', userId: 'user-1', expiresAt: end }), {
      expireAt: end.toISOString(),
      sentPastEnd: null,
    });
  });
});

describe('AutopayGraceService: the record a push leaves', () => {
  it('writes the date sent past the end beside the job’s other keys', async () => {
    const sent = new Date(Date.now() + HOUR);
    const { service, jobWrites } = harness({ jobPayload: { source: 'PAYMENT', statusSent: 'ACTIVE' } });
    await service.recordSent({ id: 'job-1', payload: { source: 'PAYMENT' } }, sent);
    assert.deepEqual(jobWrites, [
      { payload: { source: 'PAYMENT', statusSent: 'ACTIVE', [AUTOPAY_GRACE_SENT_KEY]: sent.toISOString() } },
    ]);
  });

  it('takes away the record of an earlier attempt that a plain push replaced', async () => {
    const stale = { source: 'PAYMENT', [AUTOPAY_GRACE_SENT_KEY]: new Date().toISOString() };
    const { service, jobWrites } = harness({ jobPayload: stale });
    await service.recordSent({ id: 'job-1', payload: stale }, null);
    assert.deepEqual(jobWrites, [{ payload: { source: 'PAYMENT' } }]);
  });

  it('a plain push with nothing to take away costs no write', async () => {
    const { service, jobWrites } = harness();
    await service.recordSent({ id: 'job-1', payload: { source: 'PAYMENT' } }, null);
    assert.deepEqual(jobWrites, []);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ProviderSubscriptionStatus, SubscriptionStatus } from '@prisma/client';

import {
  AUTOPAY_GRACE_CAP_MS,
  AUTOPAY_GRACE_CUT_LEAD_MS,
  AUTOPAY_GRACE_MS,
  AUTOPAY_GRACE_SENT_KEY,
  AUTOPAY_GRACE_WINDOW_MS,
  type AutopayGraceRow,
  autopayGraceEndRange,
  decideAutopayGrace,
  isAutopayGraceDate,
  readAutopayGraceSent,
  withAutopayGraceKept,
} from '../src/modules/autopay-grace/autopay-grace.util';
import { DUE_CHARGE_EAGER_FOR_MS } from '../src/modules/payments/constants/provider-subscription-sweep.constant';
import { providerSubscriptionSweepWhere } from '../src/modules/payments/services/provider-subscription.service';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const END = new Date(Date.UTC(2026, 10, 29, 12, 0, 0));

function autopay(patch: Partial<AutopayGraceRow> = {}): AutopayGraceRow {
  return {
    status: ProviderSubscriptionStatus.ACTIVE,
    nextChargeAt: new Date(END.getTime() - 10 * MINUTE),
    cancelledAt: null,
    cancelledBy: null,
    endsAt: null,
    ...patch,
  };
}

function decide(
  input: Partial<{ expiresAt: Date | null; autopays: AutopayGraceRow[]; enabled: boolean; now: Date; endsGrace: boolean }> = {},
) {
  return decideAutopayGrace({
    expiresAt: END,
    autopays: [autopay()],
    enabled: true,
    now: new Date(END.getTime() - HOUR),
    endsGrace: false,
    ...input,
  });
}

describe('the autopay grace: its length', () => {
  it('is the sweep’s own eager window, the one constant both read, under a cap of a few hours', () => {
    assert.equal(AUTOPAY_GRACE_WINDOW_MS, DUE_CHARGE_EAGER_FOR_MS);
    assert.equal(AUTOPAY_GRACE_MS, Math.min(DUE_CHARGE_EAGER_FOR_MS, AUTOPAY_GRACE_CAP_MS));
    assert.ok(AUTOPAY_GRACE_MS <= AUTOPAY_GRACE_CAP_MS);
    assert.ok(AUTOPAY_GRACE_CAP_MS <= 3 * HOUR);
  });

  it('ends where the sweep stops asking: the sweep’s eager clause reads the same window', () => {
    const now = END.getTime();
    const live = (providerSubscriptionSweepWhere(now).OR ?? []).flatMap((clause) => clause.OR ?? []);
    const eager = live.find((clause) => (clause.nextChargeAt as { gt?: unknown } | undefined)?.gt !== undefined);
    assert.ok(eager);
    assert.equal(((eager.nextChargeAt as { gt: Date }).gt).getTime(), now - AUTOPAY_GRACE_WINDOW_MS);
  });
});

describe('the autopay grace: what a push sends', () => {
  it('a charge due just before the end: the profile runs until the sweep gives up on it', () => {
    const decision = decide();
    assert.deepEqual(decision, {
      kind: 'GRACE',
      until: new Date(END.getTime() - 10 * MINUTE + AUTOPAY_GRACE_WINDOW_MS),
    });
  });

  it('a charge due at the very end: the whole window, and never more than the grace past the end', () => {
    const decision = decide({ autopays: [autopay({ nextChargeAt: END })] });
    assert.deepEqual(decision, { kind: 'GRACE', until: new Date(END.getTime() + AUTOPAY_GRACE_MS) });
  });

  it('is pushed after the end too, while the charge is still looked for', () => {
    const decision = decide({ now: new Date(END.getTime() + 30 * MINUTE) });
    assert.equal(decision.kind, 'GRACE');
  });

  it('of two live autopays, the later give-up', () => {
    const decision = decide({
      autopays: [autopay({ nextChargeAt: new Date(END.getTime() - 90 * MINUTE) }), autopay({ nextChargeAt: END })],
    });
    assert.deepEqual(decision, { kind: 'GRACE', until: new Date(END.getTime() + AUTOPAY_GRACE_MS) });
  });

  it('no autopay, or no date: the row’s own end, as before', () => {
    assert.deepEqual(decide({ autopays: [] }), { kind: 'END' });
    assert.deepEqual(decide({ autopays: [autopay({ nextChargeAt: null })] }), { kind: 'END' });
    assert.deepEqual(decide({ expiresAt: null }), { kind: 'END' });
  });

  it('a charge that failed, an autopay cancelled or a cancel asked for: no grace', () => {
    for (const row of [
      autopay({ status: ProviderSubscriptionStatus.PAST_DUE }),
      autopay({ status: ProviderSubscriptionStatus.CANCELLED, cancelledAt: new Date(END.getTime() - HOUR) }),
      autopay({ status: ProviderSubscriptionStatus.FAILED }),
      autopay({ status: ProviderSubscriptionStatus.PENDING }),
      autopay({ cancelledBy: 'OPERATOR' }),
      autopay({ cancelledBy: 'REFUND' }),
      autopay({ cancelledAt: new Date(END.getTime() - HOUR) }),
    ]) {
      assert.deepEqual(decide({ autopays: [row] }), { kind: 'END' }, JSON.stringify(row));
    }
  });

  it('the sweep gave up on the charge: no grace', () => {
    const due = END.getTime() - 10 * MINUTE;
    assert.deepEqual(decide({ now: new Date(due + AUTOPAY_GRACE_WINDOW_MS) }), { kind: 'END' });
  });

  it('a charge due after the end, or given up on before it, keeps nothing on', () => {
    assert.deepEqual(decide({ autopays: [autopay({ nextChargeAt: new Date(END.getTime() + MINUTE) })] }), { kind: 'END' });
    assert.deepEqual(
      decide({ autopays: [autopay({ nextChargeAt: new Date(END.getTime() - AUTOPAY_GRACE_WINDOW_MS) })] }),
      { kind: 'END' },
    );
    assert.deepEqual(decide({ autopays: [autopay({ nextChargeAt: new Date(END.getTime() - 24 * HOUR) })] }), {
      kind: 'END',
    });
  });

  it('a plan of charges that ends before the charge makes none', () => {
    const row = autopay({ endsAt: new Date(END.getTime() - 20 * MINUTE) });
    assert.deepEqual(decide({ autopays: [row] }), { kind: 'END' });
  });

  it('the operator’s switch off: no grace', () => {
    assert.deepEqual(decide({ enabled: false }), { kind: 'END' });
  });
});

describe('the autopay grace: the push that ends one', () => {
  it('before the end: back to the true end', () => {
    const decision = decide({ autopays: [], endsGrace: true, now: new Date(END.getTime() - 30 * MINUTE) });
    assert.deepEqual(decision, { kind: 'END' });
  });

  it('after the end: Remnawave takes no past date, so the access ends in a couple of minutes', () => {
    const now = new Date(END.getTime() + 20 * MINUTE);
    const decision = decide({ autopays: [autopay({ status: ProviderSubscriptionStatus.PAST_DUE })], endsGrace: true, now });
    assert.deepEqual(decision, { kind: 'CUT', at: new Date(now.getTime() + AUTOPAY_GRACE_CUT_LEAD_MS) });
  });

  it('an end too close for Remnawave to take is cut the same way', () => {
    const now = new Date(END.getTime() - MINUTE);
    const decision = decide({ autopays: [], endsGrace: true, now });
    assert.deepEqual(decision, { kind: 'CUT', at: new Date(now.getTime() + AUTOPAY_GRACE_CUT_LEAD_MS) });
  });

  it('once even the longest grace is over, the date is left alone', () => {
    const now = new Date(END.getTime() + AUTOPAY_GRACE_MS);
    assert.deepEqual(decide({ autopays: [], endsGrace: true, now }), { kind: 'LEAVE' });
  });

  it('a grace that holds again wins over the end it was queued for', () => {
    const decision = decide({ endsGrace: true, now: new Date(END.getTime() + 10 * MINUTE) });
    assert.equal(decision.kind, 'GRACE');
  });

  it('a lifetime row has nothing to end', () => {
    assert.deepEqual(decide({ expiresAt: null, endsGrace: true }), { kind: 'END' });
  });
});

describe('the autopay grace is not an extension: what a read-back takes', () => {
  it('a date past the row’s end by no more than the grace is the grace', () => {
    assert.equal(isAutopayGraceDate(new Date(END.getTime() + 1), END), true);
    assert.equal(isAutopayGraceDate(new Date(END.getTime() + AUTOPAY_GRACE_MS), END), true);
    assert.equal(isAutopayGraceDate(new Date(END.getTime() + AUTOPAY_GRACE_MS + 1), END), false);
    assert.equal(isAutopayGraceDate(END, END), false);
    assert.equal(isAutopayGraceDate(new Date(END.getTime() - 1), END), false);
    assert.equal(isAutopayGraceDate(new Date(END.getTime() + MINUTE), null), false);
    assert.equal(isAutopayGraceDate(new Date(END.getTime() + MINUTE), undefined), false);
  });

  it('names the same rows as a range on their end', () => {
    const stated = new Date(END.getTime() + 30 * MINUTE);
    const range = autopayGraceEndRange(stated);
    assert.ok(range.gte.getTime() <= END.getTime() && END.getTime() < range.lt.getTime());
    assert.equal(isAutopayGraceDate(stated, range.gte), true);
    assert.equal(isAutopayGraceDate(stated, new Date(range.gte.getTime() - 1)), false);
    assert.equal(isAutopayGraceDate(stated, range.lt), false);
  });

  it('before the end: the date is dropped, Remnawave’s status is taken', () => {
    const at = new Date(END.getTime() - HOUR);
    const kept = withAutopayGraceKept(
      { expiresAt: new Date(END.getTime() + HOUR), status: SubscriptionStatus.LIMITED, trafficLimit: 50 },
      END,
      at,
    );
    assert.deepEqual(kept, { status: SubscriptionStatus.LIMITED, trafficLimit: 50 });
  });

  it('after the end: the ACTIVE and LIMITED the grace keeps are dropped with the date', () => {
    const at = new Date(END.getTime() + 10 * MINUTE);
    for (const status of [SubscriptionStatus.ACTIVE, SubscriptionStatus.LIMITED]) {
      const kept = withAutopayGraceKept({ expiresAt: new Date(END.getTime() + HOUR), status, deviceLimit: 3 }, END, at);
      assert.deepEqual(kept, { deviceLimit: 3 });
    }
  });

  it('after the end: DISABLED and EXPIRED are facts of their own and are taken', () => {
    const at = new Date(END.getTime() + 10 * MINUTE);
    for (const status of [SubscriptionStatus.DISABLED, SubscriptionStatus.EXPIRED]) {
      const kept = withAutopayGraceKept({ expiresAt: new Date(END.getTime() + HOUR), status }, END, at);
      assert.deepEqual(kept, { status });
    }
  });

  it('any other date, and a row with no end, go out as built', () => {
    const later = { expiresAt: new Date(END.getTime() + 3 * HOUR), status: SubscriptionStatus.ACTIVE };
    assert.equal(withAutopayGraceKept(later, END, END), later);
    const earlier = { expiresAt: new Date(END.getTime() - HOUR), status: SubscriptionStatus.ACTIVE };
    assert.equal(withAutopayGraceKept(earlier, END, END), earlier);
    const openEnded = { expiresAt: new Date(END.getTime() + HOUR), status: SubscriptionStatus.ACTIVE };
    assert.equal(withAutopayGraceKept(openEnded, null, END), openEnded);
    const noDate = { status: SubscriptionStatus.ACTIVE };
    assert.equal(withAutopayGraceKept(noDate, END, END), noDate);
  });
});

describe('the autopay grace: the record a push leaves', () => {
  it('reads the date a job sent past the end, and nothing else', () => {
    const sent = new Date(END.getTime() + HOUR);
    assert.deepEqual(readAutopayGraceSent({ [AUTOPAY_GRACE_SENT_KEY]: sent.toISOString() }), sent);
    assert.equal(readAutopayGraceSent({}), null);
    assert.equal(readAutopayGraceSent({ [AUTOPAY_GRACE_SENT_KEY]: 'soon' }), null);
    assert.equal(readAutopayGraceSent(null), null);
    assert.equal(readAutopayGraceSent([]), null);
  });
});

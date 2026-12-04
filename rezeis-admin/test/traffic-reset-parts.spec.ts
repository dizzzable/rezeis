import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { SubscriptionStatus } from '@prisma/client';

import {
  planChangeTrafficResetParts,
  readResetTrafficParts,
} from '../src/modules/profile-sync/traffic-reset-parts.util';

/**
 * WHICH COUNTERS A PAID PLAN CHANGE STARTS OVER (owner, 04.12.2026).
 *
 * The owner's example: a subscription of two parts, 200 GB and 50 GB, moving to
 * a plan of 400 GB and 200 GB. Both counters are the old period's and both have
 * to start at zero — otherwise the customer begins a 400 GB allowance with the
 * 10 GB the old one had left. Two rules follow from the same sentence:
 *
 *  - a part the NEW plan leaves unlimited has nothing to count, so its counter
 *    is left alone (there is no allowance to spend it against);
 *  - a second part that stays limited is reset like the first one, and a plan of
 *    one part asks for the first alone.
 *
 * And one override: a row that reads LIMITED was cut off, and a counter above
 * the old limit would keep it cut off even where the new limit is unlimited.
 */

const PART = {
  internalSquads: ['squad-bypass'],
  trafficLimit: 50,
  primaryLabel: 'Обычные',
  serverLabel: 'Обход',
  shownInApp: 'secondary',
} as const;

const changed = (input: {
  readonly trafficLimitGb: number | null;
  readonly secondPart?: Record<string, unknown> | null;
  readonly secondTrafficLimitGb?: number | null;
  readonly status?: SubscriptionStatus;
  readonly remnawaveId?: string | null;
}) =>
  planChangeTrafficResetParts({
    remnawaveId: input.remnawaveId === undefined ? '7' : input.remnawaveId,
    status: input.status ?? SubscriptionStatus.ACTIVE,
    trafficLimitGb: input.trafficLimitGb,
    secondPart: input.secondPart === undefined ? PART : input.secondPart,
    secondTrafficLimitGb: input.secondTrafficLimitGb === undefined ? 50 : input.secondTrafficLimitGb,
  });

describe('a paid plan change asks for the counters the new plan can count against', () => {
  it('resets both parts when both stay limited — 200/50 onto 400/200', () => {
    assert.equal(changed({ trafficLimitGb: 400, secondTrafficLimitGb: 200 }), 'both');
  });

  it('resets both on a downgrade between two limited parts — 400/200 onto 200/50', () => {
    // The owner asks for the downgrade to be judged the same way: the new
    // allowance is 200/50, and the 390 GB spent on the old one is not a
    // remainder of it.
    assert.equal(changed({ trafficLimitGb: 200, secondTrafficLimitGb: 50 }), 'both');
  });

  it('resets the second part alone when the new first part is unlimited', () => {
    // "если безлимит 1 части то там сбрасывать нечего, а если второй так же
    // имеет лимитный то он сбрасывает и повышает лимиты".
    assert.equal(changed({ trafficLimitGb: null, secondTrafficLimitGb: 200 }), 'secondary');
  });

  it('resets the first part alone when the new second part is unlimited', () => {
    assert.equal(changed({ trafficLimitGb: 400, secondTrafficLimitGb: null }), 'primary');
  });

  it('asks for nothing when the new plan counts neither part', () => {
    assert.equal(changed({ trafficLimitGb: null, secondTrafficLimitGb: null }), null);
  });

  it('asks for the first part alone on a plan of one part', () => {
    assert.equal(
      changed({ trafficLimitGb: 400, secondPart: null, secondTrafficLimitGb: null }),
      'primary',
    );
    assert.equal(
      changed({ trafficLimitGb: null, secondPart: null, secondTrafficLimitGb: null }),
      null,
      'a plan of one part that is unlimited counts nothing',
    );
  });

  it('treats a part the plan leaves unlimited as counted when the row was cut off', () => {
    // The counter is above a limit that just became unlimited: without a reset
    // the profile stays LIMITED until Remnawave's own next pass — a period the
    // customer paid for and cannot use.
    assert.equal(
      changed({ trafficLimitGb: null, secondTrafficLimitGb: null, status: SubscriptionStatus.LIMITED }),
      'both',
    );
    assert.equal(
      changed({ trafficLimitGb: null, secondTrafficLimitGb: 50, status: SubscriptionStatus.LIMITED }),
      'both',
    );
  });

  it('asks for nothing when no profile is linked: the CREATE it becomes starts at zero', () => {
    assert.equal(changed({ trafficLimitGb: 400, secondTrafficLimitGb: 200, remnawaveId: null }), null);
  });
});

describe('a sync job’s resetTraffic flag names the parts it means', () => {
  it('reads the renewal’s `true` as both, the way every job before the parts did', () => {
    assert.equal(readResetTrafficParts({ resetTraffic: true }), 'both');
  });

  it('reads a named part as itself', () => {
    assert.equal(readResetTrafficParts({ resetTraffic: 'primary' }), 'primary');
    assert.equal(readResetTrafficParts({ resetTraffic: 'secondary' }), 'secondary');
    assert.equal(readResetTrafficParts({ resetTraffic: 'both' }), 'both');
  });

  it('reads anything else as no reset at all', () => {
    assert.equal(readResetTrafficParts({}), null);
    assert.equal(readResetTrafficParts({ resetTraffic: false }), null);
    assert.equal(readResetTrafficParts({ resetTraffic: 'both ' }), null, 'exact values only');
    assert.equal(readResetTrafficParts({ resetTraffic: true, part: 'secondary' }), 'both', 'the flag, never the reset action’s `part`');
    assert.equal(readResetTrafficParts(null), null);
    assert.equal(readResetTrafficParts(undefined), null);
    assert.equal(readResetTrafficParts('resetTraffic'), null);
  });
});

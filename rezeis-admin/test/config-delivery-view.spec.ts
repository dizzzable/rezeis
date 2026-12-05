import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ConfigDeliveryViewService } from '../src/modules/bot-config/config-versions/config-delivery-view.service';
import { CONFIG_DELIVERY_REPORT_FRESH_MS } from '../src/modules/bot-config/config-versions/config-versions.constants';

/**
 * The operator's positive half of the delivery check: which settings group the
 * cabinet holds the current version of. The check only warns when a save does
 * not arrive; there was no way to see that it did.
 */
function service(options: {
  readonly current?: Record<string, string>;
  readonly reports?: Record<string, { held: Record<string, string | null>; reportedAt: number } | null>;
}) {
  const versions = {
    current: async () => options.current ?? {},
  };
  const state = {
    reports: async () => options.reports ?? { api: null, bot: null },
  };
  return new ConfigDeliveryViewService(versions as never, state as never);
}

describe('ConfigDeliveryViewService', () => {
  const now = 1_800_000_000_000;

  it('reports a fresh report holding the current version as delivered', async () => {
    const view = await service({
      current: { botConfig: 'v2' },
      reports: {
        api: { held: { botConfig: 'v2' }, reportedAt: now - 5_000 },
        bot: { held: { botConfig: null }, reportedAt: now - 10_000 },
      },
    }).view(now);

    const group = view.groups.find((g) => g.key === 'botConfig');
    assert.ok(group);
    assert.equal(group.current, 'v2');
    assert.deepEqual(
      group.consumers.map((c) => ({ consumer: c.consumer, delivered: c.delivered, fresh: c.fresh })),
      [
        { consumer: 'api', delivered: true, fresh: true },
        // A held `null` means "the next read asks" — delivered.
        { consumer: 'bot', delivered: true, fresh: true },
      ],
    );
  });

  it('marks an older held version as not delivered, and a quiet report as stale', async () => {
    const view = await service({
      current: { botConfig: 'v3' },
      reports: {
        api: { held: { botConfig: 'v2' }, reportedAt: now - 5_000 },
        bot: { held: { botConfig: 'v3' }, reportedAt: now - CONFIG_DELIVERY_REPORT_FRESH_MS - 1_000 },
      },
    }).view(now);

    const group = view.groups.find((g) => g.key === 'botConfig');
    const api = group?.consumers.find((c) => c.consumer === 'api');
    const bot = group?.consumers.find((c) => c.consumer === 'bot');
    assert.equal(api?.delivered, false, 'an older version is not the current one');
    assert.equal(api?.held, 'v2');
    assert.equal(bot?.fresh, false, 'a report older than the freshness window is quiet');
    assert.equal(bot?.delivered, false);
  });

  it('shows a consumer that never reported as such, not as a failure of the setting', async () => {
    const view = await service({
      current: { botConfig: 'v1' },
      reports: { api: null, bot: null },
    }).view(now);

    const group = view.groups.find((g) => g.key === 'botConfig');
    for (const consumer of group?.consumers ?? []) {
      assert.equal(consumer.reportedAt, null);
      assert.equal(consumer.fresh, false);
      assert.equal(consumer.delivered, false);
    }
  });

  it('leaves out a group whose current version cannot be computed', async () => {
    const view = await service({ current: { botConfig: 'v1' } }).view(now);
    assert.deepEqual(view.groups.map((g) => g.key), ['botConfig']);
  });
});

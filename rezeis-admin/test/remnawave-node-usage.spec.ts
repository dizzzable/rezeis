import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { RemnawaveMetricsCollectorService } from '../src/modules/remnawave/services/remnawave-metrics-collector.service';

/**
 * B2 — the collector has written per-node traffic and panel CPU/RAM into
 * `RemnawaveMetricSample` every five minutes since long before anything read
 * them back. `getNodeUsageTrend` is that reader.
 *
 * The cases that matter are the ones where a naive reader would lie:
 *   • traffic is CUMULATIVE, so a bucket is its LAST sample and a window's
 *     spend is last minus first;
 *   • a counter that fell was reset inside the window — a negative spend is not
 *     a number to print;
 *   • a sample whose node list could not be read stored JSON null, and the
 *     reader must not borrow the neighbouring list for it;
 *   • the panel's own memory reading per bucket, or `null` where nothing was
 *     measured.
 */

const NOW = Date.now();
const MINUTE = 60_000;

interface SampleRow {
  createdAt: Date;
  nodesSnapshot: unknown;
  memoryUsed: bigint | null;
  memoryTotal: bigint | null;
  cpuCores: number | null;
}

function collectorOver(samples: readonly SampleRow[]): RemnawaveMetricsCollectorService {
  const prisma = {
    remnawaveMetricSample: {
      findMany: async () => samples,
    },
  };
  return new RemnawaveMetricsCollectorService(prisma as never, {} as never);
}

function snapshot(entries: ReadonlyArray<Record<string, unknown>>): unknown {
  return entries;
}

describe('B2 — node traffic and panel memory history', () => {
  it('spends the delta between the first and last reading of the window', async () => {
    const service = collectorOver([
      {
        createdAt: new Date(NOW - 12 * MINUTE),
        nodesSnapshot: snapshot([
          { uuid: 'n1', name: 'DE 01', trafficUsedBytes: 1000, usersOnline: 3, isConnected: true, countryCode: 'DE' },
        ]),
        memoryUsed: 1_000n,
        memoryTotal: 4_000n,
        cpuCores: 4,
      },
      {
        createdAt: new Date(NOW - 2 * MINUTE),
        nodesSnapshot: snapshot([
          { uuid: 'n1', name: 'DE 01', trafficUsedBytes: 5000, usersOnline: 4, isConnected: true, countryCode: 'DE' },
        ]),
        memoryUsed: 2_000n,
        memoryTotal: 4_000n,
        cpuCores: 4,
      },
    ]);

    const trend = await service.getNodeUsageTrend('24h');

    assert.equal(trend.range, '24h');
    assert.equal(trend.bucketMinutes, 5);
    assert.equal(trend.sampleCount, 2);
    const node = trend.nodes[0];
    assert.equal(node?.uuid, 'n1');
    assert.equal(node?.usedBytes, 5000);
    assert.equal(node?.deltaBytes, 4000);
    assert.equal(node?.resetInWindow, false);
    // The memory columns are BigInt in the database and JSON cannot hold one.
    assert.ok(trend.points.some((point) => point.memoryUsedBytes === 2000));
    assert.ok(trend.points.some((point) => point.memoryTotalBytes === 4000));
  });

  it('calls a falling counter a reset, not a negative spend', async () => {
    const service = collectorOver([
      {
        createdAt: new Date(NOW - 12 * MINUTE),
        nodesSnapshot: snapshot([{ uuid: 'n1', name: 'DE 01', trafficUsedBytes: 9000, usersOnline: 0, isConnected: true, countryCode: '' }]),
        memoryUsed: null,
        memoryTotal: null,
        cpuCores: null,
      },
      {
        createdAt: new Date(NOW - 2 * MINUTE),
        nodesSnapshot: snapshot([{ uuid: 'n1', name: 'DE 01', trafficUsedBytes: 10, usersOnline: 1, isConnected: true, countryCode: '' }]),
        memoryUsed: null,
        memoryTotal: null,
        cpuCores: null,
      },
    ]);

    const trend = await service.getNodeUsageTrend('24h');

    assert.equal(trend.nodes[0]?.resetInWindow, true);
    assert.equal(trend.nodes[0]?.deltaBytes, null);
    assert.equal(trend.nodes[0]?.usedBytes, 10);
  });

  it('leaves a bucket empty when the node list could not be read instead of borrowing a neighbour', async () => {
    const service = collectorOver([
      {
        createdAt: new Date(NOW - 12 * MINUTE),
        nodesSnapshot: snapshot([{ uuid: 'n1', name: 'DE 01', trafficUsedBytes: 1000, usersOnline: 0, isConnected: true, countryCode: '' }]),
        memoryUsed: 1_000n,
        memoryTotal: 2_000n,
        cpuCores: 2,
      },
      {
        // The read failed: the collector stores JSON null, not `[]`.
        createdAt: new Date(NOW - 2 * MINUTE),
        nodesSnapshot: null,
        memoryUsed: 1_500n,
        memoryTotal: 2_000n,
        cpuCores: 2,
      },
    ]);

    const trend = await service.getNodeUsageTrend('24h');

    const node = trend.nodes[0];
    assert.equal(node?.usedBytes, 1000);
    // `.at()` needs ES2022 in the test tsconfig; index the tail directly instead.
    const values = node?.values ?? [];
    assert.equal(values[values.length - 1], null);
    // The panel's own memory reading still arrived — it is a different probe.
    assert.ok(trend.points.some((point) => point.memoryUsedBytes === 1500));
  });

  it('answers no samples honestly, rather than a flat line at zero', async () => {
    const service = collectorOver([]);

    const trend = await service.getNodeUsageTrend('7d');

    assert.equal(trend.sampleCount, 0);
    assert.deepStrictEqual(trend.nodes, []);
    assert.ok(trend.points.length > 0);
    assert.equal(trend.points[0]?.memoryUsedBytes, null);
  });
});

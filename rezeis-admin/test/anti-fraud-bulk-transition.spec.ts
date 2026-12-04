import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { FraudSignalSeverity, FraudSignalStatus } from '@prisma/client';

import { PrismaService } from '../src/common/prisma/prisma.service';
import { SystemEventsService } from '../src/common/services/system-events.service';
import { BulkTransitionFraudSignalsDto } from '../src/modules/anti-fraud/dto/bulk-transition-fraud-signals.dto';
import { FraudDetectors } from '../src/modules/anti-fraud/detectors/fraud-detectors';
import { RemnawaveDetectors } from '../src/modules/anti-fraud/detectors/remnawave-detectors';
import { SharingDetectors } from '../src/modules/anti-fraud/detectors/sharing-detectors';
import { SubscriptionUaDetectors } from '../src/modules/anti-fraud/detectors/subscription-ua-detectors';
import {
  AntiFraudService,
} from '../src/modules/anti-fraud/services/anti-fraud.service';
import {
  BULK_TRANSITION_MAX_IDS,
  type BulkTransitionFraudSignalsInput,
} from '../src/modules/anti-fraud/interfaces/fraud-signal.interface';
import { panelDevicesDouble } from './fixtures/anti-fraud-panel-clients';

/**
 * `transitionStatusBulk` — the write that makes a 4 823-row queue workable.
 *
 * The spec is written against the ONE thing that decides what a batch touches:
 * the `where` handed to `updateMany`. The Prisma double is a small, strict
 * predicate evaluator rather than a canned return value, because a mock that
 * answers `{ count: 3 }` regardless of its arguments would pass with a `where`
 * that matched the whole table — which is the exact accident the endpoint's
 * "ids, filter or all:true" rule exists to prevent. Unknown operators throw
 * instead of quietly matching everything.
 */

// ── A strict in-memory fraud_signal table ────────────────────────────────────

interface FraudRow {
  id: string;
  code: string;
  severity: FraudSignalSeverity;
  status: FraudSignalStatus;
  resolvedAt: Date | null;
  resolvedBy: string | null;
  resolutionNote: string | null;
}

const CUID = (suffix: string): string => `c${suffix.padEnd(24, '0').slice(0, 24)}`;

function row(over: Partial<FraudRow> = {}): FraudRow {
  return {
    id: CUID('1'),
    code: 'PROMO_ABUSE',
    severity: FraudSignalSeverity.MEDIUM,
    status: FraudSignalStatus.OPEN,
    resolvedAt: null,
    resolvedBy: null,
    resolutionNote: null,
    ...over,
  };
}

const SUPPORTED_OPERATORS = ['equals', 'not', 'in', 'notIn'];

function rowMatches(candidate: FraudRow, where: Record<string, unknown> = {}): boolean {
  for (const [field, condition] of Object.entries(where)) {
    if (condition === undefined) continue;
    if (!(field in candidate)) {
      throw new Error(`double: unknown fraud_signals column ${field}`);
    }
    const value = (candidate as unknown as Record<string, unknown>)[field];
    if (condition === null) {
      if (value !== null) return false;
      continue;
    }
    if (typeof condition === 'object') {
      const ops = condition as Record<string, unknown>;
      for (const op of Object.keys(ops)) {
        if (!SUPPORTED_OPERATORS.includes(op)) {
          throw new Error(`double: unsupported filter operator ${field}.${op}`);
        }
      }
      if ('equals' in ops && value !== ops['equals']) return false;
      if ('not' in ops && value === ops['not']) return false;
      if ('in' in ops && !(ops['in'] as unknown[]).includes(value)) return false;
      if ('notIn' in ops && (ops['notIn'] as unknown[]).includes(value)) return false;
      continue;
    }
    if (value !== condition) return false;
  }
  return true;
}

interface EmittedEvent {
  readonly type: string;
  readonly category: string;
  readonly severity: string;
  readonly message: string;
  readonly metadata: Record<string, unknown>;
}

interface Harness {
  readonly service: AntiFraudService;
  readonly rows: FraudRow[];
  readonly writes: Array<{ readonly where: Record<string, unknown>; readonly data: Record<string, unknown> }>;
  readonly counts: number;
  readonly events: EmittedEvent[];
}

function build(seed: readonly Partial<FraudRow>[]): Harness {
  const rows = seed.map(row);
  const writes: Harness['writes'] = [];
  const events: EmittedEvent[] = [];
  let counts = 0;

  const prisma = {
    fraudSignal: {
      count: (args: { where: Record<string, unknown> }) => {
        counts += 1;
        return Promise.resolve(rows.filter((r) => rowMatches(r, args.where)).length);
      },
      updateMany: (args: {
        where: Record<string, unknown>;
        data: Record<string, unknown>;
      }) => {
        const hits = rows.filter((r) => rowMatches(r, args.where));
        for (const hit of hits) Object.assign(hit, args.data);
        writes.push(args);
        return Promise.resolve({ count: hits.length });
      },
    },
  } as unknown as PrismaService;

  const record = (
    severity: string,
    args: readonly unknown[],
  ): void => {
    const [type, category, message, metadata] = args as [
      string,
      string,
      string,
      Record<string, unknown> | undefined,
    ];
    events.push({ type, category, severity, message, metadata: metadata ?? {} });
  };
  const systemEvents = {
    info: (...args: unknown[]) => record('INFO', args),
    warn: (...args: unknown[]) => record('WARNING', args),
    emit: () => undefined,
  } as unknown as SystemEventsService;

  const service = new AntiFraudService(
    prisma,
    {} as unknown as FraudDetectors,
    {} as unknown as RemnawaveDetectors,
    {} as unknown as SharingDetectors,
    {} as unknown as SubscriptionUaDetectors,
    panelDevicesDouble().client,
    systemEvents,
  );

  return {
    service,
    rows,
    writes,
    get counts() {
      return counts;
    },
    events,
  };
}

/** Types `OPEN`/arbitrary strings as the narrow target the method accepts. */
function asTarget(status: string): BulkTransitionFraudSignalsInput['status'] {
  return status as unknown as BulkTransitionFraudSignalsInput['status'];
}

const ADMIN = 'admin-7';

// ── The wire contract ───────────────────────────────────────────────────────

/**
 * The DTO is the first of the two guards (the service is the second), and its
 * job is to turn a malformed batch into a 400 that names the field. Checked
 * against the real `ValidationPipe` options — `whitelist` and
 * `forbidNonWhitelisted` — so a body that reaches the service is exactly the
 * body the DTO accepted.
 */
describe('BulkTransitionFraudSignalsDto', () => {
  async function errorsFor(body: Record<string, unknown>): Promise<string[]> {
    const dto = plainToInstance(BulkTransitionFraudSignalsDto, body);
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    return errors.map((error) => {
      const children = error.children ?? [];
      return children.length > 0
        ? `${error.property}.${children.map((child) => child.property).join(',')}`
        : error.property;
    });
  }

  it('accepts a well-formed batch', async () => {
    assert.deepEqual(
      await errorsFor({
        status: FraudSignalStatus.DISMISSED,
        note: 'sweep',
        ids: [CUID('1'), CUID('2')],
        filter: { status: FraudSignalStatus.OPEN, severity: FraudSignalSeverity.HIGH, code: 'PROMO_ABUSE' },
        all: true,
      }),
      [],
    );
  });

  it('refuses OPEN as a target status', async () => {
    assert.deepEqual(await errorsFor({ status: FraudSignalStatus.OPEN, all: true }), ['status']);
  });

  it('refuses an unknown target status', async () => {
    assert.deepEqual(await errorsFor({ status: 'REOPENED', all: true }), ['status']);
  });

  it('refuses an over-long note before it reaches the service', async () => {
    assert.deepEqual(
      await errorsFor({ status: FraudSignalStatus.RESOLVED, note: 'x'.repeat(1001) }),
      ['note'],
    );
  });

  it('refuses more ids than the hard limit', async () => {
    const ids = Array.from({ length: BULK_TRANSITION_MAX_IDS + 1 }, (_, i) => CUID(`z${i}`));
    assert.deepEqual(
      await errorsFor({ status: FraudSignalStatus.DISMISSED, ids }),
      ['ids'],
    );
  });

  it('refuses an id that is not a cuid', async () => {
    assert.deepEqual(
      await errorsFor({ status: FraudSignalStatus.DISMISSED, ids: ['signal-1'] }),
      ['ids'],
    );
  });

  it('rejects an invalid nested filter field', async () => {
    assert.deepEqual(
      await errorsFor({
        status: FraudSignalStatus.DISMISSED,
        filter: { severity: 'CRITICAL' },
      }),
      ['filter.severity'],
    );
  });

  it('rejects a non-boolean all', async () => {
    assert.deepEqual(
      await errorsFor({ status: FraudSignalStatus.DISMISSED, all: 'yes' }),
      ['all'],
    );
  });

  it('rejects an unknown property, because the global pipe forbids it', async () => {
    assert.deepEqual(
      await errorsFor({ status: FraudSignalStatus.DISMISSED, limit: 50 }),
      ['limit'],
    );
  });
});

// ── Selection ───────────────────────────────────────────────────────────────

describe('AntiFraudService.transitionStatusBulk — selection', () => {
  it('moves exactly the ids it was given and stamps the batch note', async () => {
    const target = CUID('2');
    const h = build([{ id: CUID('1') }, { id: target }, { id: CUID('3') }]);

    const result = await h.service.transitionStatusBulk({
      status: FraudSignalStatus.DISMISSED,
      note: 'batch sweep: promo abuse',
      adminId: ADMIN,
      ids: [target],
    });

    assert.deepEqual(result, { matched: 1, updated: 1 });
    const [first, second, third] = h.rows;
    assert.equal(first.status, FraudSignalStatus.OPEN, 'a row outside ids must not move');
    // Dismissal is a verdict about a detector rule, so it carries a resolution
    // instant and the operator's id — the same fields the accuracy report reads.
    assert.equal(second.status, FraudSignalStatus.DISMISSED);
    assert.ok(second.resolvedAt instanceof Date);
    assert.equal(second.resolvedBy, ADMIN);
    assert.equal(second.resolutionNote, 'batch sweep: promo abuse');
    assert.equal(third.status, FraudSignalStatus.OPEN);
    // One statement for the whole batch, not one per row.
    assert.equal(h.writes.length, 1, 'the batch must be a single updateMany');
    // The pre-write eligibility read and the write are the two statements.
    assert.equal(h.counts, 1);
  });

  it('acknowledging clears resolvedAt, like the single-row transition', async () => {
    const h = build([
      {
        id: CUID('4'),
        status: FraudSignalStatus.RESOLVED,
        resolvedAt: new Date('2026-01-01T00:00:00Z'),
        resolvedBy: 'someone',
      },
    ]);

    await h.service.transitionStatusBulk({
      status: FraudSignalStatus.ACKNOWLEDGED,
      note: null,
      adminId: ADMIN,
      ids: [CUID('4')],
    });

    assert.equal(h.rows[0].status, FraudSignalStatus.ACKNOWLEDGED);
    assert.equal(h.rows[0].resolvedAt, null);
    // ACKNOWLEDGED is not a verdict: the resolver is whoever owns the row now,
    // and the note is whatever they said (here, nothing).
    assert.equal(h.rows[0].resolvedBy, ADMIN);
    assert.equal(h.rows[0].resolutionNote, null);
  });

  it('selects by the same status/severity/code fields the list endpoint filters by', async () => {
    const h = build([
      { id: CUID('5'), code: 'SUBSCRIPTION_SHARING_HWID', severity: FraudSignalSeverity.HIGH },
      { id: CUID('6'), code: 'SUBSCRIPTION_SHARING_HWID', severity: FraudSignalSeverity.LOW },
      { id: CUID('7'), code: 'PROMO_ABUSE', severity: FraudSignalSeverity.HIGH },
    ]);

    const result = await h.service.transitionStatusBulk({
      status: FraudSignalStatus.RESOLVED,
      note: null,
      adminId: ADMIN,
      filter: { code: 'SUBSCRIPTION_SHARING_HWID', severity: FraudSignalSeverity.HIGH },
    });

    assert.deepEqual(result, { matched: 1, updated: 1 });
    assert.equal(h.rows[0].status, FraudSignalStatus.RESOLVED);
    assert.equal(h.rows[1].status, FraudSignalStatus.OPEN);
    assert.equal(h.rows[2].status, FraudSignalStatus.OPEN);
  });

  it('treats a filter status as the CURRENT status, intersected with the target exclusion', async () => {
    const h = build([
      { id: CUID('8'), status: FraudSignalStatus.OPEN },
      { id: CUID('9'), status: FraudSignalStatus.ACKNOWLEDGED },
    ]);

    const result = await h.service.transitionStatusBulk({
      status: FraudSignalStatus.DISMISSED,
      note: null,
      adminId: ADMIN,
      filter: { status: FraudSignalStatus.OPEN },
    });

    assert.deepEqual(result, { matched: 1, updated: 1 });
    assert.equal(h.rows[0].status, FraudSignalStatus.DISMISSED);
    assert.equal(h.rows[1].status, FraudSignalStatus.ACKNOWLEDGED);
  });

  it('lets all:true mean every signal when the filter is empty', async () => {
    const h = build([{ id: CUID('a') }, { id: CUID('b') }, { id: CUID('c') }]);

    const result = await h.service.transitionStatusBulk({
      status: FraudSignalStatus.DISMISSED,
      note: 'clear legacy backlog',
      adminId: ADMIN,
      filter: {},
      all: true,
    });

    assert.deepEqual(result, { matched: 3, updated: 3 });
    assert.ok(h.rows.every((r) => r.status === FraudSignalStatus.DISMISSED));
  });

  it('intersects a stale id selection with the filter instead of widening it', async () => {
    const h = build([
      { id: CUID('d'), code: 'PROMO_ABUSE' },
      { id: CUID('e'), code: 'RAPID_CHURN' },
    ]);

    // The page still holds the id of a row the operator's filter no longer
    // shows. It must not be dragged into the batch the dialog described.
    const result = await h.service.transitionStatusBulk({
      status: FraudSignalStatus.DISMISSED,
      note: null,
      adminId: ADMIN,
      ids: [CUID('d'), CUID('e')],
      filter: { code: 'PROMO_ABUSE' },
    });

    assert.deepEqual(result, { matched: 1, updated: 1 });
    assert.equal(h.rows[0].status, FraudSignalStatus.DISMISSED);
    assert.equal(h.rows[1].status, FraudSignalStatus.OPEN);
  });

  it('does not re-touch a row already in the target status', async () => {
    const settled = new Date('2026-02-02T00:00:00Z');
    const h = build([
      { id: CUID('f'), code: 'PROMO_ABUSE', status: FraudSignalStatus.RESOLVED, resolvedAt: settled },
      { id: CUID('g'), code: 'PROMO_ABUSE', status: FraudSignalStatus.OPEN },
    ]);

    const result = await h.service.transitionStatusBulk({
      status: FraudSignalStatus.RESOLVED,
      note: 'same verdict twice',
      adminId: ADMIN,
      filter: { code: 'PROMO_ABUSE' },
    });

    // Only the OPEN row is work. The already-resolved row keeps its original
    // resolution instant and note — re-stamping it would rewrite history.
    assert.deepEqual(result, { matched: 1, updated: 1 });
    assert.equal(h.rows[0].resolvedAt, settled);
    assert.equal(h.rows[0].resolutionNote, null);
    assert.equal(h.rows[1].status, FraudSignalStatus.RESOLVED);
  });
});

// ── Refusals ────────────────────────────────────────────────────────────────

describe('AntiFraudService.transitionStatusBulk — refusals', () => {
  it('refuses OPEN as a target, exactly like the single-row transition', async () => {
    const h = build([{ id: CUID('h') }]);
    await assert.rejects(
      h.service.transitionStatusBulk({
        status: asTarget('OPEN'),
        note: null,
        adminId: ADMIN,
        all: true,
      }),
      /OPEN/,
    );
    assert.equal(h.writes.length, 0);
    assert.equal(h.rows[0].status, FraudSignalStatus.OPEN);
  });

  it('refuses a request that names no selection at all', async () => {
    const h = build([{ id: CUID('i') }]);
    await assert.rejects(
      h.service.transitionStatusBulk({
        status: FraudSignalStatus.DISMISSED,
        note: null,
        adminId: ADMIN,
      }),
      /empty bulk selection/,
    );
    assert.equal(h.writes.length, 0, 'nothing may be written on a refused selection');
  });

  it('treats an empty filter without all:true as no selection', async () => {
    const h = build([{ id: CUID('j') }]);
    await assert.rejects(
      h.service.transitionStatusBulk({
        status: FraudSignalStatus.DISMISSED,
        note: null,
        adminId: ADMIN,
        filter: {},
      }),
      /empty bulk selection/,
    );
    assert.equal(h.writes.length, 0);
  });

  it('refuses more explicit ids than the hard limit', async () => {
    const h = build([{ id: CUID('k') }]);
    const tooMany = Array.from({ length: BULK_TRANSITION_MAX_IDS + 1 }, (_, i) =>
      CUID(`x${i}`),
    );
    await assert.rejects(
      h.service.transitionStatusBulk({
        status: FraudSignalStatus.ACKNOWLEDGED,
        note: null,
        adminId: ADMIN,
        ids: tooMany,
      }),
      new RegExp(String(BULK_TRANSITION_MAX_IDS)),
    );
    assert.equal(h.writes.length, 0);
  });
});

// ── One event, not one card per row ─────────────────────────────────────────

/**
 * `fraud.signal_transitioned` picks its Telegram topic from `category` and is
 * rendered as one operator card. 4 823 of them for one decision would bury the
 * channel — and the event is the only audit trail for a write that, unlike the
 * single-row path, has no per-row story to tell the operator.
 */
describe('AntiFraudService.transitionStatusBulk — the event', () => {
  it('emits exactly one FRAUD event carrying the batch shape', async () => {
    const h = build([
      { id: CUID('m') },
      { id: CUID('n') },
      { id: CUID('o') },
    ]);

    await h.service.transitionStatusBulk({
      status: FraudSignalStatus.DISMISSED,
      note: null,
      adminId: ADMIN,
      filter: { code: 'PROMO_ABUSE', status: FraudSignalStatus.OPEN },
    });

    assert.equal(h.events.length, 1, 'one batch, one card');
    const [emitted] = h.events;
    assert.equal(emitted.type, 'fraud.signal_transitioned');
    assert.equal(emitted.category, 'FRAUD', 'SYSTEM would file the card under backups');
    assert.deepEqual(emitted.metadata, {
      bulk: true,
      count: 3,
      status: FraudSignalStatus.DISMISSED,
      filter: { code: 'PROMO_ABUSE', status: FraudSignalStatus.OPEN },
      ids: null,
      adminId: ADMIN,
    });
  });

  it('reports how many ids were named when the batch was id-selected', async () => {
    const h = build([{ id: CUID('p') }, { id: CUID('q') }]);

    await h.service.transitionStatusBulk({
      status: FraudSignalStatus.ACKNOWLEDGED,
      note: null,
      adminId: ADMIN,
      ids: [CUID('p'), CUID('q')],
    });

    assert.equal(h.events.length, 1);
    assert.equal(h.events[0].metadata['ids'], 2);
    assert.equal(h.events[0].metadata['filter'], null);
    assert.equal(h.events[0].metadata['count'], 2);
  });

  it('still emits for a batch that changed nothing, so a no-op is visible', async () => {
    const h = build([
      { id: CUID('r'), status: FraudSignalStatus.DISMISSED, resolvedAt: new Date() },
    ]);

    const result = await h.service.transitionStatusBulk({
      status: FraudSignalStatus.DISMISSED,
      note: null,
      adminId: ADMIN,
      all: true,
    });

    assert.deepEqual(result, { matched: 0, updated: 0 });
    assert.equal(h.events.length, 1);
    assert.equal(h.events[0].metadata['count'], 0);
  });
});

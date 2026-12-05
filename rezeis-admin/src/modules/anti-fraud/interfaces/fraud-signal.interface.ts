import { FraudSignalSeverity, FraudSignalStatus } from '@prisma/client';

/**
 * Public projection of a `FraudSignal` row exposed to the admin UI.
 *
 * The shape stays intentionally close to the Prisma record so the UI can
 * read history, sort by score, and render resolution metadata without
 * extra round-trips. JSON `metadata` keeps the detector-specific payload
 * (counts, thresholds, time bucket).
 */
export interface FraudSignalInterface {
  readonly id: string;
  readonly code: string;
  readonly severity: FraudSignalSeverity;
  readonly status: FraudSignalStatus;
  readonly title: string;
  readonly description: string;
  readonly score: number;
  readonly confidence: number;
  readonly affectedUserIds: readonly string[];
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly lastAction: string;
  readonly detectedAt: string;
  readonly resolvedAt: string | null;
  readonly resolvedBy: string | null;
  readonly resolutionNote: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Detector output. Each anti-fraud detector runs and returns zero or more
 * candidate signals; the `AntiFraudOrchestrator` upserts them into the
 * database keyed by `(code, fingerprint)`.
 */
export interface FraudSignalCandidate {
  readonly code: string;
  /**
   * Detector-defined deduplication fingerprint. The orchestrator uses
   * `(code, fingerprint)` as the upsert key while the matching open
   * signal exists. Empty string means "always create a new row".
   */
  readonly fingerprint: string;
  readonly severity: FraudSignalSeverity;
  readonly title: string;
  readonly description: string;
  readonly score: number;
  readonly confidence: number;
  readonly affectedUserIds: readonly string[];
  readonly metadata: Readonly<Record<string, unknown>>;
}

/**
 * Action taken automatically when a candidate is upserted.
 *
 * `freeze_subscription` used to sit in this union and nowhere else: no
 * executor, no field on `Subscription`, no status to put a row into — a
 * promise in a type that the product could not keep. Removed rather than
 * implemented because a freeze is a product decision (what the customer
 * sees, how it ends, whether the days still count), and a type is not the
 * place to park that. The actions the orchestrator does run are `notify`
 * and `block_user`.
 */
export type FraudSignalAction = 'none' | 'notify' | 'block_user';

/** Listing query for the admin UI. */
export interface ListFraudSignalsQuery {
  readonly status?: FraudSignalStatus;
  readonly severity?: FraudSignalSeverity;
  readonly code?: string;
  readonly limit: number;
  readonly cursor: string | null;
}

export interface ListFraudSignalsResult {
  readonly items: readonly FraudSignalInterface[];
  readonly nextCursor: string | null;
}

/**
 * The selection a bulk transition may act on, mirroring the fields
 * `GET /admin/fraud/signals` filters by.
 *
 * Deliberately the SAME three fields and no others: an operator selects "all
 * OPEN SUBSCRIPTION_SHARING_HWID signals" on the queue they can see, and the
 * batch they then act on has to be that same set. A filter surface that offered
 * more (or fewer) fields than the list endpoint would make the confirmation
 * dialog's "all N signals matching this filter" a claim nobody can check.
 *
 * Every field is optional; an ABSENT filter object is not the same as an empty
 * one — see `transitionStatusBulk`, which refuses an empty selection unless the
 * caller also passes `all: true`.
 */
export interface FraudSignalBulkFilter {
  readonly status?: FraudSignalStatus;
  readonly severity?: FraudSignalSeverity;
  readonly code?: string;
}

/**
 * Hard ceiling on the explicit `ids` a single bulk transition may name.
 *
 * Not a pagination limit — it is the point where "I selected a batch" stops
 * being true. Above it the operator is asking for the whole backlog, and that
 * request belongs on a filter (which is one `updateMany` regardless of size)
 * where the confirmation dialog can state the number they actually saw.
 */
export const BULK_TRANSITION_MAX_IDS = 5000;

/**
 * Input for `AntiFraudService.transitionStatusBulk`.
 *
 * `OPEN` is not a member of `status`, so "transition everything back to OPEN"
 * is unrepresentable rather than merely rejected at runtime. The service keeps
 * the runtime guard anyway: DTOs are not the only caller, and the single-row
 * `transitionStatus` has had that check since the beginning.
 */
export interface BulkTransitionFraudSignalsInput {
  readonly status: Exclude<FraudSignalStatus, 'OPEN'>;
  readonly note: string | null;
  readonly adminId: string;
  /** Explicit rows. Narrows the selection; never widens it. */
  readonly ids?: readonly string[];
  /** Selection by the same fields the list endpoint filters by. */
  readonly filter?: FraudSignalBulkFilter;
  /**
   * Explicit licence for an EMPTY filter: "every signal", which is what the
   * 4 823-row backlog actually needs. Required because a request that forgot
   * to send its selection must not silently select the whole table.
   */
  readonly all?: boolean;
}

/**
 * What the bulk write did.
 *
 * `matched` is the eligibility count (`selection AND status <> target`) read
 * just before the write, and `updated` is what the database reported changing.
 * They differ only under concurrent writes, and both are returned so the UI can
 * tell "0 matched" (the filter is empty) from "0 updated" (somebody else moved
 * them first) instead of showing one indistinguishable zero.
 */
export interface BulkTransitionFraudSignalsResult {
  readonly matched: number;
  readonly updated: number;
}

/** One day of the severity-segmented trend chart. */
export interface FraudTrendPoint {
  readonly date: string;
  readonly high: number;
  readonly medium: number;
  readonly low: number;
}

/** A top sharing offender row derived from open sharing signals. */
export interface FraudSharingOffender {
  readonly signalId: string;
  readonly code: string;
  readonly severity: FraudSignalSeverity;
  readonly kind: 'hwid_overage' | 'ip_sharing';
  readonly count: number;
  readonly deviceLimit: number;
  readonly remnawaveUuid: string | null;
  readonly affectedUserIds: readonly string[];
  readonly telegramId: string | null;
  readonly score: number;
}

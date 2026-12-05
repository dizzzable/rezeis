import { Injectable, Logger, Optional } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { Inject } from '@nestjs/common';
import { ConfigType } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { Prisma, SubscriptionStatus } from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { remnawaveConfig } from '../../../common/config/remnawave.config';
import { ProfileSyncQueueService } from '../../profile-sync/profile-sync-queue.service';
import {
  findSecondProfile,
  secondProfileCandidateOf,
  type SecondProfileOwner,
} from '../../profile-sync/second-profile-ownership.util';
import { patchSnapshotNumeric } from '../../subscriptions/services/plan-inherited-limits.util';
import { isNumericPanelIdentity } from './panel-user-address';
import {
  EVENT_TYPES,
  SystemEventsService,
  type SystemEventCategory,
  type SystemEventSeverity,
} from '../../../common/services/system-events.service';
import { planNameFromSnapshot } from '../../../common/utils/plan-snapshot.util';
import { UserNotificationsService } from '../../notifications/services/user-notifications.service';
import {
  claimFirstTraffic,
  connectEvidenceOf,
  firstTrafficEventDue,
  recordCheck,
  recordConnectEvidence,
  type ConnectEvidence,
} from '../../connect-signal/connect-evidence.util';
import { decodePanelUserTraffic, RemnawaveApiService } from './remnawave-api.service';
import { SubscriptionNoticePayloadService } from './subscription-notice-payload.service';
import { panelExpiryToLocal, withLocalOpenEndKept } from './panel-expiry';
import {
  finishTermModelReadback,
  IN_TERM_MODEL,
  judgeTermModelReadback,
  OUTSIDE_TERM_MODEL,
  withoutWithheldReadbackFields,
  type TermModelReadbackVerdict,
} from './term-model-readback';
import { toPanelTrafficLimitBytes } from '../utils/panel-limit-wire.util';
import { panelTrafficLimitToGb } from '../utils/panel-traffic-limit.util';
import { readRemnawaveProfileFacts, stampRemnawaveProfileFacts } from '../utils/remnawave-profile-facts.util';
import { SECOND_PART_EVENT_MAP, secondPartReportVerdict, secondPartTrafficFacts } from '../utils/second-part-report.util';
import { SECOND_PART_LIMITED_NOTICE_TYPE } from '../../notifications/catalog/default-templates.catalog';
import { type PlanSecondPart, readPlanSecondPart } from '../../plans/utils/plan-second-part.util';
import { autopayGraceEndRange } from '../../autopay-grace/autopay-grace.util';

/**
 * What a traffic report about the second part reads of its subscription: the
 * notice's facts (`SubscriptionNoticePayloadService.SELECT`), the card's
 * customer, and the part and its limit as they are now.
 */
const SECOND_PART_REPORT_SELECT = {
  ...SubscriptionNoticePayloadService.SELECT,
  status: true,
  secondPart: true,
  secondTrafficLimit: true,
  user: { select: { id: true, telegramId: true, name: true, username: true } },
} satisfies Prisma.SubscriptionSelect;

/**
 * How long a «Трафик второй части закончился» stands for its crossing: the
 * notice's own push lives this long (`PUSH_TTL_BY_TYPE`), and a `user.limited`
 * about the same part inside it — with no traffic reset since — is the same
 * report delivered twice.
 */
const SECOND_PART_NOTICE_REPEAT_MS = 60 * 60 * 1000;

/** Whether a notice's payload is about this subscription. */
function payloadNamesSubscription(payload: unknown, subscriptionId: string): boolean {
  return (
    payload !== null &&
    typeof payload === 'object' &&
    !Array.isArray(payload) &&
    (payload as Record<string, unknown>)['subscriptionId'] === subscriptionId
  );
}


/**
 * How long a first-connection card may hold the webhook open waiting for the
 * panel's traffic counter. See `readPanelUsageBounded` for why this is not the
 * shared 45-second outbound timeout.
 */
const PANEL_USAGE_READ_TIMEOUT_MS = 3_000;

/**
 * Curated map of Remnawave panel webhook event names → forwarded system events.
 *
 * Only names present here are turned into Telegram cards (audit log + realtime
 * too). Everything else (e.g. the chatty `user.online`, or our own
 * `user.created`/`updated`/`deleted` which we already emit ourselves) is stored
 * in the activity feed only — keeping the firehose quiet by default.
 *
 * Keys are the lowercased panel event name. Both the dotted (`node.offline`)
 * and underscore (`node_offline`) spellings are normalized to the dotted form
 * before lookup, so either wire format matches.
 */
const REMNAWAVE_WEBHOOK_EVENT_MAP: Record<
  string,
  { readonly type: string; readonly category: SystemEventCategory; readonly severity: SystemEventSeverity }
> = {
  // User lifecycle
  'user.first_connected': { type: EVENT_TYPES.REMNAWAVE_USER_FIRST_CONNECTED, category: 'REMNAWAVE', severity: 'INFO' },
  'user.expired': { type: EVENT_TYPES.REMNAWAVE_USER_EXPIRED, category: 'REMNAWAVE', severity: 'WARNING' },
  'user.limited': { type: EVENT_TYPES.REMNAWAVE_USER_LIMITED, category: 'REMNAWAVE', severity: 'WARNING' },
  'user.enabled': { type: EVENT_TYPES.REMNAWAVE_USER_ENABLED, category: 'REMNAWAVE', severity: 'INFO' },
  'user.disabled': { type: EVENT_TYPES.REMNAWAVE_USER_DISABLED, category: 'REMNAWAVE', severity: 'WARNING' },
  'user.traffic_reset': { type: EVENT_TYPES.REMNAWAVE_USER_TRAFFIC_RESET, category: 'REMNAWAVE', severity: 'INFO' },
  // Expiry warnings. Every panel rezeis serves (3.x) raises ONE name for all
  // of them, `user.expiration`, at each of the hours the operator configured
  // in Remnawave (`GET /api/system/configuration` →
  // `notifications.expirationNotifications`), and says which one fired in the
  // envelope's `meta.expiration` (see `extractEventMetadata`). Without the key
  // below an expire-soon event produced no audit entry, no realtime card, no
  // Telegram message and no outbound webhook.
  //
  // The four discrete names 2.7.4 raised instead (`user.expires_in_72_hours`,
  // `…_48_hours`, `…_24_hours`, `user.expired_24_hours_ago`) are not mapped:
  // no supported panel sends them. One that arrives anyway is stored in the
  // Activity Feed like any other unmapped event.
  'user.expiration': { type: EVENT_TYPES.REMNAWAVE_USER_EXPIRE_SOON, category: 'REMNAWAVE', severity: 'INFO' },
  // NOT in any supported panel's `event` enum — no Remnawave panel raises this.
  // Kept purely as a defensive alias for relays/proxies that normalize the
  // name themselves: an unused key costs one property lookup, whereas deleting
  // it would silently drop such events for zero benefit. Do not read it as
  // evidence that some panel sends it.
  'user.expire_soon': { type: EVENT_TYPES.REMNAWAVE_USER_EXPIRE_SOON, category: 'REMNAWAVE', severity: 'INFO' },
  'user.bandwidth_usage_threshold_reached': { type: EVENT_TYPES.REMNAWAVE_BANDWIDTH_THRESHOLD, category: 'REMNAWAVE', severity: 'WARNING' },
  // Node / infrastructure
  'node.connection_lost': { type: EVENT_TYPES.NODE_CONNECTION_LOST, category: 'NODE', severity: 'WARNING' },
  'node.offline': { type: EVENT_TYPES.NODE_CONNECTION_LOST, category: 'NODE', severity: 'WARNING' },
  'node.connection_restored': { type: EVENT_TYPES.NODE_CONNECTION_RESTORED, category: 'NODE', severity: 'INFO' },
  'node.online': { type: EVENT_TYPES.NODE_CONNECTION_RESTORED, category: 'NODE', severity: 'INFO' },
  'node.created': { type: EVENT_TYPES.NODE_CREATED, category: 'NODE', severity: 'INFO' },
  'node.modified': { type: EVENT_TYPES.NODE_MODIFIED, category: 'NODE', severity: 'INFO' },
  'node.enabled': { type: EVENT_TYPES.NODE_ENABLED, category: 'NODE', severity: 'INFO' },
  'node.disabled': { type: EVENT_TYPES.NODE_DISABLED, category: 'NODE', severity: 'WARNING' },
  'node.traffic_notify': { type: EVENT_TYPES.NODE_TRAFFIC_NOTIFY, category: 'NODE', severity: 'WARNING' },
  // Service. REMNAWAVE, not NODE: it is a fact about the panel itself, its
  // constant sits in the Remnawave block of `EVENT_TYPES`, and the operator's
  // tick-box lives under «Remnawave» — while the card went to the NODE topic.
  'service.panel_started': { type: EVENT_TYPES.REMNAWAVE_PANEL_STARTED, category: 'REMNAWAVE', severity: 'INFO' },
  // The panel's SECOND DOOR, and its credentials (D6). A failed login and a
  // minted/revoked API token are security facts an operator has to hear about
  // immediately; a successful login is the ordinary case but the audit trail
  // is worth having. All four reach the bus, the feed and the audit log; the
  // firehose is bounded by the operator's own tick-boxes.
  'service.login_attempt_failed': { type: EVENT_TYPES.REMNAWAVE_PANEL_LOGIN_FAILED, category: 'REMNAWAVE', severity: 'WARNING' },
  'service.login_attempt_success': { type: EVENT_TYPES.REMNAWAVE_PANEL_LOGIN_SUCCESS, category: 'REMNAWAVE', severity: 'INFO' },
  'service.api_token_created': { type: EVENT_TYPES.REMNAWAVE_API_TOKEN_CREATED, category: 'REMNAWAVE', severity: 'WARNING' },
  'service.api_token_deleted': { type: EVENT_TYPES.REMNAWAVE_API_TOKEN_DELETED, category: 'REMNAWAVE', severity: 'WARNING' },
  'service.subpage_config_changed': { type: EVENT_TYPES.REMNAWAVE_SUBPAGE_CONFIG_CHANGED, category: 'REMNAWAVE', severity: 'INFO' },
  // D6 — a node that is GONE. Not `node.disabled`: the billing line that names
  // it survives, every host pointed at it reaches nothing, and until now only
  // the raw feed knew.
  'node.deleted': { type: EVENT_TYPES.NODE_DELETED, category: 'NODE', severity: 'WARNING' },
  // D6 — the panel's own per-node billing reminders. An OVERDUE one is the
  // panel saying the node is about to be cut off for non-payment.
  'crm.infra_billing_node_payment_in_7_days': { type: EVENT_TYPES.CRM_INFRA_BILLING_NODE_PAYMENT_IN_7_DAYS, category: 'PAYMENT', severity: 'INFO' },
  'crm.infra_billing_node_payment_in_48hrs': { type: EVENT_TYPES.CRM_INFRA_BILLING_NODE_PAYMENT_IN_48HRS, category: 'PAYMENT', severity: 'INFO' },
  'crm.infra_billing_node_payment_in_24hrs': { type: EVENT_TYPES.CRM_INFRA_BILLING_NODE_PAYMENT_IN_24HRS, category: 'PAYMENT', severity: 'WARNING' },
  'crm.infra_billing_node_payment_due_today': { type: EVENT_TYPES.CRM_INFRA_BILLING_NODE_PAYMENT_DUE_TODAY, category: 'PAYMENT', severity: 'WARNING' },
  'crm.infra_billing_node_payment_overdue_24hrs': { type: EVENT_TYPES.CRM_INFRA_BILLING_NODE_PAYMENT_OVERDUE_24HRS, category: 'PAYMENT', severity: 'WARNING' },
  'crm.infra_billing_node_payment_overdue_48hrs': { type: EVENT_TYPES.CRM_INFRA_BILLING_NODE_PAYMENT_OVERDUE_48HRS, category: 'PAYMENT', severity: 'WARNING' },
  'crm.infra_billing_node_payment_overdue_7_days': { type: EVENT_TYPES.CRM_INFRA_BILLING_NODE_PAYMENT_OVERDUE_7_DAYS, category: 'PAYMENT', severity: 'WARNING' },
  // D6 — hardware devices attached to / detached from a profile, and the
  // torrent blocker's reports. Both are facts an operator acts on, not noise.
  'user_hwid_devices.added': { type: EVENT_TYPES.USER_HWID_DEVICE_ADDED, category: 'DEVICE', severity: 'INFO' },
  'user_hwid_devices.deleted': { type: EVENT_TYPES.USER_HWID_DEVICE_DELETED, category: 'DEVICE', severity: 'INFO' },
  'torrent_blocker.report': { type: EVENT_TYPES.TORRENT_BLOCKER_REPORT, category: 'FRAUD', severity: 'WARNING' },
};

/**
 * The forwarded `user.*` events that report a ONE-OFF FACT, and are forwarded
 * however late they arrive: a first connection happened, a counter was reset.
 *
 * Every other forwarded `user.*` event reports the subscription's STATE at the
 * moment the panel stamped it — expired, limited, switched on or off, expiring
 * soon, running out of traffic — and a state the panel's own push has since
 * replaced is not news: see `EventReconcileOutcome.stale`.
 */
const FORWARDED_WHATEVER_ITS_AGE: ReadonlySet<string> = new Set(['user.first_connected', 'user.traffic_reset']);

/**
 * The forwarded `user.*` events whose whole meaning is the profile's DATE: it
 * ended, it ends soon. A subscription with no end refuses that date
 * (`withLocalOpenEndKept`), and with it the report: a customer who bought a
 * plan for ever is not told «Подписка закончилась — Продлить».
 */
const DATE_REPORTS: ReadonlySet<string> = new Set(['user.expired', 'user.expiration', 'user.expire_soon']);

/**
 * What the reconcile made of one `user.*` event, for everything that follows
 * it in `handleEvent`.
 */
interface EventReconcileOutcome {
  /**
   * The event named subscriptions and reached none of them, so a state report
   * is not forwarded. A row is not reached when:
   *  - it is in the durable term model and the panel's own last push outranks
   *    the event (`panelPushOutranksRead`): neither its status nor its expiry
   *    was taken. Its card, its automations and its outbound webhook would
   *    announce a state rezeis has already replaced — «истекла» to a customer
   *    who has just renewed. So when a traffic reset of ours landed after it
   *    (`trafficResetOutranksStatus`, the operator's «Сбросить»): its status
   *    was not taken — «трафик закончился» about a counter already zeroed;
   *  - it has no end date and the event is a date report (`DATE_REPORTS`)
   *    stating a date: it took neither.
   * False whenever some row took the event, and whenever it named no row.
   */
  readonly reachedNoRow: boolean;
}

const NOTHING_WITHHELD: EventReconcileOutcome = { reachedNoRow: false };

/** What `reconcileRowsInTermModel` did with the rows in the model an event named. */
interface TermModelRowsOutcome {
  /** How many rows in the model the event named. */
  readonly rows: number;
  /** How many it wrote a status or an expiry to. */
  readonly written: number;
  /** How many took the event as news (see `EventReconcileOutcome.reachedNoRow`). */
  readonly reached: number;
  /** The rows that did not take the status the event stated: no notice for them. */
  readonly statusWithheld: ReadonlySet<string>;
}

const NO_ROWS_IN_MODEL: TermModelRowsOutcome = { rows: 0, written: 0, reached: 0, statusWithheld: new Set() };

/**
 * Whether the traffic Remnawave reports used is at or over the row's OWN
 * limit — the column, add-ons included, in the bytes a push would send.
 * Unlimited (`0` on the wire) and an unreported counter prove nothing.
 */
function trafficAtOrOverOwnLimit(usedTrafficBytes: number | null, trafficLimitGb: number | null): boolean {
  const limitBytes = toPanelTrafficLimitBytes(trafficLimitGb);
  return usedTrafficBytes !== null && limitBytes > 0 && usedTrafficBytes >= limitBytes;
}

/**
 * Maps a Remnawave panel user `status` string onto the local
 * `SubscriptionStatus` enum. Unknown / absent statuses yield `undefined`
 * (the caller then keeps the existing status or derives it from the event).
 * `DELETED` is local-only and never set from the panel.
 */
interface LocalUserContext {
  readonly user: { readonly id: string; readonly telegramId: bigint | null; readonly name: string; readonly username: string | null };
  readonly subscription: {
    readonly id: string;
    readonly status: SubscriptionStatus;
    readonly trafficLimit: number | null;
    readonly deviceLimit: number;
    readonly expiresAt: Date | null;
    /** For the card's «🏷 План» line — the panel's own payload has no plan of ours. */
    readonly planSnapshot: unknown;
  } | null;
}

const PANEL_STATUS_MAP: Readonly<Record<string, SubscriptionStatus>> = {
  ACTIVE: SubscriptionStatus.ACTIVE,
  DISABLED: SubscriptionStatus.DISABLED,
  LIMITED: SubscriptionStatus.LIMITED,
  EXPIRED: SubscriptionStatus.EXPIRED,
};

/** Derive the subscription status from a user-lifecycle event name. */
function statusFromEventName(normalizedEvent: string): SubscriptionStatus | undefined {
  switch (normalizedEvent) {
    case 'user.expired':
      return SubscriptionStatus.EXPIRED;
    case 'user.limited':
      return SubscriptionStatus.LIMITED;
    case 'user.disabled':
      return SubscriptionStatus.DISABLED;
    case 'user.enabled':
      return SubscriptionStatus.ACTIVE;
    default:
      return undefined;
  }
}

/** Normalizes a panel event name to the lowercased dotted form used as a map key. */
function normalizeRemnawaveEventName(eventType: string): string {
  const lower = eventType.trim().toLowerCase();
  // Convert a leading `prefix_rest` to `prefix.rest` only when there's no dot
  // yet (some senders use `USER_EXPIRED` instead of `user.expired`).
  if (!lower.includes('.') && lower.includes('_')) {
    const idx = lower.indexOf('_');
    return `${lower.slice(0, idx)}.${lower.slice(idx + 1)}`;
  }
  return lower;
}

/**
 * The forwarded system event a raw panel event name resolves to, or `undefined`
 * when the event is stored in the feed only.
 *
 * Exported so the mapping — which panel events have an operator card, and under
 * which registered type (D6) — is testable without standing up the whole
 * webhook service and its database.
 */
export function forwardedWebhookEvent(
  eventType: string,
): { readonly type: string; readonly category: SystemEventCategory; readonly severity: SystemEventSeverity } | undefined {
  return REMNAWAVE_WEBHOOK_EVENT_MAP[normalizeRemnawaveEventName(eventType)];
}

/**
 * A panel id as it may appear in webhook JSON: decimal digits and nothing else.
 * No sign, no separators, no exponent — the very shape `isNumericPanelIdentity`
 * (`panel-user-address.ts`) uses to tell a stored 3.x id from a link no 3.x
 * panel issued (a 2.x-era uuid, `''`, imported junk). The identity minted below
 * is later classified by THAT predicate, so a string this one accepted but that
 * one would not (`-5`, `1e3`, `12.0`) would name a profile by a link no panel
 * answers to.
 */
const DECIMAL_PANEL_ID = /^\d+$/;

/**
 * Coerces a numeric panel id out of untrusted webhook JSON.
 *
 * A number OR a decimal string, because a webhook body is whatever the sender
 * serialized: a 3.x panel sends `id` as a JSON number, but a relay or queue hop
 * that round-trips the body through a string-typed store hands it back quoted,
 * and refusing those would take the identity away again for no reason.
 *
 * The digits-only test is doing the real work here.
 * `Number.parseInt('330f2b38-9c41-…')` answers `330` — a valid-LOOKING id that
 * belongs to a different customer — so a uuid-shaped string in the id slot has
 * to be REFUSED, never parsed. Testing the whole trimmed string first and only
 * then converting makes that impossible; it also rejects `''`, which `Number()`
 * would otherwise turn into `0`, i.e. into somebody's id.
 */
function readNumericPanelId(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!DECIMAL_PANEL_ID.test(trimmed)) return null;
  const parsed = Number(trimmed);
  // Past 2^53 the decimal text and the number stop agreeing, so the id we would
  // mint is not the id the panel sent.
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * The `where` that finds the local row a panel event is about.
 *
 * `remnawaveId` alone is not enough, and the gap is the mirror image of the one
 * `panelUserAddress` closes outbound. A profile created on 2.x keeps its uuid in
 * `remnawaveId` after the operator upgrades to 3.x — the panel's migration drops
 * the uuid, we do not — but from then on the panel's events carry only the
 * numeric `id`. Matching on `remnawaveId` alone would miss that row on every
 * event, silently, for the rest of its life.
 *
 * `remnawavePanelId` is the second recorded angle on the SAME identity, so
 * adding it widens the match without loosening it — this is not a fuzzy search.
 * The numeric arm is added only when the identity is entirely digits: without
 * that test `Number.parseInt('330f2b38-…')` yields `330`, a valid-looking id
 * belonging to somebody else.
 */
export function panelIdentityWhere(identity: string): Prisma.SubscriptionWhereInput {
  if (!isNumericPanelIdentity(identity)) return { remnawaveId: identity };
  const panelId = Number.parseInt(identity, 10);
  if (!Number.isSafeInteger(panelId)) return { remnawaveId: identity };
  return { OR: [{ remnawaveId: identity }, { remnawavePanelId: panelId }] };
}

/**
 * Reads the panel user's identity out of a webhook payload, in EXACTLY the form
 * `Subscription.remnawaveId` holds it on 3.x: the numeric `id`, in decimal.
 * Every consumer in this file compares the result against the subscription
 * through `panelIdentityWhere` (`reconcileSubscriptionFromEvent`'s
 * `updateMany`, `resolveLocalUserContext`'s `findFirst`, and through it the
 * first-connection panel read), so a value in any other shape names nobody and
 * each of them silently does nothing.
 *
 * Every panel rezeis serves keys a user on that `id`: 3.x deleted the user's
 * uuid column outright, and no payload from it carries a user uuid anywhere. A
 * `uuid` key beside the id is therefore not read — whatever still sends one is
 * named by its numeric id like every other payload, which `panelIdentityWhere`
 * also matches on `remnawavePanelId`, the number recorded for a row created on
 * 2.x. `userId` stands in only when `id` is not a usable id.
 *
 * When this read was `str('uuid') ?? str('userUuid')`, a 3.x payload satisfied
 * neither half of it, so the identity was simply never set and all three
 * consumers no-opped with no error and no log — an Activity Feed that filled
 * while nothing reconciled.
 */
function readWebhookPanelIdentity(payload: Record<string, unknown>): string | null {
  const data =
    payload['data'] !== null && typeof payload['data'] === 'object'
      ? (payload['data'] as Record<string, unknown>)
      : payload;
  const numericId = readNumericPanelId(data['id']) ?? readNumericPanelId(data['userId']);
  return numericId === null ? null : String(numericId);
}

/**
 * When the panel observed what this webhook reports: the envelope `timestamp`,
 * or the moment the event arrived when that is missing, unreadable, or later
 * than now (a panel clock running ahead must not date a check in the future).
 *
 * The envelope's time rather than the arrival's because Remnawave retries, and
 * anything relaying the body may too: a re-delivered "not connected" must not
 * refresh the verification clock as though the panel had just looked again.
 */
function webhookEventTime(payload: Record<string, unknown>, now: Date): Date {
  const raw = payload['timestamp'];
  if (typeof raw === 'string' && raw.length > 0) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime()) && parsed.getTime() <= now.getTime()) return parsed;
  }
  return now;
}

/** What one `user.*` webhook says about whether its profile ever connected. */
interface WebhookConnectReading {
  readonly evidence: ConnectEvidence;
  /** When the panel observed it — the verification time of a block-carrying event. */
  readonly eventAt: Date;
  /** The payload carried a traffic block this panel could read. */
  readonly hasBlock: boolean;
}

/**
 * Reads the connection evidence out of a user webhook.
 *
 * Every user event carries the whole user row in `data`, traffic block
 * included — so every one of them is a free look at the profile, not only
 * `user.first_connected`. Two event names say more than their block:
 *
 *   `user.first_connected`  connected, even with no block to read (at the
 *                           event's time then);
 *   `user.not_connected`    Remnawave's own "still not connected" — a
 *                           confirmation, never a source: it only ever moves
 *                           the verification clock of rows with no evidence.
 */
function webhookConnectReading(
  normalizedEvent: string,
  payload: Record<string, unknown>,
  now: Date,
): WebhookConnectReading {
  const data =
    payload['data'] !== null && typeof payload['data'] === 'object'
      ? (payload['data'] as Record<string, unknown>)
      : payload;
  const eventAt = webhookEventTime(payload, now);
  const block = decodePanelUserTraffic(data['userTraffic']);
  const hasBlock = block !== null;
  if (normalizedEvent === 'user.not_connected') {
    return { evidence: { kind: 'not_connected' }, eventAt, hasBlock };
  }
  const evidence = connectEvidenceOf(block, eventAt);
  if (normalizedEvent === 'user.first_connected' && evidence.kind !== 'connected') {
    return { evidence: { kind: 'connected', at: eventAt }, eventAt, hasBlock };
  }
  return { evidence, eventAt, hasBlock };
}

/**
 * Placeholder stored in place of any payload field that is not on the
 * allow-list below. We keep the key and drop the value (rather than deleting
 * the key) on purpose: an operator reading the Activity Feed then SEES that
 * the panel sent something we refused to store, which is the only cheap signal
 * that `WEBHOOK_PAYLOAD_ALLOWED_KEYS` has fallen behind the panel version.
 */
const REDACTED_VALUE = '[redacted]';

/**
 * Recursion guard for `redactToAllowedKeys`. Real panel payloads bottom out
 * around depth 5 (`data.node.system.stats.interface.rxTotal`); anything deeper
 * is malformed or hostile, so it is redacted rather than walked.
 */
const MAX_PAYLOAD_DEPTH = 12;

/**
 * Keys that MAY be persisted into `RemnawaveWebhookEvent.payload`.
 *
 * THE RULE. That column is not a private log: `getRecentEvents` ships the
 * stored payload verbatim to `GET /admin/remnawave/metrics/activity-feed`, so
 * whatever is in it is also in a browser response body, in devtools, and in
 * any HAR file an operator mails to support. Three classes of data must
 * therefore NEVER reach it:
 *
 *   1. Anything that authenticates a customer to the proxy — `vlessUuid`,
 *      `trojanPassword`, `ssPassword`, the device-binding `hwid`.
 *   2. Anything that IS a ready-made access path — `subscriptionUrl` and the
 *      `shortUuid` it is built from (the panel hands the full config, keys
 *      included, to whoever holds either), plus panel/provider secrets:
 *      `password` (the admin's, on service login-attempt events), `apiToken`,
 *      `proxyUrl`, `loginUrl`, `rawInbound` (Reality / TLS private material).
 *   3. Anything that records where a customer was or what they reached — their
 *      real `ip` / `requestIp` / xray `source`, and the traffic `destination`
 *      / `originalTarget` / `routeTarget`. We sell a VPN; that is precisely
 *      the record we must not be holding.
 *
 * This is an ALLOW-list, not a deny-list, and that is the whole point. A
 * deny-list cannot strip a credential field Remnawave has not shipped yet, so
 * every panel upgrade would silently start leaking until a human noticed.
 * Here the default for an unknown key is `REDACTED_VALUE`: a new field is
 * withheld until someone adds it below — which is the code review where the
 * question "is this a secret?" actually gets asked. Adding a name here is a
 * security decision, not a formality.
 *
 * Matching is by key NAME at ANY depth, because the same user object arrives
 * at `data` (user events), at `data.user` (hwid-device and torrent-blocker
 * events) and would arrive one level deeper again the moment the panel nests
 * it further.
 *
 * Derived by walking every `RemnawaveWebhook*Dto` schema in the Remnawave API
 * v3.2.1 OpenAPI document (7 schemas, 132 distinct property names) and keeping
 * only the names below.
 */
const WEBHOOK_PAYLOAD_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  // Envelope. `type` is also the controller's event-name fallback.
  'scope', 'event', 'type', 'timestamp', 'data', 'meta',
  'notConnectedAfterHours', 'expiration',

  // Panel identity. `id` is what `reconcileSubscriptionFromEvent` matches
  // `Subscription.remnawaveId` on — strip it and reconciliation silently
  // stops. `uuid` names no user any more (3.x deleted that column), but it is
  // still the identity of a node, a squad, a provider, a subpage config and an
  // API token in the events that carry them. `vlessUuid` is deliberately NOT
  // an identifier: despite the name it is the customer's VLESS credential.
  // Never relax this into a substring match on "uuid".
  'id', 'uuid', 'userId', 'user', 'username', 'telegramId', 'email',
  'description', 'tag', 'externalSquadUuid', 'activeInternalSquads',

  // Subscription runtime state — read by `reconcileSubscriptionFromEvent`
  // and `extractEventMetadata`.
  'status', 'expireAt', 'trafficLimitBytes', 'trafficLimitStrategy',
  'hwidDeviceLimit', 'lastTriggeredThreshold', 'subRevokedAt',
  'lastTrafficResetAt', 'createdAt', 'updatedAt', 'processedAt',
  'userTraffic', 'usedTrafficBytes', 'usedTraffic', 'lifetimeUsedTrafficBytes',
  'onlineAt', 'firstConnectedAt', 'lastConnectedNodeUuid',

  // Node / infrastructure.
  'node', 'name', 'nodeName', 'nodeUuid', 'address', 'port', 'countryCode',
  'note', 'tags', 'isConnected', 'isDisabled', 'isConnecting',
  'isTrafficTrackingActive', 'lastStatusChange', 'lastStatusMessage',
  'trafficResetDay', 'trafficUsedBytes', 'notifyPercent', 'viewPosition',
  'consumptionMultiplier', 'nodeConsumptionMultiplier', 'usersOnline',
  'xrayUptime', 'versions', 'xray', 'activePluginUuid',
  'providerUuid', 'provider', 'providerName', 'faviconLink', 'nextBillingAt',
  'configProfile', 'activeConfigProfileUuid', 'activeInbounds', 'profileUuid',
  'network', 'security',
  'system', 'info', 'stats', 'arch', 'cpus', 'cpuModel', 'memoryTotal',
  'hostname', 'release', 'version', 'memoryFree', 'memoryUsed', 'uptime',
  'loadAvg', 'interface', 'rxBytesPerSec', 'txBytesPerSec', 'rxTotal', 'txTotal',

  // Service scope. `loginAttempt` is kept as a container so a failed panel
  // login still shows up in the feed — its `password`, `ip` and `userAgent`
  // are absent from this list and get redacted inside it.
  'panelVersion', 'subpageConfig', 'action', 'loginAttempt',

  // Torrent-blocker enforcement record: what we did and to which panel user,
  // without the customer's IP or the destination they were reaching.
  'report', 'actionReport', 'blocked', 'blockDuration', 'willUnblockAt',
  'xrayReport', 'level', 'protocol', 'inboundTag', 'inboundName', 'outboundTag',
  'ts', 'hwidUserDevice',
]);

/**
 * Returns a deep copy of `value` in which every object key absent from
 * `WEBHOOK_PAYLOAD_ALLOWED_KEYS` is replaced by `REDACTED_VALUE`. A rejected
 * key's subtree is never walked, so an unknown container cannot smuggle a
 * credential through one of its children.
 *
 * Purely non-mutating, and that is load-bearing: `handleEvent` sanitizes
 * BEFORE it reconciles the subscription and extracts card metadata, and both
 * of those read the RAW payload — mutating the input here would blank the
 * fields they need.
 */
function redactToAllowedKeys(value: unknown, depth = 0): unknown {
  if (Array.isArray(value)) {
    // Array entries carry no key of their own; they inherit the decision
    // already taken for the array's key.
    return depth >= MAX_PAYLOAD_DEPTH
      ? REDACTED_VALUE
      : value.map((entry) => redactToAllowedKeys(entry, depth + 1));
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (depth >= MAX_PAYLOAD_DEPTH) {
    return REDACTED_VALUE;
  }
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    result[key] = WEBHOOK_PAYLOAD_ALLOWED_KEYS.has(key)
      ? redactToAllowedKeys(entry, depth + 1)
      : REDACTED_VALUE;
  }
  return result;
}

/**
 * Handles incoming webhook events from the Remnawave panel.
 *
 * Events are stored in `RemnawaveWebhookEvent` for the Activity Feed
 * on the dashboard. The service validates HMAC-SHA256 signatures when
 * a webhook secret is configured. Curated event types are additionally
 * forwarded to the system-event bus so they reach Telegram cards.
 *
 * Known event types from Remnawave panel:
 *   - user.created, user.updated, user.deleted, user.limited, user.expired
 *   - node.created, node.offline, node.online
 *   - subscription.expired
 */
@Injectable()
export class RemnawaveWebhookService {
  private readonly logger = new Logger(RemnawaveWebhookService.name);

  public constructor(
    private readonly prismaService: PrismaService,
    @Inject(remnawaveConfig.KEY)
    private readonly configuration: ConfigType<typeof remnawaveConfig>,
    private readonly systemEvents: SystemEventsService,
    // Same module, already a provider — no new wiring, no cycle. Used by
    // exactly one path: filling the traffic counter a first-connection payload
    // does not carry (see `enrichConnectionTraffic`).
    private readonly remnawaveApiService: RemnawaveApiService,
    /**
     * The two halves of telling a customer their traffic ran out.
     *
     * This service is the ONLY thing that can know it: a traffic limit is
     * reached by usage, not by the clock, so no scheduled pass can notice it
     * — the panel says so and nothing else does.
     */
    private readonly noticePayload: SubscriptionNoticePayloadService,
    private readonly userNotifications: UserNotificationsService,
    /**
     * Reaches `ProfileSyncQueueService` at call time, for the one push this
     * service queues (`finishTermModelReadback`). A constructor dependency would
     * close a module cycle — `ProfileSyncModule` imports this module — so the
     * same `ModuleRef` escape hatch `SystemEventsService` uses. `@Optional()`
     * and last because a dozen specs build this service positionally; without
     * it the job row is still written, and the five-minute profile-sync sweep
     * queues it.
     */
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {}

  /** `undefined` until first asked; `null` when this runtime has no queue. */
  private profileSyncQueue?: ProfileSyncQueueService | null;

  /**
   * Refusals since this process started, and when the last one happened.
   *
   * The refusal path writes a log line and nothing else (see
   * `logRejectedSignature`), so "the feed is empty" and "the panel is being
   * refused" looked identical from the UI. This pair is what
   * `getWebhookHealth` reports as "since the last restart" — deliberately NOT
   * stored: a refusal is a transport fact, not an event, and a table for it
   * would be a second source of truth about the same log line.
   */
  private rejectedSinceStart = 0;
  private lastRejectedAt: string | null = null;

  /** `GET /admin/remnawave/webhook/health` — what the operator cannot otherwise see. */
  public async getWebhookHealth(): Promise<WebhookHealthInterface> {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const [last, lastDayCount] = await Promise.all([
      this.prismaService.remnawaveWebhookEvent.findFirst({
        orderBy: { createdAt: 'desc' },
        select: { eventType: true, createdAt: true },
      }),
      this.prismaService.remnawaveWebhookEvent.count({
        where: { createdAt: { gte: since } },
      }),
    ]);
    const secretConfigured = Boolean(this.configuration.webhookSecret);
    return {
      receiverPath: WEBHOOK_RECEIVER_PATH,
      secretConfigured,
      // Fail-closed: production refuses every payload without a secret. Said in
      // the answer so an operator reading "0 events" knows whether the panel is
      // silent or being turned away.
      failClosed: !secretConfigured && process.env.NODE_ENV === 'production',
      lastEventAt: last === null ? null : last.createdAt.toISOString(),
      lastEventType: last === null ? null : last.eventType,
      eventsLastDay: lastDayCount,
      rejectedSinceStart: this.rejectedSinceStart,
      lastRejectedAt: this.lastRejectedAt,
    };
  }

  private resolveProfileSyncQueue(): ProfileSyncQueueService | null {
    if (this.profileSyncQueue !== undefined) return this.profileSyncQueue;
    try {
      this.profileSyncQueue = this.moduleRef?.get(ProfileSyncQueueService, { strict: false }) ?? null;
    } catch {
      this.profileSyncQueue = null;
    }
    return this.profileSyncQueue;
  }

  /**
   * Validates the webhook signature (HMAC-SHA256).
   *
   * Fail-closed: a missing `REMNAWAVE_WEBHOOK_SECRET` rejects every request in
   * production, so an unconfigured deployment can never accept unsigned,
   * spoofable webhooks (which drive audit-log / realtime cards and can revive
   * subscriptions). Only a NON-production runtime keeps the permissive
   * "accept all" behaviour, and even then it emits a loud warning so the gap is
   * obvious. The comparison uses `timingSafeEqual` to avoid leaking the
   * expected digest through response-timing side channels.
   */
  public validateSignature(rawBody: string, signature: string | undefined): boolean {
    const secret = this.configuration.webhookSecret;
    if (!secret) {
      if (process.env.NODE_ENV === 'production') {
        // Fail closed: never accept unsigned webhooks in production.
        this.logger.error(
          'Remnawave webhook rejected: REMNAWAVE_WEBHOOK_SECRET is not configured. ' +
            'Set it to the panel\'s WEBHOOK_SECRET_HEADER value — unsigned webhooks are refused in production.',
        );
        return false;
      }
      // Non-production only: accept all so local dev works without a secret.
      this.logger.warn(
        'Remnawave webhook signature check DISABLED: no REMNAWAVE_WEBHOOK_SECRET configured (non-production). ' +
          'All webhook payloads are accepted — do NOT run production this way.',
      );
      return true;
    }
    if (!signature) {
      return false;
    }
    const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
    return timingSafeEqualHex(signature, expected);
  }

  /**
   * Logs a rejected webhook so operators can tell, from the logs, WHY the
   * Activity Feed stays empty: either no signature header arrived (panel not
   * configured / wrong URL) or the secret mismatches (`REMNAWAVE_WEBHOOK_SECRET`
   * ≠ the panel's `WEBHOOK_SECRET_HEADER`).
   */
  public logRejectedSignature(hadSignature: boolean, sourceIp: string | null): void {
    this.rejectedSinceStart += 1;
    this.lastRejectedAt = new Date().toISOString();
    this.logger.warn(
      hadSignature
        ? `Remnawave webhook rejected: signature mismatch (check REMNAWAVE_WEBHOOK_SECRET matches the panel's WEBHOOK_SECRET_HEADER). sourceIp=${sourceIp ?? 'unknown'}`
        : `Remnawave webhook rejected: missing X-Remnawave-Signature header (a webhook secret is configured but the panel sent none). sourceIp=${sourceIp ?? 'unknown'}`,
    );
  }

  /**
   * Processes and stores an incoming webhook event.
   */
  public async handleEvent(
    eventType: string,
    payload: Record<string, unknown>,
    sourceIp: string | null,
  ): Promise<void> {
    // Sanitize payload — remove any sensitive fields
    const sanitized = this.sanitizePayload(payload);

    await this.prismaService.remnawaveWebhookEvent.create({
      data: {
        eventType,
        payload: JSON.parse(JSON.stringify(sanitized)),
        sourceIp,
        isProcessed: false,
      },
    });

    this.logger.log(`Webhook event received: ${eventType}`);

    const normalized = normalizeRemnawaveEventName(eventType);
    // Whether the profile ever connected, as this event tells it. Read once,
    // here, and used twice below: for the subscription's connection state and
    // for the person's first-traffic claim.
    const connect = normalized.startsWith('user.')
      ? webhookConnectReading(normalized, payload, new Date())
      : null;

    // Inbound reconciliation (Remnawave → rezeis): a manual operator edit in
    // the panel (status / expiry / traffic / device limits) raises a user-
    // scoped webhook. Mirror those runtime fields onto the local Subscription
    // so the bot greeting + web/TMA cabinet (which read the DB snapshot) show
    // the change immediately. Best-effort — a reconcile failure must never
    // drop the webhook (Activity Feed + cards still proceed).
    //
    // Echo-safe. For a subscription outside the term model this writes ONLY to
    // the local DB and never enqueues a profile-sync push (those are enqueued
    // by subscription mutation services, not by a DB write), so there is no
    // panel↔rezeis loop. Panel is the source of truth for runtime state;
    // rezeis still owns commercial fields (plan snapshot, price, isTrial),
    // which this never touches.
    //
    // A subscription IN the term model is the one exception, and only for its
    // limits: those are commercial there (add-ons are sold into them), so the
    // event is read as a report and a Remnawave profile holding other limits
    // gets rezeis' own pushed back. That push does not loop either: the echo
    // of a push of ours is stamped by the panel before that push is recorded
    // as completed here, which `panelPushOutranksRead` reads as "not newer
    // than our own state", and nothing is pushed for it. See
    // `reconcileSubscriptionFromEvent` and `term-model-readback.ts`, the rule
    // every Remnawave read-back shares.
    let reconciled: EventReconcileOutcome = NOTHING_WITHHELD;
    if (normalized.startsWith('user.')) {
      // Attribution first, and out loud. Everything below keys the local
      // profile off the panel identity, and when that cannot be read they ALL
      // do nothing: reconcile returns, the reverse lookup finds no
      // subscription, the first-connection card omits its traffic counter —
      // three no-ops with no error and no log between them. That silence is
      // precisely what hid a whole panel version (3.x sends no `uuid`, and the
      // extractor only looked for one) until someone noticed by hand. One warn
      // naming the event is what makes the next such gap visible on day one.
      // Emitted once per webhook, here rather than in each consumer, so a
      // damaged payload costs one line and not three.
      if (readWebhookPanelIdentity(payload) === null) {
        this.logger.warn(
          `Remnawave webhook ${eventType}: no panel user identity in the payload ` +
            '(no usable numeric id) — reconcile and the local user lookup are skipped',
        );
      }
      // THE SECOND PROFILE OF A SUBSCRIPTION OF TWO PARTS IS ASKED FIRST, and
      // an event about one ends here (`handleSecondProfileEvent`): it is not an
      // event about a subscription. Nothing below may run for it — the
      // reconcile, the facts and the forwarding all read the profile as the
      // subscription's own, and its LIMITED is only its part's traffic.
      const second = await this.readSecondProfile(eventType, payload);
      if (second !== null) {
        await this.handleSecondProfileEvent({
          normalizedEvent: normalized,
          eventType,
          payload,
          owner: second.owner,
          connect,
        });
        return;
      }
      try {
        reconciled = await this.reconcileSubscriptionFromEvent(normalized, payload);
      } catch (err: unknown) {
        this.logger.warn(
          `Subscription reconcile failed for ${eventType}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      // Apart from the reconcile, and whatever it decided: the reconcile may
      // withhold a stale event's state, but the profile's `createdAt` and a
      // reset it reports are facts however late they come (the reset column
      // only moves forward).
      try {
        await this.stampProfileFacts(payload);
      } catch (err: unknown) {
        this.logger.warn(
          `Remnawave profile facts write failed for ${eventType}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      // Best-effort like the reconcile: a failed state write must never drop
      // the webhook, and the probe and the cabinet read will learn it anyway.
      if (connect !== null) {
        try {
          await this.recordConnectSignal(payload, connect);
        } catch (err: unknown) {
          this.logger.warn(
            `Connection state write failed for ${eventType}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }

    // Forward curated events to the system-event bus (audit log + realtime +
    // Telegram cards). Unmapped/noisy events are stored only — no Telegram
    // spam. Best-effort: emit() is fire-and-forget and never throws.
    //
    // A STATE REPORT THE RECONCILE WITHHELD IS NOT FORWARDED. The bus is also
    // where automations (a customer's pop-up), outbound webhooks and the
    // email bridge hear an event, so forwarding a `user.expired` that the
    // panel's own renewal push has outranked would tell a customer who has
    // just paid that their subscription ended — while their row, rightly,
    // still says ACTIVE. The same holds for a date report about a subscription
    // with no end. The event stays in the Activity Feed (stored above). A
    // one-off fact is forwarded however late it is.
    const withheld = reconciled.reachedNoRow && !FORWARDED_WHATEVER_ITS_AGE.has(normalized);
    if (withheld && REMNAWAVE_WEBHOOK_EVENT_MAP[normalized] !== undefined) {
      this.logger.log(
        `Remnawave webhook ${eventType} not forwarded: no subscription it names took it — stamped before ` +
          "the panel's own last change or traffic reset reached Remnawave, or a date for a subscription with no end",
      );
    }
    const mapped = withheld ? undefined : REMNAWAVE_WEBHOOK_EVENT_MAP[normalized];
    // The first-traffic claim follows the SAME evidence rule as the connection
    // state (`connectEvidenceOf`), not a positive `usedTrafficBytes` alone:
    // that counter resets every month, while `firstConnectedAt`, `onlineAt`
    // and the lifetime counter do not.
    const connectedEvidence =
      connect !== null && connect.evidence.kind === 'connected' ? connect.evidence : null;
    // ── The customer, for every user-scoped event we forward ────────────────
    //
    // This used to resolve only for `user.first_connected` and for a payload
    // carrying traffic, and the consequence reached much further than the card
    // it was written for. The panel's own metadata for these events names the
    // profile — `remnawaveId`, `telegramId` — and nothing else, so an
    // automation rule bound to "expires soon", "expired", "traffic limit
    // reached" could never show that person a pop-up: `resolveTriggerUserId`
    // reads neither of those keys and `show_hint` refuses an event that does
    // not name a customer. Three of the eight shipped pop-up templates were
    // aimed at exactly these moments and none of them could ever fire.
    //
    // The resolve is ONE indexed query — subscription by panel identity, then
    // user by telegram id — and it already existed for the other branch. It is
    // best-effort: a profile we cannot place locally leaves the metadata as it
    // was, which is what every one of these events carried until now.
    const wantsCustomer =
      connectedEvidence !== null || (mapped !== undefined && normalized.startsWith('user.'));
    let userContext: LocalUserContext | null = null;
    if (wantsCustomer) {
      try {
        userContext = await this.resolveLocalUserContext(payload);
      } catch (err: unknown) {
        this.logger.warn(
          `Local user lookup failed for ${eventType}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (connectedEvidence !== null && userContext !== null) {
      try {
        await this.emitFirstTrafficUsage(eventType, payload, userContext, connectedEvidence.at);
      } catch (err: unknown) {
        this.logger.warn(
          `First traffic usage handling failed for ${eventType}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (mapped) {
      let metadata = this.extractEventMetadata(eventType, payload);
      // Every user-scoped event carries the customer now; only the first
      // connection carries the traffic counter, which is a card detail.
      if (normalized.startsWith('user.')) {
        metadata = this.enrichUserMetadata(metadata, userContext);
      }
      if (normalized === 'user.first_connected') {
        metadata = await this.enrichConnectionTraffic(metadata);
      }
      this.systemEvents.emit({
        type: mapped.type,
        category: mapped.category,
        severity: mapped.severity,
        message: `Remnawave: ${eventType}`,
        metadata,
      });
    }
  }

  /**
   * Whether this user event is about the SECOND profile of a subscription of
   * two parts, and whose (`second-profile-ownership.util.ts`). `null` for
   * every other profile, and for a profile under an ordinary name without a
   * query: this is asked on every user webhook.
   *
   * A profile some live subscription links as its OWN first profile is never
   * read as a second one, whatever another row records. That subscription's
   * status and expiry come from these events, and an event taken away from it
   * is a paying customer's row that stops following Remnawave.
   *
   * Best-effort like the reconcile: a lookup that fails leaves the event to
   * the ordinary path, where a second profile's identity names no row.
   */
  private async readSecondProfile(
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<{ readonly owner: SecondProfileOwner | null } | null> {
    const data =
      payload['data'] !== null && typeof payload['data'] === 'object'
        ? (payload['data'] as Record<string, unknown>)
        : payload;
    // The identity is the one every other consumer here reads, so the profile
    // asked about is the profile the reconcile would have matched.
    const identity = readWebhookPanelIdentity(payload);
    try {
      const second = await findSecondProfile(this.prismaService, { ...secondProfileCandidateOf(data), identity });
      if (second === null) return null;
      const ownFirst =
        identity === null
          ? null
          : await this.prismaService.subscription.findFirst({
              where: { ...panelIdentityWhere(identity), status: { not: SubscriptionStatus.DELETED } },
              select: { id: true },
            });
      if (ownFirst !== null) {
        this.logger.warn(
          `Remnawave webhook ${eventType}: profile ${identity} is recorded as a second profile and is also ` +
            `the first profile of subscription ${ownFirst.id}; the event is handled as that subscription's own`,
        );
        return null;
      }
      return second;
    } catch (err: unknown) {
      this.logger.warn(
        `Second-profile lookup failed for ${eventType}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return null;
    }
  }

  /**
   * AN EVENT ABOUT THE SECOND PROFILE of a subscription of two parts.
   *
   * The customer holds ONE subscription. Its state is the first profile's, and
   * the second follows it by profile sync. So nothing a second profile reports
   * about ITSELF is the subscription's:
   *
   *  - its status and limits are never written. `user.limited` there means the
   *    second part's traffic is spent — the first part goes on working and the
   *    subscription stays as it is. `user.expired`, `user.disabled`,
   *    `user.enabled` and every other state arrive from the first profile too,
   *    and that one is the authority;
   *  - nothing is forwarded as the subscription's. «Подписка ограничена»,
   *    «Трафик на исходе» and «Подписка закончилась» — the customer's notice,
   *    the operator's card, an automation's pop-up, an outbound webhook — all
   *    speak of the whole subscription, and the first profile's own event says
   *    them when they are true. The part's OWN traffic — spent, or past a
   *    threshold — is told in words of the part, under types of its own
   *    (`announceSecondPartEvent`, the owner, 29.11); every other event stays
   *    in the Activity Feed and is logged here;
   *  - `createdAt` and the last traffic reset are the first profile's facts
   *    (MONTH_ROLLING counts from them), so the second's are not stamped.
   *
   * Two things it does say about the subscription:
   *
   *  - CONNECTED. The merged link puts both parts in one app, and a customer
   *    who only ever uses the second part's servers has connected. The
   *    evidence goes onto the owning subscription and the person's first
   *    traffic is claimed, as for the first profile — but with no verification
   *    time, which records a read of the FIRST profile. "Not connected" about
   *    the second profile says nothing about the first and is not recorded;
   *  - DELETED. An operator removed it in Remnawave: the link is cleared, so
   *    the next sync of the subscription creates the profile again. Only where
   *    a row still records THIS id — a late event about a profile already
   *    replaced clears nothing — and the subscription itself is left alone.
   *
   * A second profile no single live subscription can be given (`owner` null:
   * its subscription is DELETED, or two rows record it) takes the same path
   * and writes nothing but the cleared link.
   */
  private async handleSecondProfileEvent(input: {
    readonly normalizedEvent: string;
    readonly eventType: string;
    readonly payload: Record<string, unknown>;
    readonly owner: SecondProfileOwner | null;
    readonly connect: WebhookConnectReading | null;
  }): Promise<void> {
    const { normalizedEvent, eventType, payload, owner, connect } = input;
    const identity = readWebhookPanelIdentity(payload);
    const whose =
      owner === null
        ? 'a second profile no single live subscription records'
        : `the second profile${owner.partLabel === null ? '' : ` («${owner.partLabel}»)`} of subscription ${owner.subscriptionId}`;

    if (normalizedEvent === 'user.deleted' && identity !== null) {
      try {
        const cleared = await this.prismaService.subscription.updateMany({
          where: { secondRemnawaveId: identity },
          data: { secondRemnawaveId: null, secondConfigUrl: null },
        });
        if (cleared.count > 0) {
          this.logger.log(
            `Remnawave profile ${identity} was deleted in Remnawave; it was ${whose}. Its link is cleared ` +
              'and the next sync of the subscription creates the profile again',
          );
        }
      } catch (err: unknown) {
        this.logger.warn(
          `Clearing the second-profile link failed for ${eventType}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (owner !== null && connect !== null && connect.evidence.kind === 'connected') {
      try {
        await recordConnectEvidence(this.prismaService, {
          subscriptions: { id: owner.subscriptionId },
          at: connect.evidence.at,
          source: 'webhook',
          checkedAt: null,
        });
      } catch (err: unknown) {
        this.logger.warn(
          `Connection state write failed for ${eventType}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      try {
        const subscription = await this.prismaService.subscription.findUnique({
          where: { id: owner.subscriptionId },
          select: {
            id: true,
            status: true,
            trafficLimit: true,
            deviceLimit: true,
            expiresAt: true,
            planSnapshot: true,
            user: { select: { id: true, telegramId: true, name: true, username: true } },
          },
        });
        if (subscription !== null) {
          await this.emitFirstTrafficUsage(
            eventType,
            payload,
            { user: subscription.user, subscription },
            connect.evidence.at,
          );
        }
      } catch (err: unknown) {
        this.logger.warn(
          `First traffic usage handling failed for ${eventType}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // The part's own traffic: told in words of the part, to the customer and
    // the operator — never as the subscription's (see above).
    const partEvent = SECOND_PART_EVENT_MAP[normalizedEvent];
    if (owner !== null && partEvent !== undefined) {
      try {
        await this.announceSecondPartEvent({ normalizedEvent, eventType, payload, owner, mapped: partEvent });
      } catch (err: unknown) {
        this.logger.warn(
          `Telling the second part's traffic failed for ${eventType}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      return;
    }

    if (REMNAWAVE_WEBHOOK_EVENT_MAP[normalizedEvent] !== undefined) {
      this.logger.log(
        `Remnawave webhook ${eventType} not forwarded: it is about ${whose}, and the subscription's state is its first profile's`,
      );
    }
  }

  /**
   * THE PART'S TRAFFIC, TOLD (the owner, 29.11) — `user.limited` and
   * `user.bandwidth_usage_threshold_reached` about the second profile; the
   * rule is `second-part-report.util.ts`'s:
   *
   *  - the operator's card, under the part's own type, naming the customer,
   *    the subscription and the part, with the part's traffic;
   *  - for `user.limited`, the customer's notice «Трафик «<part>» закончился»
   *    (`second_part_limited`) — through `UserNotificationsService`, so the
   *    operator's text, switch and buttons, the bot, the cabinet's bell and the
   *    push are the ones every notice has.
   *
   * The subscription is read as it is NOW, and a report it has outgrown — not
   * running, no second part, a limit raised since — tells nobody anything.
   * Nothing is written to it: the first part goes on working.
   */
  private async announceSecondPartEvent(input: {
    readonly normalizedEvent: string;
    readonly eventType: string;
    readonly payload: Record<string, unknown>;
    readonly owner: SecondProfileOwner;
    readonly mapped: { readonly type: string; readonly category: SystemEventCategory; readonly severity: SystemEventSeverity };
  }): Promise<void> {
    const subscription = await this.prismaService.subscription.findUnique({
      where: { id: input.owner.subscriptionId },
      select: SECOND_PART_REPORT_SELECT,
    });
    if (subscription === null) return;
    const part = readPlanSecondPart(subscription.secondPart);
    const data =
      input.payload['data'] !== null && typeof input.payload['data'] === 'object'
        ? (input.payload['data'] as Record<string, unknown>)
        : input.payload;
    const reportedLimitBytes = this.coerceTrafficNumber(data['trafficLimitBytes']);
    const verdict = secondPartReportVerdict({
      status: subscription.status,
      part,
      secondTrafficLimit: subscription.secondTrafficLimit,
      reportedLimitBytes,
    });
    if (verdict !== 'ANNOUNCE' || part === null) {
      this.logger.log(
        `Remnawave webhook ${input.eventType} about the second part of subscription ${subscription.id} is not told: ${verdict}`,
      );
      return;
    }
    this.systemEvents.emit({
      type: input.mapped.type,
      category: input.mapped.category,
      severity: input.mapped.severity,
      message: `Remnawave: ${input.eventType} (second part)`,
      metadata: {
        ...this.enrichUserMetadata(this.extractEventMetadata(input.eventType, input.payload), {
          user: subscription.user,
          subscription,
        }),
        partLabel: part.serverLabel,
      },
    });
    if (input.normalizedEvent === 'user.limited') {
      await this.notifySecondPartLimited(subscription, part, {
        reportedLimitBytes,
        usedTrafficBytes: this.readUsedTrafficBytes(data),
        resetAt: readRemnawaveProfileFacts(data).lastTrafficResetAt,
      });
    }
  }

  /**
   * «Трафик «<part>» закончился» to the customer, ONCE PER CROSSING: a second
   * `user.limited` within the hour (a webhook delivered twice) that follows no
   * traffic reset Remnawave reports since is the same crossing, and the notice
   * already written says it. A dedup read that fails sends the notice anyway —
   * a second copy is a smaller wrong than none.
   *
   * Best-effort, like «Трафик исчерпан» (`notifyTrafficLimited`): nothing of
   * the webhook waits on it.
   */
  private async notifySecondPartLimited(
    subscription: Prisma.SubscriptionGetPayload<{ select: typeof SECOND_PART_REPORT_SELECT }>,
    part: PlanSecondPart,
    facts: {
      readonly reportedLimitBytes: number | null;
      readonly usedTrafficBytes: number | null;
      readonly resetAt: Date | null;
    },
  ): Promise<void> {
    try {
      const since = new Date(Math.max(Date.now() - SECOND_PART_NOTICE_REPEAT_MS, facts.resetAt?.getTime() ?? 0));
      let recent: ReadonlyArray<{ readonly payload: Prisma.JsonValue }> = [];
      try {
        recent = await this.prismaService.userNotificationEvent.findMany({
          where: { userId: subscription.userId, type: SECOND_PART_LIMITED_NOTICE_TYPE, createdAt: { gt: since } },
          select: { payload: true },
          take: 20,
        });
      } catch (err: unknown) {
        this.logger.warn(
          `Second-part traffic notice for ${subscription.id}: the earlier notices could not be read (${
            err instanceof Error ? err.message : String(err)
          }); sending it`,
        );
      }
      if (recent.some((row) => payloadNamesSubscription(row.payload, subscription.id))) {
        this.logger.log(`Second-part traffic notice for ${subscription.id} already sent for this crossing`);
        return;
      }
      const base = await this.noticePayload.build(subscription, { daysLeft: 0 });
      await this.userNotifications.create({
        userId: subscription.userId,
        type: SECOND_PART_LIMITED_NOTICE_TYPE,
        payload: {
          ...base,
          part: part.serverLabel,
          primaryPart: part.primaryLabel,
          ...secondPartTrafficFacts({
            reportedLimitBytes: facts.reportedLimitBytes,
            usedTrafficBytes: facts.usedTrafficBytes,
            secondTrafficLimit: subscription.secondTrafficLimit,
          }),
        },
      });
      this.logger.log(`Second-part traffic notice created for subscription ${subscription.id}`);
    } catch (err: unknown) {
      this.logger.warn(
        `Second-part traffic notice failed for ${subscription.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Puts the traffic counter on a first-connection card.
   *
   * The card's traffic line is the one that answers the question an operator
   * actually has when a connection lands — is this customer using the service
   * or merely pointed at it — and on `user.first_connected` it was missing:
   * the formatter gates that line on `usedTrafficBytes`, and no counter reached
   * the metadata, so the card showed the profile and said nothing about usage.
   *
   * Deliberately conditional rather than an unconditional read, which makes it
   * correct without having to settle what a given panel version puts in this
   * particular payload: when the webhook carried a counter that number wins —
   * it is contemporaneous with the event, while a REST read races it — and the
   * panel is asked only when there is nothing to show otherwise.
   *
   * Best-effort throughout, because a card is not worth failing a webhook over:
   * `getPanelUserUsage` swallows its own errors and answers `null`, an
   * unidentified payload skips the read entirely, and every failure leaves the
   * metadata exactly as it arrived. Cost is one REST read per user per lifetime
   * — the event fires once, by definition.
   *
   * The limit is taken too, but only to fill a gap: without it the line renders
   * as a bare figure with nothing to compare against.
   */
  /**
   * `getPanelUserUsage` under a deadline of its own.
   *
   * `handleEvent` is awaited inside the webhook request (see
   * `AdminRemnawaveController`), so anything slow in here holds the panel's
   * HTTP connection open — and the shared outbound timeout is 45 seconds, which
   * is long enough for Remnawave to give up and redeliver the event. That would
   * trade a decorative traffic line for duplicated webhooks, which is a bad
   * trade at any price.
   *
   * Three seconds because this competes with nothing: the panel is answering
   * from the same host that just called us, so a healthy read is milliseconds,
   * and a read that is not healthy has already told us what we need to know.
   * Losing the race costs the traffic line and nothing else.
   */
  private async readPanelUsageBounded(
    remnawaveId: string,
  ): Promise<Awaited<ReturnType<RemnawaveApiService['getPanelUserUsage']>>> {
    let timer: NodeJS.Timeout | undefined;
    const read = Promise.resolve()
      .then(() => this.remnawaveApiService.getPanelUserUsage(remnawaveId))
      .catch(() => null);
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), PANEL_USAGE_READ_TIMEOUT_MS);
    });
    try {
      return await Promise.race([read, deadline]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async enrichConnectionTraffic(
    metadata: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    if (typeof metadata['usedTrafficBytes'] === 'number') return metadata;
    // The profile's numeric id, as `extractEventMetadata` named it — the very
    // string a stored `remnawaveId` holds, which is what `getPanelUserUsage`
    // takes and builds the panel address from.
    const remnawaveId =
      typeof metadata['remnawaveId'] === 'string' ? metadata['remnawaveId'] : null;
    if (remnawaveId === null || remnawaveId.length === 0) return metadata;

    const usage = await this.readPanelUsageBounded(remnawaveId);
    if (usage === null) {
      this.logger.warn(
        `First-connection traffic read failed for ${remnawaveId}; card omits the counter`,
      );
      return metadata;
    }
    if (usage.usedTrafficBytes === null) return metadata;

    const enriched = { ...metadata };
    // Zero is a value, not an absence: «0 Б / 100 ГБ» is precisely the answer
    // «connected, nothing used yet», and it is the common case for this event.
    enriched['usedTrafficBytes'] = usage.usedTrafficBytes;
    if (enriched['trafficLimitBytes'] === undefined && usage.trafficLimitBytes !== null) {
      enriched['trafficLimitBytes'] = usage.trafficLimitBytes;
    }
    return enriched;
  }

  /**
   * The profile's `createdAt` and `lastTrafficResetAt`, as this user event
   * carries them (`data` is Remnawave's full user), onto every live row the
   * event names — WHATEVER ITS STATUS (`remnawave-profile-facts.util.ts`).
   *
   * Every user event carries the full user, and this is the only way the panel
   * hears of most resets: a scheduled reset sends no `user.traffic_reset` at
   * all, only a `user.enabled` for the users it lifted from LIMITED, and any
   * later event carries the reset it happened after. The rows are found through
   * `panelIdentityWhere`, the same identity rule the reconcile uses, and a
   * DELETED row is left alone. An event without either fact costs no query.
   */
  private async stampProfileFacts(payload: Record<string, unknown>): Promise<void> {
    const remnawaveId = readWebhookPanelIdentity(payload);
    if (remnawaveId === null) return;
    const data = payload['data'] !== null && typeof payload['data'] === 'object' ? payload['data'] : payload;
    const facts = readRemnawaveProfileFacts(data);
    if (facts.createdAt === null && facts.lastTrafficResetAt === null) return;
    const rows = await this.prismaService.subscription.findMany({
      where: { ...panelIdentityWhere(remnawaveId), status: { not: SubscriptionStatus.DELETED } },
      select: { id: true },
    });
    await stampRemnawaveProfileFacts(
      this.prismaService,
      rows.map((row) => row.id),
      facts,
    );
  }

  /**
   * Reconcile the local `Subscription` snapshot from a user-scoped panel
   * event. Pulls the panel's canonical runtime fields out of the webhook
   * payload (`data`) and overlays them onto every non-deleted
   * subscription whose `remnawaveId` matches. Partial: only fields present
   * in the payload are written; status falls back to the event name.
   *
   * A subscription in the durable term model takes its limits, its expiry and
   * its status by the rules under "In the term model" below
   * (`reconcileRowsInTermModel`); what that withheld is in the outcome.
   */
  private async reconcileSubscriptionFromEvent(
    normalizedEvent: string,
    payload: Record<string, unknown>,
  ): Promise<EventReconcileOutcome> {
    const data =
      payload['data'] !== null && typeof payload['data'] === 'object'
        ? (payload['data'] as Record<string, unknown>)
        : payload;
    const str = (key: string): string | undefined => {
      const v = data[key];
      return typeof v === 'string' && v.length > 0 ? v : undefined;
    };
    const num = (key: string): number | undefined => {
      const v = data[key];
      return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    };

    // The profile's numeric id, in decimal — see `readWebhookPanelIdentity`.
    // This is matched against `remnawaveId` below, so it must be the string
    // that column holds and nothing else.
    const remnawaveId = readWebhookPanelIdentity(payload);
    if (remnawaveId === null) return NOTHING_WITHHELD;

    const update: Prisma.SubscriptionUpdateManyMutationInput = {};

    // Status: the panel's canonical `status` wins; otherwise derive it from
    // the event name (user.expired/limited/disabled/enabled).
    const panelStatus = str('status');
    const status =
      (panelStatus !== undefined
        ? PANEL_STATUS_MAP[panelStatus.trim().toUpperCase()]
        : undefined) ?? statusFromEventName(normalizedEvent);
    if (status !== undefined) update.status = status;

    // Expiry: ISO string → Date, or `null` for a profile with no end — the
    // year 2099, which is how rezeis and Remnawave's own UI write "for ever"
    // (`panel-expiry.ts`). Kept as a plain value too, for the rows in the term
    // model (see below), which do not take it from `update`.
    const mirroredExpiresAt = panelExpiryToLocal(data['expireAt']);
    if (mirroredExpiresAt !== undefined) update.expiresAt = mirroredExpiresAt;

    // Traffic limit: panel is bytes (0 = unlimited); local is GB (null =
    // unlimited). `panelTrafficLimitToGb` is the single rule every writer of
    // this column shares — nearest GB, never below 1 for a positive cap.
    //
    // The mirrored limits are tracked in their own variables as well as in
    // `update`, because they are written into `planSnapshot` too (see below)
    // and `SubscriptionUpdateManyMutationInput` types them as field-operation
    // objects, not as the plain values the snapshot needs.
    let mirroredTrafficLimit: number | null | undefined;
    let mirroredDeviceLimit: number | undefined;

    const trafficLimitBytes = num('trafficLimitBytes');
    if (trafficLimitBytes !== undefined) {
      mirroredTrafficLimit = panelTrafficLimitToGb(trafficLimitBytes);
      update.trafficLimit = mirroredTrafficLimit;
    }

    // Device limit: panel `hwidDeviceLimit` → local `deviceLimit`.
    const deviceLimit = num('hwidDeviceLimit');
    if (deviceLimit !== undefined && deviceLimit >= 0) {
      mirroredDeviceLimit = deviceLimit;
      update.deviceLimit = mirroredDeviceLimit;
    }

    if (Object.keys(update).length === 0) return NOTHING_WITHHELD;

    // ── A panel-side limit change is recorded, but it does not outrank the plan
    //
    // The tension is real and both halves matter. A limit set directly in
    // Remnawave IS a fact about what the customer experiences right now, so we
    // record it — refusing to would leave our row lying about live service.
    // But it is not an INSTRUCTION: rezeis is the authority and the panel
    // mirrors it, so an edit made on the panel side must not silently outrank
    // the plan the customer is paying us for.
    //
    // Both are satisfied by moving `planSnapshot` with the column. That leaves
    // the two in step, which `resolveInheritedPlanLimitUpdate` reads as
    // INHERITED, so the customer's next renewal puts the plan's own limit back
    // and the panel-side drift dies there. Write the column alone and it
    // diverges from the snapshot, reads as a deliberate operator override, and
    // survives every renewal from then on.
    //
    // Only the fields this event actually stated are touched — in the columns
    // and in the baseline alike. A payload that carried no limit must never
    // make us adopt one, and must not cost a snapshot read either: the columns
    // keep going out on the single `updateMany` this mirror has always used,
    // and the baseline pass below is skipped entirely.
    const mirrorsALimit = mirroredTrafficLimit !== undefined || mirroredDeviceLimit !== undefined;
    const where = {
      ...panelIdentityWhere(remnawaveId),
      status: { not: SubscriptionStatus.DELETED },
    };

    // ── In the term model: the limits are the panel's, the expiry is guarded ──
    //
    // A subscription with an ACTIVE term (the durable add-on model) holds its
    // limits as "own share + the add-ons the projection recorded", and every
    // recompute reads the own share back as the column less that recorded
    // share (`add-on-entitlements/domain/entitlement-baseline.ts`). Copying
    // Remnawave's limits into such a column is therefore not a mirror but a
    // decision about the customer's own plan — and a wrong one whenever the
    // event predates the panel's own last change. A +2 device purchase mirrors
    // 5; an event still carrying the 3 the profile had before that purchase's
    // push landed writes 3; at the add-on's end own = 3 − 2 = 1, and the
    // automatic device reduction deletes down to 1 on a 3-device plan. The
    // same echo after an add-on ENDED brings it back as the customer's own
    // until the next renewal.
    //
    // Nothing in the event tells that stale echo from a limit an operator set
    // in Remnawave's own UI. A record of what rezeis pushed cannot either: an
    // edit back to a value pushed earlier reads as an echo, and an old event
    // delivered late carries a value pushed earlier still. Timing can say
    // "stale" (`panelPushOutranksRead`) but never "genuine" — a panel write
    // that queued no push, or clocks that disagree, would pass a stale value
    // for news, and here that costs devices. So for a subscription in the
    // model THE PANEL IS THE SOURCE OF TRUTH FOR ITS LIMITS: an event never
    // writes them, in the columns or in the snapshot, and a Remnawave profile
    // found holding other limits than rezeis would push gets rezeis' own pushed
    // back (`reconcileRowsInTermModel`). An operator changes a limit in the
    // panel — «Пользователи» → подписка → «Быстрые действия» — where the model
    // records it as the subscription's own.
    //
    // Its EXPIRY is still taken from the event, as Remnawave-side extensions
    // always were, unless the panel's own last change is newer than the event
    // (`panelPushOutranksRead`). That is the same stale echo, and in the model
    // it is not harmless either: the term and its «until the end of the
    // subscription» add-ons follow `expiresAt`, so a paid renewal or bonus
    // days rolled back to an earlier date would end those add-ons for good.
    //
    // Its STATUS follows the expiry. Remnawave derives LIMITED and EXPIRED
    // from usage and the clock, and a newer event is how rezeis learns them;
    // an event the panel's own push outranks describes the profile before
    // that push — the renewal that lifted EXPIRED, the top-up that lifted
    // LIMITED — and put «Истекла» on a subscription just paid for, until some
    // later event. What such an event would have SAID goes with it: no
    // «трафик закончился», no card, no automation (`EventReconcileOutcome`).
    // The fresh status after a push is Remnawave's answer to that push, which
    // the profile-sync processor writes. A traffic reset of ours — the
    // operator's «Сбросить» — outranks an older event's status the same way
    // (a `user.limited` about the counter it zeroed), and the status after it
    // is the one Remnawave reports right after the reset, which the reset's
    // endpoint writes.
    //
    // The same rule governs every other Remnawave read-back — the import sync,
    // the ↻ refresh, the backup re-imports — and lives in one place,
    // `term-model-readback.ts`.
    //
    // A subscription OUTSIDE the model keeps exactly the behaviour described
    // above and below: the same statement, narrowed to rows with no ACTIVE
    // term. An event that states neither a limit nor an expiry leaves the
    // model nothing to decide and stays one statement for every row — its
    // status included, which judging would cost a read of the rows in the
    // model on the hottest path this service has. No conforming panel sends
    // one: 3.x requires `expireAt`, `status` and both limits in every user
    // event's `data`.
    const modelDecides = mirrorsALimit || mirroredExpiresAt !== undefined;
    const outsideModel: Prisma.SubscriptionWhereInput = modelDecides ? { ...where, ...OUTSIDE_TERM_MODEL } : where;

    // Read BEFORE the write, and only when this event is the one that can
    // produce a notice. The question is whether the subscription CROSSED
    // into LIMITED, and after the update every row reads LIMITED whether it
    // just got there or has been there for a week — Remnawave repeats the
    // event, so notifying on the post-state would notify on every repeat.
    const beforeLimited =
      update.status === SubscriptionStatus.LIMITED
        ? await this.prismaService.subscription.findMany({
            where,
            select: { ...SubscriptionNoticePayloadService.SELECT, userId: true, status: true },
          })
        : [];

    // A ROW WITH NO END TAKES NO DATE FROM REMNAWAVE, outside the model too
    // (`withLocalOpenEndKept`): when this event states a date, those rows are
    // written apart, without it and without an EXPIRED derived from it. That
    // is the date an older CREATE gave a lifetime row (thirty days), or an edit
    // made in Remnawave's UI; either would have ended a subscription sold for
    // ever. An event with no date, or "no end", stays the single statement it
    // always was, and so does the common one — a dated row reached — which is
    // what keeps the hottest path this service has on one write: the second
    // statement runs only when the first reached no row. A profile names one
    // row but for a duplicate pair, and a row with no end beside a dated
    // duplicate takes nothing from such an event (merge the pair).
    //
    // THE AUTOPAY GRACE IS NOT AN END either (`autopay-grace.util.ts`). While a
    // provider-managed charge is on its way, the panel is told a date up to the
    // grace past the row's own end, and a `user.*` event may well be the echo
    // of that very push: a row whose own end lies inside the window below the
    // stated date keeps it. The date is not written, and neither is the
    // ACTIVE/LIMITED it derives once that end has passed — that is exactly the
    // write that would revive a row the paid period has already ended. Such a
    // row takes NOTHING from the event: its profile is read live by the cabinet
    // and the ↻ refresh, and the grace sweep's own push writes the panel's
    // answer (`panel-answer-status.ts`). One statement, not two: the exclusion
    // lives in the WHERE, so the hottest path this service has stays one write.
    const statesADate = mirroredExpiresAt instanceof Date;
    // The row ends for which the stated date IS the grace, as a range on
    // `expiresAt` — the same predicate `isAutopayGraceDate` reads row by row.
    const graceEnds = statesADate ? autopayGraceEndRange(mirroredExpiresAt) : null;
    const datedWhere: Prisma.SubscriptionWhereInput =
      statesADate && graceEnds !== null
        ? { ...outsideModel, expiresAt: { not: null }, NOT: { expiresAt: graceEnds } }
        : statesADate
          ? { ...outsideModel, expiresAt: { not: null } }
          : outsideModel;
    const result = await this.prismaService.subscription.updateMany({
      where: datedWhere,
      data: update,
    });
    const openEndedUpdate = withLocalOpenEndKept(update, null);
    const openEnded =
      statesADate && result.count === 0 && Object.keys(openEndedUpdate).length > 0
        ? await this.prismaService.subscription.updateMany({
            where: { ...outsideModel, expiresAt: null },
            data: openEndedUpdate,
          })
        : { count: 0 };
    const dateReport = DATE_REPORTS.has(normalizedEvent) && statesADate;
    // The event's own instant, read once: the term model is judged by it below.
    const eventAt = webhookEventTime(payload, new Date());

    // Additive second pass, never a replacement for the write above. It exists
    // only to move `planSnapshot` to wherever the columns just landed, and it
    // writes nothing else — on the rows outside the term model, the only ones
    // whose columns that write moved.
    //
    // KNOWN LIMIT, accepted: this is a read-modify-write on the JSON with no
    // row lock, so two panel events for the same profile arriving together can
    // clobber each other's key. Doing it in one statement means
    // `UPDATE … SET plan_snapshot = plan_snapshot || …`, which needs
    // `panelIdentityWhere`'s predicate restated in raw SQL — a THIRD expression
    // of "which row does this panel identity name", after this one and
    // `panel-user-address.ts`'s plural sibling. A stale limit that the next
    // renewal corrects anyway is the smaller hazard than a divergent identity
    // predicate, which would silently reconcile the wrong customer.
    if (result.count + openEnded.count > 0 && mirrorsALimit) {
      const targets = await this.prismaService.subscription.findMany({
        // The rows the statements above wrote: when only the dated one ran,
        // not a row with no end beside it, whose columns did not move.
        where: datedWhere,
        select: { id: true, planSnapshot: true },
      });
      for (const target of targets) {
        let planSnapshot = target.planSnapshot as unknown;
        if (mirroredTrafficLimit !== undefined) {
          planSnapshot = patchSnapshotNumeric(planSnapshot, 'trafficLimit', mirroredTrafficLimit);
        }
        if (mirroredDeviceLimit !== undefined) {
          planSnapshot = patchSnapshotNumeric(planSnapshot, 'deviceLimit', mirroredDeviceLimit);
        }
        await this.prismaService.subscription.update({
          where: { id: target.id },
          data: { planSnapshot: planSnapshot as Prisma.InputJsonValue },
        });
      }
    }

    const inModel = modelDecides
      ? await this.reconcileRowsInTermModel({
          normalizedEvent,
          where,
          remnawaveId,
          eventAt,
          status,
          expiresAt: mirroredExpiresAt,
          trafficLimitBytes,
          hwidDeviceLimit: mirroredDeviceLimit,
          usedTrafficBytes: this.readUsedTrafficBytes(data),
          dateReport,
          rowsOutsideModel: result.count + openEnded.count,
        })
      : NO_ROWS_IN_MODEL;

    // ONE MESSAGE PER CUSTOMER, not one per row.
    //
    // `panelIdentityWhere` matches `remnawaveId` OR `remnawavePanelId`, and
    // `remnawaveId` carries no unique constraint — the schema says so in as
    // many words, and `stale-panel-link.ts` names the duplicate pairs the old
    // importer produced as a live production state. A customer holding two
    // rows for one panel profile would therefore be told twice, by one
    // webhook, that their traffic ran out. The expiry emitters already dedup
    // per user; this one did not.
    //
    // And only a row that TOOK the LIMITED: a row in the model whose status
    // the panel's own push outranks has crossed nothing — the top-up it just
    // paid for is what the event predates.
    const notified = new Set<string>();
    for (const subscription of beforeLimited) {
      if (subscription.status === SubscriptionStatus.LIMITED) continue;
      if (inModel.statusWithheld.has(subscription.id)) continue;
      if (notified.has(subscription.userId)) continue;
      notified.add(subscription.userId);
      await this.notifyTrafficLimited(subscription);
    }

    const outsideWritten = result.count + openEnded.count;
    if (outsideWritten + inModel.written > 0) {
      this.logger.log(
        `Reconciled ${outsideWritten + inModel.written} subscription(s) from panel event ${normalizedEvent} ` +
          `(remnawaveId=${remnawaveId}${inModel.written > 0 ? `, ${inModel.written} in the term model` : ''})`,
      );
    }
    // Outside the model a row takes the event as it always did — except a row
    // with no end, which takes nothing of a date report, and a row holding the
    // autopay grace, which takes nothing of the date (`autopay-grace.util.ts`).
    const outsideReached = result.count + (dateReport ? 0 : openEnded.count);
    return {
      reachedNoRow: outsideWritten + inModel.rows > 0 && outsideReached + inModel.reached === 0,
    };
  }

  /**
   * The rows `where` names that are IN the term model (an ACTIVE term), for an
   * event that states a limit or an expiry — the rules are under "In the term
   * model" in `reconcileSubscriptionFromEvent`, and they are the rule every
   * Remnawave read-back shares (`term-model-readback.ts`). Per row:
   *
   *  - STATUS and EXPIRY are written unless the panel's own state outranks
   *    the event — one decision for both — and a row with no end takes no
   *    stated date, nor an EXPIRED derived from it (`keepsOpenEnd`); a stated
   *    date that is the AUTOPAY GRACE is not taken either, nor the ACTIVE or
   *    LIMITED it derives once the row's own end has passed (`autopayGrace`,
   *    `autopay-grace.util.ts`);
   *  - while the panel's latest push has FAILED, a LIMITED is still taken when
   *    the traffic the event reports used is at or over the row's OWN limit
   *    (the owner, 24.09.2026): that push may never land, and the counter
   *    proves the customer is out of traffic on our own terms. When only our
   *    unpushed top-up puts the limit above the usage, it stays withheld, and
   *    so does everything else the event says;
   *  - LIMITS are never written. When the event is newer than the panel's own
   *    state and the profile holds other limits than rezeis would push, ONE
   *    UPDATE is queued to push rezeis' own again — never for a profile two
   *    live rows name, a row with no panel link, or a profile the event
   *    reports deleted (`judgeTermModelReadback` says why for each).
   *
   * Returns how many rows it found, wrote and reached, and which did not take
   * the status.
   */
  private async reconcileRowsInTermModel(input: {
    readonly normalizedEvent: string;
    readonly where: Prisma.SubscriptionWhereInput;
    readonly remnawaveId: string;
    /** When the panel stamped the event (`webhookEventTime`). */
    readonly eventAt: Date;
    readonly status: SubscriptionStatus | undefined;
    /** `null`: the event states "no end" (`panelExpiryToLocal`); `undefined`: no expiry stated. */
    readonly expiresAt: Date | null | undefined;
    /** As the panel stated them — bytes, and devices `>= 0` — or `undefined`. */
    readonly trafficLimitBytes: number | undefined;
    readonly hwidDeviceLimit: number | undefined;
    /** The traffic the event reports used (`readUsedTrafficBytes`), or `null`. */
    readonly usedTrafficBytes: number | null;
    /** The event is a date report stating a date (`DATE_REPORTS`). */
    readonly dateReport: boolean;
    /** How many rows outside the model the same identity named. */
    readonly rowsOutsideModel: number;
  }): Promise<TermModelRowsOutcome> {
    const rows = await this.prismaService.subscription.findMany({
      where: { ...input.where, ...IN_TERM_MODEL },
      select: { id: true, remnawaveId: true, trafficLimit: true, deviceLimit: true, status: true, expiresAt: true },
    });
    if (rows.length === 0) return NO_ROWS_IN_MODEL;
    const sharedProfile = rows.length + input.rowsOutsideModel > 1;

    let written = 0;
    let reached = 0;
    const statusWithheld = new Set<string>();
    for (const row of rows) {
      const verdict = await judgeTermModelReadback(this.prismaService, {
        subscriptionId: row.id,
        remnawaveId: row.remnawaveId,
        columns: row,
        stated: {
          ...(input.trafficLimitBytes === undefined ? {} : { trafficLimitBytes: input.trafficLimitBytes }),
          ...(input.hwidDeviceLimit === undefined ? {} : { hwidDeviceLimit: input.hwidDeviceLimit }),
        },
        readAt: input.eventAt,
        sharedProfile,
        profileDeleted: input.normalizedEvent === 'user.deleted',
        localExpiresAt: row.expiresAt,
        statedExpiresAt: input.expiresAt,
      });

      const data: Prisma.SubscriptionUpdateManyMutationInput = {
        ...withoutWithheldReadbackFields(
          {
            ...(input.status === undefined ? {} : { status: input.status }),
            ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
          },
          verdict,
        ),
      };
      const provenLimited =
        verdict.outrankedByFailedPush &&
        input.status === SubscriptionStatus.LIMITED &&
        trafficAtOrOverOwnLimit(input.usedTrafficBytes, row.trafficLimit);
      if (provenLimited) data.status = SubscriptionStatus.LIMITED;
      if (input.status !== undefined && data.status === undefined) statusWithheld.add(row.id);
      if (verdict.takeStatus && !(verdict.keepsOpenEnd && input.dateReport)) reached += 1;
      this.logWithheld(input, row, data, verdict, provenLimited);
      if (Object.keys(data).length > 0) {
        const result = await this.prismaService.subscription.updateMany({
          where: { id: row.id, status: { not: SubscriptionStatus.DELETED } },
          data,
        });
        written += result.count;
      }

      // After the write above: the push is built from the columns when it
      // runs, and must carry an expiry this same event may just have brought.
      // Queued at once when this runtime has the queue; otherwise the
      // five-minute profile-sync sweep picks the PENDING row up.
      const queue = this.resolveProfileSyncQueue();
      await finishTermModelReadback(this.prismaService, verdict, {
        subscriptionId: row.id,
        profile: input.remnawaveId,
        source: 'Remnawave webhook',
        logger: this.logger,
        ...(queue === null ? {} : { enqueue: (syncJobId: string) => queue.enqueue(syncJobId) }),
      });
    }
    return { rows: rows.length, written, reached, statusWithheld };
  }

  /**
   * One line for a row in the model that did not take what the event said —
   * only when that changed something: the echo of every push of ours is
   * outranked by definition, and says what the row already holds.
   */
  private logWithheld(
    input: { readonly normalizedEvent: string; readonly status: SubscriptionStatus | undefined; readonly expiresAt: Date | null | undefined },
    row: { readonly id: string; readonly status: SubscriptionStatus; readonly expiresAt: Date | null },
    written: Prisma.SubscriptionUpdateManyMutationInput,
    verdict: Pick<TermModelReadbackVerdict, 'takeStatus' | 'autopayGrace'>,
    provenLimited: boolean,
  ): void {
    const withheld = [
      ...(input.status !== undefined && written.status === undefined && input.status !== row.status
        ? [`status ${input.status} (keeps ${row.status})`]
        : []),
      ...(input.expiresAt !== undefined &&
      written.expiresAt === undefined &&
      input.expiresAt?.getTime() !== row.expiresAt?.getTime()
        ? [`expiry ${input.expiresAt?.toISOString() ?? 'none'} (keeps ${row.expiresAt?.toISOString() ?? 'none'})`]
        : []),
    ];
    if (withheld.length === 0) return;
    const why = !verdict.takeStatus
      ? "stamped before the panel's own last change or traffic reset reached Remnawave" +
        (provenLimited ? ' (a failed push; LIMITED taken on the traffic used)' : '')
      : verdict.autopayGrace !== null && verdict.autopayGrace !== undefined
        ? "the profile holds the autopay grace, not an end (autopay-grace.util.ts)"
        : "the subscription has no end date, and the profile's date is not one of ours";
    this.logger.log(
      `Remnawave webhook ${input.normalizedEvent} not taken for subscription ${row.id} (in the term model): ` +
        `${withheld.join(', ')} — ${why}`,
    );
  }


  /**
   * Coerces panel traffic counters (bytes) from number | numeric string | bigint
   * into a finite JS number. Mirrors remnawave-api.service coerceTrafficNumber so
   * JSON-stringified webhooks still trigger first-traffic cards.
   */
  private coerceTrafficNumber(value: unknown): number | null {
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'bigint') {
      // Only accept values that fit safely in Number (panel counters are far below).
      if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
        return null;
      }
      return Number(value);
    }
    if (typeof value === 'string' && value.trim() !== '') {
      const parsed = Number(value.trim());
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  }

  /**
   * Reads the panel's *used* traffic counter (bytes) out of a webhook `data`
   * object — NESTED SHAPE FIRST.
   *
   * `RemnawaveWebhookUserEventsDto.data` declares no top-level
   * `usedTrafficBytes` in ANY spec it was checked in (3.3.2 and 3.4.3, and
   * every 2.x one before them): each puts the counter inside the required
   * `userTraffic` container, as `data.userTraffic.usedTrafficBytes`. Probing
   * only the flat spelling therefore read `undefined` out of every real
   * payload and silently disabled both consumers of this value —
   * `User.firstTrafficAt` (nothing else writes that column) was never claimed,
   * and `meta.usedTrafficBytes` was never set, so the card formatter's
   * `typeof … === 'number'` gate dropped the traffic line from every Remnawave
   * card, including `user.bandwidth_usage_threshold_reached`, whose entire
   * purpose is reporting consumption.
   *
   * Probe order mirrors the REST reader
   * (`RemnawaveApiService.getPanelUserUsage`) rather than inventing a second
   * convention. The flat spellings are kept as a trailing fallback —
   * they match nothing any spec sends, but they cost nothing and keep any
   * relayed/flattened payload working.
   */
  private readUsedTrafficBytes(data: Record<string, unknown>): number | null {
    const nested = data['userTraffic'];
    if (nested !== null && typeof nested === 'object') {
      const parsed = this.coerceTrafficNumber(
        (nested as Record<string, unknown>)['usedTrafficBytes'],
      );
      if (parsed !== null) return parsed;
    }
    return (
      this.coerceTrafficNumber(data['usedTrafficBytes']) ??
      this.coerceTrafficNumber(data['usedTraffic'])
    );
  }

  /**
   * Writes what this event says about the connection onto EVERY local
   * subscription the panel identity names — `panelIdentityWhere`, the same
   * rows `reconcileSubscriptionFromEvent` mirrors, duplicates included.
   *
   * Connected → the evidence (verified at the event's time when it carried a
   * block); not connected → the verification clock only, and only on rows with
   * no evidence; unknown (no block, and no event name that says more) → nothing.
   * A profile no local row names writes nothing and throws nothing.
   */
  private async recordConnectSignal(
    payload: Record<string, unknown>,
    connect: WebhookConnectReading,
  ): Promise<void> {
    const identity = readWebhookPanelIdentity(payload);
    if (identity === null) return;
    const subscriptions = panelIdentityWhere(identity);
    if (connect.evidence.kind === 'connected') {
      await recordConnectEvidence(this.prismaService, {
        subscriptions,
        at: connect.evidence.at,
        source: 'webhook',
        checkedAt: connect.hasBlock ? connect.eventAt : null,
      });
      return;
    }
    if (connect.evidence.kind === 'not_connected') {
      await recordCheck(this.prismaService, { subscriptions, checkedAt: connect.eventAt });
    }
  }

  private async resolveLocalUserContext(payload: Record<string, unknown>): Promise<LocalUserContext | null> {
    const metadata = this.extractEventMetadata('user.context', payload);
    const remnawaveId = typeof metadata['remnawaveId'] === 'string' ? metadata['remnawaveId'] : null;
    const telegramId = typeof metadata['telegramId'] === 'string' ? metadata['telegramId'] : null;

    if (remnawaveId !== null) {
      const subscription = await this.prismaService.subscription.findFirst({
        where: { ...panelIdentityWhere(remnawaveId), status: { not: SubscriptionStatus.DELETED } },
        orderBy: { updatedAt: 'desc' },
        select: {
          id: true,
          status: true,
          trafficLimit: true,
          deviceLimit: true,
          expiresAt: true,
          planSnapshot: true,
          user: { select: { id: true, telegramId: true, name: true, username: true } },
        },
      });
      if (subscription !== null) return { user: subscription.user, subscription };
    }

    if (telegramId === null || !/^\d+$/.test(telegramId)) return null;
    const user = await this.prismaService.user.findUnique({
      where: { telegramId: BigInt(telegramId) },
      select: { id: true, telegramId: true, name: true, username: true },
    });
    return user === null ? null : { user, subscription: null };
  }

  /**
   * Tells the customer their traffic limit was reached.
   *
   * ── Why this lives here and nowhere else ─────────────────────────────
   *
   * The `limited` template has shipped since the bot-map module landed —
   * editable, toggleable, with its own buttons, wired into the notification
   * target resolver — and nothing ever created one. It could not have: a
   * traffic limit is reached by usage, so there is no clock a scheduled pass
   * could watch. The panel is the only party that knows, and this is where
   * the panel tells us.
   *
   * ── Best-effort, deliberately ────────────────────────────────────────
   *
   * The webhook's job is to reconcile our row with the panel, and that has
   * already happened by the time this runs. A notification that fails must
   * not fail the reconciliation — the customer would then keep a row saying
   * ACTIVE while their access is restricted, which is a worse wrong than a
   * missing message.
   */
  private async notifyTrafficLimited(subscription: {
    readonly id: string;
    readonly userId: string;
    readonly expiresAt: Date | null;
    readonly planSnapshot: unknown;
    readonly trafficLimit: number | null;
    readonly deviceLimit: number;
    readonly remnawaveId: string | null;
    readonly remnawavePanelId: number | null;
    readonly remnawavePanelUsername: string | null;
  }): Promise<void> {
    try {
      const payload = await this.noticePayload.build(subscription, { daysLeft: 0 });
      await this.userNotifications.create({
        userId: subscription.userId,
        type: 'limited',
        payload,
      });
      this.logger.log(`Traffic-limit notice created for subscription ${subscription.id}`);
    } catch (err) {
      this.logger.warn(
        `Traffic-limit notice failed for ${subscription.id}: ${(err as Error).message}`,
      );
    }
  }

  /**
   * The same notice, for a crossing into LIMITED that Remnawave's ANSWER to a
   * push of rezeis' own reported (`ProfileSyncProcessor`, through
   * `profile-sync/panel-answer-status.ts`).
   *
   * That answer is the only carrier such a crossing has left. Remnawave never
   * derives LIMITED on a PATCH, so an answer saying LIMITED means the customer
   * ran out BEFORE the push landed — and the `user.limited` sent at that
   * moment is stamped before the push completed, so the rule every read-back
   * shares withheld it, with its notice. One notice per crossing, as here: the
   * caller moves the row to LIMITED from another status, under its lock.
   *
   * Best-effort, like the webhook's own: the status is already written.
   */
  public async notifyTrafficLimitedFromPushAnswer(subscriptionId: string): Promise<void> {
    try {
      const subscription = await this.prismaService.subscription.findUnique({
        where: { id: subscriptionId },
        select: SubscriptionNoticePayloadService.SELECT,
      });
      if (subscription === null) return;
      await this.notifyTrafficLimited(subscription);
    } catch (err: unknown) {
      this.logger.warn(
        `Traffic-limit notice failed for ${subscriptionId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Fills `User.firstTrafficAt` from connection evidence and, when this call
   * won the claim AND the evidence is at most a day old, announces it.
   *
   * The column now takes the evidence's own time (`firstConnectedAt ??
   * onlineAt ?? the event's time`), not the moment this webhook arrived. And
   * the event is kept for a FIRST connection: a customer who connected months
   * ago and is only now heard about — the first webhook after the operator set
   * them up, a customer whose earlier events were lost — gets the column filled
   * and no card or pop-up telling the operator they "started using traffic".
   */
  private async emitFirstTrafficUsage(
    eventType: string,
    payload: Record<string, unknown>,
    context: LocalUserContext,
    connectedAt: Date,
  ): Promise<void> {
    const claimed = await claimFirstTraffic(this.prismaService, context.user.id, connectedAt);
    if (!claimed) return;
    if (!firstTrafficEventDue(connectedAt, new Date())) return;

    this.systemEvents.info(
      EVENT_TYPES.USER_FIRST_TRAFFIC,
      'USER',
      'User started using traffic',
      this.enrichUserMetadata(this.extractEventMetadata(eventType, payload), context),
    );
  }

  private enrichUserMetadata(
    metadata: Record<string, unknown>,
    context: LocalUserContext | null,
  ): Record<string, unknown> {
    if (context === null) return metadata;

    const enriched = { ...metadata };
    enriched['userId'] = context.user.id;
    if (context.user.telegramId !== null) enriched['telegramId'] = context.user.telegramId.toString();
    if (context.user.name) enriched['userName'] = context.user.name;
    if (context.user.username) enriched['username'] = context.user.username;

    if (context.subscription !== null) {
      enriched['subscriptionId'] = context.subscription.id;
      enriched['status'] = context.subscription.status;
      enriched['deviceLimit'] = context.subscription.deviceLimit;
      // Every card built from a panel webhook comes through here, so this is
      // the one place that has to know: the panel's payload names ITS profile
      // and knows nothing of our plans, and without this a card saying a
      // customer's traffic ran out could not say on which plan.
      const planName = planNameFromSnapshot(context.subscription.planSnapshot);
      if (planName !== null) enriched['planName'] = planName;
      if (context.subscription.expiresAt !== null) enriched['expireAt'] = context.subscription.expiresAt.toISOString();
      if (enriched['trafficLimitBytes'] === undefined && context.subscription.trafficLimit !== null) {
        enriched['trafficLimitBytes'] = context.subscription.trafficLimit * 1024 ** 3;
      }
    }
    return enriched;
  }

  /**
   * Maps a raw Remnawave webhook payload onto the card metadata keys the
   * formatter understands. Reads from `payload.data` with a flat
   * fallback, plus the envelope `payload.meta`. Only documented,
   * non-sensitive fields are surfaced.
   */
  private extractEventMetadata(
    eventType: string,
    payload: Record<string, unknown>,
  ): Record<string, unknown> {
    const data =
      payload['data'] !== null && typeof payload['data'] === 'object'
        ? (payload['data'] as Record<string, unknown>)
        : payload;
    const str = (key: string): string | undefined => {
      const v = data[key];
      return typeof v === 'string' && v.length > 0 ? v : undefined;
    };
    const num = (key: string): number | undefined => {
      const v = data[key];
      return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
    };

    const meta: Record<string, unknown> = { remnawaveEvent: eventType, source: 'REMNAWAVE_WEBHOOK' };

    // User-scoped fields
    const username = str('username');
    if (username) meta['remnawaveUsername'] = username;
    const uuid = str('uuid');
    // Panel identity, in the shape `Subscription.remnawaveId` holds — the
    // numeric `id`, because a user has no uuid to be had (see
    // `readWebhookPanelIdentity`).
    //
    // Node-scoped events are read by `uuid` alone. A node row still carries a
    // `uuid` in every supported version (3.3.2 and 3.4.3 declare one next to
    // its `id`), so the numeric read has nothing to do there — and it must
    // not fire: this key is compared against
    // `Subscription.remnawaveId`, where node `id: 12` and customer `id: 12` are
    // the same string, and a malformed node event would otherwise name a
    // customer chosen by coincidence.
    const isNodeEvent = eventType.toLowerCase().includes('node');
    const identity = isNodeEvent ? uuid ?? null : readWebhookPanelIdentity(payload);
    if (identity !== null) meta['remnawaveId'] = identity;
    const telegramId = str('telegramId') ?? (num('telegramId') !== undefined ? String(num('telegramId')) : undefined);
    if (telegramId) meta['telegramId'] = telegramId;
    const expireAt = str('expireAt');
    if (expireAt) meta['expireAt'] = expireAt;
    const trafficLimit =
      this.coerceTrafficNumber(data['trafficLimitBytes']) ?? num('trafficLimitBytes') ?? null;
    if (trafficLimit !== null) meta['trafficLimitBytes'] = trafficLimit;
    const usedTraffic = this.readUsedTrafficBytes(data);
    if (usedTraffic !== null) meta['usedTrafficBytes'] = usedTraffic;

    // Envelope `meta` — the ONLY part of the payload outside `data` that
    // carries card detail, and the only reason this method looks at the root.
    //
    // Every expiry warning arrives under the one name `user.expiration`, with
    // the distinguishing number in `meta.expiration` (`number | null`), not in
    // the name. Mapping the name alone would therefore drop the one field that
    // says WHICH warning fired. The event still renders usefully without it —
    // `data.expireAt` is required and already feeds the card's expiry line —
    // so this is added detail, not the whole card.
    //
    // Surfaced under a prefixed key without a unit in the name: the spec does
    // not document what the number counts, so naming it `…Hours` would be a
    // guess. Read-only, like the rest of this method — the raw payload must
    // stay untouched for the reconcile path.
    const envelopeMeta = payload['meta'];
    if (envelopeMeta !== null && typeof envelopeMeta === 'object' && !Array.isArray(envelopeMeta)) {
      const expiration = (envelopeMeta as Record<string, unknown>)['expiration'];
      if (typeof expiration === 'number' && Number.isFinite(expiration)) {
        meta['remnawaveExpiration'] = expiration;
      }
    }

    // Node-scoped fields
    const nodeName = str('name') ?? str('nodeName');
    if (nodeName && isNodeEvent) meta['nodeName'] = nodeName;
    const nodeUuid = str('nodeUuid');
    if (nodeUuid) meta['nodeUuid'] = nodeUuid;
    else if (isNodeEvent && uuid) meta['nodeUuid'] = uuid;
    const countryCode = str('countryCode');
    if (countryCode) meta['countryCode'] = countryCode;
    const address = str('address');
    if (address && isNodeEvent) meta['nodeAddress'] = address;

    return meta;
  }

  /**
   * Returns recent webhook events for the Activity Feed.
   */
  public async getRecentEvents(limit = 50): Promise<WebhookEventSummary[]> {
    const events = await this.prismaService.remnawaveWebhookEvent.findMany({
      orderBy: { createdAt: 'desc' },
      take: limit,
      select: {
        id: true,
        eventType: true,
        payload: true,
        createdAt: true,
        isProcessed: true,
      },
    });

    return events.map((e) => ({
      id: e.id,
      eventType: e.eventType,
      payload: e.payload as Record<string, unknown>,
      createdAt: e.createdAt.toISOString(),
      isProcessed: e.isProcessed,
    }));
  }

  /**
   * Removes sensitive fields from webhook payloads before storage.
   *
   * Allow-list based and applied at EVERY depth — `WEBHOOK_PAYLOAD_ALLOWED_KEYS`
   * carries the rule and the reasoning, read it before adding a field.
   *
   * The previous version deleted four hard-coded ROOT keys, which stripped
   * nothing whatsoever: Remnawave nests the user object under `data` (and
   * under `data.user` for hwid-device and torrent-blocker events), so every
   * credential sat one or two levels below the keys being deleted and went
   * into the column, and out to the Activity Feed, in plaintext.
   */
  private sanitizePayload(payload: Record<string, unknown>): Record<string, unknown> {
    return redactToAllowedKeys(payload) as Record<string, unknown>;
  }
}

export interface WebhookEventSummary {
  readonly id: string;
  readonly eventType: string;
  readonly payload: Record<string, unknown>;
  readonly createdAt: string;
  readonly isProcessed: boolean;
}

/**
 * Where the panel has to point its webhook, as this deployment serves it. The
 * global prefix (`/api`) is applied by Nest and is not part of the route
 * controller's path — the operator pastes the whole thing into Remnawave.
 */
export const WEBHOOK_RECEIVER_PATH = '/api/webhook/remnawave';

/**
 * What the admin panel can say about the webhook without reading logs:
 * whether a secret is configured, whether a delivery ever arrived, and how
 * many payloads this process refused. The receiver address is served too —
 * until now it lived only in the README and in `.env.example`.
 */
export interface WebhookHealthInterface {
  readonly receiverPath: string;
  readonly secretConfigured: boolean;
  /** Production without a secret refuses every payload — the feed cannot fill. */
  readonly failClosed: boolean;
  readonly lastEventAt: string | null;
  readonly lastEventType: string | null;
  readonly eventsLastDay: number;
  /** Refusals since this process started; not persisted (see the field's note). */
  readonly rejectedSinceStart: number;
  readonly lastRejectedAt: string | null;
}

/**
 * Constant-time comparison of two hex-encoded digests. Falls back to a plain
 * (still constant-time) `false` when the candidate is not a same-length hex
 * string, so a malformed signature header can't throw or leak length via an
 * exception path.
 */
function timingSafeEqualHex(candidate: string, expected: string): boolean {
  if (candidate.length !== expected.length) {
    return false;
  }
  let candidateBuf: Buffer;
  let expectedBuf: Buffer;
  try {
    candidateBuf = Buffer.from(candidate, 'hex');
    expectedBuf = Buffer.from(expected, 'hex');
  } catch {
    return false;
  }
  if (candidateBuf.length !== expectedBuf.length || candidateBuf.length === 0) {
    return false;
  }
  return timingSafeEqual(candidateBuf, expectedBuf);
}

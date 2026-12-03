import { HttpService } from '@nestjs/axios';
import { Prisma, Transaction } from '@prisma/client';
import { firstValueFrom } from 'rxjs';

import { readOptionalString, readRecord } from '../services/payment-provider-execution.helpers';
import {
  CASHERA_API_ORIGIN,
  CASHERA_API_PREFIX,
  CASHERA_CALL_TIMEOUT_MS,
  CASHERA_FIRST_CHARGE_KEY,
  casheraSignedHeaders,
} from './cashera-api.util';
import { redactPaymentDiagnosticMessage } from './payment-provider-error.util';
import { PROVIDER_SUBSCRIPTION_CHARGE } from './refund-autopay.util';

/**
 * Cashera's refunds (docs.cashera.cash «Возврат платежа», read 23.11.2026):
 *
 *  - `POST /integration/transactions/{uuid}/refund`, an empty body, SIGNED
 *    (`X-Timestamp`, `X-Signature`): a REQUEST for the whole of a paid
 *    payment, which a Cashera administrator approves or rejects — «201 Created
 *    не означает, что плательщик уже получил деньги». Asked again it answers
 *    the same request with its status now; a rejected or finished one is not
 *    reopened. Part of a payment cannot be refunded.
 *  - `GET` on the same path (signed too): the request and its status, 404 while
 *    there is none — made through the API or in Cashera's dashboard alike.
 *  - Once Cashera has the provider's confirmation the payment turns `refunded`
 *    and the ordinary payment callback is sent; nothing is sent for the
 *    request's other statuses.
 */
export const CASHERA_REFUND_KEY = 'casheraRefund';

/** What a request's status means for the panel and what the operator is shown. */
export type CasheraRefundPhase = 'REQUESTED' | 'APPROVED' | 'COMPLETED' | 'DECLINED' | 'SUPERSEDED' | 'UNKNOWN';

/**
 * `requested` waits for Cashera's decision. Every status after an approval —
 * checking it with the provider, sending it, waiting for the provider, a
 * provider's own review, an unclear result Cashera reconciles — is the same
 * thing to the operator: approved, the money is on its way. `completed` is the
 * money back; `rejected` (the administrator) and `unsupported` (the provider)
 * are a refusal; `superseded` is a payment that changed meanwhile (a
 * chargeback). A word this build does not know is UNKNOWN, never an end.
 */
export function casheraRefundPhase(status: string | null): CasheraRefundPhase {
  switch ((status ?? '').trim().toLowerCase()) {
    case 'requested':
      return 'REQUESTED';
    case 'checking':
    case 'check_failed':
    case 'submitting':
    case 'submitted':
    case 'manual_review':
    case 'ambiguous':
      return 'APPROVED';
    case 'completed':
      return 'COMPLETED';
    case 'rejected':
    case 'unsupported':
      return 'DECLINED';
    case 'superseded':
      return 'SUPERSEDED';
    default:
      return 'UNKNOWN';
  }
}

/** The phases after which Cashera's request is not asked about again. */
export const CASHERA_REFUND_FINAL_PHASES: ReadonlySet<CasheraRefundPhase> = new Set(['COMPLETED', 'DECLINED', 'SUPERSEDED']);

/** A refund request as Cashera answers it. */
export interface CasheraRefundRequest {
  /** The request's own id (the transaction's uuid is what the path takes). */
  readonly uuid: string;
  readonly transactionUuid: string | null;
  /** Cashera's word, lower-case. */
  readonly status: string;
  readonly phase: CasheraRefundPhase;
  /** «Причина решения администратора, если указана». */
  readonly decisionReason: string | null;
}

/** What the panel keeps of a request on the payment (`gatewayData.casheraRefund`). */
export interface StoredCasheraRefund {
  readonly uuid: string;
  readonly transactionUuid: string;
  readonly status: string;
  readonly phase: CasheraRefundPhase;
  readonly decisionReason: string | null;
  readonly requestedAt: string | null;
  readonly checkedAt: string;
  /** The phase the operator was last told about by a card, so each is told once. */
  readonly toldPhase?: CasheraRefundPhase;
}

/** Cashera refused the call itself (a 4xx or 5xx): its status and what it said. */
export class CasheraRefundRefusedError extends Error {
  public constructor(
    public readonly httpStatus: number,
    detail: string,
  ) {
    super(`Cashera refund refused (HTTP ${httpStatus}): ${detail}`);
  }
}

export function parseCasheraRefund(data: unknown): CasheraRefundRequest | null {
  const root = readRecord(data);
  const record = root['uuid'] === undefined && root['status'] === undefined ? readRecord(root['data']) : root;
  const uuid = readOptionalString(record, ['uuid']);
  const status = readOptionalString(record, ['status'])?.toLowerCase() ?? null;
  if (uuid === null || status === null) return null;
  const reason = readOptionalString(record, ['decision_reason']);
  return {
    uuid,
    transactionUuid: readOptionalString(record, ['transaction_uuid']),
    status,
    phase: casheraRefundPhase(status),
    decisionReason: reason === null ? null : (redactPaymentDiagnosticMessage(reason, 300) ?? null),
  };
}

/** The path a refund of this Cashera transaction is asked on, which is also what is signed. */
export function casheraRefundPath(transactionUuid: string): string {
  return `${CASHERA_API_PREFIX}/integration/transactions/${encodeURIComponent(transactionUuid)}/refund`;
}

/** Asks Cashera to refund the whole of a paid transaction. The request, or a throw. */
export async function requestCasheraRefund(
  http: HttpService,
  settings: Record<string, unknown>,
  transactionUuid: string,
  nowMs: number = Date.now(),
): Promise<CasheraRefundRequest> {
  const path = casheraRefundPath(transactionUuid);
  // No body at all: what is signed is the empty string, and «любые поля → 422».
  const response = await firstValueFrom(
    http.post<unknown>(`${CASHERA_API_ORIGIN}${path}`, undefined, {
      headers: casheraSignedHeaders(settings, 'POST', path, '', nowMs),
      timeout: CASHERA_CALL_TIMEOUT_MS,
      validateStatus: () => true,
    }),
  );
  if (response.status < 200 || response.status >= 300) throw refusal(response.status, response.data);
  const request = parseCasheraRefund(response.data);
  if (request === null) throw new CasheraRefundRefusedError(response.status, 'the answer names no request');
  return request;
}

/** The refund request Cashera holds for a transaction; null while there is none (404). */
export async function readCasheraRefund(
  http: HttpService,
  settings: Record<string, unknown>,
  transactionUuid: string,
  nowMs: number = Date.now(),
): Promise<CasheraRefundRequest | null> {
  const path = casheraRefundPath(transactionUuid);
  const response = await firstValueFrom(
    http.get<unknown>(`${CASHERA_API_ORIGIN}${path}`, {
      headers: casheraSignedHeaders(settings, 'GET', path, '', nowMs),
      timeout: CASHERA_CALL_TIMEOUT_MS,
      validateStatus: () => true,
    }),
  );
  if (response.status === 404) return null;
  if (response.status < 200 || response.status >= 300) throw refusal(response.status, response.data);
  const request = parseCasheraRefund(response.data);
  if (request === null) throw new CasheraRefundRefusedError(response.status, 'the answer names no request');
  return request;
}

/**
 * The Cashera transaction a payment's refund is asked for: a one-off payment's
 * own (`gatewayId`); for an autopay, the charge that paid it — the first one
 * for the checkout of a sign-up (`casheraFirstChargeId`), its own for a later
 * renewal (`providerChargeId`). Null when there is none yet: a sign-up nobody
 * paid, or a checkout whose creation is still claimed.
 */
export function casheraRefundTarget(
  transaction: Pick<Transaction, 'gatewayId' | 'gatewayData' | 'planSnapshot'>,
  isSignUp: boolean,
): string | null {
  const data = readRecord(transaction.gatewayData);
  if (isSignUp) return readOptionalString(data, [CASHERA_FIRST_CHARGE_KEY]);
  if (readRecord(transaction.planSnapshot)['snapshotSource'] === PROVIDER_SUBSCRIPTION_CHARGE) {
    return readOptionalString(data, ['providerChargeId']);
  }
  const gatewayId = transaction.gatewayId;
  return gatewayId === null || gatewayId.length === 0 || gatewayId.startsWith('__') || gatewayId.startsWith('claim:')
    ? null
    : gatewayId;
}

/** The request the panel keeps on a payment, or null for none (or one it cannot read). */
export function readStoredCasheraRefund(gatewayData: Prisma.JsonValue | null): StoredCasheraRefund | null {
  const raw = readRecord(readRecord(gatewayData)[CASHERA_REFUND_KEY]);
  const uuid = readOptionalString(raw, ['uuid']);
  const transactionUuid = readOptionalString(raw, ['transactionUuid']);
  const status = readOptionalString(raw, ['status']);
  const checkedAt = readOptionalString(raw, ['checkedAt']);
  if (uuid === null || transactionUuid === null || status === null || checkedAt === null) return null;
  const told = readOptionalString(raw, ['toldPhase']);
  return {
    uuid,
    transactionUuid,
    status,
    phase: casheraRefundPhase(status),
    decisionReason: readOptionalString(raw, ['decisionReason']),
    requestedAt: readOptionalString(raw, ['requestedAt']),
    checkedAt,
    ...(told === null ? {} : { toldPhase: told as CasheraRefundPhase }),
  };
}

/** The record of a request as Cashera answered it just now, keeping when it was asked for and what was told. */
export function storedCasheraRefund(
  request: CasheraRefundRequest,
  transactionUuid: string,
  previous: StoredCasheraRefund | null,
  now: Date,
  requestedAt: string | null = previous?.requestedAt ?? null,
): StoredCasheraRefund {
  return {
    uuid: request.uuid,
    transactionUuid,
    status: request.status,
    phase: request.phase,
    decisionReason: request.decisionReason,
    requestedAt,
    checkedAt: now.toISOString(),
    ...(previous?.toldPhase === undefined ? {} : { toldPhase: previous.toldPhase }),
  };
}

function refusal(status: number, data: unknown): CasheraRefundRefusedError {
  const message = readOptionalString(readRecord(data), ['message']);
  return new CasheraRefundRefusedError(
    status,
    redactPaymentDiagnosticMessage(message ?? JSON.stringify(data ?? null), 300) ?? 'no body',
  );
}

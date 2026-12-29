import { Injectable, NotFoundException, BadRequestException } from '@nestjs/common';
import {
  Broadcast,
  BroadcastAudience,
  BroadcastMessageStatus,
  BroadcastStatus,
  Prisma,
} from '@prisma/client';

import {
  isUnreadableConnectFilter,
  normalizeAudienceFilter,
  resolveAudienceWhere,
  withPlanScope,
  type BroadcastAudienceFilter,
  type BroadcastConnectFilter,
  type UnreadableConnectFilter,
} from '../utils/broadcast-audience.util';

import { PrismaService } from '../../../common/prisma/prisma.service';
import {
  CONNECT_AUDIENCE_MAX_USERS,
  CONNECT_AUDIENCE_TOO_LARGE_MESSAGE,
  ConnectAudienceService,
  ConnectAudienceTooLargeError,
  connectAudienceHealthView,
  connectAudienceUsable,
  isStatementTimeout,
} from '../../connect-audience/services/connect-audience.service';
import type {
  ConnectSignalHealth,
  ConnectSignalState,
} from '../../connect-signal/services/connect-signal-health.service';
import { CurrentAdminInterface } from '../../auth/interfaces/current-admin.interface';
import type { RequestMetadataInterface } from '../../auth/interfaces/request-metadata.interface';
import { normalizeCode } from '../../promocodes/utils/code-normalizer.util';
import {
  BROADCAST_BLOCKED_REASON,
  BROADCAST_NO_TELEGRAM_LEGACY_REASON,
  BROADCAST_NO_TELEGRAM_REASON,
  TELEGRAM_CAPTION_LIMIT,
} from '../broadcast.constants';
import {
  BROADCAST_AUDIT_ACTIONS,
  BROADCAST_AUDIT_TARGET_TYPE,
  type BroadcastAuditAction,
} from '../utils/broadcast-audit.util';
import { captionOverflowOf } from '../utils/broadcast-caption.util';
import { PROMOCODE_INCLUDE_ACTIVATIONS_COUNT } from '../../promocodes/utils/promocode-mappers.util';
import {
  BroadcastPayloadDto,
  CreateBroadcastDraftDto,
  UpdateBroadcastDraftDto,
} from '../dto/broadcast-payload.dto';
import {
  BroadcastAudiencePreviewInterface,
  BroadcastConnectPreviewInterface,
  BroadcastConnectRefusal,
  BroadcastInterface,
  BroadcastPayloadInterface,
  BroadcastRecipientPageInterface,
} from '../interfaces/broadcast.interface';
import {
  BroadcastPromoStatus,
  evaluateBroadcastPromocode,
  isBroadcastPromocodeUsable,
} from '../utils/broadcast-promo.util';
import { NOT_ANONYMIZED_USER } from '../../users/utils/anonymized-user.util';

/**
 * What staging hears back about «Подключение VPN»: the people, or why there
 * are none to send to — in the shape `checkPromoCodeDispatchable` answers, so
 * staging decides for itself what a refusal does to the broadcast.
 */
export type ConnectAudienceVerdict =
  | { readonly ok: true; readonly userIds: readonly string[] }
  | {
      readonly ok: false;
      /** `signal_down`: the connection signal is `webhooks_only` or `blind`. */
      readonly refusal: BroadcastConnectRefusal | 'failed';
      /** A whole sentence for the operator's event, after «Рассылка не отправлена.» */
      readonly reason: string;
      readonly metadata: Readonly<Record<string, unknown>>;
    };

@Injectable()
export class BroadcastService {
  public constructor(
    private readonly prismaService: PrismaService,
    // REQUIRED, like the promo gate in delivery: a broadcast filtered by
    // «Подключение VPN» cannot be counted or staged without it, and a missing
    // resolver must stop Nest at boot rather than surface as a send.
    private readonly connectAudience: ConnectAudienceService,
  ) {}

  /**
   * Writes down that a send is pending, and when.
   *
   * `scheduledFor === null` is an immediate send: the row stays DRAFT and the
   * job is already on its way, so there is nothing to remember. A scheduled one
   * becomes SCHEDULED with its due time and its job id — the three facts the
   * panel needs to show it, the operator needs to cancel it, and the reconciler
   * needs to notice a schedule whose job never fired.
   */
  /**
   * Telegram refuses a caption over its own limit, and it refuses it once per
   * recipient — so an over-long media broadcast used to fail four hundred
   * times over and read as four hundred unrelated delivery problems. Caught
   * here it is one message, before anything is sent.
   */
  private assertCaptionFits(payload: unknown): void {
    const overflow = captionOverflowOf(payload);
    if (overflow !== null) {
      throw new BadRequestException(
        `A photo or video caption may be at most ${TELEGRAM_CAPTION_LIMIT} characters; this one is ${overflow}.`,
      );
    }
  }

  public async recordSchedule(
    broadcastId: string,
    scheduledFor: Date | null,
    queueJobId: string,
  ): Promise<boolean> {
    // ── GUARDED BY STATUS, and that is the whole point ────────────────────
    //
    // Unguarded, this was a way to write SCHEDULED over PROCESSING. The window
    // is small and entirely reachable: a send fires at 10:00, the operator
    // reschedules at 10:00:01, and between the controller reading the status
    // and calling this there are two Redis round trips. The claim lands in
    // that gap, PROCESSING is overwritten, the running send becomes invisible
    // to the reconciler — and the second job later finds the row SCHEDULED,
    // wins the claim, and stages the ENTIRE audience a second time. New
    // message rows mean new relay ids, so nothing dedups it: every recipient
    // gets the broadcast twice, plus a second channel post and a second email.
    //
    // `updateMany` with the precondition makes the write lose that race
    // instead of winning it. `false` means the broadcast moved on and the
    // caller must not pretend it scheduled anything.
    const data =
      scheduledFor === null
        ? { queueJobId, scheduledAt: null, status: BroadcastStatus.DRAFT }
        : { status: BroadcastStatus.SCHEDULED, scheduledAt: scheduledFor, queueJobId };

    const { count } = await this.prismaService.broadcast.updateMany({
      where: {
        id: broadcastId,
        status: { in: [BroadcastStatus.DRAFT, BroadcastStatus.SCHEDULED] },
      },
      data,
    });
    return count === 1;
  }

  public async listDrafts(): Promise<readonly BroadcastInterface[]> {
    const broadcasts = await this.prismaService.broadcast.findMany({
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
    const counts = await this.countMessageStates(broadcasts.map((b) => b.id));
    return broadcasts.map((record) => mapBroadcast(record, counts.get(record.id)));
  }

  /**
   * Real PENDING and CANCELED tallies for a page of broadcasts, in one query.
   *
   * The stored counters only ever move for delivery outcomes, so the states
   * that come from an operator action — cancel, recall — are invisible to them
   * and are counted here instead.
   */
  private async countMessageStates(
    broadcastIds: readonly string[],
  ): Promise<
    Map<
      string,
      {
        pending: number;
        canceled: number;
        recallable: number;
        delivered: number;
        blocked: number;
        noTelegram: number;
      }
    >
  > {
    const counts = new Map<
      string,
      {
        pending: number;
        canceled: number;
        recallable: number;
        delivered: number;
        blocked: number;
        noTelegram: number;
      }
    >();
    if (broadcastIds.length === 0) return counts;
    const entryFor = (broadcastId: string) => {
      const existing = counts.get(broadcastId);
      if (existing !== undefined) return existing;
      const created = { pending: 0, canceled: 0, recallable: 0, delivered: 0, blocked: 0, noTelegram: 0 };
      counts.set(broadcastId, created);
      return created;
    };

    const [states, recallable, recalled, blocked, noTelegram] = await Promise.all([
      this.prismaService.broadcastMessage.groupBy({
        by: ['broadcastId', 'status'],
        where: {
          broadcastId: { in: [...broadcastIds] },
          // SENT is here for the live progress number. Without it the panel had
          // only the finaliser's `successCount`, which is zero for the whole
          // run — so a send half-way through 400 people showed `0/400`.
          status: { in: ['PENDING', 'CANCELED', 'SENT'] },
        },
        _count: { _all: true },
      }),
      // SEPARATE, because this one is not a plain status tally: a recall can
      // only touch a message that exists in Telegram, and a broadcast also
      // reaches web-only users through the cabinet feed — SENT, with no message
      // id. THE SAME predicate `getSentMessageIds` uses, so the count on screen
      // and the work the endpoint finds cannot disagree.
      this.prismaService.broadcastMessage.groupBy({
        by: ['broadcastId'],
        where: {
          broadcastId: { in: [...broadcastIds] },
          status: 'SENT',
          telegramMessageId: { not: null },
        },
        _count: { _all: true },
      }),
      // "Reached", counted the SAME way `checkAndFinalize` counts it: delivered
      // plus since-recalled. Counting SENT alone made a fully recalled
      // broadcast render as `0/400 (400 recalled)` while its stored
      // `successCount` — deliberately left at 400, because the send did
      // happen — said the opposite on the same row.
      this.prismaService.broadcastMessage.groupBy({
        by: ['broadcastId'],
        where: {
          broadcastId: { in: [...broadcastIds] },
          status: 'CANCELED',
          telegramMessageId: { not: null },
        },
        _count: { _all: true },
      }),
      // Recipients who have blocked the bot. Counted with the reason the
      // delivery path records, and the same predicate `getFailedMessageIds`
      // excludes — so the number on screen and the work the retry button finds
      // add up to `failedCount` exactly.
      this.prismaService.broadcastMessage.groupBy({
        by: ['broadcastId'],
        where: {
          broadcastId: { in: [...broadcastIds] },
          status: 'FAILED',
          errorMessage: BROADCAST_BLOCKED_REASON,
        },
        _count: { _all: true },
      }),
      // «Пропущены: нет Telegram» (B10): the other reason a retry leaves out.
      // Rows written before B10 carry the old free-text reason and count too.
      this.prismaService.broadcastMessage.groupBy({
        by: ['broadcastId'],
        where: {
          broadcastId: { in: [...broadcastIds] },
          status: 'FAILED',
          errorMessage: { in: [BROADCAST_NO_TELEGRAM_REASON, BROADCAST_NO_TELEGRAM_LEGACY_REASON] },
        },
        _count: { _all: true },
      }),
    ]);

    for (const row of states) {
      const entry = entryFor(row.broadcastId);
      if (row.status === 'PENDING') entry.pending = row._count._all;
      else if (row.status === 'SENT') entry.delivered = row._count._all;
      else entry.canceled = row._count._all;
    }
    for (const row of recallable) {
      entryFor(row.broadcastId).recallable = row._count._all;
    }
    for (const row of recalled) {
      entryFor(row.broadcastId).delivered += row._count._all;
    }
    for (const row of blocked) {
      entryFor(row.broadcastId).blocked = row._count._all;
    }
    for (const row of noTelegram) {
      entryFor(row.broadcastId).noTelegram = row._count._all;
    }
    return counts;
  }

  public async getBroadcast(broadcastId: string): Promise<BroadcastInterface> {
    const broadcast = await this.prismaService.broadcast.findUnique({
      where: { id: broadcastId },
    });
    if (broadcast === null) {
      throw new NotFoundException('Broadcast not found');
    }
    const counts = await this.countMessageStates([broadcast.id]);
    return mapBroadcast(broadcast, counts.get(broadcast.id));
  }

  public async createDraft(input: {
    readonly dto: CreateBroadcastDraftDto;
    readonly currentAdmin: CurrentAdminInterface;
  }): Promise<BroadcastInterface> {
    if (input.dto.payload !== undefined) this.assertCaptionFits(input.dto.payload);
    const promoCode = await this.resolvePromoCodeForSave(input.dto.promoCode);
    const created = await this.prismaService.broadcast.create({
      data: {
        status: BroadcastStatus.DRAFT,
        audience: input.dto.audience,
        audiencePlanId: input.dto.audiencePlanId ?? null,
        promoCode: promoCode ?? null,
        payload: payloadDtoToJson(input.dto.payload),
        createdBy: input.currentAdmin.id,
        ...(input.dto.audienceFilter !== undefined
          ? { audienceFilter: input.dto.audienceFilter as unknown as Prisma.InputJsonValue }
          : {}),
      },
    });
    return mapBroadcast(created);
  }

  public async updateDraft(input: {
    readonly broadcastId: string;
    readonly dto: UpdateBroadcastDraftDto;
  }): Promise<BroadcastInterface> {
    const existing = await this.prismaService.broadcast.findUnique({
      where: { id: input.broadcastId },
      select: { id: true, status: true, payload: true, audiencePlanId: true },
    });
    if (existing === null) {
      throw new NotFoundException('Broadcast not found');
    }
    // A SCHEDULED broadcast is editable for the same reason a DRAFT is: it has
    // not gone anywhere yet, and the job re-reads content and audience when it
    // fires. Refusing it was a regression from giving a pending send its own
    // status — before that it stayed DRAFT and could be corrected during the
    // wait, which is exactly when an operator notices a typo.
    if (
      existing.status !== BroadcastStatus.DRAFT &&
      existing.status !== BroadcastStatus.SCHEDULED
    ) {
      throw new NotFoundException('Only draft or scheduled broadcasts can be updated');
    }
    const data: Prisma.BroadcastUpdateInput = {
      audience: input.dto.audience,
      audiencePlanId:
        input.dto.audiencePlanId === undefined
          ? undefined
          : input.dto.audiencePlanId,
    };
    if (input.dto.promoCode !== undefined) {
      data.promoCode = await this.resolvePromoCodeForSave(input.dto.promoCode);
    }
    if (input.dto.audienceFilter !== undefined) {
      data.audienceFilter = input.dto.audienceFilter as unknown as Prisma.InputJsonValue;
    }
    if (input.dto.payload !== undefined) {
      const merged = mergePayload(existing.payload, input.dto.payload);
      // The MERGED payload, not the patch: attaching a photo to a long draft
      // and shortening a long caption both arrive as one-field patches, and
      // either alone looks fine.
      this.assertCaptionFits(merged);
      data.payload = merged;
    }
    const updated = await this.prismaService.broadcast.update({
      where: { id: existing.id },
      data,
    });
    return mapBroadcast(updated);
  }

  /**
   * Claim a settled broadcast for a retry, answering the status it had.
   *
   * ── Why this is not `updateStatus(PROCESSING)` after the enqueue ─────────
   *
   * The retry jobs start the moment they are queued. A short retry — a handful
   * of recipients — can be picked up, delivered and FINALIZED back to COMPLETED
   * before the line after the enqueue runs, and that line then stamped
   * PROCESSING over the finished state. Nothing finalizes twice, so the
   * broadcast sat in PROCESSING for ever with no pending recipients: invisible
   * to the reconciler, which correctly skips a broadcast with nothing left to
   * send, and showing "still delivering" on a send that had completed.
   *
   * Claiming BEFORE the enqueue removes the race, and the precondition keeps
   * the claim honest: a broadcast that is already PROCESSING is not retried on
   * top of itself.
   */
  public async beginRetry(broadcastId: string): Promise<BroadcastStatus | null> {
    const existing = await this.prismaService.broadcast.findUnique({
      where: { id: broadcastId },
      select: { status: true },
    });
    if (existing === null) return null;
    // The read and the claim are two statements, so the status can move between
    // them. If it read PROCESSING and the broadcast then finalized, the claim
    // below succeeds and this would answer PROCESSING — which `abortRetry`
    // would later write back as PROCESSING, leaving the broadcast stuck in the
    // exact permanent state this method exists to prevent. Only a settled
    // status is a valid thing to restore.
    if (
      existing.status !== BroadcastStatus.COMPLETED &&
      existing.status !== BroadcastStatus.FAILED
    ) {
      return null;
    }
    const { count } = await this.prismaService.broadcast.updateMany({
      where: {
        id: broadcastId,
        status: { in: [BroadcastStatus.COMPLETED, BroadcastStatus.FAILED] },
      },
      // `startedAt` MOVES. The reconciler treats a broadcast as stalled when it
      // has been PROCESSING since before `now - 3h`, and failures are usually
      // noticed the next day — so leaving the original send time made every
      // retry of an older broadcast stale the instant it started. The next cron
      // tick then queued a START job on top of it, whose resume path re-batched
      // every row the retry had just put back to PENDING: the photo arrives
      // twice, and a text message collects the bot's deduplicated
      // `unconfirmed`, which overwrites a SENT row with FAILED.
      data: { status: BroadcastStatus.PROCESSING, startedAt: new Date() },
    });
    return count === 1 ? existing.status : null;
  }

  /**
   * Put every message a retry will touch back to PENDING, before any batch runs.
   *
   * ── Why not leave this to the batches ─────────────────────────────────────
   *
   * `retryBatch` reset only its OWN batch, and a retry of more than fifty
   * recipients is several batches. The finaliser's "is anything still pending?"
   * guard counts PENDING rows and does not count FAILED ones — so while batch 1
   * ran, batches 2..N were still FAILED and therefore invisible to it. If the
   * last row of batch 1 settled in the gap before batch 2's own reset landed,
   * the guard saw zero pending and wrote the broadcast COMPLETED, with interim
   * counters and a "broadcast sent" card, while most of the retry had not
   * started. That also re-opened Recall and Edit — both gated on COMPLETED — on
   * a send that was still going out.
   *
   * Flipping them all up front makes the guard true for the whole retry.
   */
  public async markForRetry(broadcastId: string, messageIds: readonly string[]): Promise<number> {
    const { count } = await this.prismaService.broadcastMessage.updateMany({
      where: { id: { in: [...messageIds] }, broadcastId, status: BroadcastMessageStatus.FAILED },
      // `errorMessage` is deliberately LEFT. Clearing it here erased every
      // original failure reason for a retry that then never left the queue —
      // the rollback puts the rows back to FAILED but cannot reconstruct why
      // they failed. It is not cleared later either: `retryBatch`'s own reset
      // matches on `status: FAILED`, and these rows are PENDING by then, so
      // that statement touches nothing. Every terminal branch of `deliverBatch`
      // rewrites the field anyway, so the stale reason only survives on a row
      // the circuit breaker never reaches.
      data: { status: BroadcastMessageStatus.PENDING },
    });
    return count;
  }

  /**
   * Undo a `beginRetry` claim whose jobs never made it onto the queue.
   *
   * The message ids matter: `markForRetry` has already flipped them
   * FAILED → PENDING, and restoring only the broadcast's status left them
   * stranded. Nothing recovers a PENDING row under a settled broadcast — the
   * reconciler looks only at PROCESSING, "retry failed" finds no FAILED rows to
   * offer, and the panel counts them for ever as "still delivering" on a
   * broadcast that has finished.
   */
  public async abortRetry(
    broadcastId: string,
    previous: BroadcastStatus,
    messageIds: readonly string[] = [],
  ): Promise<void> {
    if (messageIds.length > 0) {
      await this.prismaService.broadcastMessage.updateMany({
        where: { id: { in: [...messageIds] }, broadcastId, status: BroadcastMessageStatus.PENDING },
        data: { status: BroadcastMessageStatus.FAILED },
      });
    }
    await this.prismaService.broadcast.updateMany({
      where: { id: broadcastId, status: BroadcastStatus.PROCESSING },
      data: { status: previous },
    });
  }

  public async updateStatus(broadcastId: string, status: BroadcastStatus): Promise<void> {
    await this.prismaService.broadcast.update({
      where: { id: broadcastId },
      // Leaving PROCESSING ends a pause too (D4): a cancelled broadcast that
      // was paused must not read as "paused" for ever.
      data: { status, ...(status !== BroadcastStatus.PROCESSING ? { pausedAt: null } : {}) },
    });
  }

  // ── PAUSE / RESUME (D4) ───────────────────────────────────────────────────
  //
  // Both transitions are ONE conditional UPDATE: the row moves only from the
  // state the button was drawn for, so two operators pressing at once, or a
  // pause racing the finaliser, change it at most once — the loser is told so
  // instead of being answered with a success that did nothing. The queue side
  // (dropping the waiting batches, enqueueing the resume) is the caller's,
  // after the transition is won.

  /**
   * Pause a running broadcast: `pausedAt` set, only from PROCESSING and not
   * already paused. Answers the moment it was paused.
   */
  public async pauseBroadcast(
    broadcastId: string,
    actor: CurrentAdminInterface,
    requestMetadata: RequestMetadataInterface,
  ): Promise<Date> {
    const pausedAt = new Date();
    const { count } = await this.prismaService.broadcast.updateMany({
      where: { id: broadcastId, status: BroadcastStatus.PROCESSING, pausedAt: null },
      data: { pausedAt },
    });
    if (count === 0) {
      await this.assertExists(broadcastId);
      throw new BadRequestException('Only a running broadcast that is not paused can be paused');
    }
    await this.recordAdminAction(actor, requestMetadata, BROADCAST_AUDIT_ACTIONS.PAUSED, broadcastId, {
      statusBefore: BroadcastStatus.PROCESSING,
      statusAfter: BroadcastStatus.PROCESSING,
    });
    return pausedAt;
  }

  /** Resume a paused broadcast: `pausedAt` cleared, only from a pause of a PROCESSING one. */
  public async resumeBroadcast(
    broadcastId: string,
    actor: CurrentAdminInterface,
    requestMetadata: RequestMetadataInterface,
  ): Promise<void> {
    const { count } = await this.prismaService.broadcast.updateMany({
      where: { id: broadcastId, status: BroadcastStatus.PROCESSING, pausedAt: { not: null } },
      data: { pausedAt: null },
    });
    if (count === 0) {
      await this.assertExists(broadcastId);
      throw new BadRequestException('Only a paused broadcast can be resumed');
    }
    await this.recordAdminAction(actor, requestMetadata, BROADCAST_AUDIT_ACTIONS.RESUMED, broadcastId, {
      statusBefore: BroadcastStatus.PROCESSING,
      statusAfter: BroadcastStatus.PROCESSING,
    });
  }

  /**
   * One page of a broadcast's recipients with their outcome and the reason
   * recorded for it (D4). `errorMessage` is what the delivery path wrote —
   * the only place "who did not get it and why" existed, and no screen read it.
   */
  public async listRecipients(
    broadcastId: string,
    query: { readonly status?: BroadcastMessageStatus; readonly page: number; readonly limit: number },
  ): Promise<BroadcastRecipientPageInterface> {
    await this.assertExists(broadcastId);
    const where: Prisma.BroadcastMessageWhereInput = {
      broadcastId,
      ...(query.status !== undefined ? { status: query.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.prismaService.broadcastMessage.findMany({
        where,
        select: {
          id: true,
          userId: true,
          status: true,
          errorMessage: true,
          sentAt: true,
          telegramMessageId: true,
        },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prismaService.broadcastMessage.count({ where }),
    ]);
    // `BroadcastMessage` carries a user id and no relation, so the names come
    // in one lookup for the page rather than one per row.
    const users =
      rows.length === 0
        ? []
        : await this.prismaService.user.findMany({
            where: { id: { in: [...new Set(rows.map((row) => row.userId))] } },
            select: { id: true, name: true, username: true, telegramId: true },
          });
    const byId = new Map(users.map((user) => [user.id, user]));
    return {
      items: rows.map((row) => {
        const user = byId.get(row.userId);
        return {
          id: row.id,
          userId: row.userId,
          name: user?.name ? user.name : null,
          username: user?.username ?? null,
          telegramId: user?.telegramId != null ? user.telegramId.toString() : null,
          status: row.status,
          errorMessage: row.errorMessage,
          sentAt: row.sentAt?.toISOString() ?? null,
          inTelegram: row.telegramMessageId !== null,
        };
      }),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  private async assertExists(broadcastId: string): Promise<void> {
    const found = await this.prismaService.broadcast.findUnique({
      where: { id: broadcastId },
      select: { id: true },
    });
    if (found === null) throw new NotFoundException('Broadcast not found');
  }

  /**
   * One admin audit row about one broadcast, shaped like every other admin
   * action's. Public because most broadcast mutations are composed in the
   * controller (status write + queue work), and the row is written there once
   * the whole mutation has succeeded — a refused request leaves no trace.
   * `broadcastId` stays in the payload next to the target for the rows written
   * before the target fields existed (pause/resume).
   */
  public async recordAdminAction(
    actor: CurrentAdminInterface,
    requestMetadata: RequestMetadataInterface,
    action: BroadcastAuditAction,
    broadcastId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.prismaService.adminAuditLog.create({
      data: {
        action,
        ipAddress: requestMetadata.remoteAddress,
        userAgent: requestMetadata.userAgent,
        metadata: {
          requestId: requestMetadata.requestId,
          targetType: BROADCAST_AUDIT_TARGET_TYPE,
          targetId: broadcastId,
          broadcastId,
          ...metadata,
        } as Prisma.InputJsonObject,
        adminUser: { connect: { id: actor.id } },
      },
    });
  }

  /**
   * Compose-time promo validation. Normalizes the raw code, returns `null`
   * when the operator clears the tag (empty string), otherwise resolves the
   * canonical code and throws a `BadRequestException` unless the promo is
   * currently usable (exists + active + not expired + not depleted).
   */
  private async resolvePromoCodeForSave(
    rawCode: string | undefined,
  ): Promise<string | null> {
    if (rawCode === undefined) return null;
    const normalized = normalizeCode(rawCode);
    if (normalized.length === 0) return null;
    const evaluation = await this.evaluatePromoCode(normalized);
    if (evaluation === null) {
      throw new BadRequestException(`Promocode "${normalized}" not found`);
    }
    if (!isBroadcastPromocodeUsable(evaluation.status)) {
      throw new BadRequestException(promoStatusMessage(normalized, evaluation.status));
    }
    return evaluation.code;
  }

  /**
   * Dispatch-time gate. Re-validates the broadcast's promo tag right before
   * delivery is enqueued and throws a clear error when the code drifted into
   * EXPIRED / DEPLETED (or was deleted) since compose time. No-op when the
   * broadcast carries no promo tag.
   */
  public async assertPromoCodeDispatchable(broadcastId: string): Promise<void> {
    const verdict = await this.checkPromoCodeDispatchable(broadcastId);
    if (!verdict.ok) throw new BadRequestException(verdict.reason);
  }

  /**
   * The same gate, as an answer rather than an exception.
   *
   * ── Why staging needs it too ──────────────────────────────────────────────
   *
   * `assertPromoCodeDispatchable` runs when the operator presses send. For an
   * immediate send that is the moment of dispatch and the two are the same
   * check. For a SCHEDULED one they are hours apart, and a promo can expire or
   * be used up in that gap — the send then went out with a button that opens a
   * dead code, to the whole audience, irreversibly. A schedule revived by the
   * reconciler has the same gap, only wider.
   *
   * A send already IN FLIGHT is deliberately not re-checked. Staging returns
   * early for a PROCESSING broadcast (that is what makes a retry a resume), so
   * a stalled delivery that the reconciler picks back up finishes with the
   * button its first recipients already received. Refusing the tail of a send
   * whose head is already out would be the worse answer.
   *
   * One implementation, two shapes: the controller wants a 400, staging wants
   * to decide for itself what to do about it.
   */
  public async checkPromoCodeDispatchable(
    broadcastId: string,
  ): Promise<{ ok: true } | { ok: false; reason: string; why: string }> {
    const broadcast = await this.prismaService.broadcast.findUnique({
      where: { id: broadcastId },
      select: { promoCode: true },
    });
    const code = broadcast?.promoCode ?? null;
    if (code === null || code.length === 0) return { ok: true };
    const evaluation = await this.evaluatePromoCode(code);
    // TWO READERS, TWO FIELDS. `reason` is the English audit sentence and the
    // body of the 400 the controller throws at the operator pressing send.
    // `why` is the Russian one the event card prints - the reader who is not
    // in the panel at all, reading Telegram hours later about a SCHEDULED send
    // that refused itself.
    if (evaluation === null) {
      return {
        ok: false,
        reason: `Promocode "${code}" no longer exists`,
        why:
          `Промокода «${code}», прикреплённого к рассылке, больше не существует. ` +
          'Рассылка возвращена в черновики: уберите метку промокода или выберите другой код ' +
          'и отправьте снова.',
      };
    }
    if (!isBroadcastPromocodeUsable(evaluation.status)) {
      return {
        ok: false,
        reason: promoStatusMessage(code, evaluation.status),
        why: promoStatusWhy(code, evaluation.status),
      };
    }
    return { ok: true };
  }

  /**
   * Looks up a promo by (normalized) code and classifies it for broadcast use.
   * Returns `null` when the code does not exist.
   */
  private async evaluatePromoCode(
    normalizedCode: string,
  ): Promise<{ readonly code: string; readonly status: BroadcastPromoStatus } | null> {
    const record = await this.prismaService.promocode.findUnique({
      where: { code: normalizedCode },
      include: PROMOCODE_INCLUDE_ACTIVATIONS_COUNT,
    });
    if (record === null || record.ownerUserId != null) return null;
    const status = evaluateBroadcastPromocode({
      isActive: record.isActive,
      createdAt: record.createdAt,
      lifetime: record.lifetime,
      expiresAt: record.expiresAt,
      maxActivations: record.maxActivations,
      activationsCount: record._count.activations,
    });
    return { code: record.code, status };
  }

  /**
   * Permanently delete a broadcast and all of its message rows. A broadcast
   * that is currently PROCESSING cannot be deleted (cancel it first) to avoid
   * orphaning in-flight delivery jobs.
   */
  public async deleteBroadcast(broadcastId: string): Promise<void> {
    const broadcast = await this.prismaService.broadcast.findUnique({
      where: { id: broadcastId },
      select: { id: true, status: true },
    });
    if (broadcast === null) {
      throw new NotFoundException('Broadcast not found');
    }
    if (broadcast.status === BroadcastStatus.PROCESSING) {
      throw new BadRequestException(
        'Cannot delete a broadcast while it is processing — cancel it first',
      );
    }
    await this.prismaService.$transaction(async (tx) => {
      // Cabinet-feed events created by the fanout are keyed by broadcastId in
      // their JSON payload — drop them too, otherwise a deleted broadcast keeps
      // hanging in the user's notification feed.
      await tx.userNotificationEvent.deleteMany({
        where: {
          type: 'broadcast',
          payload: { path: ['broadcastId'], equals: broadcastId },
        },
      });
      await tx.broadcastMessage.deleteMany({ where: { broadcastId } });
      await tx.broadcast.delete({ where: { id: broadcastId } });
    });
  }

  /**
   * Remove the cabinet-feed rows a broadcast wrote.
   *
   * A recall (`deleteBatch`) takes the Telegram copies out of the chats, but
   * the in-app feed is a separate row in `user_notification_events` that
   * nothing touched — so after «Отозвать у получателей» the notification was
   * gone from Telegram and still sitting in every cabinet. Called by the
   * recall endpoint, with the same predicate `deleteBroadcast` uses.
   */
  public async deleteBroadcastFeedRows(broadcastId: string): Promise<number> {
    const result = await this.prismaService.userNotificationEvent.deleteMany({
      where: {
        type: 'broadcast',
        payload: { path: ['broadcastId'], equals: broadcastId },
      },
    });
    return result.count;
  }

  /**
   * Update the text/parse-mode of a broadcast that has already been sent.
   * Besides updating the stored broadcast payload, this rewrites the
   * cabinet-feed notification events created for this broadcast so web/Telegram
   * users see the corrected text in their in-app feed. (Telegram message edits
   * are handled separately by the delivery worker via `enqueueEdit`.)
   */
  public async updateBroadcastContent(input: {
    readonly broadcastId: string;
    readonly text: string;
    /**
     * `undefined` leaves the stored value alone; `null` deliberately strips
     * formatting. Collapsing the two — which the controller used to do with
     * `?? null` — cleared the parse mode of any caller that simply omitted the
     * key, and a later retry then re-sent the tail of the audience unformatted
     * where the first recipients got HTML.
     */
    readonly parseMode?: 'HTML' | 'none' | 'MarkdownV2' | null;
  }): Promise<void> {
    const broadcast = await this.prismaService.broadcast.findUnique({
      where: { id: input.broadcastId },
      select: { id: true, payload: true },
    });
    if (broadcast === null) {
      throw new NotFoundException('Broadcast not found');
    }

    const merged = mergePayload(broadcast.payload, {
      text: input.text,
      parseMode: input.parseMode,
    });
    // The caption limit applies to a CORRECTION as much as to a first draft,
    // and this is the one path that writes `payload.text` without going through
    // `updateDraft`. Missing here it produced exactly what the limit exists to
    // prevent: a photo broadcast sent fine at 900 characters, corrected to
    // 1500, and every `editMessageCaption` refused at 1024 — four hundred
    // failures in the log, not one message changed, and the channel copy left
    // showing the original too.
    // The title counts, because the edit composes it in — exactly as the first
    // delivery and any later retry do. Measuring the body alone here let a
    // correction through that Telegram then refused for every recipient a
    // retry reached.
    this.assertCaptionFits(merged);

    await this.prismaService.broadcast.update({
      where: { id: input.broadcastId },
      data: { payload: merged },
    });

    // Rewrite the cabinet-feed events created by the fanout for this broadcast
    // in ONE atomic bulk statement. A large broadcast fans out to 100k+ feed
    // rows; the previous read-all-then-update-each loop pulled every row into
    // memory and issued one UPDATE per row inside the request handler — O(N)
    // round-trips that block the event loop and time out big edits. `jsonb_set`
    // rewrites only the `text` key server-side in a single pass.
    await this.prismaService.$executeRaw`
      UPDATE "user_notification_events"
      SET "payload" = jsonb_set("payload", '{text}', to_jsonb(${input.text}::text), true)
      WHERE "type" = 'broadcast'
        AND "payload" ->> 'broadcastId' = ${input.broadcastId}
    `;
  }

  public async previewAudience(
    broadcastId: string,
  ): Promise<BroadcastAudiencePreviewInterface> {
    const broadcast = await this.prismaService.broadcast.findUnique({
      where: { id: broadcastId },
      select: { id: true, audience: true, audiencePlanId: true, audienceFilter: true },
    });
    if (broadcast === null) {
      throw new NotFoundException('Broadcast not found');
    }
    const filter = normalizeAudienceFilter(broadcast.audienceFilter);
    const now = new Date();
    const base = {
      audience: broadcast.audience,
      audiencePlanId: broadcast.audiencePlanId,
      audienceFilter: filter,
      generatedAt: now.toISOString(),
    };
    const connect = filter?.connect;
    if (connect === undefined) {
      return {
        ...base,
        totalRecipients: await this.countAudience({
          audience: broadcast.audience,
          filter,
          now,
          planId: broadcast.audiencePlanId,
        }),
      };
    }
    // «Подключение VPN»: ONE pass gives the people, both counts and the
    // signal's health; the recipient count then reuses the same list, so the
    // number shown is the list staging will be handed.
    const resolved = await this.previewConnect(connect, now);
    const totalRecipients =
      resolved.userIds === null
        ? null
        : await this.countAudience({
            audience: broadcast.audience,
            filter,
            now,
            connectUserIds: resolved.userIds,
            planId: broadcast.audiencePlanId,
          });
    return { ...base, totalRecipients, connect: resolved.view };
  }

  /**
   * Count the recipients an audience resolves to. Uses the SAME shared
   * where-builder as delivery (`resolveRecipients`), so the preview count
   * always matches who is actually reached — the two used to diverge (preview
   * counted Telegram-only, delivery included web users). A structured
   * `audienceFilter` supersedes the `audience` enum preset when present.
   */
  private async countAudience(input: {
    readonly audience: BroadcastAudience;
    readonly filter: BroadcastAudienceFilter | null;
    readonly now: Date;
    /** «Подключение VPN» already resolved; otherwise it is resolved here. */
    readonly connectUserIds?: readonly string[];
    /**
     * «Тариф» (`audiencePlanId`): the legacy single-plan narrowing, applied by
     * the same where the delivery path applies it with (`withPlanScope`).
     */
    readonly planId?: string | null;
  }): Promise<number> {
    const where = withPlanScope(
      await resolveAudienceWhere(
        input.audience,
        input.filter,
        async (connect) =>
          input.connectUserIds ?? (await this.connectAudience.userIds(connectQuery(connect, input.now))),
        input.now,
      ),
      input.planId,
    );
    // The audience SIZE the operator is shown before sending. Delivery would
    // skip a holder anyway — no chat id, no browser subscribed — so without
    // this the estimate promises more recipients than exist.
    const baseWhere = { ...where, ...NOT_ANONYMIZED_USER };
    // ── THE SUBSCRIBER'S «Рассылки» SWITCH, COUNTED ────────────────────────
    //
    // Delivery excludes whoever turned broadcasts off (see
    // `BroadcastDeliveryService.deliverBatch`), so the preview must exclude the
    // same people or it promises more recipients than the send can reach.
    //
    // Expressed as a SECOND count over the (tiny) set of explicit opt-outs,
    // never as a `NOT` on the JSON path: `NOT (prefs->'broadcast' = false)` is
    // NULL — and therefore false in a WHERE — for every user whose
    // `notificationPrefs` is null or lacks the key, which would empty the
    // count for almost everybody.
    const total = await this.prismaService.user.count({ where: baseWhere });
    const optedOut = await this.prismaService.user.count({
      where: {
        AND: [baseWhere, { notificationPrefs: { path: ['broadcast'], equals: false } }],
      },
    });
    return Math.max(0, total - optedOut);
  }

  private async previewConnect(
    connect: BroadcastConnectFilter | UnreadableConnectFilter,
    now: Date,
  ): Promise<{ readonly userIds: readonly string[] | null; readonly view: BroadcastConnectPreviewInterface }> {
    if (isUnreadableConnectFilter(connect)) {
      // Matches nobody (see `UnreadableConnectFilter`), and says why.
      const health = connectAudienceHealthView(await this.connectAudience.health(now));
      return {
        userIds: [],
        view: { verified: null, unverified: null, health, refusal: 'unreadable', limit: CONNECT_AUDIENCE_MAX_USERS },
      };
    }
    // A SIGNAL THAT CANNOT TELL IS A REFUSAL, NOT A NUMBER. In `webhooks_only`
    // a customer whose connection webhook was lost still reads "verified not
    // connected"; the automatic help sends nothing then, and staging refuses
    // (`checkConnectAudience`) — so the preview says so rather than counting
    // people the send would never reach. Asked first: the audience statement
    // is the expensive half, and a slow signal is when it is slowest.
    const signal = await this.connectAudience.health(now);
    if (!connectAudienceUsable(signal.state)) return signalDownPreview(signal);
    try {
      const resolution = await this.connectAudience.resolve(connectQuery(connect, now));
      // The same answer from the health the resolution itself carried, in
      // case the signal went down between the two reads.
      if (!connectAudienceUsable(resolution.health.state)) return signalDownPreview(resolution.health);
      return {
        userIds: resolution.userIds,
        view: {
          verified: resolution.verified,
          unverified: resolution.unverified,
          health: connectAudienceHealthView(resolution.health),
          refusal: resolution.userIds === null ? 'too_many' : null,
          limit: resolution.limit,
        },
      };
    } catch (error) {
      if (!isStatementTimeout(error)) throw error;
      // Answered, not hung: the operator reads why inside the request's 30 s.
      const health = connectAudienceHealthView(await this.connectAudience.health(now));
      return {
        userIds: null,
        view: { verified: null, unverified: null, health, refusal: 'timeout', limit: CONNECT_AUDIENCE_MAX_USERS },
      };
    }
  }

  /**
   * «Подключение VPN» at the moment a send STARTS — before staging claims the
   * broadcast, so a refusal leaves nothing half-done (no channel post, no
   * recipient rows) and the broadcast can go back to DRAFT for the operator to
   * fix. Every failure is a refusal here, not a throw: the count is a bounded
   * 10-second statement, and one that timed out under load will time out on
   * BullMQ's retry five seconds later just the same — silently, for an
   * immediate send, where a refusal is a card the operator sees.
   *
   * So is a signal that cannot tell (`webhooks_only`, `blind`): the automatic
   * help sends nothing then, and neither does this.
   */
  public async checkConnectAudience(
    connect: BroadcastConnectFilter | UnreadableConnectFilter,
    now: Date,
  ): Promise<ConnectAudienceVerdict> {
    if (isUnreadableConnectFilter(connect)) {
      return {
        ok: false,
        refusal: 'unreadable',
        reason:
          'Фильтр «Подключение VPN» сохранён в виде, который эта версия панели не читает. ' +
          'Откройте черновик и выберите фильтр заново.',
        metadata: {},
      };
    }
    try {
      // Refused like the automatic help stands down: in `webhooks_only` or
      // `blind` the panel cannot tell a customer who connected from one who did
      // not, and this send cannot be taken back.
      const signal = await this.connectAudience.health(now);
      if (!connectAudienceUsable(signal.state)) {
        return {
          ok: false,
          refusal: 'signal_down',
          reason: signalDownReason(signal.state),
          metadata: { state: signal.state },
        };
      }
      return { ok: true, userIds: await this.connectAudience.userIds(connectQuery(connect, now)) };
    } catch (error) {
      if (error instanceof ConnectAudienceTooLargeError) {
        return {
          ok: false,
          refusal: 'too_many',
          reason: `${CONNECT_AUDIENCE_TOO_LARGE_MESSAGE}. Подходит ${error.verified}, предел — ${error.limit}.`,
          metadata: { verified: error.verified, limit: error.limit },
        };
      }
      if (isStatementTimeout(error)) {
        return {
          ok: false,
          refusal: 'timeout',
          reason:
            'Получателей фильтра «не подключился» не удалось посчитать за 10 секунд — ' +
            'уменьшите срок или отправьте позже.',
          metadata: {},
        };
      }
      const message = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        refusal: 'failed',
        reason: `Получателей фильтра «не подключился» не удалось посчитать (${message.slice(0, 300)}).`,
        metadata: {},
      };
    }
  }

  /**
   * Staging's half of a «не подключился» broadcast, inside staging's own
   * transaction: the once-marker for the recipients' matching subscriptions
   * (`help_decided_at = now, help_source = 'broadcast:<id>', help_outcome =
   * 'broadcast'`, so the automatic «Помощь с подключением» never repeats
   * them), then the recipients still reachable — `userIds` narrowed to the
   * people still verified not connected and, with «Не слать тем, кому уже
   * помогли», still this broadcast's to help (`ConnectAudienceService.stageBroadcast`).
   * The recipient rows are written for exactly this list.
   */
  public async stageConnectRecipients(input: {
    readonly broadcastId: string;
    readonly connect: BroadcastConnectFilter;
    readonly userIds: readonly string[];
    readonly now: Date;
    readonly client: Prisma.TransactionClient;
  }): Promise<readonly string[]> {
    const staged = await this.connectAudience.stageBroadcast(input.broadcastId, connectQuery(input.connect, input.now), {
      userIds: input.userIds,
      client: input.client,
    });
    return staged.recipients;
  }
}

/** The preview's answer while the signal cannot tell: no count, the refusal, and the health that says why. */
function signalDownPreview(health: ConnectSignalHealth): {
  readonly userIds: readonly string[] | null;
  readonly view: BroadcastConnectPreviewInterface;
} {
  return {
    userIds: null,
    view: {
      verified: null,
      unverified: null,
      health: connectAudienceHealthView(health),
      refusal: 'signal_down',
      limit: CONNECT_AUDIENCE_MAX_USERS,
    },
  };
}

/** Staging's sentence for a signal that cannot tell, after «Рассылка не отправлена.» */
function signalDownReason(state: ConnectSignalState): string {
  const why =
    state === 'blind'
      ? 'проверка подключений больше 30 минут не может прочитать Remnawave, и за сутки не пришло ни одного вебхука о пользователях'
      : 'проверка подключений больше 30 минут не может прочитать Remnawave, а по одним вебхукам не узнать о подключении, ' +
        'для которого вебхук не пришёл, — такой клиент получил бы сообщение, хотя уже подключился';
  return (
    `Фильтр «Подключение VPN» сейчас не может отличить подключившихся от неподключившихся: ${why}. ` +
    'Автоматическая помощь с подключением тоже ничего не отправляет. Отправьте рассылку снова, когда проверка заработает.'
  );
}

function connectQuery(connect: BroadcastConnectFilter, now: Date) {
  return {
    bucket: connect.bucket,
    withinDays: connect.withinDays,
    excludeHelped: connect.excludeHelped,
    now,
  } as const;
}

function promoStatusMessage(code: string, status: BroadcastPromoStatus): string {
  switch (status) {
    case 'INACTIVE':
      return `Promocode "${code}" is inactive`;
    case 'EXPIRED':
      return `Promocode "${code}" has expired`;
    case 'DEPLETED':
      return `Promocode "${code}" has no activations left`;
    case 'OK':
      return `Promocode "${code}" is usable`;
  }
}

/**
 * The same verdict for the operator's card, in Russian and with the way out.
 *
 * `promoStatusMessage` is the audit log's English and the body of the 400.
 * This is what «Почему» prints, and on a card whose title says no more than
 * «Проблема с рассылкой» it is the only text an operator can act on.
 */
function promoStatusWhy(code: string, status: BroadcastPromoStatus): string {
  const tail =
    'Рассылка возвращена в черновики: уберите метку промокода или выберите другой код ' +
    'и отправьте снова.';
  switch (status) {
    case 'INACTIVE':
      return `Промокод «${code}», прикреплённый к рассылке, выключен. ${tail}`;
    case 'EXPIRED':
      return `Срок действия промокода «${code}», прикреплённого к рассылке, истёк. ${tail}`;
    case 'DEPLETED':
      return `У промокода «${code}», прикреплённого к рассылке, не осталось активаций. ${tail}`;
    case 'OK':
      return `Промокод «${code}» можно отправлять.`;
  }
}

function payloadDtoToJson(
  payload: BroadcastPayloadDto | undefined,
): Prisma.InputJsonObject {
  return {
    title: payload?.title ?? null,
    text: payload?.text ?? null,
    mediaType: payload?.mediaType ?? 'none',
    mediaFileId: payload?.mediaFileId ?? null,
    mediaUrl: payload?.mediaUrl ? payload.mediaUrl : null,
    mediaKind: payload?.mediaKind ? payload.mediaKind : null,
    parseMode: payload?.parseMode ?? null,
    emailEnabled: payload?.emailEnabled ?? false,
    telegramChannelChatId: payload?.telegramChannelChatId ?? null,
    menuButton: payload?.menuButton ?? false,
  };
}

/**
 * Patch accepted by {@link mergePayload}. Wider than {@link BroadcastPayloadDto}
 * in exactly one place: the post-send edit flow sends `parseMode: null` to strip
 * the formatting of an already-delivered broadcast, and only `undefined` (an
 * absent key) may leave the stored value untouched — so "clear it" needs a value
 * of its own, the same `null` the stored payload and `readParseMode` already use.
 */
type BroadcastPayloadPatch = Omit<BroadcastPayloadDto, 'parseMode'> & {
  readonly parseMode?: 'HTML' | 'none' | 'MarkdownV2' | null;
};

function mergePayload(
  existing: Prisma.JsonValue,
  patch: BroadcastPayloadPatch,
): Prisma.InputJsonObject {
  const base: Record<string, unknown> =
    existing !== null && typeof existing === 'object' && !Array.isArray(existing)
      ? { ...(existing as Record<string, unknown>) }
      : {};
  if (patch.title !== undefined) base.title = patch.title;
  if (patch.text !== undefined) base.text = patch.text;
  if (patch.mediaType !== undefined) base.mediaType = patch.mediaType;
  if (patch.mediaFileId !== undefined) base.mediaFileId = patch.mediaFileId;
  // '' is the form's "no upload copy": stored as null, like every other unset key.
  if (patch.mediaUrl !== undefined) base.mediaUrl = patch.mediaUrl === '' ? null : patch.mediaUrl;
  if (patch.mediaKind !== undefined) base.mediaKind = patch.mediaKind === '' ? null : patch.mediaKind;
  if (patch.parseMode !== undefined) base.parseMode = patch.parseMode;
  if (patch.emailEnabled !== undefined) base.emailEnabled = patch.emailEnabled;
  if (patch.telegramChannelChatId !== undefined) {
    base.telegramChannelChatId = patch.telegramChannelChatId;
  }
  if (patch.menuButton !== undefined) base.menuButton = patch.menuButton;
  return base as Prisma.InputJsonObject;
}

function mapBroadcast(
  record: Broadcast,
  counts?: {
    readonly pending: number;
    readonly canceled: number;
    readonly recallable: number;
    readonly delivered: number;
    readonly blocked: number;
    readonly noTelegram: number;
  },
): BroadcastInterface {
  return {
    id: record.id,
    status: record.status,
    // Absent on a row read before the column existed (hand-built in tests).
    pausedAt: record.pausedAt?.toISOString() ?? null,
    audience: record.audience,
    audiencePlanId: record.audiencePlanId,
    audienceFilter: normalizeAudienceFilter(record.audienceFilter),
    promoCode: record.promoCode,
    payload: readPayload(record.payload),
    totalCount: record.totalCount,
    successCount: record.successCount,
    failedCount: record.failedCount,
    // Absent on a broadcast that predates the columns — and on a row handed in
    // by an older caller — where "nothing was counted" is the truthful answer:
    // the email leg's numbers did not exist before this, and a guess would be
    // worse than the zero the screen already showed.
    emailAttempted: record.emailAttempted ?? 0,
    emailSent: record.emailSent ?? 0,
    // Falling back to the old arithmetic keeps a caller that has no counts
    // truthful for the common case, and never negative.
    pendingCount:
      counts?.pending ??
      Math.max(0, record.totalCount - record.successCount - record.failedCount),
    canceledCount: counts?.canceled ?? 0,
    recallableCount: counts?.recallable ?? 0,
    blockedCount: counts?.blocked ?? 0,
    noTelegramCount: counts?.noTelegram ?? 0,
    // ── THREE STATES, NOT TWO ─────────────────────────────────────────────
    //
    // A boolean could not say "there is a public copy and we cannot address
    // it". That is no longer the normal state — the cabinet now echoes the
    // channel post's message id and the panel stores it on both delivery roads
    // (`rememberRelayedChannelPost`) — but it is still real: a post relayed
    // through an older cabinet that answered a bodiless 204, or one whose id
    // could not be written. Folded into `false`, the panel hid the recall
    // button for exactly the broadcasts that most needed one — and the warning
    // that says "remove it by hand" was only reachable by pressing a button
    // that was never rendered.
    channelPost: channelPostStateOf(record),
    deliveredCount: counts?.delivered ?? record.successCount,
    createdBy: record.createdBy,
    scheduledAt: record.scheduledAt?.toISOString() ?? null,
    startedAt: record.startedAt?.toISOString() ?? null,
    completedAt: record.completedAt?.toISOString() ?? null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

/**
 * What the operator-channel copy of this broadcast is, from the row alone.
 *
 * Mirrors `BroadcastDeliveryService.channelPostAddress`, which answers the same
 * question for the recall route. The two must agree: one decides whether the
 * button appears, the other decides what pressing it does.
 */
function channelPostStateOf(record: Broadcast): 'none' | 'addressable' | 'unaddressable' {
  const chatId = record.channelChatId ?? null;
  const messageId = record.channelMessageId ?? null;
  if (chatId !== null && messageId !== null) return 'addressable';
  // A chat we stored and no id: there is no post up. Either a successful recall
  // cleared the id and kept the chat, or the post certainly never went up —
  // the relay writes the chat alone for a lost post (`rememberLostChannelPost`),
  // so the page does not offer to recall, or tell the operator to delete by
  // hand, a copy nobody published.
  if (chatId !== null) return 'none';
  const payload = record.payload as Record<string, unknown> | null;
  const configured =
    typeof payload?.telegramChannelChatId === 'string' &&
    payload.telegramChannelChatId.trim().length > 0;
  return configured ? 'unaddressable' : 'none';
}

function readPayload(value: Prisma.JsonValue): BroadcastPayloadInterface {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return {
      title: null,
      text: null,
      mediaType: 'none',
      mediaFileId: null,
      mediaUrl: null,
      mediaKind: null,
      parseMode: null,
      emailEnabled: false,
      telegramChannelChatId: null,
      menuButton: false,
    };
  }
  const candidate = value as Record<string, unknown>;
  return {
    title: typeof candidate.title === 'string' ? candidate.title : null,
    text: typeof candidate.text === 'string' ? candidate.text : null,
    mediaType: readMediaType(candidate.mediaType),
    mediaFileId:
      typeof candidate.mediaFileId === 'string' ? candidate.mediaFileId : null,
    mediaUrl:
      typeof candidate.mediaUrl === 'string' && candidate.mediaUrl.length > 0
        ? candidate.mediaUrl
        : null,
    mediaKind:
      candidate.mediaKind === 'image' ||
      candidate.mediaKind === 'video' ||
      candidate.mediaKind === 'animation'
        ? candidate.mediaKind
        : null,
    parseMode: readParseMode(candidate.parseMode),
    emailEnabled: candidate.emailEnabled === true,
    telegramChannelChatId:
      typeof candidate.telegramChannelChatId === 'string' &&
      candidate.telegramChannelChatId.trim().length > 0
        ? candidate.telegramChannelChatId.trim()
        : null,
    menuButton: candidate.menuButton === true,
  };
}

function readMediaType(value: unknown): 'none' | 'photo' | 'video' {
  return value === 'photo' || value === 'video' ? value : 'none';
}

function readParseMode(value: unknown): 'HTML' | 'MarkdownV2' | null {
  return value === 'HTML' || value === 'MarkdownV2' ? value : null;
}

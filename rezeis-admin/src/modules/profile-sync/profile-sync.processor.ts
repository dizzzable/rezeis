import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, Optional, ServiceUnavailableException } from '@nestjs/common';
import {
  Prisma,
  SubscriptionStatus,
  SubscriptionTermStatus,
  SyncAction,
  SyncJobStatus,
  TrafficLimitStrategy,
} from '@prisma/client';
import { Job } from 'bullmq';
import { createHash } from 'node:crypto';

import { PrismaService } from '../../common/prisma/prisma.service';
import {
  type AutopayGracePanelExpiry,
  type AutopayGracePushOptions,
  AutopayGraceService,
  panelExpiryOf,
} from '../autopay-grace/autopay-grace.service';
import { AUTOPAY_GRACE_ENDED_SOURCE } from '../autopay-grace/autopay-grace.util';
import { SecondProfileSyncService } from './second-profile-sync.service';
import { SystemEventsService, EVENT_TYPES } from '../../common/services/system-events.service';
import {
  PAID_TRAFFIC_RESET_CAUSE,
  paidResetSettledPayloadSql,
  paymentStillPaidSql,
} from '../payments/utils/add-on-not-applied.util';
import type { PanelCommandOutcome } from '../remnawave/services/panel-command.executor';
import { PANEL_USER_NOT_FOUND_ERROR_CODES } from '../remnawave/services/panel-routes';
import {
  panelShortUuidFromConfigUrl,
  panelUserAddress,
  storedIdentityOf as panelIdentityOf,
  type StoredPanelIdentity,
} from '../remnawave/services/panel-user-address';
import { PanelInfraClient } from '../remnawave/services/panel-infra.client';
import {
  PanelUsersClient,
  type PanelUser,
  type UpdatePanelUserBody,
} from '../remnawave/services/panel-users.client';
import { toPanelExpireAt } from '../remnawave/services/panel-expiry';
import { RemnawaveWebhookService } from '../remnawave/services/remnawave-webhook.service';
import {
  isStalePanelIdentity,
  SUBSCRIPTION_DELETE_STALE_PANEL_LINK_CODE,
} from '../remnawave/services/stale-panel-link';
import { toPanelDeviceLimit, toPanelTrafficLimitBytes } from '../remnawave/utils/panel-limit-wire.util';
import {
  NO_REMNAWAVE_PROFILE_FACTS,
  readRemnawaveProfileFacts,
  type RemnawaveProfileFacts,
  stampRemnawaveProfileFacts,
} from '../remnawave/utils/remnawave-profile-facts.util';
import {
  PROFILE_SYNC_CONCURRENCY,
  PROFILE_SYNC_MAX_ATTEMPTS,
  PROFILE_SYNC_QUEUE,
} from './profile-sync.constants';
import {
  readPanelUserStatus,
  STATUS_SENT_KEY,
  takePanelAnswerStatus,
  type PanelAnswerPush,
} from './panel-answer-status';
import {
  readProfileOwnerMarker,
  readProfileOwnerMarkers,
  readProfileSubscriptionMarkers,
  subscriptionMarkerAllows,
} from './panel-owner-marker';
import { ProfileSyncQueueService } from './profile-sync-queue.service';
import { RemnawaveProfileNamingService } from './remnawave-profile-naming.service';
import { readResetTrafficParts } from './traffic-reset-parts.util';
import { processorWorkerRoleOptions } from '../../common/runtime/process-role.util';

interface ProfileSyncJobData {
  readonly syncJobId: string;
}

/**
 * BullMQ processor that executes Remnawave profile mutations described by
 * `ProfileSyncJob` rows. Each job:
 *  1. Marks the row as RUNNING
 *  2. Calls the appropriate Remnawave API method
 *  3. Updates the subscription with the returned `remnawaveId` / `configUrl`
 *  4. Marks the row as COMPLETED (or FAILED on error)
 *
 * Donor parity: altshop `src/infrastructure/taskiq/tasks/remnawave.py`.
 *
 * ── THE PANEL IS 3.x, AND THAT IS NOT A DEFAULT ─────────────────────────────
 * Every panel call below goes through {@link PanelUsersClient}, which speaks
 * the panel's own routes (held to every 3.x contract by
 * `test/panel-command-conformance.spec.ts`) and addresses users by NUMERIC ID, username or
 * shortUuid — there is no uuid addressing left, because 3.x deleted the column.
 * A 2.x panel is refused once, centrally, by `LegacyPanelRefusal` in
 * `panel-transport.ts`; nothing here asks what era it is talking to. The era
 * observation this file used to thread from the guard into the delete call is
 * gone with it: there is one era now, so there is nothing for two readings of
 * it to disagree about.
 *
 * WHAT DID NOT GO AWAY is the stale STORED identity. `Subscription.remnawaveId`
 * still holds whatever spelling was current when the row was linked, so a row
 * provisioned before the operator upgraded still carries a 2.x uuid that this
 * panel answers to for NOBODY — see {@link ProfileSyncProcessor.handleDelete}
 * and `stale-panel-link.ts`.
 */
@Processor(PROFILE_SYNC_QUEUE, { ...processorWorkerRoleOptions(), concurrency: PROFILE_SYNC_CONCURRENCY })
export class ProfileSyncProcessor extends WorkerHost {
  private readonly logger = new Logger(ProfileSyncProcessor.name);

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly panelUsers: PanelUsersClient,
    private readonly namingService: RemnawaveProfileNamingService,
    private readonly events: SystemEventsService,
    private readonly profileSyncQueueService?: ProfileSyncQueueService,
    /**
     * Read-only, and used on the FAILURE path alone: it turns the panel's
     * opaque `A039 Update user error` into the uuid that caused it.
     *
     * `@Optional()` on purpose — a diagnostic must never be the reason a sync
     * cannot run. Absent, the error keeps the wording it has today.
     */
    @Optional() private readonly panelInfra?: PanelInfraClient,
    /**
     * The customer's «трафик закончился», for a crossing into LIMITED that
     * Remnawave's answer to a push reports (`takeAnswerStatus`) — the webhook's
     * own notice, so both say it in the same words. `RemnawaveModule`, which
     * this module imports, exports it.
     *
     * `@Optional()` and last, for the specs that build this processor
     * positionally; absent, the status is still written and nobody is told.
     */
    @Optional() private readonly trafficLimitNotices?: RemnawaveWebhookService,
    @Optional() private readonly secondProfiles?: SecondProfileSyncService,
    /**
     * «Отсрочка отключения при автоплатеже»: the `expireAt` every push of
     * this processor sends (`panelExpiry`). `@Optional()` and last for the
     * specs that build this processor positionally; absent, every push sends
     * the row's own end, as before the grace.
     */
    @Optional() private readonly autopayGrace?: AutopayGraceService,
  ) {
    super();
  }

  public async process(job: Job<ProfileSyncJobData>): Promise<void> {
    const { syncJobId } = job.data;

    // EVERYTHING before the claim is database work too, and it can fail the
    // same way the handler can. Left unguarded it failed DIFFERENTLY: the
    // exception walked straight out of `process`, so `classifyRecovery` never
    // saw it, `recordFailure` never wrote a row, and the job stayed
    // `PENDING, attempts = 0` while BullMQ burned its retries and retained the
    // exhausted job under the same `jobId`. From there `sweepPending` re-adds
    // that id, BullMQ deduplicates it against the retained job, and the row is
    // unreachable FOREVER — it does not recover even once the cause is gone.
    // Checkout keeps answering PROFILE_PENDING (it needs
    // `FAILED` + `TERMINAL` to say otherwise) and no operator alert fires.
    //
    // This is not hypothetical for this patch: `loadSyncJob` selects
    // `remnawavePanelId` / `remnawavePanelUsername`, which migration
    // 20260810120000 adds — so for the length of every deploy window the
    // WORKER's regenerated Client names two columns the database has not grown
    // yet and raises P2022 here, on the one path where the P2022 handling could
    // not reach it.
    let claim: SyncJobClaim | null;
    try {
      claim = await this.claimSyncJob(syncJobId);
    } catch (err: unknown) {
      await this.recordPreClaimFailure(syncJobId, err);
      throw err; // Let BullMQ retry; the sweep re-drives a TRANSIENT row.
    }
    if (claim === null) {
      return;
    }
    const { syncJob, leaseStartedAt } = claim;

    try {
      switch (syncJob.action) {
        case SyncAction.CREATE:
          // An ADOPTED profile carries whatever state it had, so it gets the
          // PATCH an UPDATE sends before the job may complete.
          if ((await this.handleCreate(syncJob)) === 'adopted') {
            await this.handleUpdate(syncJob);
          }
          await this.runSecondProfile(syncJob.subscriptionId, 'sync', autopayGracePushOptions(syncJob.payload));
          break;
        case SyncAction.UPDATE: {
          await this.handleUpdate(syncJob);
          await this.runSecondProfile(syncJob.subscriptionId, 'sync', autopayGracePushOptions(syncJob.payload));
          // A paid renewal — and a paid plan change — starts the period's
          // traffic over (`resetTraffic`, which `handleUpdate` has just obeyed
          // for the first profile): the second part's allowance is of the same
          // period, and its counter starts over with it — after its limit is
          // right, as for the first. WHICH parts the job means is the payload's
          // (`traffic-reset-parts.util.ts`): a plan change onto a part the new
          // plan leaves unlimited asks for the other one only, and a renewal
          // asks for both.
          const resetParts = readResetTrafficParts(syncJob.payload);
          if (resetParts === 'both' || resetParts === 'secondary') {
            await this.runSecondProfile(syncJob.subscriptionId, 'resetTraffic');
          }
          break;
        }
        case SyncAction.DELETE:
          await this.handleDelete(syncJob);
          // `sync`, not `remove`: a DELETE the first step declined (the row is
          // live again — the job predates a renewal) keeps the second part, and
          // `sync` removes the second profile only for a row that is DELETED.
          await this.runSecondProfile(syncJob.subscriptionId, 'sync');
          break;
        case SyncAction.TRAFFIC_RESET: {
          // WHICH PROFILE(S) THE JOB IS ABOUT (`readTrafficResetPart`): a
          // customer's reset on a subscription of two parts is of the part
          // they chose and no other; a job that names none — every job made
          // before the parts, and a subscription of one part — is both, as it
          // always was.
          const part = readTrafficResetPart(syncJob.payload);
          if (part === 'secondary') {
            await this.handleSecondPartTrafficReset(syncJob);
          } else {
            await this.handleTrafficReset(syncJob);
            if (part === 'both') await this.runSecondProfile(syncJob.subscriptionId, 'resetTraffic');
          }
          break;
        }
        default:
          this.logger.warn(`Unknown sync action: ${syncJob.action}`);
      }

      const completed = await this.prismaService.profileSyncJob.updateMany({
        where: {
          id: syncJobId,
          status: SyncJobStatus.RUNNING,
          supersededAt: null,
          startedAt: leaseStartedAt,
        },
        data: {
          status: SyncJobStatus.COMPLETED,
          completedAt: new Date(),
          recoveryData: {},
        },
      });
      if (completed.count !== 1) {
        return;
      }
    } catch (err: unknown) {
      const outcome = await this.recordFailure(this.prismaService, syncJob, err, leaseStartedAt);
      this.reportFailure(syncJob, err, outcome);
      throw err; // Let BullMQ retry
    }
  }

  /**
   * Reads the job, drops the ones there is nothing to do for, and takes the
   * lease. Returns `null` when this worker must simply stop.
   *
   * Extracted so `process` can put a `catch` around it: every statement in here
   * is a database round-trip, and a failure in any of them used to escape
   * unclassified and unrecorded.
   */
  private async claimSyncJob(syncJobId: string): Promise<SyncJobClaim | null> {
    const syncJob = await this.loadSyncJob(this.prismaService, syncJobId);

    if (syncJob === null) {
      this.logger.warn(`Sync job ${syncJobId} not found — skipping`);
      return null;
    }

    if (syncJob.status === SyncJobStatus.COMPLETED || syncJob.supersededAt != null) {
      return null;
    }

    // The timestamp is the lease token. Every terminal write must match it so
    // a stale worker cannot complete/fail a replacement lease after reclaim.
    const leaseStartedAt = new Date();
    const claimed = await this.prismaService.profileSyncJob.updateMany({
      where: {
        id: syncJobId,
        status: { in: [SyncJobStatus.PENDING, SyncJobStatus.FAILED] },
        supersededAt: null,
      },
      data: {
        status: SyncJobStatus.RUNNING,
        startedAt: leaseStartedAt,
        attempts: { increment: 1 },
        lastError: null,
        recoveryData: {},
      },
    });
    if (claimed.count !== 1) {
      return null;
    }

    return { syncJob, leaseStartedAt };
  }

  /**
   * Records a failure that happened BEFORE the lease was taken, so the row
   * carries the same classification a post-claim failure would.
   *
   * Deliberately re-reads the job through a projection of columns that predate
   * every migration in flight — the whole reason we are here may be that a
   * newer column does not exist yet, and a recovery write that trips over the
   * same drift would record nothing at all.
   *
   * Best effort by construction: it must never replace the original error, and
   * it never claims the lease (no `RUNNING`), because nothing ran.
   */
  private async recordPreClaimFailure(syncJobId: string, error: unknown): Promise<void> {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    this.logger.error(`Sync job ${syncJobId} failed before it could be claimed: ${errorMessage}`);
    try {
      const anchor = await this.prismaService.profileSyncJob.findUnique({
        where: { id: syncJobId },
        // `cause` dates from migration 20260712130000, shipped long before any
        // migration in flight, so the projection's rule holds.
        select: { createdAt: true, attempts: true, action: true, subscriptionId: true, cause: true },
      });
      if (anchor === null) return;
      const classification = classifyRecovery(error, anchor.createdAt);
      const attempt = anchor.attempts + 1;
      const recorded = await this.prismaService.profileSyncJob.updateMany({
        where: {
          id: syncJobId,
          status: { in: [SyncJobStatus.PENDING, SyncJobStatus.FAILED] },
          supersededAt: null,
        },
        data: {
          status: SyncJobStatus.FAILED,
          attempts: attempt,
          lastError: errorMessage,
          recoveryData: { classification },
        },
      });
      if (recorded.count !== 1) return;
      // Same rule as `reportFailure`: only a genuine, final, non-transient
      // failure is worth waking somebody for. A TRANSIENT row is picked up by
      // the FAILED pass of `sweepAndRecover`, which re-enqueues with `force` and
      // therefore gets past BullMQ's retained-job deduplication. And the same
      // exception: a paid reset is told by the payment's own card (R5-06).
      const toldByPayment =
        anchor.action === SyncAction.TRAFFIC_RESET && anchor.cause === PAID_TRAFFIC_RESET_CAUSE;
      if (attempt >= PROFILE_SYNC_MAX_ATTEMPTS && classification === 'TERMINAL' && !toldByPayment) {
        const copy = syncFailedForGoodCopy(anchor.action, attempt, errorMessage);
        const userId = await this.ownerOfForCard(anchor.subscriptionId);
        this.events.error(
          EVENT_TYPES.SYSTEM_ERROR,
          'SYSTEM',
          `Profile sync failed: ${errorMessage}`,
          {
            syncJobId,
            action: anchor.action,
            subscriptionId: anchor.subscriptionId,
            ...(userId !== null ? { userId } : {}),
            attempt,
            reason: 'profile_sync_failed',
            why: copy.why,
            nextSteps: copy.nextSteps,
          },
        );
      }
    } catch (recoveryError: unknown) {
      this.logger.error(
        `Sync job ${syncJobId} failed before the claim AND its failure could not be recorded: ` +
          `${recoveryError instanceof Error ? recoveryError.message : 'Unknown error'}`,
      );
    }
  }

  /**
   * Whose subscription it is, for the «👤 Пользователь» block of the card —
   * or `null`, and the card goes without it.
   *
   * A read of its own, after the failure is recorded, rather than a join on
   * the recovery re-read: that projection stays on columns older than every
   * migration in flight, because a drift is often why we are here at all.
   */
  private async ownerOfForCard(subscriptionId: string): Promise<string | null> {
    try {
      const owner = await this.prismaService.subscription.findUnique({
        where: { id: subscriptionId },
        select: { userId: true },
      });
      return owner?.userId ?? null;
    } catch {
      return null;
    }
  }

  private async loadSyncJob(
    client: Prisma.TransactionClient | PrismaService,
    syncJobId: string,
  ): Promise<SyncJobRecord | null> {
    return client.profileSyncJob.findUnique({
      where: { id: syncJobId },
      include: {
        subscription: {
          select: {
            id: true,
            userId: true,
            // The owner's block flag, and it is READ HERE rather than
            // carried in the job payload on purpose. A payload records what
            // was true when the job was created; this has to be true when the
            // job RUNS, because a renewal or an admin edit queued before the
            // ban would otherwise sail through and re-enable the profile the
            // ban had just switched off.
            user: { select: { isBlocked: true } },
            remnawaveId: true,
            // The two supplementary identity columns. They are what makes a
            // profile created on 2.x still addressable after the operator
            // upgrades to 3.x — the panel's own migration drops the uuid
            // without preserving it, so `remnawaveId` alone becomes a dead
            // string. Selecting them here costs nothing and is the difference
            // between a lazy re-resolve and a permanently unreachable profile.
            remnawavePanelId: true,
            remnawavePanelUsername: true,
            // What the last CREATE recorded before its POST — see `handleCreate`.
            remnawavePendingUsername: true,
            remnawavePendingOwnerId: true,
            configUrl: true,
            trafficLimit: true,
            deviceLimit: true,
            internalSquads: true,
            externalSquad: true,
            expiresAt: true,
            planSnapshot: true,
            status: true,
            // Read for the trial event beside `subscription.created`. One
            // boolean on a row already being selected — see `announceCreated`.
            isTrial: true,
          },
        },
      },
    }) as Promise<SyncJobRecord | null>;
  }
  private async recordFailure(
    client: Prisma.TransactionClient | PrismaService,
    syncJob: SyncJobRecord,
    error: unknown,
    leaseStartedAt: Date,
  ): Promise<FailureOutcome> {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    const classification = classifyRecovery(error, syncJob.createdAt);
    const failed = await client.profileSyncJob.updateMany({
      where: {
        id: syncJob.id,
        status: SyncJobStatus.RUNNING,
        supersededAt: null,
        startedAt: leaseStartedAt,
      },
      data: {
        status: SyncJobStatus.FAILED,
        lastError: errorMessage,
        recoveryData: { classification },
      },
    });
    return { recorded: failed.count === 1, classification };
  }

  private reportFailure(syncJob: SyncJobRecord, err: unknown, outcome: FailureOutcome): void {
    const errorMessage = err instanceof Error ? err.message : 'Unknown error';
    const attempt = syncJob.attempts + 1;
    this.logger.error(
      `Sync job ${syncJob.id} failed (attempt ${attempt}): ${errorMessage}`,
    );
    if (!outcome.recorded) return;

    // Only surface a SYSTEM error to the operator for a GENUINE, non-transient
    // FINAL failure. A transient Remnawave outage is retryable and recoverable.
    //
    // Uses the classification that was actually PERSISTED rather than
    // re-deriving it: schema drift flips TRANSIENT→TERMINAL as its grace window
    // expires, and a second call can land on the far side of that boundary. A
    // row written TERMINAL is dropped by the recovery sweep, so a disagreeing
    // alert decision would make the failure both permanent and silent.
    const isFinalAttempt = attempt >= PROFILE_SYNC_MAX_ATTEMPTS;
    // A paid «Обнулить трафик» that failed for good is told by the payment's
    // own card, «Платёж получен, но не применён», with the customer's notice
    // (`PaymentSubscriptionMutationService.settlePaidTrafficResets`): this one
    // would be a second card about the same reset.
    const toldByPayment = syncJob.action === SyncAction.TRAFFIC_RESET && syncJob.cause === PAID_TRAFFIC_RESET_CAUSE;
    if (isFinalAttempt && outcome.classification === 'TERMINAL' && !toldByPayment) {
      const copy = syncFailedForGoodCopy(syncJob.action, attempt, errorMessage);
      this.events.error(EVENT_TYPES.SYSTEM_ERROR, 'SYSTEM', `Profile sync failed: ${errorMessage}`, {
        syncJobId: syncJob.id,
        action: syncJob.action,
        subscriptionId: syncJob.subscription.id,
        userId: syncJob.subscription.userId,
        attempt,
        reason: 'profile_sync_failed',
        why: copy.why,
        nextSteps: copy.nextSteps,
      });
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  ADDRESSING AND OUTCOMES
  // ═══════════════════════════════════════════════════════════════════════════

  /** {@link resolvePanelUserId}, bound to this processor's client. */
  private async panelUserIdFor(identity: StoredPanelIdentity): Promise<PanelUserAddress> {
    return resolvePanelUserId(this.panelUsers, identity);
  }

  /**
   * Turns a panel failure into the exception whose CLASS carries the
   * classification, so {@link classifyRecovery} does not have to read prose.
   *
   * The distinction the clients preserve is preserved here too, because it is
   * the difference between a job that recovers on its own and one that needs a
   * human: `ServiceUnavailableException` is TRANSIENT and the five-minute
   * recovery sweep re-drives it, a plain `Error` is TERMINAL and
   * {@link reportFailure} raises a system event on the final attempt. Getting
   * that backwards in either direction is a defect this codebase has already
   * paid for — a refused body retried forever with nobody told, or a panel
   * restart abandoning a paid subscription.
   *
   * RETURNS the exception rather than throwing it, so every call site reads
   * `throw this.panelFailure(…)` and TypeScript's own control-flow analysis —
   * not a convention — is what proves the code below is unreachable.
   */
  /**
   * Names the squad uuids the panel does not know about.
   *
   * ── Why this exists ──────────────────────────────────────────────────────
   *
   * `A039 Update user error` is the panel's catch-all: HTTP 500, no field, no
   * value, no hint. The contract validates `activeInternalSquads` as an array
   * of UUIDs — SHAPE only — so a well-formed uuid that names nothing passes
   * validation and then throws inside the panel's own service. From the
   * operator's side a renewal simply stops working and the message blames
   * "limits, term, squads" collectively.
   *
   * That is the exact shape of the most likely cause: a squad deleted or
   * RECREATED in Remnawave. Recreating is the cruel one — same name, new uuid —
   * so the plan looks right on both screens while every renewal on it fails.
   *
   * Squads are checked when a plan is SAVED and never again, so nothing else in
   * this system would ever notice.
   *
   * ── Rules it must obey ───────────────────────────────────────────────────
   *
   * It runs on the failure path, so it must not be able to make things worse:
   * no throw, no second failure, and no opinion when it cannot get an answer.
   * "We could not ask the panel" is reported as itself, never as "the squad is
   * missing" — accusing a squad that exists would send an operator hunting
   * through Remnawave for a problem that is not there.
   */
  private async describeUnknownSquads(
    internalSquads: readonly string[],
    externalSquad: string | null,
  ): Promise<string> {
    const wanted = [...internalSquads, ...(externalSquad === null ? [] : [externalSquad])];
    if (wanted.length === 0 || this.panelInfra === undefined) return '';
    try {
      const [internal, external] = await Promise.all([
        this.panelInfra.getInternalSquadOptions(),
        this.panelInfra.getExternalSquadOptions(),
      ]);
      if (internal.kind !== 'ok' || external.kind !== 'ok') {
        return ' (could not check whether these squads still exist: the panel did not answer)';
      }
      const known = new Set([
        ...internal.data.map((squad) => squad.uuid),
        ...external.data.map((squad) => squad.uuid),
      ]);
      const unknown = wanted.filter((uuid) => !known.has(uuid));
      if (unknown.length === 0) return '';
      return (
        ` — the panel does not know ${unknown.length === 1 ? 'this squad' : 'these squads'}: ` +
        `${unknown.join(', ')}. A squad deleted or recreated in Remnawave keeps its uuid in the ` +
        `plan, and every renewal on that plan fails until the plan is re-saved with the squads ` +
        `that exist now.`
      );
    } catch {
      // A diagnostic that throws would replace a useful panel error with a
      // useless one of ours.
      return '';
    }
  }

  private panelFailure(failure: PanelFailure, context: string): Error {
    if (failure.kind === 'transient') {
      return new ServiceUnavailableException(`${context}: ${failure.detail}`);
    }
    // `missing` reaches here only where the caller has no re-provision of its
    // own to run; it is still the panel answering, so it is terminal.
    return new PanelRefusedError(`${context}: ${failure.detail}`);
  }

  /**
   * THE STATUS REMNAWAVE ANSWERED THIS PUSH WITH, written back onto a
   * subscription in the term model when the rule allows it
   * (`panel-answer-status.ts`), and the customer told when it moved the
   * subscription into LIMITED.
   *
   * Called with the LAST answer the job received — the reset's, when a
   * renewal zeroed the counter after its PATCH, since that one describes the
   * profile after both — and with the row's status as last read, so the usual
   * push, whose answer says what the row already says, costs no query. `push`
   * says which status the PATCH itself carried, which is what tells a
   * DISABLED made in Remnawave from our own (`panel-answer-status.ts`).
   *
   * WHY THE ANSWER'S LIMITED TELLS THE CUSTOMER. Remnawave never derives
   * LIMITED on a PATCH, so an answer that says so means the customer ran out
   * before this push landed. The `user.limited` sent at that moment is stamped
   * before the push completed, so the rule every read-back shares withheld it
   * together with its notice; this answer is the only carrier that crossing
   * has left. It fires once: only a move INTO LIMITED from another status, made
   * under the row's lock, sends it — exactly the webhook's own condition.
   *
   * Best-effort: the push itself has landed, and a status left unwritten is
   * corrected by the next answer or the next event, where failing the job
   * would repeat the PATCH and, on a renewal, the reset.
   */
  private async takeAnswerStatus(
    syncJob: SyncJobRecord,
    answer: { readonly status?: unknown } | null | undefined,
    lastReadStatus: SubscriptionStatus | undefined,
    push: PanelAnswerPush,
  ): Promise<void> {
    const reported = readPanelUserStatus(answer?.status);
    if (reported === null || reported === lastReadStatus) return;
    const subscriptionId = syncJob.subscription.id;
    try {
      const moved = await takePanelAnswerStatus(this.prismaService, {
        job: { id: syncJob.id, subscriptionId, createdAt: syncJob.createdAt },
        answer: reported,
        now: new Date(),
        push,
      });
      if (moved === null) return;
      this.logger.log(
        `Subscription ${subscriptionId} is ${moved.to} (was ${moved.from}): Remnawave's answer to sync job ${syncJob.id}`,
      );
      if (moved.to === SubscriptionStatus.LIMITED) {
        await this.trafficLimitNotices?.notifyTrafficLimitedFromPushAnswer(subscriptionId);
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Subscription ${subscriptionId}: the status Remnawave answered sync job ${syncJob.id} with was not ` +
          `written: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Writes onto the job the status its PATCH carried
   * ({@link STATUS_SENT_KEY}), once that PATCH has succeeded. Best-effort: a
   * decision whose value is missing reads as "may have been DISABLED", which
   * only ever keeps a switch-off in place.
   */
  private async recordStatusSent(job: SyncJobRecord, sent: 'ACTIVE' | 'DISABLED'): Promise<void> {
    try {
      await this.prismaService.profileSyncJob.update({
        where: { id: job.id },
        data: { payload: { ...readRecord(job.payload), [STATUS_SENT_KEY]: sent } as Prisma.InputJsonObject },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Sync job ${job.id}: the status it sent (${sent}) was not recorded: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * The `expireAt` a push of this subscription sends: its own end — the 2099
   * sentinel for none (`panel-expiry.ts`) — or, while a provider-managed
   * autopay charge is on its way, the autopay grace (`panelExpiryOf`, the one
   * helper both profiles of a subscription ask).
   */
  private panelExpiry(
    subscription: SyncJobRecord['subscription'],
    job: { readonly payload: unknown },
  ): Promise<AutopayGracePanelExpiry> {
    return panelExpiryOf(this.autopayGrace, subscription, autopayGracePushOptions(job.payload));
  }

  private async runSecondProfile(
    subscriptionId: string | null,
    step: 'sync' | 'remove' | 'resetTraffic',
    /** For `sync`: what the job says about the autopay grace, so both profiles end it alike. */
    options: AutopayGracePushOptions = {},
  ): Promise<void> {
    if (this.secondProfiles === undefined || subscriptionId === null) return;
    try {
      if (step === 'sync') await this.secondProfiles.sync(subscriptionId, options);
      else await this.secondProfiles[step](subscriptionId);
    } catch (error: unknown) {
      this.logger.warn(
        `The second Remnawave profile of subscription ${subscriptionId} (${step}) failed: ${
          error instanceof Error ? error.message : String(error)
        }. The next sync of the subscription asks again.`,
      );
    }
  }

  private async handleCreate(
    syncJob: SyncJobRecord,
    /**
     * True when this CREATE is RE-minting a profile that existed and vanished,
     * rather than provisioning one for the first time.
     *
     * It reaches only the trial announcement, and it has to:
     * `reprovisionThroughCreate` reloads THE SAME job row, source and all, so a
     * trial granted months ago is re-announced whenever somebody deletes the
     * profile in Remnawave, or a worker dies between minting the profile and
     * persisting the link. The source gate cannot see it — the source really
     * was `TRIAL_GRANT` — and neither can the once-only hint, which absorbs the
     * customer-facing half but not the execution row, the audit row or the
     * outbound webhook.
     */
    reprovision = false,
  ): Promise<CreateOutcome | 'updated'> {
    const subscription = syncJob.subscription;
    if (subscription.remnawaveId !== null) {
      // Already provisioned — treat as update instead
      await this.handleUpdate(syncJob);
      return 'updated';
    }

    // Generate profile name using the naming service.
    //
    // Clamped ONCE here, so the idempotency lookup below and the CREATE that
    // follows are guaranteed to use the same string. Clamping at either call
    // site alone would look up one name and create another.
    const naming = await this.namingService.generateProfileName(
      subscription.userId,
      subscription.id,
    );
    const panelUsername = clampPanelUsername(naming.username);
    if (panelUsername !== naming.username) {
      this.logger.warn(
        `Generated profile name '${naming.username}' exceeds Remnawave's ${PANEL_USERNAME_MAX_LENGTH}-character limit; using '${panelUsername}' for subscription ${subscription.id}`,
      );
    }
    // The names a NEW profile may take, in order: today's rule, then the
    // fallbacks for a name that belongs to somebody else. Clamped exactly like
    // `panelUsername`, for the same reason.
    const creatableNames = distinctPanelUsernames([
      panelUsername,
      ...(naming.fallbackUsernames ?? []).map(clampPanelUsername),
    ]);
    // Every name this subscription's profile may ALREADY carry, most
    // authoritative first: the name this purchase's last CREATE recorded before
    // its POST, the name the panel gave the profile when it was last linked,
    // today's rule, the login-first rule before it (a customer who linked
    // Telegram since computes a different name now — a profile's name never
    // changes), and the fallbacks. See `findOwnPanelProfile`.
    const recorded = recordedCreateOf(subscription);
    const lookupNames = distinctPanelUsernames([
      recorded?.name ?? null,
      readPanelString(subscription.remnawavePanelUsername),
      panelUsername,
      ...(naming.legacyUsernames ?? []).map(clampPanelUsername),
      ...creatableNames,
    ]);
    const contacts = await this.namingService.getContactInfo(subscription.userId);

    // Read plan snapshot for squads/limits
    const planSnapshot = readRecord(subscription.planSnapshot);
    const tag = readOptionalString(planSnapshot, 'tag');
    const trafficLimitStrategy = readOptionalString(planSnapshot, 'trafficLimitStrategy');

    // The expiry as the panel is told it: the row's own date, or — for a
    // subscription with no end — the date the panel reads as "for ever"
    // (`panel-expiry.ts`). It used to be now + 30 days, and Remnawave cut a
    // customer who had bought a plan for ever off at day 30. While a
    // provider's autopay charge is on its way it is the autopay grace
    // (`autopay-grace.util.ts`); a CREATE always carries a date, so a grace
    // that has already run out leaves the row's own end.
    const expiry = await this.panelExpiry(subscription, syncJob);
    const panelExpireAt = expiry.expireAt ?? toPanelExpireAt(subscription.expiresAt);
    // And as the operator's card shows it: no date line for one with no end.
    const expireAt = subscription.expiresAt?.toISOString();

    // Idempotency guard: a prior attempt may have created the panel profile
    // but failed to persist the link (e.g. crash between API call and DB
    // write, or a duplicate-name retry). Reuse the existing profile instead
    // of re-creating it — the panel rejects duplicate usernames with 400.
    //
    // ONLY A GENUINE ABSENCE FALLS THROUGH TO THE CREATE, which the method this
    // replaces could not express: it answered `null` for a missing profile, an
    // expired token, a 5xx and a timeout alike, so a panel that was merely down
    // sent this path on to mint a duplicate — and the panel refused THAT with
    // `400 username already exists`, which the sync layer files as terminal. A
    // transient blip therefore permanently failed a paid provision. Now the
    // absence has to be the panel's own `404` + `A025`/`A063`; anything else is
    // raised with its own classification and retried or reported on its merits.
    //
    // ASKED UNDER EVERY NAME THE PROFILE MAY CARRY, not only today's — see
    // `findOwnPanelProfile` for why each name is on the list and what makes a
    // profile found under one of them this subscription's.
    const search = await this.findOwnPanelProfile(subscription, lookupNames, recorded);
    if (search.kind === 'recordedUnproven') {
      // Neither adopted nor created around. The profile may be the one this
      // purchase's interrupted CREATE made, its `reiwa_id` line since edited
      // out: a second profile would duplicate a paid one, and adopting a
      // description that proves nobody could hand this customer a stranger's.
      // Classified TERMINAL on purpose, so an operator is told.
      throw new Error(
        `Refusing to provision subscription ${subscription.id}: Remnawave already has a user named ` +
          `'${search.name}', the name this subscription's last CREATE chose before it was cut off, and ` +
          "that user's description has no single 'reiwa_id' line naming its owner. If it is this " +
          "customer's, link it on the customer's card; if it is not, rename or remove it in Remnawave " +
          'and retry the sync.',
      );
    }
    if (search.kind === 'contested') {
      throw new Error(
        `Refusing to link Remnawave profile '${String(search.panelId)}' to subscription ` +
          `${subscription.id}: subscription ${search.holder.id} (user ${search.holder.userId}) is already ` +
          'live on it. Two subscriptions sharing one panel profile overwrite each other and ' +
          "delete each other's service.",
      );
    }
    if (search.kind === 'adopt') {
      const existing = search.profile;
      // The panel's own identity for this row. On 3.x that is the numeric id in
      // decimal — there is no uuid to prefer, and `Subscription.remnawaveId`
      // stores exactly this spelling for anything provisioned since.
      const existingPanelId = search.panelId;
      const existingRemnawaveId = String(existingPanelId);
      const existingUsername = readPanelString(existing.username);
      // The name the profile answers to: its stored name, the login-first name
      // or a fallback as often as today's `panelUsername`. The log line and the
      // operator card name the profile that was linked.
      const adoptedUsername = existingUsername ?? search.name;
      const link = await this.persistProfileLink(
        subscription.id,
        existingRemnawaveId,
        existingPanelId,
        // The panel's OWN name for the profile, not the one we asked for. The
        // two normally match, but `generateProfileName` builds from an
        // operator-editable prefix and separator, so recomputing it later would
        // produce a name that no longer resolves.
        existingUsername,
        readPanelString(existing.subscriptionUrl),
        readRemnawaveProfileFacts(existing),
        // Found, not made: a newer link leaves it exactly as it was.
        { heldWhenRead: subscription.remnawaveId, minted: false },
      );
      if (link.kind === 'superseded') return this.afterSupersededCreate(syncJob, link, existingRemnawaveId);
      const deleteScheduled = link.deleteJobId;
      if (deleteScheduled !== null) {
        await this.enqueueCompensatingDelete(deleteScheduled);
        this.logger.warn(
          `Subscription ${subscription.id} was deleted while CREATE ran; scheduled deletion of linked profile '${existingRemnawaveId}'`,
        );
        return 'deleted';
      }
      this.logger.log(
        `Linked existing Remnawave profile '${existingRemnawaveId}' (username: ${adoptedUsername}) to subscription ${subscription.id}`,
      );
      if (search.staleNameHolder !== null) {
        // Nothing is changed on that row — only an operator can say what its
        // stored name should be — but it is named, once, where they look.
        const stale = search.staleNameHolder;
        const message =
          `Subscription ${stale.id} (user ${stale.userId}) carries the name '${adoptedUsername}' of ` +
          `Remnawave profile '${existingRemnawaveId}', which is user ${subscription.userId}'s by its ` +
          `reiwa_id line and is now linked to subscription ${subscription.id}. That stored name is stale: ` +
          "the row's own panel identity points at a different profile. Nothing was changed on it.";
        this.logger.warn(message);
        this.events.warn(EVENT_TYPES.SYSTEM_REMNAWAVE_SYNC, 'SYSTEM', message, {
          subscriptionId: subscription.id,
          userId: subscription.userId,
          remnawaveId: existingRemnawaveId,
          staleNameSubscriptionId: stale.id,
          staleNameUserId: stale.userId,
        });
      }
      // Same card as the CREATE branch below, so the same fields: which branch
      // ran is an internal detail, and an operator reading two notifications
      // titled "Подписка создана" must not get the plan named in one and not
      // the other.
      this.events.info(EVENT_TYPES.SUBSCRIPTION_CREATED, 'SUBSCRIPTION', `Remnawave profile linked: ${adoptedUsername}`, {
        subscriptionId: subscription.id,
        userId: subscription.userId,
        remnawaveId: existingRemnawaveId,
        remnawaveUsername: adoptedUsername,
        ...(readOptionalString(planSnapshot, 'name') !== undefined
          ? { planName: readOptionalString(planSnapshot, 'name') }
          : {}),
        ...(expireAt === undefined ? {} : { expireAt }),
        ...(typeof subscription.deviceLimit === 'number'
          ? { deviceLimit: subscription.deviceLimit }
          : {}),
      });
      if (!reprovision) this.announceTrialGranted(
        syncJob,
        adoptedUsername,
        readOptionalString(planSnapshot, 'name'),
        expireAt,
      );
      // LINKED IS NOT UP TO DATE. The profile carries whatever the panel had:
      // the expiry and limits of an earlier attempt, ACTIVE for an owner
      // blocked since, the description of a previous owner. Every caller
      // pushes the desired state next, as an UPDATE (`process`, `handleUpdate`).
      return 'adopted';
    }

    // Nothing the panel holds is this subscription's, so it gets a new profile
    // under the first name nobody holds: today's name when it is free, else the
    // first free fallback. A customer whose name another customer's profile
    // holds is therefore provisioned under a name of their own — the same one
    // on every retry — instead of being refused for good or handed the other
    // customer's profile.
    const createUsername = creatableNames.find((name) => search.free.has(name));
    if (createUsername === undefined) {
      throw new Error(
        `Refusing to create a Remnawave profile for subscription ${subscription.id}: every name ` +
          `it may take (${creatableNames.join(', ')}) belongs to a profile that is not provably ` +
          `user ${subscription.userId}'s. Check those profiles in Remnawave; if one of them is this ` +
          "customer's but its description has no 'reiwa_id' line, link it to the subscription by hand.",
      );
    }
    if (createUsername !== panelUsername) {
      this.logger.warn(
        `Remnawave profile name '${panelUsername}' belongs to a profile that is not provably user ` +
          `${subscription.userId}'s; creating subscription ${subscription.id}'s profile as '${createUsername}'`,
      );
    }

    // A blocked owner is DISABLED from the moment the profile exists.
    //
    // The contract DEFAULTS `status` to ACTIVE when the field is omitted, and
    // omitting it is what this call did — so every route into `handleCreate`
    // minted a live profile for a banned account and nothing came afterwards
    // to correct it. The override in `handleUpdate` could not help: an UPDATE
    // whose PATCH answers `missing` is REPROVISIONED through this method, so
    // the block cascade's own job was one of the routes. Blocking a customer
    // whose panel profile had been removed upstream therefore re-created it,
    // active, and marked the job COMPLETED.
    //
    // Read from the column rather than the job payload, for the same reason
    // the update path reads it there: what matters is whether the owner is
    // blocked when the job RUNS, not when it was queued.
    const ownerBlocked = subscription.user?.isBlocked === true;
    if (ownerBlocked) {
      this.logger.warn(
        `Creating Remnawave profile '${createUsername}' DISABLED: subscription ` +
          `${subscription.id} belongs to a blocked account`,
      );
    }

    // THE NAME IS RECORDED BEFORE THE PANEL IS ASKED FOR IT, and durably. The
    // POST can commit and its answer be lost, and the link write after it can
    // fail; either way the job is retried, and the retry computes the name
    // again from inputs that may have moved in between — the @username is
    // rewritten on every /start, an operator edits the prefix, Telegram is
    // unlinked, an account merge moves the subscription. Asked for today's
    // names only, the panel answers 404 to every one of them and a second
    // profile is minted beside the first, which stays live with the paid
    // expiry until the next Remnawave import turns it into a second
    // subscription. The retry asks for this name first (`recordedCreateOf`).
    //
    // The owner goes with it: a merge between the attempts moves the row to
    // another customer, while the profile's marker still names the one it was
    // made for. Only `remnawave_id IS NULL` is recorded over: a row linked in
    // the meantime gets no second profile.
    const recordedNow = await this.prismaService.subscription.updateMany({
      where: { id: subscription.id, remnawaveId: null },
      data: {
        remnawavePendingUsername: createUsername,
        remnawavePendingOwnerId: subscription.userId,
      },
    });
    if (recordedNow.count !== 1) {
      throw new ServiceUnavailableException(
        `Not creating a Remnawave profile for subscription ${subscription.id}: the row was linked or ` +
          'removed while this CREATE ran. The retry reads it again.',
      );
    }

    // Create user on Remnawave panel
    const created = await this.panelUsers.createUser({
      username: createUsername,
      ...(ownerBlocked ? { status: 'DISABLED' as const } : {}),
      telegramId: contacts.telegramId ? Number(contacts.telegramId) : null,
      email: contacts.email,
      description: naming.description,
      tag,
      expireAt: panelExpireAt,
      trafficLimitBytes: toPanelTrafficLimitBytes(subscription.trafficLimit), // GB → bytes
      hwidDeviceLimit: toPanelDeviceLimit(subscription.deviceLimit),
      // Optional and never nullable upstream: a plan snapshot with no strategy
      // (every 3x-ui import) must OMIT the field rather than send an explicit
      // `null` the route refuses. What reaches the wire for an omitted strategy
      // is `trafficLimitStrategy: "NO_RESET"` — the command table's schema
      // carries the panel's default and the executor sends the parsed body
      // (pinned byte for byte by `test/panel-wire-bytes.spec.ts`). The same
      // holds for `status`, which goes out as `ACTIVE` when omitted above.
      ...(trafficLimitStrategy === null
        ? {}
        : { trafficLimitStrategy: trafficLimitStrategy as PanelResetPeriod }),
      activeInternalSquads: subscription.internalSquads,
      externalSquadUuid: subscription.externalSquad,
    });
    if (created.kind !== 'ok') {
      throw this.panelFailure(
        readPanelFailure(created),
        `Creating Remnawave profile '${createUsername}' for subscription ${subscription.id}`,
      );
    }
    const panelUser = created.data.response;
    // THE PANEL'S ANSWER IS CHECKED BEFORE IT BECOMES AN IDENTITY. Nothing in
    // front of this validates a response — the client hands back the panel's
    // JSON as it arrived — so `id` can be missing entirely, and
    // `String(undefined)` is `'undefined'`, a non-empty string that sails past
    // `persistProfileLink`'s emptiness guard and names no profile on any panel.
    // That is exactly the defect the old cast produced (a job that reported
    // success over a NULL column), so the door is closed here.
    const createdPanelId = readPanelUserId(panelUser);
    if (createdPanelId === null) {
      throw new Error(
        `Refusing to link subscription ${subscription.id} to an empty Remnawave identity: the ` +
          "panel's answer to POST /api/users carries no usable numeric id, so the profile it " +
          'just created cannot be named. Writing it would leave remnawave_id meaningless on a ' +
          'job that reported success.',
      );
    }
    const remnawaveId = String(createdPanelId);

    const link = await this.persistProfileLink(
      subscription.id,
      remnawaveId,
      createdPanelId,
      readPanelString(panelUser.username),
      readPanelString(panelUser.subscriptionUrl),
      readRemnawaveProfileFacts(panelUser),
      // Made by this job: a newer link sends it to deletion.
      { heldWhenRead: subscription.remnawaveId, minted: true },
    );
    if (link.kind === 'superseded') return this.afterSupersededCreate(syncJob, link, remnawaveId);
    const deleteScheduled = link.deleteJobId;
    if (deleteScheduled !== null) {
      await this.enqueueCompensatingDelete(deleteScheduled);
      this.logger.warn(
        `Subscription ${subscription.id} was deleted while CREATE ran; scheduled deletion of new profile '${remnawaveId}'`,
      );
      return 'deleted';
    }

    this.logger.log(
      `Created Remnawave profile '${remnawaveId}' (username: ${createUsername}) for subscription ${subscription.id}`,
    );
    await this.autopayGrace?.recordSent(syncJob, expiry.sentPastEnd);
    // A fresh profile has passed no traffic: a LIMITED row is lifted. The POST
    // sent DISABLED for a blocked owner, and nothing otherwise.
    await this.takeAnswerStatus(syncJob, panelUser, subscription.status, {
      sent: ownerBlocked ? 'DISABLED' : null,
      ownerBlocked,
    });

    // Emit event
    //
    // `planName` and the two beside it are read off the snapshot the row
    // already carries, because the card an operator gets in Telegram used to
    // show the subscription as `ID: cmtodyjkc03u2013edxovuzfk` and nothing
    // else. The renderer has printed `🏷 План:` all along; it was never given
    // the field, so the one line that says WHICH plan somebody just bought was
    // missing from the notification about buying a plan.
    // `planSnapshot` and `expireAt` are the ones already read above for the
    // panel payload — the same values, not a second reading of the same row.
    // No date line for a subscription with no end: the panel was told 2099.
    const planName = readOptionalString(planSnapshot, 'name');
    this.events.info(EVENT_TYPES.SUBSCRIPTION_CREATED, 'SUBSCRIPTION', `Remnawave profile created: ${createUsername}`, {
      subscriptionId: subscription.id,
      userId: subscription.userId,
      remnawaveId,
      remnawaveUsername: createUsername,
      ...(planName !== undefined ? { planName } : {}),
      ...(expireAt === undefined ? {} : { expireAt }),
      ...(typeof subscription.deviceLimit === 'number'
        ? { deviceLimit: subscription.deviceLimit }
        : {}),
    });
    if (!reprovision) this.announceTrialGranted(syncJob, createUsername, planName, expireAt);
    return 'created';
  }

  /**
   * Looks for the panel profile THIS subscription already has, before a CREATE
   * mints one. Every name on `names` is asked; the first profile that is
   * provably this customer's and free is returned for adoption.
   *
   * WHY SEVERAL NAMES. A profile's name is fixed when it is created — no
   * Remnawave version renames through its API — while the name this
   * subscription COMPUTES can move: the rule of 18.09.2026 puts a linked
   * Telegram @username before the login, and an @username changes; an
   * operator can change the prefix; a fallback may have been taken. A lookup
   * under today's name alone misses such a profile and mints a second one,
   * leaving the first live with nobody's link on it. So the caller passes, in
   * this order: the name this purchase's last CREATE RECORDED before its POST,
   * the stored name, today's name, the login-first name and the fallbacks.
   * The recorded name is the one that covers a retry whatever moved between
   * the attempts — nick, login, prefix, Telegram link, owner. The login-first
   * name covers profiles made before the rule changed; a prefix changed since
   * a profile was made is covered only by the recorded or the stored name.
   *
   * WHAT MAKES A PROFILE THIS SUBSCRIPTION'S:
   *  • its description has the line `reiwa_id: <this user>` — PROVEN, not
   *    merely "not disproven". A profile with no marker, or with another
   *    customer's, is somebody else's: a hand-made or donor profile named like
   *    our scheme, or customer A whose login `johnny` gives the same name as
   *    customer B's @johnny. Adopting it would hand B the other profile — its
   *    traffic, its devices, its config link. Our own CREATE always writes the
   *    marker, so a profile an earlier attempt made always carries it. Under
   *    the RECORDED name the customer it was recorded for counts as well: an
   *    account merge between two attempts moves the row, not the marker.
   *  • no `subscription_id` line names ANOTHER subscription. Newer profiles
   *    carry that line beside `reiwa_id` (`subscriptionMarkerLine`); when it is
   *    there, it must name this subscription — the owner's rule for every
   *    automatic link (`subscriptionMarkerAllows`). A profile provisioned for
   *    another of this customer's subscriptions is that subscription's, even
   *    when no live row holds it any more. A profile without the line predates
   *    it and is judged by the other two tests alone. Under a name this row
   *    RECORDED (the pending name, the stored name) the next test is asked
   *    first: a profile another live row is on is `contested` whatever its line
   *    says, because that line is the holder's own push.
   *  • no other live subscription is on it. The marker says WHOSE profile it
   *    is and nothing about which of that user's subscriptions holds it.
   *    Adopting one another live subscription is on puts two rows on one panel
   *    profile: they then write each other's limits and expiry through it, and
   *    whichever is deleted first takes the other's service down. The database
   *    cannot forbid it — `remnawaveId` carries no unique constraint, and
   *    migration 20260810160000 records why one cannot safely be added to live
   *    data.
   *
   * A PROFILE OF THIS CUSTOMER'S THAT ANOTHER ROW HOLDS IS `contested`, and the
   * CREATE refuses as it always has — unless another name turns up a profile it
   * can adopt. A row holds it through the panel identity (id or numeric id), or
   * — when it is this customer's own row — through the name. Minting a new one
   * instead is not safe: such a holder may be a duplicate row for the same
   * purchase (the importer's uuid-versus-decimal miss produced exactly those),
   * which a second profile would turn into a second free subscription. Only an
   * operator can tell.
   *
   * ANOTHER CUSTOMER'S ROW THAT CARRIES ONLY THE NAME is a stale name, not a
   * holder: its identity names a different profile. The marker says whose the
   * profile is, and it is adopted (owner's decision, 19.09.2026). Refusing left
   * a paid subscription FAILED — naming by @username makes the collision
   * common, because a handle changes hands on Telegram — and taking a fresh
   * name instead left this customer's profile live and unlinked, which the next
   * Remnawave import turns into a second subscription. The same holds when the
   * name is this row's own STORED name: the rows the 3.x decode defect left with
   * a name and no id. That other row still names a profile it is not on, so it
   * is reported once the link is written (`handleCreate`).
   *
   * A PROFILE UNDER THE RECORDED NAME THAT PROVES NO OWNER is
   * `recordedUnproven` unless another name finds one to adopt. It may be this
   * purchase's profile with its marker edited out, or a stranger's that won
   * the name; only an operator can tell, and neither a second profile nor an
   * adoption is safe.
   *
   * ASKED ABOUT THE PANEL IDENTITY, NOT ABOUT ONE STRING. Every subscription
   * provisioned or imported BEFORE the operator upgraded to 3.x still stores
   * the 2.x UUID in `remnawaveId`, so a check comparing only that column would
   * compare a decimal against a uuid and never match. The two supplementary
   * columns name the same profile the other way round, and the panel username
   * is the key a resolve would land on, so all three are asked at once.
   *
   * ONLY A GENUINE ABSENCE COUNTS AS FREE: anything but the panel's own `404`
   * is raised with its own classification, and nothing is created on a
   * partial answer.
   */
  private async findOwnPanelProfile(
    subscription: SyncJobRecord['subscription'],
    names: readonly string[],
    recorded: RecordedCreate | null,
  ): Promise<OwnPanelProfileSearch> {
    const free = new Set<string>();
    let contested: Extract<OwnPanelProfileSearch, { kind: 'contested' }> | null = null;
    let recordedUnproven: Extract<OwnPanelProfileSearch, { kind: 'recordedUnproven' }> | null = null;
    // The names THIS row recorded for its own profile: the one its last CREATE
    // chose before the POST, and the one the panel gave the profile it was last
    // linked to. Every other name on the list is computed.
    const ownNames = new Set(
      [recorded?.name ?? null, readPanelString(subscription.remnawavePanelUsername)].filter(
        (ownName): ownName is string => ownName !== null,
      ),
    );
    for (const name of names) {
      const lookup = await this.panelUsers.getUserByUsername(name);
      if (lookup.kind !== 'ok') {
        const failure = readPanelFailure(lookup);
        if (failure.kind !== 'missing') {
          throw this.panelFailure(
            failure,
            `Looking up Remnawave profile '${name}' for subscription ${subscription.id}`,
          );
        }
        free.add(name);
        continue;
      }
      const existing = lookup.data.response;
      const owner = readProfileOwnerMarker(existing.description);
      const isRecorded = recorded !== null && name === recorded.name;
      if (isRecorded && owner === null) {
        this.logger.warn(
          `Remnawave profile '${name}', the name subscription ${subscription.id}'s last CREATE ` +
            'recorded, proves no owner; not adopting it and creating nothing beside it',
        );
        recordedUnproven ??= { kind: 'recordedUnproven', name };
        continue;
      }
      const ours =
        owner === subscription.userId ||
        (isRecorded && owner !== null && owner === recorded.ownerId);
      if (!ours) {
        this.logger.warn(
          `Remnawave profile '${name}' is not provably user ${subscription.userId}'s ` +
            `(reiwa_id line: ${owner ?? 'none'}); not adopting it for subscription ${subscription.id}`,
        );
        continue;
      }
      // THE subscription_id LINE IS ASKED AFTER THE HOLDER under this row's own
      // recorded name, and before it under a computed one. A live row's every
      // ordinary UPDATE writes its own line, so the half of a duplicate pair
      // whose link was lost meets the profile its sibling is live on MARKED for
      // that sibling — and skipping it here minted a second live profile for one
      // purchase, silenced the operator's refusal, and left the two rows on
      // different profiles, where no detector pairs them again. A name the row
      // recorded says it was on this profile, so that stays the `contested`
      // refusal it always was. A computed name says no such thing: another of
      // the customer's subscriptions may carry it by right (a back-dated import
      // shifts every ordinal after it), and there the line decides.
      const markerAllows = subscriptionMarkerAllows(existing.description, subscription.id);
      if (!markerAllows && !ownNames.has(name)) {
        this.logger.warn(
          `Remnawave profile '${name}' is user ${subscription.userId}'s, but its subscription_id ` +
            `line names another subscription (${readProfileSubscriptionMarkers(existing.description).join(', ')}); ` +
            `not adopting it for subscription ${subscription.id}`,
        );
        continue;
      }
      const existingPanelId = readPanelUserId(existing);
      if (existingPanelId === null) {
        throw new Error(
          `Refusing to adopt Remnawave profile '${name}' for subscription ` +
            `${subscription.id}: the panel's answer carries no usable numeric id, so nothing ` +
            'here names a profile. Linking it would record a dead identity on a live row.',
        );
      }
      const existingRemnawaveId = String(existingPanelId);
      const existingUsername = readPanelString(existing.username);
      // ON IT: the same panel identity from any row, the same name from one of
      // this customer's own rows.
      const holderClaims: Prisma.SubscriptionWhereInput[] = [
        { remnawaveId: existingRemnawaveId },
        { remnawavePanelId: existingPanelId },
      ];
      if (existingUsername !== null) {
        holderClaims.push({ remnawavePanelUsername: existingUsername, userId: subscription.userId });
      }
      const holder = await this.prismaService.subscription.findFirst({
        where: {
          id: { not: subscription.id },
          status: { not: SubscriptionStatus.DELETED },
          OR: holderClaims,
        },
        select: { id: true, userId: true },
      });
      if (holder !== null) {
        contested ??= { kind: 'contested', panelId: existingPanelId, holder };
        continue;
      }
      if (!markerAllows) {
        // Under a recorded name with nothing live on it: the marked subscription
        // is gone or has moved on. Still not adopted — no automatic link gives
        // a profile to a subscription its line does not name — and a profile
        // of its own cannot put two live rows on one, so the CREATE goes on.
        this.logger.warn(
          `Remnawave profile '${name}', a name subscription ${subscription.id} recorded, is user ` +
            `${subscription.userId}'s and no live subscription is on it, but its subscription_id line ` +
            `names another subscription (${readProfileSubscriptionMarkers(existing.description).join(', ')}); ` +
            `not adopting it for subscription ${subscription.id}`,
        );
        continue;
      }
      // Another customer's row that carries only the NAME — its own identity
      // names a different profile. Adopted all the same; the caller names that
      // row to the operator once the link is written.
      const staleNameHolder =
        existingUsername === null
          ? null
          : await this.prismaService.subscription.findFirst({
              where: {
                id: { not: subscription.id },
                status: { not: SubscriptionStatus.DELETED },
                OR: [{ remnawavePanelUsername: existingUsername }],
              },
              select: { id: true, userId: true },
            });
      return { kind: 'adopt', name, profile: existing, panelId: existingPanelId, staleNameHolder };
    }
    return recordedUnproven ?? contested ?? { kind: 'none', free };
  }


  /**
   * The trial, as its own event.
   *
   * `subscription.trial_granted` has been declared, presented and referenced
   * by a coincident-event group since the automations module landed, and it was
   * emitted from nowhere — so the ready-made "your trial has started" pop-up
   * pointed at a name that never arrives. A rule bound to a type nothing emits
   * is the quietest failure this subsystem has: it is never selected by the
   * pattern filter, so there is no execution row, no error and no log line, and
   * the rule sits in the operator's list saying "enabled" for ever.
   *
   * It rides beside `subscription.created` rather than in `grantTrial`, which
   * is where a reader would look first, for two reasons: the mutation service
   * holds no events dependency and provisioning is what makes the subscription
   * real to the customer — a trial row whose panel profile failed to mint is
   * not a trial anybody received.
   *
   * ── WHY THE JOB'S SOURCE IS THE GATE, and `isTrial` alone is not ──────────
   *
   * `handleCreate` does not mean "a trial was just granted". It means "this row
   * has no panel profile", and a dozen paths enqueue a CREATE on exactly that
   * condition for rows that are years old: an import writes `isTrial` straight
   * from the donor with `remnawaveId: null` so the operator's "sync with panel"
   * button provisions them, and a profile deleted in Remnawave is re-minted
   * through `reprovisionThroughCreate`. Gated on `isTrial` alone, pressing that
   * button after migrating five thousand customers tells every one of them
   * their trial has just started — and `repeatable: false` does not absorb it,
   * because none of them has a prior delivery to be blocked by.
   *
   * So the gate is the job's own `source`, which already distinguishes these:
   * only a grant and a paid fulfilment mint a trial. Everything else —
   * `IMPORT_SYNC`, the reward paths, the boundary sweeps, `ACCOUNT_MERGE`, the
   * operator's reconcile button — provisions in silence. The same file already
   * reads the payload this way for `USER_UNBLOCK`.
   *
   * `skipTelegram` because the operator is already being told. The card for
   * `subscription.created` goes out on the same grant with the same facts, and
   * two cards per trial is how a topic stops being read. The audit log, the
   * realtime stream, the outbound webhook and the automation bridge all still
   * see it — the bridge being the whole point.
   */
  private announceTrialGranted(
    syncJob: SyncJobRecord,
    panelUsername: string,
    // Both of these arrive as `string | null` from the snapshot reader and the
    // row: a plan with no name and a subscription with no end date are ordinary
    // states, and the metadata omits the key rather than carrying a null that
    // nothing downstream reads.
    planName: string | null | undefined,
    // `null` is what the row holds for a subscription with no end date, and it
    // arrives here as such from both call sites.
    expireAt: string | null | undefined,
  ): void {
    const subscription = syncJob.subscription;
    if (!subscription.isTrial) return;
    if (!TRIAL_GRANTING_SYNC_SOURCES.has(readOptionalString(readRecord(syncJob.payload), 'source') ?? '')) {
      return;
    }
    this.events.emit({
      type: EVENT_TYPES.SUBSCRIPTION_TRIAL_GRANTED,
      category: 'SUBSCRIPTION',
      severity: 'INFO',
      message: `Trial subscription provisioned: ${panelUsername}`,
      skipTelegram: true,
      metadata: {
        subscriptionId: subscription.id,
        userId: subscription.userId,
        remnawaveUsername: panelUsername,
        ...(planName !== undefined && planName !== null ? { planName } : {}),
        ...(expireAt !== undefined && expireAt !== null ? { expireAt } : {}),
      },
    });
  }

  /**
   * Records the panel link, including the two supplementary identity columns.
   *
   * `panelId` and `panelUsername` are recorded beside the identity string
   * rather than derived from it, and that is the whole point: `remnawaveId`
   * holds whichever spelling was current when the row was linked and is never
   * rewritten, so for every row provisioned before the operator upgraded these
   * two columns are the ONLY route back to the profile.
   *
   * THE IDENTITY IS CHECKED BEFORE THE TRANSACTION IS OPENED, and the check is
   * not defensive decoration — it is the guard whose absence turned a decoding
   * bug into permanent data loss. The parameter is typed `string`, so an
   * `undefined` reaching it is a lie the type system has already been told (the
   * adapter this replaces cast an undecoded body into its typed shape, and a
   * 3.x row has no `uuid` to give). Prisma then reads `undefined` in an
   * `update` payload as "leave this column alone", so the write below SUCCEEDED
   * while recording no link, the advisory-lock key collapsed to the literal
   * `remnawave-profile:undefined` — serialising every concurrent CREATE on one
   * lock — and the job completed. Refusing here converts all of that into one
   * failed job an operator can see and a retry can fix. {@link readPanelUserId}
   * closes the same hole one layer up, where an unvalidated panel body could
   * otherwise produce the string `'undefined'` instead of an absent one.
   *
   * THE WRITE IS A COMPARE-AND-SWAP ON THE LINK THE CREATE READ (review
   * R3b-05), like every other link writer's: the operator's «Привязать
   * профиль», the panel-link walk and the per-customer comparison. The CREATE
   * read the row before a panel round-trip, and any of those can link it
   * meanwhile — each under ITS profile's advisory lock, which is not this one.
   * An unconditional write replaced that link with the profile this CREATE
   * made, and the customer's own profile stayed live and unlinked. So the link
   * lands only while the row still holds what the CREATE read (`heldWhenRead`,
   * always none: `handleCreate` provisions only a row without one) — or already
   * holds this very profile, which a check that found it first wrote. Anything
   * else is a NEWER link, and it wins: `superseded`, nothing written to the row.
   * What that leaves behind is decided here, in the same transaction:
   *  - a profile this CREATE MINTED (`minted`) is scheduled for deletion. Nobody
   *    holds it — the probe below asked under its lock — and nobody ever saw
   *    its link: its config URL was never stored. Left alone it would stay live
   *    with the paid expiry and limits, and «Лишние профили в Remnawave» would
   *    list it as this customer's for an operator to puzzle over;
   *  - a profile it found and was about to ADOPT existed before this job and
   *    may be the one the customer's devices use: never deleted, left to the
   *    comparison, which lists it.
   * The caller then pushes the row's state to the profile the row does link.
   */
  private async persistProfileLink(
    subscriptionId: string,
    remnawaveId: string,
    panelId: number | null,
    panelUsername: string | null,
    configUrl: string | null | undefined,
    panelFacts: RemnawaveProfileFacts,
    race: { readonly heldWhenRead: string | null; readonly minted: boolean },
  ): Promise<ProfileLinkWrite> {
    if (typeof remnawaveId !== 'string' || remnawaveId.length === 0) {
      throw new Error(
        `Refusing to link subscription ${subscriptionId} to an empty Remnawave identity ` +
          `(got ${typeof remnawaveId}): the panel response could not be decoded, and writing ` +
          'it would leave remnawave_id NULL on a job that reported success.',
      );
    }
    return this.prismaService.$transaction(async (tx) => {
      // Serialize every writer that is about to link THIS panel identity.
      //
      // The exclusivity check in `handleCreate` reads before a panel round-trip
      // and writes after it, so two CREATE jobs that resolve to the same panel
      // profile both read "nobody holds it" and both write the link — a
      // read-then-write across the widest window in the handler. The database
      // cannot forbid the result (`remnawaveId` carries no unique constraint;
      // migration 20260810160000 records why one cannot safely be added to live
      // data), so the mutual exclusion is taken here instead. The lock is
      // transaction-scoped — released by COMMIT or ROLLBACK, never leaked — and
      // is taken BEFORE the row lock below so two writers of the same identity
      // always queue in the same order.
      // `$executeRaw`, not `$queryRaw`. `pg_advisory_xact_lock` returns `void`,
      // and Prisma's query path tries to DESERIALIZE every returned column —
      // it has no mapping for `void` and throws "Failed to deserialize column
      // of type 'void'". The lock is taken either way; the failure is purely in
      // reading the result back, which is why it never showed up in the unit
      // suite (no database) and only surfaced in the PostgreSQL-backed CI job.
      await tx.$executeRaw(Prisma.sql`
        SELECT pg_advisory_xact_lock(hashtext(${`remnawave-profile:${remnawaveId}`})::bigint)
      `);
      const rows = await tx.$queryRaw<Array<{ status: SubscriptionStatus; remnawaveId: string | null }>>(Prisma.sql`
        SELECT "status"::text AS "status", "remnawave_id" AS "remnawaveId"
        FROM "subscriptions"
        WHERE "id" = ${subscriptionId}
        FOR UPDATE
      `);
      const current = rows[0];
      if (current === undefined) {
        throw new Error(`Subscription ${subscriptionId} disappeared during profile CREATE`);
      }

      // …and re-ask the exclusivity question now that the lock is held, because
      // the answer `handleCreate` got predates a network round-trip. Only the
      // two IMMUTABLE identifiers are compared here: a uuid and a numeric panel
      // id name one profile forever, so a match is a proven double-link with no
      // false positive. The panel USERNAME is deliberately not part of this
      // question — it is mutable and re-derivable, so a stale row still carrying
      // the name of a profile that no longer exists would wedge every future
      // provision under that name.
      const conflicts = await tx.$queryRaw<Array<{ conflictId?: string | null }>>(Prisma.sql`
        SELECT "id" AS "conflictId"
        FROM "subscriptions"
        WHERE "id" <> ${subscriptionId}
          AND "status" <> 'DELETED'
          AND (
            "remnawave_id" = ${remnawaveId}
            OR (${panelId}::int IS NOT NULL AND "remnawave_panel_id" = ${panelId}::int)
          )
        LIMIT 1
      `);
      const conflictId = conflicts[0]?.conflictId;
      if (typeof conflictId === 'string' && conflictId.length > 0) {
        throw new Error(
          `Refusing to link Remnawave profile '${remnawaveId}' to subscription ` +
            `${subscriptionId}: subscription ${conflictId} was linked to it first. Two ` +
            'subscriptions sharing one panel profile overwrite each other and delete each ' +
            "other's service.",
        );
      }

      // The compare-and-swap (see above): still the link this CREATE read, or
      // already this very profile. The row lock is held since the read above.
      const written = await tx.subscription.updateMany({
        where: {
          id: subscriptionId,
          OR: [{ remnawaveId: race.heldWhenRead }, { remnawaveId }],
        },
        // `?? undefined`: a panel that omitted the field must not OVERWRITE a
        // value we already hold with null. Prisma reads `undefined` as "leave
        // this column alone" and `null` as "set it to null", and the two are
        // opposite facts here.
        data: {
          remnawaveId,
          remnawavePanelId: panelId ?? undefined,
          remnawavePanelUsername: panelUsername ?? undefined,
          configUrl,
          // Linked: no CREATE is outstanding any more, so nothing is left to
          // look for under the name the last one recorded.
          remnawavePendingUsername: null,
          remnawavePendingOwnerId: null,
        },
      });
      if (written.count !== 1) {
        // A NEWER LINK WON. Nothing is written to the row — not the link, not
        // this profile's facts (its `createdAt` is no anchor of the profile
        // the row links). Only a profile this job made goes, described by
        // what the panel just said about it: the job may outlive the row.
        const deleteJobId = race.minted
          ? await this.createDeleteJobIfMissing(
              tx,
              subscriptionId,
              { remnawaveId, panelId, panelUsername },
              'CREATE_SUPERSEDED_BY_NEWER_LINK',
            )
          : null;
        return { kind: 'superseded', heldRemnawaveId: current.remnawaveId, deleteJobId };
      }
      await this.stampRemnawaveFacts(tx, subscriptionId, panelFacts, current.status);
      // ONLY a retired row. This branch compensates for a CREATE that finished
      // after its subscription was deleted — nothing else. It used to fire for
      // every status that is not ACTIVE, which is four of the five: EXPIRED,
      // DISABLED and LIMITED are all LIVE states, and a CREATE legitimately runs
      // in each of them (an EXPIRED row inside its grace window is still
      // renewable and still shown; `AutoRenewService` moves rows there every
      // minute; `handleUpdate` re-provisions through CREATE after a genuine 404;
      // the importer and the bulk plan assignment enqueue CREATE regardless of
      // status). For those the compensating DELETE destroyed the profile that
      // had just been minted AND wrote `status = DELETED` on the way out —
      // turning a reversible admin block, or a subscription with days of grace
      // left, into a permanently unrenewable row. `ensureDeleteJobIfDeleted`
      // asks the same question the correct way; the two now agree.
      if (current.status === SubscriptionStatus.DELETED) {
        // The profile we have just linked, described by everything the panel
        // told us about it a moment ago — the job may outlive the row.
        const deleteJobId = await this.createDeleteJobIfMissing(tx, subscriptionId, {
          remnawaveId,
          panelId,
          panelUsername,
        });
        if (deleteJobId !== null) {
          return { kind: 'linked', deleteJobId };
        }
      }

      return { kind: 'linked', deleteJobId: null };
    });
  }

  /**
   * A CREATE a newer link overtook (`persistProfileLink`). The profile it made
   * goes — its DELETE was written with the refusal and is queued now; one it
   * would have adopted stays as it was. Then the row's state is pushed to the
   * profile the row DOES link: whoever linked it (an operator's «Привязать
   * профиль», the walk, the comparison) pushed nothing, and that profile may
   * carry another expiry or limits. The same move as a CREATE that finds its
   * row already linked (the top of `handleCreate`); the trial announcement and
   * the «Подписка создана» card stay unsent — this job linked nothing.
   */
  private async afterSupersededCreate(
    syncJob: SyncJobRecord,
    link: Extract<ProfileLinkWrite, { readonly kind: 'superseded' }>,
    remnawaveId: string,
  ): Promise<'updated'> {
    if (link.deleteJobId !== null) await this.enqueueCompensatingDelete(link.deleteJobId);
    this.logger.warn(
      `Subscription ${syncJob.subscription.id} was linked to Remnawave profile ` +
        `'${link.heldRemnawaveId ?? 'none'}' while its CREATE ran; profile '${remnawaveId}' was not linked ` +
        (link.deleteJobId === null ? 'and is left as it was' : 'and is scheduled for deletion') +
        ' — pushing the row to the profile it links',
    );
    await this.handleUpdate(syncJob);
    return 'updated';
  }

  private async handleUpdate(syncJob: SyncJobRecord): Promise<void> {
    let current = (await this.loadSyncJob(this.prismaService, syncJob.id)) ?? syncJob;

    // Legacy absolute updates are external calls and must stay outside any DB
    // transaction. Converge after an out-of-order call by rereading the live
    // subscription after every write; if the desired state changed while the
    // request was in flight, immediately push the latest absolute state again.
    // A bounded loop fails retryably under continuous churn instead of holding
    // a database lock across HTTP or silently leaving stale panel state.
    for (let convergenceAttempt = 0; convergenceAttempt < 3; convergenceAttempt += 1) {
      const subscription = current.subscription;
      if (subscription.remnawaveId === null) {
        // No panel link to update. This is reachable when a prior re-provision
        // detached a stale id (404) but its follow-up CREATE then failed
        // transiently: the job stays action=UPDATE and retries here. Silently
        // returning would mark the job COMPLETED and strand the ACTIVE
        // subscription with no profile forever. Delegate to CREATE instead —
        // it idempotently reuses a profile by username or provisions a fresh
        // one and re-links, and it is safe when no create is actually needed.
        this.logger.warn(
          `Subscription ${subscription.id} has no remnawaveId during UPDATE; provisioning via CREATE`,
        );
        // AN ADOPTED PROFILE STILL NEEDS THIS UPDATE. CREATE links a profile it
        // did not make exactly as it found it — ACTIVE for an owner blocked
        // since, the expiry and limits it had — and this job would otherwise be
        // COMPLETED without a single PATCH. So the next round PATCHes the
        // profile just linked; the round limit below bounds a panel that
        // answers "missing" to a profile it has just served.
        if ((await this.handleCreate(current)) !== 'adopted') return;
        current = await this.reloadDuringUpdate(syncJob.id);
        continue;
      }

      // Non-null by the guard above; `panelIdentityOf` re-checks so the helper
      // stays honest for every caller rather than for this one.
      const updateIdentity = panelIdentityOf(subscription) as StoredPanelIdentity;
      const desiredFingerprint = profileUpdateFingerprint(subscription);
      const contacts = await this.namingService.getContactInfo(subscription.userId);
      const planSnapshot = readRecord(subscription.planSnapshot);
      const tag = readOptionalString(planSnapshot, 'tag');
      const trafficLimitStrategy = readOptionalString(planSnapshot, 'trafficLimitStrategy');
      const naming = await this.namingService.generateProfileName(
        subscription.userId,
        subscription.id,
      );

      // Status is a separate panel field. It is intentionally forwarded only
      // for an explicit admin toggle; derived local states such as
      // EXPIRED/LIMITED must not overwrite Remnawave during routine syncs.
      //
      // Even under an explicit toggle the value forwarded is the DB column as
      // it reads NOW, not what the operator submitted — `AutoRenewService`
      // flips rows to EXPIRED every minute, so the column can have moved to a
      // value Remnawave's `enum: ["ACTIVE","DISABLED"]` rejects between the
      // admin write and this job running. `toPanelStatus` returns null for
      // exactly those, and null omits the field.
      const propagateStatus = readBoolean(readRecord(current.payload), 'propagateStatus');
      // A blocked owner overrides everything above. This is the ONLY
      // enforcement that reaches the VPN itself: the flag, the identity
      // blocklist and the session refusal all govern our own surfaces, while
      // an established profile keeps carrying traffic no matter what the
      // cabinet says. Deriving it from the column read a line ago, rather
      // than from the job that asked for the block, is what makes every
      // LATER sync keep asserting it — including the renewal path, which
      // deliberately sets no status of its own and would otherwise leave a
      // banned customer re-enabled by their own auto-payment.
      const ownerBlocked = subscription.user?.isBlocked === true;
      // AN UNBLOCK HAS TO UNDO THE WRITE THE BLOCK MADE, and `toPanelStatus`
      // alone cannot: it answers `null` for every status but ACTIVE and
      // DISABLED, and `null` omits the field.
      //
      // That is the right default everywhere else — the comment above
      // explains why EXPIRED must not be mapped onto DISABLED — but it
      // stranded the one caller that had already written DISABLED itself.
      // A customer blocked while ACTIVE, whose subscription then expired
      // before an operator cleared them, was unblocked into a profile that
      // stayed DISABLED: the field was omitted, and renewal deliberately
      // propagates no status of its own, so nothing ever asserted it again.
      // Paying, unblocked, and permanently without a tunnel, recoverable
      // only by an operator toggling the subscription by hand.
      //
      // ACTIVE is the correct restoration, not a guess: Remnawave derives
      // expiry from `expireAt` and traffic from `trafficLimit`, both of
      // which this same PATCH carries. An expired subscription is an ACTIVE
      // profile whose `expireAt` is in the past — which is exactly what it
      // was before the block wrote over it.
      const unblocking =
        readOptionalString(readRecord(current.payload), 'source') === 'USER_UNBLOCK';
      const derivedStatus = propagateStatus ? toPanelStatus(subscription.status) : null;
      const panelStatus = ownerBlocked
        ? 'DISABLED'
        : unblocking && propagateStatus && derivedStatus === null
          ? 'ACTIVE'
          : derivedStatus;
      if (propagateStatus && panelStatus === null) {
        this.logger.warn(
          `Not propagating status '${subscription.status}' for subscription ${subscription.id}: Remnawave accepts only ACTIVE/DISABLED (expiry is derived from expireAt)`,
        );
      }

      // ADDRESSING CANNOT PRODUCE "THE PROFILE IS GONE", and the asymmetry is
      // deliberate: `resolvePanelUserId` downgrades a `404` from the resolve to
      // a deferral, because that route is keyed on a MUTABLE ATTRIBUTE and an
      // operator renaming a live profile answers it the same way. Only the
      // identity-addressed PATCH below may say the profile is missing. The
      // `missing` arm is written anyway rather than folded into the throw, so
      // that an addressing path which CAN confirm absence is routed to the
      // re-provision instead of into a retry loop the day one is added.
      const address = await this.panelUserIdFor(updateIdentity);
      if (address.kind !== 'ok') {
        if (address.kind === 'missing') {
          // Re-provisioned; an adopted profile gets this UPDATE's PATCH too.
          if ((await this.reprovisionThroughCreate(syncJob, subscription, address.detail)) !== 'adopted') return;
          current = await this.reloadDuringUpdate(syncJob.id);
          continue;
        }
        throw this.panelFailure(address, `Updating subscription ${subscription.id}`);
      }

      const expiry = await this.panelExpiry(subscription, current);
      const patched = await this.panelUsers.updateUser({
        id: address.userId,
        telegramId: contacts.telegramId ? Number(contacts.telegramId) : null,
        email: contacts.email,
        description: naming.description,
        ...(panelStatus !== null ? { status: panelStatus } : {}),
        tag,
        // ALWAYS a date: the sentinel for a subscription with no end
        // (`panel-expiry.ts`). Leaving the key out, as this did for one, kept
        // whatever date the profile had — the thirty days its CREATE gave it —
        // and Remnawave cut the customer off when it passed. The date is the
        // autopay grace while a provider's charge is on its way, and the key
        // is left out by one push alone: the one that ends a grace which has
        // already run out by itself — the profile's own date has ended the
        // access, and Remnawave refuses a past one (`autopay-grace.util.ts`).
        ...(expiry.expireAt === undefined ? {} : { expireAt: expiry.expireAt }),
        // The same two functions the webhook compares a panel event against
        // (`panel-limit-wire.util.ts`): the echo of this PATCH must read as
        // "in step", or the webhook would push it again.
        trafficLimitBytes: toPanelTrafficLimitBytes(subscription.trafficLimit),
        hwidDeviceLimit: toPanelDeviceLimit(subscription.deviceLimit),
        // Never nullable upstream; absence means "leave the panel's strategy
        // alone", which is what a plan with no opinion wants.
        ...(trafficLimitStrategy === null
          ? {}
          : { trafficLimitStrategy: trafficLimitStrategy as PanelResetPeriod }),
        activeInternalSquads: subscription.internalSquads,
        externalSquadUuid: subscription.externalSquad,
      });
      if (patched.kind !== 'ok') {
        const failure = readPanelFailure(patched);
        if (failure.kind === 'missing') {
          // Re-provisioned; an adopted profile gets this UPDATE's PATCH too.
          if ((await this.reprovisionThroughCreate(syncJob, subscription, failure.detail)) !== 'adopted') return;
          current = await this.reloadDuringUpdate(syncJob.id);
          continue;
        }
        // Only when the panel ANSWERED. An unreachable panel cannot be asked
        // which squads it knows, and asking a down panel twice on every retry
        // is how a diagnostic becomes part of the outage.
        const squadHint =
          failure.kind === 'terminal'
            ? await this.describeUnknownSquads(
                subscription.internalSquads,
                subscription.externalSquad,
              )
            : '';
        throw this.panelFailure(
          { ...failure, detail: `${failure.detail}${squadHint}` },
          `Updating subscription ${subscription.id}`,
        );
      }
      const panelUser = patched.data.response;

      // The panel just told us who this profile is. Record it — this is the
      // read the whole design assumed would fill the supplementary columns, and
      // until it existed they were only ever written when a profile was CREATED
      // or manually re-linked, both of which require `remnawaveId` to be null.
      // Every subscription that already existed therefore kept both columns
      // NULL forever, which is exactly the state that becomes unaddressable on
      // a panel that names users by their numeric id.
      await this.backfillPanelIdentity(subscription, {
        panelId: panelUser.id,
        username: panelUser.username,
      });

      const latest = await this.loadSyncJob(this.prismaService, syncJob.id);
      if (latest === null) {
        throw new Error(`Profile sync job ${syncJob.id} disappeared during UPDATE`);
      }
      if (profileUpdateFingerprint(latest.subscription) !== desiredFingerprint) {
        current = latest;
        continue;
      }

      // The last thing Remnawave said about the profile, for its status (see
      // `takeAnswerStatus` below): the PATCH's answer, or the reset's after it.
      let lastAnswer: PanelUser = panelUser;

      // ── The counter the PATCH cannot touch ──────────────────────────────
      //
      // `PATCH /api/users` carries the limit, never the usage, so a renewal
      // moved `expireAt` forward and left `usedTrafficBytes` exactly where the
      // previous period ended. On a plan with a traffic cap that is not a
      // cosmetic stale number: Remnawave DERIVES `LIMITED` from the counter
      // against the limit — `toPanelStatus` says so, and deliberately declines
      // to push a status of its own for that reason — so a customer who hit
      // their cap, paid, and had their expiry extended stayed LIMITED on the
      // panel. Paid, active, and passing no traffic.
      //
      // Zeroing the counter is a SEPARATE call, and until now nothing in the
      // tree made it on a renewal: `SyncAction.TRAFFIC_RESET` existed in the
      // schema and was handled below, but no producer ever created one. The
      // only live reset was the operator's button.
      //
      // Carried on the UPDATE job rather than as a second TRAFFIC_RESET job,
      // for the same reason `propagateStatus` is a payload flag: one job is one
      // retry unit. Two jobs could interleave, and a reset that landed while
      // its partner PATCH was still failing would zero the counter against the
      // OLD limit. Here the order is fixed — the profile is correct first, then
      // the counter is cleared — and a failure retries both together.
      //
      // A paid PLAN CHANGE is the same count: the customer bought a new
      // allowance, not the remainder of the old plan's one, so both its parts
      // start at zero after the new limits are in place (owner, 04.12.2026) —
      // except a part the new plan leaves unlimited, where there is nothing to
      // count (`traffic-reset-parts.util.ts`).
      //
      // Placed after the fingerprint check on purpose: the loop above re-PATCHes
      // when the subscription moved under us, and this is the iteration that
      // settled. A retry of the whole job can still reset twice; that costs at
      // most the few megabytes used between the attempts, which is the right
      // side of the trade against not resetting at all.
      // `resetTraffic`, and WHERE it applies: `both` for a paid renewal, the
      // parts the customer actually bought a fresh allowance for on a paid plan
      // change (`traffic-reset-parts.util.ts` — a part the new plan leaves
      // unlimited has nothing to count, and the row's LIMITED status asks for
      // both regardless, since a counter above the old limit is what keeps it
      // cut off).
      const resetParts = readResetTrafficParts(current.payload);
      if (resetParts === 'both' || resetParts === 'primary') {
        // The id the PATCH landed on, not a second resolve. Re-addressing here
        // would put another round-trip between the two halves of one renewal
        // and could, on a profile that was deleted and re-provisioned under the
        // same name in between, zero a different customer's counter.
        const reset = await this.panelUsers.resetTraffic(address.userId);
        if (reset.kind !== 'ok') {
          throw this.panelFailure(
            readPanelFailure(reset),
            `Resetting the traffic counter for subscription ${subscription.id}`,
          );
        }
        this.logger.log(
          `Reset traffic counter for subscription ${subscription.id} (${resetParts}) after a paid renewal or plan change`,
        );
        lastAnswer = reset.data.response;
      }

      // The panel's own status decision, recorded: a later answer that finds
      // the row DISABLED reads it to tell our switch-off from Remnawave's
      // (`panel-answer-status.ts`).
      if (panelStatus !== null) await this.recordStatusSent(current, panelStatus);
      // After `recordStatusSent`, which writes the payload whole: the date
      // this push sent past the row's own end, which the grace sweep reads as
      // what the profile holds.
      await this.autopayGrace?.recordSent(current, expiry.sentPastEnd);
      await this.takeAnswerStatus(syncJob, lastAnswer, latest.subscription.status, {
        sent: panelStatus,
        ownerBlocked,
      });

      // The last answer, the reset's when a renewal zeroed the counter: its
      // `lastTrafficResetAt` is that reset.
      const deleteJobId = await this.ensureDeleteJobIfDeleted(
        subscription.id,
        panelIdentityOf(subscription),
        readRemnawaveProfileFacts(lastAnswer),
      );
      if (deleteJobId !== null) {
        await this.enqueueCompensatingDelete(deleteJobId);
      }
      this.logger.log(
        `Updated Remnawave profile '${subscription.remnawaveId}' for subscription ${subscription.id}`,
      );
      return;
    }

    throw new ServiceUnavailableException(
      `Subscription ${current.subscription.id} changed repeatedly during profile UPDATE, or the ` +
        'panel reported the profile it had just linked as missing',
    );
  }

  /** The job as it stands now, for the next round of `handleUpdate`. */
  private async reloadDuringUpdate(syncJobId: string): Promise<SyncJobRecord> {
    const latest = await this.loadSyncJob(this.prismaService, syncJobId);
    if (latest === null) {
      throw new Error(`Profile sync job ${syncJobId} disappeared during UPDATE`);
    }
    return latest;
  }

  /**
   * The UPDATE path's answer to "the panel says this profile is gone".
   *
   * This is the imported-subscription case: `remnawaveId` came from a donor
   * dump but the profile is gone from the currently connected panel, so a PATCH
   * can never land and the job would retry forever. Detach the stale id and
   * re-run the job as a CREATE, which idempotently reuses a profile by username
   * or provisions a fresh one and re-links it.
   *
   * TWO CONDITIONS HAVE TO HOLD BEFORE ANYTHING GETS HERE, and both are checks
   * somebody else already made:
   *
   *  • the `404` carried the PANEL'S OWN `A025`/`A063` envelope. A bare 404 is
   *    what a reverse proxy answers to everything while it has no healthy
   *    backend, and reading that as "the profile is gone" would detach every
   *    subscription whose UPDATE happened to run during the outage.
   *    {@link readPanelFailure} draws that line once.
   *  • it came from an IDENTITY-ADDRESSED route. A `404` from
   *    `POST /api/users/resolve` is satisfied by an operator renaming a live
   *    profile, and re-provisioning on it would mint a second live profile for
   *    one paying customer. {@link resolvePanelUserId} downgrades that one.
   */
  private async reprovisionThroughCreate(
    syncJob: SyncJobRecord,
    subscription: SyncJobRecord['subscription'],
    detail: string,
  ): Promise<CreateOutcome | 'updated'> {
    if (subscription.remnawaveId !== null) {
      await this.reprovisionMissingProfile(subscription.id, subscription.remnawaveId);
    }
    const refreshed = await this.loadSyncJob(this.prismaService, syncJob.id);
    if (refreshed === null) {
      throw new Error(
        `Profile sync job ${syncJob.id} disappeared during UPDATE re-provision (${detail})`,
      );
    }
    this.logger.warn(
      `Remnawave profile for subscription ${subscription.id} was missing (${detail}); ` +
        're-provisioning via CREATE',
    );
    return this.handleCreate(refreshed, true);
  }

  /**
   * Detaches a stale `remnawaveId` (and its `configUrl`) from a subscription
   * whose panel profile returned 404, so the subsequent CREATE re-provisions a
   * fresh profile. Fenced on the old id: if a concurrent write already
   * re-linked the row to a different profile, this is a no-op and that link
   * wins (we never clobber a newer link).
   */
  private async reprovisionMissingProfile(
    subscriptionId: string,
    staleRemnawaveId: string,
  ): Promise<void> {
    await this.prismaService.subscription.updateMany({
      where: { id: subscriptionId, remnawaveId: staleRemnawaveId },
      // The supplementary columns go with the id they describe. A numeric id
      // left behind here would let the follow-up CREATE's first write address
      // the profile the panel just told us does not exist.
      data: {
        remnawaveId: null,
        remnawavePanelId: null,
        remnawavePanelUsername: null,
        configUrl: null,
      },
    });
  }

  private async enqueueCompensatingDelete(syncJobId: string): Promise<void> {
    if (this.profileSyncQueueService === undefined) {
      return;
    }
    await this.profileSyncQueueService.enqueue(syncJobId);
  }

  private async ensureDeleteJobIfDeleted(
    subscriptionId: string,
    target: StoredPanelIdentity | null,
    panelFacts: RemnawaveProfileFacts = NO_REMNAWAVE_PROFILE_FACTS,
    client: Prisma.TransactionClient | PrismaService = this.prismaService,
  ): Promise<string | null> {
    if (target === null) {
      return null;
    }
    return client.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ status: SubscriptionStatus }>>(Prisma.sql`
        SELECT "status"::text AS "status"
        FROM "subscriptions"
        WHERE "id" = ${subscriptionId}
        FOR UPDATE
      `);
      if (rows[0]?.status === SubscriptionStatus.DELETED) {
        return this.createDeleteJobIfMissing(tx, subscriptionId, target);
      }
      await this.stampRemnawaveFacts(tx, subscriptionId, panelFacts, rows[0]?.status);
      return null;
    });
  }

  /**
   * What an answer of Remnawave's told us about the profile, onto the row it
   * answered for: its `createdAt` and `lastTrafficResetAt` onto the
   * subscription (`remnawave-profile-facts.util.ts` — never null over a value,
   * the reset only forward), and its `createdAt` onto the live MONTH_ROLLING
   * terms as their reset anchor.
   *
   * WHATEVER THE STATUS. This used to stamp the anchor only while the
   * subscription was ACTIVE, and a LIMITED customer — the likely buyer of more
   * traffic — was left with no rolling anchor, so the offer withheld the very
   * add-on they needed. Only a row that is gone or DELETED is skipped: it is
   * retired, and its terms with it.
   */
  private async stampRemnawaveFacts(
    tx: Prisma.TransactionClient,
    subscriptionId: string,
    panelFacts: RemnawaveProfileFacts,
    subscriptionStatus: SubscriptionStatus | undefined,
  ): Promise<void> {
    if (subscriptionStatus === undefined || subscriptionStatus === SubscriptionStatus.DELETED) return;
    await stampRemnawaveProfileFacts(tx, [subscriptionId], panelFacts);
    if (panelFacts.createdAt === null) return;

    await tx.subscriptionTerm.updateMany({
      where: {
        subscriptionId,
        status: { in: [SubscriptionTermStatus.ACTIVE, SubscriptionTermStatus.SCHEDULED] },
        trafficResetStrategy: TrafficLimitStrategy.MONTH_ROLLING,
      },
      data: { resetAnchorAt: panelFacts.createdAt },
    });
  }

  /**
   * Fills the supplementary identity columns from a panel row we were reading
   * anyway. The lazy half of "record the numeric id before it is needed".
   *
   * WHY THIS IS NOT OPTIONAL: the only other writers are `persistProfileLink`
   * and the manual link-repair endpoint, and BOTH refuse unless `remnawaveId`
   * is null — they provision, they do not update. Without this call every row
   * that already exists keeps both columns NULL for its whole life, and on the
   * day the panel is upgraded to 3.x `panelUserAddress` answers `impossible`
   * for all of them: DELETE jobs retry forever, the expiry sweep defers
   * forever, device sagas defer forever, and deleting a user leaves their panel
   * profile running. The columns would have been dead weight.
   *
   * Fenced on `remnawaveId` so a re-provision that landed while this job ran is
   * not overwritten with the previous profile's identity, and skipped entirely
   * once there is nothing left to fill — so it costs one UPDATE per
   * subscription, once, not one per job.
   */
  private async backfillPanelIdentity(
    subscription: SyncJobRecord['subscription'],
    panelUser:
      | { readonly panelId?: number | null; readonly username?: string | null }
      | null
      | undefined,
  ): Promise<void> {
    if (panelUser === null || panelUser === undefined) return;
    // Both fields read defensively. `parsePanelUserRow` always produces them,
    // but this value crosses the adapter boundary and a back-fill is the last
    // thing that may take down a job whose panel write already landed.
    const panelId =
      typeof panelUser.panelId === 'number' && Number.isSafeInteger(panelUser.panelId)
        ? panelUser.panelId
        : null;
    const username =
      typeof panelUser.username === 'string' && panelUser.username.length > 0
        ? panelUser.username
        : null;
    const fillId = subscription.remnawavePanelId === null && panelId !== null;
    const fillName = subscription.remnawavePanelUsername === null && username !== null;
    if (!fillId && !fillName) return;

    try {
      await this.prismaService.subscription.updateMany({
        where: { id: subscription.id, remnawaveId: subscription.remnawaveId },
        data: {
          ...(fillId ? { remnawavePanelId: panelId } : {}),
          ...(fillName ? { remnawavePanelUsername: username } : {}),
        },
      });
    } catch (err: unknown) {
      // Best effort, and deliberately not fatal: the panel write this job
      // existed for has already landed. Failing the job here would retry that
      // write, and losing a back-fill costs one more round-trip later — not
      // correctness.
      this.logger.warn(
        `Could not record panel identity for subscription ${subscription.id}: ${(err as Error).message}`,
      );
      return;
    }

    await this.reportPanelIdentityCollision(subscription, fillId ? panelId : null, fillName ? username : null);
  }

  /**
   * Says so, loudly, when the identity just recorded is one ANOTHER live
   * subscription already claims.
   *
   * REPORTED, NOT PREVENTED, and the direction is the whole point. The obvious
   * reading of "backfillPanelIdentity has no exclusivity check" is that it
   * should refuse to fill when somebody else holds the identity. That would
   * make things WORSE, in two ways at once:
   *
   *  • The columns are what makes a profile addressable on a 3.x panel. A row
   *    refused its back-fill keeps them NULL — which is precisely the state the
   *    docstring above lists as "DELETE jobs retry forever, the expiry sweep
   *    defers forever, device sagas defer forever". Refusing would inflict that
   *    on the rows that need the columns most.
   *  • `panelProfileClaimedByAnother` can only SEE a claimant through these
   *    columns. A duplicate pair where one row was refused its fill is a pair
   *    the delete guard cannot detect — so refusing to record the collision is
   *    what re-arms the data loss this build exists to stop. Recording it is
   *    what lets the guard refuse.
   *
   * The collision is not created here and cannot be repaired here: two rows on
   * one panel profile is the importer's doing (its matcher compared a 2.x uuid
   * to a 3.x decimal and missed), and untangling live customer rows is an
   * operator-sequenced job, not something a best-effort back-fill may attempt
   * behind a panel write that has already landed. What this build owes is that
   * it stop being SILENT.
   *
   * Fires at most once per subscription: the fill only runs while the columns
   * are still NULL.
   */
  private async reportPanelIdentityCollision(
    subscription: SyncJobRecord['subscription'],
    filledPanelId: number | null,
    filledUsername: string | null,
  ): Promise<void> {
    const claims: Prisma.SubscriptionWhereInput[] = [];
    if (filledPanelId !== null) {
      claims.push({ remnawavePanelId: filledPanelId }, { remnawaveId: String(filledPanelId) });
    }
    if (filledUsername !== null) {
      claims.push({ remnawavePanelUsername: filledUsername });
    }
    if (claims.length === 0) return;

    try {
      const other = await this.prismaService.subscription.findFirst({
        where: {
          id: { not: subscription.id },
          status: { not: SubscriptionStatus.DELETED },
          OR: claims,
        },
        select: { id: true, userId: true, remnawaveId: true },
      });
      if (other === null) return;
      const message =
        `Subscription ${subscription.id} (user ${subscription.userId}, profile ` +
        `'${subscription.remnawaveId ?? 'none'}') records panel identity ` +
        `[id ${filledPanelId ?? 'none'}, username '${filledUsername ?? 'none'}'] that subscription ` +
        `${other.id} (user ${other.userId}, profile '${other.remnawaveId ?? 'none'}') already ` +
        'claims. Two live subscriptions are on one Remnawave profile: they overwrite each ' +
        "other's limits and expiry, and a delete of either is now refused rather than run. " +
        // Naming the remedy is the point. The refusal above is correct and
        // deliberate, but an operator who reads only "untangle them" has been
        // handed a dead end: the tool that resolves exactly this pair already
        // exists, is not on the user card where the alert is felt, and previews
        // by default so reading this message is never a risk.
        'Untangle them before deleting either: run the duplicate-subscription merge ' +
        '(«Подписки» → «Инструменты» → «Слияние подписок-дубликатов»). It previews by default, ' +
        'keeps the OLDER row (the one carrying the history and payments), and moves the panel ' +
        'identity onto it.';
      this.logger.error(message);
      this.events.error(EVENT_TYPES.SYSTEM_ERROR, 'SYSTEM', message, {
        subscriptionId: subscription.id,
        userId: subscription.userId,
        remnawaveId: subscription.remnawaveId,
        conflictingSubscriptionId: other.id,
        reason: 'profile_shared',
        why:
          'Две живые подписки записаны на один профиль Remnawave. Они перезаписывают друг другу срок ' +
          'и лимиты, а удаление любой из них панель теперь не выполняет — оно снесло бы профиль второй.',
        nextSteps:
          'Откройте «Подписки» → «Инструменты» → «Слияние подписок-дубликатов» и начните с ' +
          'предпросмотра — он ничего не меняет. Слияние оставляет СТАРШУЮ подписку (с историей и ' +
          'платежами) и переносит на неё профиль. Не удаляйте ни одну из пары вручную.',
      });
    } catch (err: unknown) {
      // The identity was already recorded, which is the part that matters.
      // Losing the REPORT is a missed alert, not a lost write.
      this.logger.warn(
        `Could not check panel identity exclusivity for subscription ${subscription.id}: ` +
          `${(err as Error).message}`,
      );
    }
  }

  /**
   * The compensating DELETE carries the profile's identity, not just its id
   * string. By the time the job runs the row it came from may have been retired
   * with its identity columns cleared, or relinked to a different profile — so a
   * re-read would find nothing or address the replacement. Same three keys
   * `subscription-deletion.service.ts` writes, read back by
   * {@link readTargetIdentity}. `source` says which CREATE left the profile
   * behind: one that finished after its subscription was deleted, or one a
   * newer link overtook (`persistProfileLink`).
   */
  private async createDeleteJobIfMissing(
    tx: Prisma.TransactionClient,
    subscriptionId: string,
    target: StoredPanelIdentity,
    source: 'CREATE_COMPLETED_AFTER_DELETE' | 'CREATE_SUPERSEDED_BY_NEWER_LINK' = 'CREATE_COMPLETED_AFTER_DELETE',
  ): Promise<string | null> {
    const targetRemnawaveId = target.remnawaveId;
    const existingDeletes = await tx.profileSyncJob.findMany({
      where: {
        subscriptionId,
        action: SyncAction.DELETE,
        status: {
          in: [SyncJobStatus.PENDING, SyncJobStatus.RUNNING, SyncJobStatus.FAILED],
        },
      },
      select: { id: true, payload: true },
    });
    if (existingDeletes.some((job) => readTargetRemnawaveId(job.payload) === targetRemnawaveId)) {
      return null;
    }
    const deleteJob = await tx.profileSyncJob.create({
      data: {
        subscriptionId,
        action: SyncAction.DELETE,
        status: SyncJobStatus.PENDING,
        payload: {
          source,
          targetRemnawaveId,
          targetRemnawavePanelId: target.panelId,
          targetRemnawavePanelUsername: target.panelUsername,
        } as Prisma.InputJsonObject,
      },
      select: { id: true },
    });
    return deleteJob.id;
  }

  private async handleDelete(syncJob: SyncJobRecord): Promise<void> {
    const subscription = syncJob.subscription;
    const fromPayload = readTargetRemnawaveId(syncJob.payload);
    const targetRemnawaveId = fromPayload ?? subscription.remnawaveId;
    if (targetRemnawaveId === null) {
      // A DELETE that cannot name its target. It is still reported COMPLETED —
      // throwing would hand the recovery sweep a job that can never succeed, and
      // this codebase has paid for forever-retry-with-no-alert before — but
      // "completed" must no longer mean "silent".
      //
      // The two ways to get here are not equally serious and are not reported
      // as one:
      //  • The row never had a profile and the job predates the payload keys.
      //    Nothing to delete; a log line is the whole of it.
      //  • The row still carries a panel username and a subscription URL with
      //    no id. That is the decoder defect's fingerprint: the panel profile is
      //    LIVE, this job was the last thing that would ever have removed it,
      //    and after this the row is retired out of reach of the panel-link
      //    repair. That is an operator event, because nothing downstream will
      //    ever look again.
      const strandedUsername =
        typeof subscription.remnawavePanelUsername === 'string' &&
        subscription.remnawavePanelUsername.length > 0 &&
        typeof subscription.configUrl === 'string' &&
        subscription.configUrl.length > 0
          ? subscription.remnawavePanelUsername
          : null;
      if (strandedUsername === null) {
        this.logger.warn(
          `DELETE job ${syncJob.id} for subscription ${subscription.id} named no Remnawave ` +
            'profile (neither the payload nor the row carries one); nothing was deleted',
        );
        return;
      }
      const message =
        `DELETE job ${syncJob.id} could not name a Remnawave profile for subscription ` +
        `${subscription.id}, but the row still carries panel username '${strandedUsername}' — ` +
        'its panel link was lost, so the profile is probably still live and nothing will come ' +
        'back for it. Delete it by hand, or relink the row first.';
      this.logger.error(message);
      this.events.error(EVENT_TYPES.SYSTEM_ERROR, 'SYSTEM', message, {
        subscriptionId: subscription.id,
        userId: subscription.userId,
        syncJobId: syncJob.id,
        panelUsername: strandedUsername,
        reason: 'profile_left_live',
        why:
          'Задача удаления подписки не смогла назвать профиль в Remnawave: у подписки потеряна связь ' +
          `с панелью. Но имя профиля у неё осталось — «${strandedUsername}», — так что профиль, скорее ` +
          'всего, жив и продолжает работать, а панель к нему больше не вернётся.',
        nextSteps: `Найдите в Remnawave пользователя «${strandedUsername}» и удалите его вручную.`,
      });
      return;
    }

    // What the JOB recorded wins over what the row holds now: the row may have
    // been re-provisioned onto a different profile since, and `deleteTargetIdentity`
    // would then correctly refuse to lend it any material — leaving the stale
    // string alone and unaddressable on a 3.x panel. A job enqueued before those
    // keys existed carries neither, and falls back to the row exactly as before.
    const recorded = fromPayload === null ? null : readTargetIdentity(syncJob.payload, fromPayload);
    const identity =
      recorded !== null && (recorded.panelId !== null || recorded.panelUsername !== null)
        ? recorded
        : deleteTargetIdentity(subscription, targetRemnawaveId);

    // A DELETE must never run against a subscription that is LIVE on the very
    // profile it targets. Every enqueue path upholds that: the self-service,
    // admin and expired-sweep deletes all go through
    // `SubscriptionDeletionService.deleteSubscription`, which writes
    // `status = DELETED` in the SAME transaction that creates the job, and the
    // compensating deletes fire only from a `status === DELETED` branch. So a
    // row that is not retired and still holds the target means the row moved
    // after the job was written — an admin extension or a renewal landing
    // between the enqueue and the worker. Deleting then takes the profile of a
    // customer who has just paid, and marks their subscription DELETED on the
    // way out.
    //
    // ASKED AS "NOT RETIRED", NOT AS "ACTIVE". EXPIRED, DISABLED and LIMITED are
    // live states too: an EXPIRED row inside its grace window is renewable and
    // still shown, and a DISABLED row is an admin pause somebody expects to
    // undo. Naming only ACTIVE left three doors open into the same loss, and
    // `AutoRenewService` walks rows through EXPIRED every minute.
    if (
      isLiveSubscriptionStatus(subscription.status) &&
      subscription.remnawaveId === targetRemnawaveId
    ) {
      this.logger.warn(
        `Skipping DELETE of Remnawave profile '${targetRemnawaveId}': subscription ` +
          `${subscription.id} is ${subscription.status} on it again — the job predates a renewal`,
      );
      return;
    }

    const collision = await this.panelProfileClaimedByAnother(
      subscription.id,
      identity,
      targetRemnawaveId,
    );
    if (collision !== null) {
      // Refusing is the whole point: this job would otherwise delete a LIVE
      // profile. Thrown rather than skipped so the job is recorded as failed and
      // an operator is told there is an orphan on the panel to clean up by hand.
      //
      // The message names the KEYS the claim was found over, not "the panel
      // username" — the check no longer needs a username to find a claimant, and
      // an operator handed `panel username ''` for an imported row would have
      // gone looking for a name that was never recorded.
      const askedOver = [
        `remnawaveId '${targetRemnawaveId}'`,
        ...(identity.panelUsername !== null && identity.panelUsername.length > 0
          ? [`panel username '${identity.panelUsername}'`]
          : []),
        ...(identity.panelId !== null ? [`panel id ${identity.panelId}`] : []),
      ].join(', ');
      if (
        collision.remnawaveId === null &&
        collision.remnawavePendingUsername !== undefined &&
        collision.remnawavePendingUsername !== null &&
        collision.remnawavePendingUsername === identity.panelUsername
      ) {
        throw new Error(
          `Refusing to delete Remnawave profile '${targetRemnawaveId}' for subscription ` +
            `${subscription.id}: subscription ${collision.id}'s interrupted CREATE recorded its name ` +
            `'${identity.panelUsername}' and adopts it on its retry. Deleting it would take the profile ` +
            'of a subscription that is still being provisioned. Nothing was deleted.',
        );
      }
      throw new Error(
        `Refusing to delete Remnawave profile '${targetRemnawaveId}' for subscription ` +
          `${subscription.id}: it is claimed by subscription ${collision.id}, which is live on ` +
          `profile '${collision.remnawaveId ?? 'unknown'}' (matched over ${askedOver}). Deleting ` +
          'would take the live profile. The stale panel profile must be removed manually.',
      );
    }

    // ── LAST LINE OF DEFENCE ────────────────────────────────────────────────
    //
    // The same refusal `SubscriptionDeletionService` makes before it ever
    // creates a job, asked again at the one statement that actually removes a
    // panel profile. It is not redundant, and the reason is queue-shaped: a
    // DELETE job is durable, so every job written BEFORE that guard existed is
    // still sitting in `profile_sync_jobs` as PENDING or FAILED, carrying a
    // `targetRemnawaveId` nobody re-examines. The creation-time guard cannot
    // reach those; this one can.
    //
    // It also covers a job whose row has been repaired since: the payload
    // target wins over the row here (by design — the row may have been
    // re-provisioned), so a stale target survives even a repaired row, and
    // resolving it now would address the row's CURRENT profile and delete it.
    //
    // THROWN, not skipped, matching the collision refusal immediately above:
    // the job is recorded FAILED and `reportFailure` tells an operator, where a
    // silent skip would report COMPLETED and leave a live profile that
    // everything downstream believes is gone.
    //
    // A `PanelRefusedError`, NOT a plain `Error`: `classifyRecovery` reads the
    // CLASS first and TERMINAL follows from it. A plain `Error` is classified by
    // scanning its message for `429|502|503|504|…`, and this message names the
    // stored identity and the subscription — a uuid or a cuid carrying `503`
    // made the refusal TRANSIENT, and the recovery sweep then retried it every
    // five minutes, forever, with no operator alert.
    //
    // THE TEST IS THE SAFETY NET'S (`isStalePanelIdentity`: not a decimal), the
    // one every destructive path and the boot count share. It reads no panel
    // version: a decimal target proceeds and a non-decimal one — a 2.x uuid, an
    // empty string, imported junk — is refused however the panel answers.
    if (isStalePanelIdentity(targetRemnawaveId)) {
      throw new PanelRefusedError(
        `${SUBSCRIPTION_DELETE_STALE_PANEL_LINK_CODE}: refusing to delete Remnawave profile ` +
          `'${targetRemnawaveId}' for subscription ${subscription.id} — that is not a 3.x numeric ` +
          'id, so it no longer names the profile this job was written for and the address ' +
          'fallback would resolve it to whatever is live at that address. Nothing was deleted.',
      );
    }

    const address = await this.panelUserIdFor(identity);
    // A profile the panel says is GONE is the post-condition this job wants, so
    // it is the one non-`ok` outcome that may be read as success — and it may
    // be read that way ONLY when the panel said so about an identity-addressed
    // route. `readPanelFailure` admits `missing` for a 404 carrying the panel's
    // own `A025`/`A063` and nothing else; a bare 404 (what a reverse proxy
    // answers while it has no healthy backend) arrives as transient, and
    // `resolvePanelUserId` downgrades an unresolvable ATTRIBUTE the same way.
    // The caller acts on success by writing `status = DELETED` and clearing the
    // link, so misreading either one detaches live subscriptions wholesale.
    //
    // The `missing` arm below is therefore UNREACHABLE FROM ADDRESSING TODAY
    // and is written anyway, because the alternative is a `default` that reads
    // an outcome nobody thought about as "the profile is gone".
    const removal = `Deleting Remnawave profile '${targetRemnawaveId}' for subscription ${subscription.id}`;
    if (address.kind === 'transient' || address.kind === 'terminal') {
      throw this.panelFailure(address, removal);
    }
    if (address.kind === 'ok') {
      const outcome = await this.panelUsers.deleteUser(address.userId);
      if (outcome.kind !== 'ok') {
        const failure = readPanelFailure(outcome);
        if (failure.kind !== 'missing') {
          throw this.panelFailure(failure, removal);
        }
        this.logger.warn(
          `Remnawave profile '${targetRemnawaveId}' was already absent (${failure.detail}) — ` +
            'treating the delete as done',
        );
      }
      // Otherwise a `2xx` IS the confirmation. 3.x answers `204` with an empty
      // body where 2.x answered `200 {"response":{"isDeleted":true}}`, and the
      // contract declares no response schema for this route at all — so the
      // `isDeleted` flag this used to read has nothing left to read, and the
      // branch that threw "panel did not confirm deletion" could only ever
      // fire on an invented body.
    } else {
      this.logger.warn(
        `${removal}: the panel says it has no such profile (${address.detail}) — nothing to ` +
          'remove, retiring the row',
      );
    }

    this.logger.log(
      `Deleted Remnawave profile '${targetRemnawaveId}' for subscription ${subscription.id}`,
    );
    // Fully retire the subscription: mark it DELETED and detach the now-gone
    // panel profile. The row is kept (soft-delete) so trial-claim history via
    // `isTrial` survives — trial counts include DELETED rows, so a user can
    // never re-claim a free trial or exceed a paid-trial limit just because
    // their old subscription was cleaned off. `status = DELETED` removes it
    // from the cabinet/bot (the internal list filters `status != DELETED`)
    // and blocks renewal (renewal filters `status != DELETED`), matching the
    // grace-window contract: EXPIRED stays renewable for `graceDays`, then the
    // sweep cleans it here. Self-service/admin deletes already set DELETED
    // before enqueuing, so this is idempotent for them.
    // See `.kiro/specs/trial-aware-profile-cleanup`.
    //
    // THE FENCE IS TWO-ANGLED, not one string comparison, and the difference
    // is a subscription that never gets retired. One profile has two lawful
    // names across the two eras — a uuid on 2.x, a decimal on 3.x — and the
    // job's target is whichever one was current when it was enqueued. On an
    // upgraded panel `remnawave_id = <2.x uuid>` therefore compares the two
    // spellings of the same profile and finds them unequal: `updateMany`
    // touched 0 rows, the panel profile was gone, and the subscription stayed
    // non-DELETED forever — visible in the cabinet, renewable, backed by
    // nothing. Silently, because nobody read `count`. Same two-angled form as
    // `panelIdentityWhere` and the exclusivity check in `handleCreate`.
    //
    // The numeric arm is OMITTED, not compared against null, when the column
    // was never filled: `remnawave_panel_id` carries no unique constraint, so
    // `remnawavePanelId: null` would match every row that has none — and this
    // statement's other predicate is the row's own id, so a null arm would
    // turn "this row, if it still holds the target" into "this row,
    // unconditionally" and retire it on a mismatch instead of reporting one.
    const retired = await this.prismaService.subscription.updateMany({
      where: {
        id: subscription.id,
        OR: [
          { remnawaveId: targetRemnawaveId },
          ...(identity.panelId !== null ? [{ remnawavePanelId: identity.panelId }] : []),
        ],
      },
      // The two supplementary columns are detached together with the id they
      // describe. Leaving them behind would let a later re-provision inherit
      // the DELETED profile's numeric id and panel username, and the adapter
      // would happily address the corpse.
      data: {
        remnawaveId: null,
        remnawavePanelId: null,
        remnawavePanelUsername: null,
        status: SubscriptionStatus.DELETED,
      },
    });
    // `count` is READ, not discarded — that is half the defect. Two different
    // events reach zero here and they must not be reported as one:
    //
    //  • The row no longer names this profile under EITHER spelling. It was
    //    re-provisioned onto a different one, or already detached, while this
    //    DELETE was in flight — and leaving it alone is the CORRECT outcome
    //    (see `does not clear a newer profile link when an older DELETE target
    //    completes`). Said once at warn, because a profile was destroyed for a
    //    row that survived it and an operator may want to know.
    //  • The row still names it. Then the fence should have matched and
    //    something rewrote the row between the panel round-trip and this
    //    statement. The subscription is now live with nothing behind it, and
    //    nothing downstream notices on its own — so this one pages.
    if (retired.count === 0) {
      const stillHoldsTarget =
        subscription.remnawaveId === targetRemnawaveId ||
        (identity.panelId !== null && subscription.remnawavePanelId === identity.panelId);
      const detail =
        `Deleted Remnawave profile '${targetRemnawaveId}' but subscription ${subscription.id} ` +
        `was not retired (it holds '${subscription.remnawaveId ?? 'none'}', panel id ` +
        `${subscription.remnawavePanelId ?? 'none'})`;
      if (stillHoldsTarget) {
        const divergence =
          `${detail}: the row still names the profile that was just deleted, so it is live ` +
          'with no service behind it. Something wrote the row mid-flight.';
        this.logger.error(divergence);
        this.events.error(EVENT_TYPES.SYSTEM_ERROR, 'SYSTEM', divergence, {
          subscriptionId: subscription.id,
          userId: subscription.userId,
          remnawaveId: targetRemnawaveId,
          reason: 'subscription_without_profile',
          why:
            'Профиль в Remnawave удалён, а подписка в панели осталась живой и всё ещё указывает на ' +
            'него: пока шло удаление, её кто-то изменил. Подписчик видит действующую подписку, но ' +
            'подключиться не может.',
          nextSteps:
            'Откройте «Пользователи» → этого пользователя → вкладку «Подписки». Если подписка должна жить, ' +
            'нажмите «Синхронизировать все»: панель увидит, что профиля нет, и создаст его заново (значок ↻ у ' +
            'отдельной подписки его не создаёт). Если она должна была удалиться, нажмите у неё «Удалить» ещё раз.',
        });
      } else {
        this.logger.warn(
          `${detail}: it points at another profile now, so the live link is left alone.`,
        );
      }
    }
  }

  /**
   * The subscription — other than the doomed one — that is LIVE on the panel
   * profile this DELETE would destroy, or `null` when nobody is.
   *
   * WHY A DELETE NEEDS THIS AND THE OTHER ACTIONS DO NOT: every other job acts
   * on the row it belongs to, so the row itself vouches for the target. A DELETE
   * carries its target in the PAYLOAD and outlives the row — and when the stored
   * identity is a 2.x uuid on an upgraded 3.x panel, the only route back to the
   * profile is `POST /api/users/resolve` BY USERNAME. Panel usernames are
   * DETERMINISTIC — `fitPanelUsername` below documents that determinism as a
   * requirement, because the CREATE path uses the name as its crash-recovery
   * idempotency key — so a profile that was deleted and re-provisioned carries
   * the SAME name as the one this job means to remove. The resolve then answers
   * with the replacement, and the delete lands on a paying customer's live
   * profile.
   *
   * ASKED OVER EVERY ANGLE, AND A MISSING ONE ONLY DROPS ITS OWN ARM. This
   * opened `if (username === null) return null` — a row that could not say what
   * it was called was read as PROOF THAT NOBODY ELSE CLAIMS THE PROFILE, which
   * is the strongest possible answer drawn from the weakest possible evidence.
   * It disarmed the guard for a whole population rather than for one question:
   * `RemnawaveImporterService` wrote neither supplementary column, so every
   * imported row carried `remnawave_panel_username = NULL`, and deleting one
   * ran the entire check disabled — including the immutable comparisons, which
   * that row could have answered perfectly well. Two imported rows on one panel
   * profile (which is exactly what the importer's broken matcher produced) then
   * deleted each other's live service, silently, with the panel confirming.
   *
   * Same shape as the holder check in `handleCreate` and the retirement fence in
   * `handleDelete`: collect the arms that can be ANSWERED, OR them, and omit —
   * never null-compare — the ones that cannot. `remnawave_panel_id` carries no
   * unique constraint (migration 20260810160000 records why one cannot be added
   * to live data), so `remnawavePanelId: null` would match every row that has
   * none and turn "who else is on this profile" into "everybody".
   *
   * The username stays IN the question, not the whole of it: it is the only
   * MUTABLE key here, and it is what a resolve would actually land on, so it can
   * catch a claimant the immutable keys cannot. The immutable keys catch the
   * claimants a missing name cannot. Neither subsumes the other.
   */
  private async panelProfileClaimedByAnother(
    subscriptionId: string,
    identity: StoredPanelIdentity,
    targetRemnawaveId: string,
  ): Promise<{
    readonly id: string;
    readonly remnawaveId: string | null;
    readonly remnawavePendingUsername?: string | null;
  } | null> {
    // ASKED AS "WHO IS ON THIS PROFILE", NOT "WHO HOLDS AN ID".
    //
    // The question this check exists to answer is what a resolve BY USERNAME
    // would land on, and a resolve lands on a panel profile, not on a column.
    // The `remnawaveId: { not: null }` predicate that used to be here read
    // "this row is live on a profile" off the id — and that reading is false
    // for exactly one population, the one this build has to protect.
    //
    // The create/update decoder used to CAST an undecoded panel body into the
    // typed shape; on 3.x that made `uuid` and `id` undefined, which Prisma
    // skips, while `remnawavePanelUsername` and `configUrl` came from arguments
    // and landed. Such a row IS live on a profile — under this very name — and
    // merely cannot say which one. Excluding it meant a DELETE that resolves by
    // username saw an empty claimant list and destroyed the live profile of a
    // paying customer, with no refusal and no warning.
    //
    // Dropping the predicate cannot mis-excuse anybody, because there is no
    // third state: every path that clears `remnawaveId` — `handleDelete`'s
    // retirement, `reprovisionMissingProfile`, the manual re-link — clears
    // `remnawavePanelUsername` in the same statement, and the only writer that
    // fills the username without an id was the defect. So a non-DELETED row
    // carrying this name is a row a resolve can hit, full stop.
    const claims: Prisma.SubscriptionWhereInput[] = [{ remnawaveId: targetRemnawaveId }];
    const username = identity.panelUsername;
    if (username !== null && username.length > 0) {
      claims.push({ remnawavePanelUsername: username });
      // A row whose interrupted CREATE recorded this name is about to adopt the
      // profile (`handleCreate` asks for the recorded name first): deleting it
      // takes a paid subscription's profile away before it is ever linked. The
      // doomed row's own record does not count — it is being retired with it.
      claims.push({ remnawavePendingUsername: username, id: { not: subscriptionId } });
    }
    if (identity.panelId !== null && Number.isSafeInteger(identity.panelId)) {
      // Both spellings of one numeric id: a row provisioned on 3.x stores the
      // decimal in `remnawaveId` itself, while an older row records it in the
      // supplementary column beside a 2.x uuid. They name the same profile.
      claims.push(
        { remnawavePanelId: identity.panelId },
        { remnawaveId: String(identity.panelId) },
      );
    }
    const claimants = await this.prismaService.subscription.findMany({
      where: {
        status: { not: SubscriptionStatus.DELETED },
        OR: claims,
      },
      select: { id: true, remnawaveId: true, remnawavePendingUsername: true },
      take: 5,
    });
    // EXACTLY ONE row may be excused: the doomed subscription ITSELF, still
    // holding the very identity this job targets.
    //
    // Excusing by identity alone — "anyone holding the target must be the
    // doomed row" — assumes one row can hold a profile, and nothing enforces
    // that: `remnawaveId` has no unique constraint, which is why the CREATE
    // path has to refuse a double-link by hand. When that refusal is bypassed
    // (a second subscription adopts the same profile — see the holder check in
    // `handleCreate`) the adopter holds the target too, was silently read as
    // "the doomed row", and this DELETE removed the panel profile a LIVE, often
    // just-paid subscription was sitting on. Its own row is not even repaired
    // afterwards: the closing `updateMany` fences on the doomed row's id, so
    // the survivor is left pointing at a profile that no longer exists.
    return (
      claimants.find(
        (row) => !(row.id === subscriptionId && row.remnawaveId === targetRemnawaveId),
      ) ?? null
    );
  }

  /**
   * Closes a paid reset's job when its payment is no longer paid — refunded in
   * full — in one statement that asks both: `true` when it closed it. Closed
   * as the settle closes one (`settledAs: 'CLOSED'`, told nothing), and
   * superseded, so nothing takes it again.
   */
  private async closePaidResetOfRefundedPayment(syncJobId: string): Promise<boolean> {
    const now = new Date();
    const closed = await this.prismaService.$queryRaw<Array<{ readonly id: string }>>(Prisma.sql`
      UPDATE "profile_sync_jobs" AS j
         SET "superseded_at" = ${now},
             "last_error" = 'the payment was refunded before the reset',
             "payload" = ${paidResetSettledPayloadSql(Prisma.sql`j."payload"`, 'CLOSED', now)},
             "updated_at" = ${now}
        FROM "transactions" AS t
       WHERE j."id" = ${syncJobId}
         AND j."cause" = ${PAID_TRAFFIC_RESET_CAUSE}
         AND NOT (j."payload" ? 'settledAt')
         AND t."id" = j."payload"->>'transactionId'
         AND NOT ${paymentStillPaidSql(Prisma.sql`t`)}
      RETURNING j."id"
    `);
    return closed.length > 0;
  }

  private async handleTrafficReset(syncJob: SyncJobRecord): Promise<void> {
    const subscription = syncJob.subscription;
    const identity = panelIdentityOf(subscription);
    if (identity === null) {
      return;
    }

    const address = await this.panelUserIdFor(identity);
    if (address.kind !== 'ok') {
      // NOT a quiet return. The caller of this job reports success as "the
      // counter was zeroed", and it was not.
      throw this.panelFailure(
        address,
        `Resetting traffic for Remnawave profile '${subscription.remnawaveId}'`,
      );
    }
    // A PAID reset whose payment went back in full is not performed: right
    // before the call, the job is closed instead when its payment is no longer
    // paid (R5-01). A refund that came before this worker's claim closed the
    // job itself, and the claim never took it; one that came after is caught
    // here. Closed means superseded, so the completion below writes nothing.
    if (syncJob.cause === PAID_TRAFFIC_RESET_CAUSE && (await this.closePaidResetOfRefundedPayment(syncJob.id))) {
      this.logger.log(`Paid traffic reset job ${syncJob.id}: its payment was refunded — closed, not performed`);
      return;
    }
    const reset = await this.panelUsers.resetTraffic(address.userId);
    if (reset.kind !== 'ok') {
      throw this.panelFailure(
        readPanelFailure(reset),
        `Resetting traffic for Remnawave profile '${subscription.remnawaveId}'`,
      );
    }
    // The answer is the profile just after the reset: its `lastTrafficResetAt`
    // is this one.
    const deleteJobId = await this.ensureDeleteJobIfDeleted(
      subscription.id,
      identity,
      readRemnawaveProfileFacts(reset.data.response),
    );
    if (deleteJobId !== null) {
      await this.enqueueCompensatingDelete(deleteJobId);
    }
    this.logger.log(
      `Reset traffic for Remnawave profile '${subscription.remnawaveId}'`,
    );
  }

  /**
   * A reset of the SECOND part's profile and nothing else — a paid «Обнулить
   * трафик» bought for the second part, taken over from the capture when
   * Remnawave could not be reached (`part: 'secondary'`).
   *
   * Unlike {@link runSecondProfile}, a failure here FAILS THE JOB. There the
   * second profile rides along with a job that is about the first, and a
   * failure is the next sync's to repair; here the second profile IS the job,
   * and one completed without the reset would be told to the customer as
   * performed (`PaymentSubscriptionMutationService.settlePaidTrafficResets`).
   * No second profile is terminal for the same reason: there is nothing this
   * job could ever zero. The refund check is the first profile's own.
   */
  private async handleSecondPartTrafficReset(syncJob: SyncJobRecord): Promise<void> {
    const context = `Resetting traffic of the second part of subscription ${syncJob.subscription.id}`;
    const row = await this.prismaService.subscription.findUnique({
      where: { id: syncJob.subscription.id },
      select: { secondRemnawaveId: true },
    });
    const userId =
      row === null || row.secondRemnawaveId === null ? Number.NaN : Number(row.secondRemnawaveId);
    if (!Number.isSafeInteger(userId) || userId <= 0) {
      throw this.panelFailure(
        { kind: 'terminal', detail: 'the subscription has no second Remnawave profile' },
        context,
      );
    }
    if (syncJob.cause === PAID_TRAFFIC_RESET_CAUSE && (await this.closePaidResetOfRefundedPayment(syncJob.id))) {
      this.logger.log(`Paid traffic reset job ${syncJob.id}: its payment was refunded — closed, not performed`);
      return;
    }
    const reset = await this.panelUsers.resetTraffic(userId);
    if (reset.kind !== 'ok') {
      throw this.panelFailure(readPanelFailure(reset), context);
    }
    this.logger.log(`Reset traffic for the second Remnawave profile ${userId} of subscription ${syncJob.subscription.id}`);
  }
}

// ═════════════════════════════════════════════════════════════════════════════
//  READING A PANEL OUTCOME
// ═════════════════════════════════════════════════════════════════════════════

/** A resolved numeric user id, or why the profile could not be named. */
export type PanelUserAddress =
  | { readonly kind: 'ok'; readonly userId: number }
  | PanelFailure;

/**
 * The NUMERIC id `PanelUsersClient` wants, out of the identity a subscription
 * row carries.
 *
 * `panelUserAddress(identity)` is asked rather than re-implemented: this build
 * talks to 3.x only, and so does it. Its documented fallback chain is what keeps a
 * 2.x-provisioned row addressable — stored decimal → `remnawavePanelId` → the
 * subscription short uuid recovered from `config_url` → the panel username —
 * and the last two need a `POST /api/users/resolve` round-trip, which is why
 * this is async while the pure helper it wraps is not.
 *
 * ONE COPY, SHARED BY THE PROCESSOR AND THE EXPIRED-PROFILE SWEEP, because the
 * two act on the same rows in opposite directions: the sweep decides a profile
 * is gone and the processor deletes it. Two implementations of "which profile
 * is this?" that disagreed by one fallback step would have the sweep confirm
 * one profile's expiry and the worker remove another — and both of them have to
 * read a failed RESOLVE the same way, which is the subtlest rule here and is
 * spelled out at the call below.
 *
 * `impossible` comes back TERMINAL, and that is a deliberate change from the
 * adapter this replaces, which threw `ServiceUnavailableException` for it. That
 * reads TRANSIENT to {@link classifyRecovery}, so a row holding a dead uuid
 * with no id, no short uuid and no username retried every five minutes forever
 * and never raised an operator alert. Nothing about such a row changes on its
 * own, so the honest answer is the one somebody is told about.
 */
export async function resolvePanelUserId(
  panelUsers: PanelUsersClient,
  identity: StoredPanelIdentity,
): Promise<PanelUserAddress> {
  const address = panelUserAddress(identity);
  if (address.kind === 'impossible') {
    return { kind: 'terminal', detail: address.reason };
  }
  if (address.kind === 'ready') {
    const userId = Number.parseInt(address.segment, 10);
    // `panelUserAddress` guarantees a decimal here, but `String(2 ** 60)` is
    // still a decimal and still addresses nothing. The client refuses an unsafe
    // integer too; refusing here names the SUBSCRIPTION's stored identity in
    // the message rather than the path parameter it became.
    if (!Number.isSafeInteger(userId)) {
      return {
        kind: 'terminal',
        detail: `stored panel identity '${address.segment}' is not a usable numeric user id`,
      };
    }
    return { kind: 'ok', userId };
  }
  const resolved = await panelUsers.resolveUser(address.selector);
  if (resolved.kind !== 'ok') {
    const failure = readPanelFailure(resolved);
    // A `404` FROM A RESOLVE IS NOT A MISSING PROFILE, and this is the one
    // place that difference has to be enforced rather than assumed.
    //
    // `POST /api/users/resolve` is addressed by a MUTABLE ATTRIBUTE — the
    // stored short uuid or panel username — so the panel's `A063` there means
    // "no user carries that attribute RIGHT NOW", which an operator renaming a
    // perfectly live profile satisfies. It says nothing about the profile this
    // subscription points at. Every caller of this helper acts on `missing` by
    // doing something irreversible: the expiry sweep retires the subscription,
    // the DELETE worker treats the profile as already gone and clears the link,
    // and the UPDATE path detaches the id and mints a replacement — which, on a
    // renamed profile, is a second live profile for one paying customer.
    //
    // So an unresolvable attribute is "we could not ADDRESS it", which defers.
    // Only the identity-addressed routes (`GET|PATCH|DELETE /api/users/{id}`)
    // may confirm absence.
    return failure.kind === 'missing'
      ? {
          kind: 'transient',
          detail:
            `the panel knows no user by ${describeSelector(address.selector)} — a renamed ` +
            'profile answers the same way, so this is not evidence that the profile is gone',
        }
      : failure;
  }
  return { kind: 'ok', userId: resolved.data.response.id };
}

/** Names the key a resolve was attempted under, for a log-safe refusal. */
function describeSelector(selector: { readonly shortUuid?: string } | { readonly username?: string }): string {
  return 'shortUuid' in selector
    ? `subscription short uuid '${selector.shortUuid ?? ''}'`
    : `panel username '${(selector as { username?: string }).username ?? ''}'`;
}

/**
 * The panel ANSWERED and refused, or we built a request it would refuse.
 *
 * A TYPE, not a phrasing, and that is the whole point. {@link classifyRecovery}
 * falls back to a substring scan over the message
 * (`/timeout|temporar|econn|429|502|503|504|unavailable/`) for errors it does
 * not recognise, and a refusal message names the profile — so a customer whose
 * panel id merely CONTAINS `502` would have a permanent `400` classified
 * TRANSIENT and dropped straight back into the forever-retry, no-alert hole
 * this class exists to close. Matching on the class makes the classification
 * depend on what happened rather than on how it reads.
 *
 * A plain `Error`, not an `HttpException`: nothing between here and BullMQ
 * turns a sync-job failure into an HTTP response, and the legacy adapter's 502
 * mapping existed for the ~20 admin endpoints that let its exceptions bubble.
 */
export class PanelRefusedError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = 'PanelRefusedError';
  }
}

/**
 * What a non-`ok` panel outcome means to a SYNC JOB.
 *
 * `PanelCommandOutcome` says what happened on the wire; this says what the
 * queue should do about it, and the three answers are not interchangeable:
 *
 *  • `missing`   — the panel itself says there is no such profile. The only
 *                  outcome a caller may read as "the thing I wanted is already
 *                  true": a DELETE is done, an UPDATE re-provisions, a CREATE's
 *                  idempotency lookup falls through to minting one.
 *  • `transient` — nothing was heard back, or the panel asked us to come again.
 *                  {@link classifyRecovery} reads the resulting
 *                  `ServiceUnavailableException` as TRANSIENT, so the sweep
 *                  re-drives it and nobody is woken up.
 *  • `terminal`  — the panel read the request and refused it, or we built a
 *                  body the contract does not declare. Re-sending identical
 *                  bytes every five minutes cannot change either answer, and
 *                  TRANSIENT would mean nobody is ever told: the sweep resets
 *                  the row to PENDING forever, the operator alert needs
 *                  TERMINAL, and checkout keeps saying PROFILE_PENDING.
 */
export type PanelFailure =
  | { readonly kind: 'missing'; readonly detail: string }
  | { readonly kind: 'transient'; readonly detail: string }
  | { readonly kind: 'terminal'; readonly detail: string };

/**
 * Statuses that mean "come back later" rather than "no".
 *
 * The same taxonomy the adapter this replaces applied — 408/429/5xx retry, the
 * rest of 4xx do not — kept in one place so the two halves of a job (address
 * then act) cannot classify the same status differently.
 */
function isTransientPanelStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

/**
 * Reads a failed outcome. Exported because three services in this module have
 * to agree on what a `404` means, and a second copy of that rule is how a bare
 * gateway 404 gets read as "the customer's profile is gone".
 */
export function readPanelFailure(outcome: PanelCommandOutcome<unknown>): PanelFailure {
  switch (outcome.kind) {
    case 'ok':
      // Not reachable through the call sites, which all test `kind !== 'ok'`
      // first. Present so this function is total: a default-less switch over a
      // union is what makes a member added upstream a compile error here rather
      // than a silent fall-through to "terminal".
      return { kind: 'terminal', detail: 'a successful outcome was read as a failure' };
    case 'invalid-request':
      // OUR bug, and never sent. Retrying byte-identical bytes cannot fix a
      // body the contract refuses, so somebody has to be told — with the
      // command and the field names the contract itself objected to.
      return { kind: 'terminal', detail: `${outcome.command} refused our request: ${outcome.detail}` };
    case 'network':
      return { kind: 'transient', detail: `panel unreachable: ${outcome.detail}` };
    case 'unconfigured':
      // A SETTING, not a fault — and transient on purpose: filling in the host
      // or the token makes every deferred job succeed on its next pass, where
      // TERMINAL would have burned them all in the meantime.
      return { kind: 'transient', detail: 'the Remnawave integration is not configured' };
    case 'rejected': {
      const described = `HTTP ${outcome.status}${outcome.code === null ? '' : ` ${outcome.code}`}${
        outcome.detail === null ? '' : `: ${outcome.detail}`
      }`;
      // ONLY A 404 CARRYING THE PANEL'S OWN ENVELOPE IS A MISSING PROFILE.
      // A bare 404 is what a reverse proxy answers to every request while it
      // has no healthy backend, and the callers act on `missing` by deleting a
      // row's panel link or by minting a second profile — so reading an outage
      // that way detaches live subscriptions in bulk. The panel picks its code
      // by ENDPOINT rather than by meaning (`A063` on the `GET`s, `A025`
      // everywhere else), which is why both are accepted.
      if (outcome.status === 404) {
        return PANEL_USER_NOT_FOUND_CODES.has(outcome.code ?? '')
          ? { kind: 'missing', detail: described }
          : {
              kind: 'transient',
              detail: `${described} — a 404 with no USER_NOT_FOUND envelope is a gateway answer, not a missing profile`,
            };
      }
      return isTransientPanelStatus(outcome.status)
        ? { kind: 'transient', detail: described }
        : { kind: 'terminal', detail: described };
    }
  }
}

const PANEL_USER_NOT_FOUND_CODES: ReadonlySet<string> = new Set(PANEL_USER_NOT_FOUND_ERROR_CODES);

/** The `trafficLimitStrategy` values the contract accepts, named once. */
type PanelResetPeriod = NonNullable<UpdatePanelUserBody['trafficLimitStrategy']>;

/**
 * The panel's numeric id off a user row, or `null` when the row cannot supply
 * one.
 *
 * NOT `row.id` taken on trust, and the difference is a column written with the
 * literal string `'undefined'`. No schema runs over a panel response: the
 * client hands back the JSON the panel sent, so every field on a row is
 * whatever the panel actually sent — including nothing at all.
 * `String(undefined)` is `'undefined'`, which is non-empty, passes
 * `persistProfileLink`'s emptiness guard, and names no profile on any panel.
 */
function readPanelUserId(row: { readonly id?: unknown }): number | null {
  return typeof row.id === 'number' && Number.isSafeInteger(row.id) && row.id > 0 ? row.id : null;
}

/** A non-empty string off a panel row, read the same defensive way. */
function readPanelString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * The name this subscription's last CREATE recorded before its POST, and the
 * customer it recorded it for — `null` when no CREATE is outstanding.
 */
function recordedCreateOf(subscription: SyncJobRecord['subscription']): RecordedCreate | null {
  const name = readPanelString(subscription.remnawavePendingUsername);
  if (name === null) return null;
  return { name, ownerId: readPanelString(subscription.remnawavePendingOwnerId) };
}

/**
 * The two job sources that actually MINT a trial.
 *
 * Everything else that reaches `handleCreate` is provisioning a row that
 * already existed — an import, a re-mint after somebody deleted the profile in
 * Remnawave, a boundary sweep, an operator pressing reconcile. See
 * `announceTrialGranted` for what announcing those would do.
 */
const TRIAL_GRANTING_SYNC_SOURCES = new Set(['TRIAL_GRANT', 'PAYMENT_COMPLETION']);

type SyncJobRecord = NonNullable<
  Awaited<
    ReturnType<PrismaService['profileSyncJob']['findUnique']>
  >
> & {
  subscription: {
    id: string;
    userId: string;
    user?: { isBlocked: boolean } | null;
    remnawaveId: string | null;
    remnawavePanelId: number | null;
    remnawavePanelUsername: string | null;
    remnawavePendingUsername: string | null;
    remnawavePendingOwnerId: string | null;
    configUrl: string | null;
    trafficLimit: number | null;
    deviceLimit: number;
    internalSquads: string[];
    externalSquad: string | null;
    expiresAt: Date | null;
    planSnapshot: unknown;
    status: SubscriptionStatus;
    isTrial: boolean;
  };
};

/**
 * The identity for a DELETE, whose target may come from the job payload rather
 * than from the row.
 *
 * The supplementary columns describe whatever profile the row points at NOW. If
 * the payload names a different one — a re-provision has since relinked the
 * subscription — attaching them would let the adapter resolve the CURRENT
 * profile and delete it in place of the stale one. So the extra material is
 * carried only when the two agree; otherwise the stale string travels alone and
 * the adapter is free to refuse.
 */
function deleteTargetIdentity(
  subscription: Pick<
    SyncJobRecord['subscription'],
    'remnawaveId' | 'remnawavePanelId' | 'remnawavePanelUsername' | 'configUrl'
  >,
  target: string,
): StoredPanelIdentity {
  return target === subscription.remnawaveId
    ? {
        remnawaveId: target,
        panelId: subscription.remnawavePanelId ?? null,
        panelUsername: subscription.remnawavePanelUsername ?? null,
        panelShortUuid: panelShortUuidFromConfigUrl(subscription.configUrl),
      }
    : { remnawaveId: target, panelId: null, panelUsername: null };
}

/**
 * True while a subscription is still somebody's — i.e. anything but retired.
 *
 * Written as a positive list rather than as `!== DELETED` so a value that is
 * not a status at all (an older job row, a partial `select`, a fixture) reads
 * as "cannot prove this row is live" instead of as "live". The four listed
 * values are all the non-terminal states rezeis has: EXPIRED is renewable
 * inside the grace window, DISABLED is a reversible admin pause, and LIMITED is
 * derived from the traffic counter — none of them mean the customer is gone.
 */
function isLiveSubscriptionStatus(status: SubscriptionStatus | null | undefined): boolean {
  return (
    status === SubscriptionStatus.ACTIVE ||
    status === SubscriptionStatus.EXPIRED ||
    status === SubscriptionStatus.DISABLED ||
    status === SubscriptionStatus.LIMITED
  );
}

function profileUpdateFingerprint(subscription: SyncJobRecord['subscription']): string {
  const planSnapshot = readRecord(subscription.planSnapshot);
  return JSON.stringify({
    userId: subscription.userId,
    remnawaveId: subscription.remnawaveId,
    trafficLimit: subscription.trafficLimit,
    deviceLimit: subscription.deviceLimit,
    internalSquads: subscription.internalSquads,
    externalSquad: subscription.externalSquad,
    expiresAt: subscription.expiresAt?.toISOString() ?? null,
    tag: readOptionalString(planSnapshot, 'tag'),
    trafficLimitStrategy: readOptionalString(planSnapshot, 'trafficLimitStrategy'),
  });
}

/** The job plus the lease token that every terminal write must match. */
interface SyncJobClaim {
  readonly syncJob: SyncJobRecord;
  readonly leaseStartedAt: Date;
}

/**
 * What `findOwnPanelProfile` found under the names a subscription's profile
 * may carry:
 *  • `adopt` — a profile provably this customer's that no other live
 *    subscription is on;
 *  • `contested` — one that is provably this customer's while another live
 *    row claims it, and no other name found one to adopt;
 *  • `recordedUnproven` — a profile exists under the name this subscription's
 *    last CREATE recorded, and its description proves no owner: it may be the
 *    very profile that CREATE made, with its marker edited out;
 *  • `none` — nothing of this subscription's; `free` holds the names the panel
 *    said nobody has.
 */
type OwnPanelProfileSearch =
  | {
      readonly kind: 'adopt';
      readonly name: string;
      readonly profile: PanelUser;
      readonly panelId: number;
      /** Another customer's row that still carries this profile's NAME — reported once linked. */
      readonly staleNameHolder: { readonly id: string; readonly userId: string } | null;
    }
  | {
      readonly kind: 'contested';
      readonly panelId: number;
      readonly holder: { readonly id: string; readonly userId: string };
    }
  | { readonly kind: 'recordedUnproven'; readonly name: string }
  | { readonly kind: 'none'; readonly free: ReadonlySet<string> };

/**
 * The name the last CREATE of a subscription chose, and the customer it chose
 * it for — `Subscription.remnawavePendingUsername` / `remnawavePendingOwnerId`,
 * written before the POST (see `handleCreate`).
 */
interface RecordedCreate {
  readonly name: string;
  readonly ownerId: string | null;
}

/** What `handleCreate` did: the caller brings an ADOPTED profile up to date. */
type CreateOutcome = 'created' | 'adopted' | 'deleted';

/**
 * What `persistProfileLink` did. `linked`: the row names the profile now, and
 * `deleteJobId` is the compensating DELETE when the row turned out DELETED.
 * `superseded`: a newer link won the row (`heldRemnawaveId`, what it holds),
 * nothing was written to it, and `deleteJobId` removes the profile the CREATE
 * minted — `null` for one it would have adopted, which is left alone.
 */
type ProfileLinkWrite =
  | { readonly kind: 'linked'; readonly deleteJobId: string | null }
  | { readonly kind: 'superseded'; readonly heldRemnawaveId: string | null; readonly deleteJobId: string | null };

type RecoveryClassification = 'TRANSIENT' | 'TERMINAL';

/**
 * What `recordFailure` actually committed. `recorded` is false when the lease
 * had already been taken over (another worker won), in which case nothing was
 * written and nothing should be reported.
 */
interface FailureOutcome {
  readonly recorded: boolean;
  readonly classification: RecoveryClassification;
}

/**
 * Prisma codes meaning "the database was momentarily out of reach". These stay
 * retryable however long the outage lasts: the database will come back, and the
 * job still describes work that has not happened yet.
 */
const TRANSIENT_PRISMA_CONNECTIVITY_CODES: ReadonlySet<string> = new Set([
  'P1001', // Can't reach database server
  'P1002', // Database server was reached but timed out
]);

/**
 * Prisma codes meaning "the generated Client names a table/column the database
 * does not have". The SAME code covers two opposite situations:
 *
 *  - **A deploy window.** Migrations are applied by the API container only
 *    (`docker-entrypoint.sh` gates them on `RUID_PROCESS_ROLE` and runs them
 *    before `exec`). The worker runs the same image with an ALREADY regenerated
 *    Client, so for the length of a deploy a write legitimately names a column
 *    the database has not grown yet. The job would succeed a minute later, so
 *    burning it strands a paid subscription at `remnawaveId = null`.
 *  - **Permanent drift.** A migration that was never written, or a column
 *    renamed without one. This never resolves on its own.
 *
 * Neither is distinguishable from the error itself, so they are separated by
 * how long the job has been failing — see `SCHEMA_DRIFT_GRACE_MS`.
 */
const SCHEMA_DRIFT_PRISMA_CODES: ReadonlySet<string> = new Set([
  'P2021', // Table does not exist in the current database
  'P2022', // Column does not exist in the current database
]);

/**
 * The SQLSTATEs that mean the same thing as P2021/P2022 for a RAW query.
 *
 * The typed client turns "no such column" into P2022. A `$queryRaw` never
 * reaches that translation: Prisma reports every raw-query failure as the one
 * code `P2010`, carrying the driver's own SQLSTATE in `meta.code`. This
 * processor runs raw SQL — the `FOR UPDATE` row lock in `persistProfileLink`
 * and its exclusivity probe both name `remnawave_id` / `remnawave_panel_id`
 * explicitly — so a deploy window produces P2010/42703 there while producing
 * P2022 everywhere else, and P2010 matched no set at all: TERMINAL, no grace,
 * and the recovery sweep (which re-drives only TRANSIENT rows) drops it for
 * good.
 *
 * P2010 is NOT widened wholesale, and that is the point. It also covers a
 * genuine constraint violation, a syntax error and a bad cast — permanent
 * defects that must stay TERMINAL so somebody is told. Only the two SQLSTATEs
 * that specifically mean "the object is not there (yet)" are treated as drift,
 * which is exactly the evidence P2021/P2022 carry in their own right.
 */
const SCHEMA_DRIFT_SQLSTATES: ReadonlySet<string> = new Set([
  '42703', // undefined_column
  '42P01', // undefined_table
]);

/** True when a `P2010` raw-query failure is the deploy-window shape. */
function isUndefinedSchemaObject(meta: unknown): boolean {
  if (typeof meta !== 'object' || meta === null) return false;
  const sqlState = (meta as { readonly code?: unknown }).code;
  return typeof sqlState === 'string' && SCHEMA_DRIFT_SQLSTATES.has(sqlState);
}

/**
 * How long a job may keep blaming schema drift before we stop believing it is a
 * deploy and let it fail loudly.
 *
 * Deliberately an order of magnitude beyond any deploy this stack performs (the
 * API's own healthcheck gives up after ~2 minutes), because the two failure
 * directions are not symmetric. Declaring a real deploy window TERMINAL too
 * early abandons a paid job permanently: the recovery sweep only re-drives
 * TRANSIENT rows, so nothing brings it back without a human. Declaring
 * permanent drift TRANSIENT a few minutes too long only delays an alert.
 *
 * Measured from `ProfileSyncJob.createdAt`, the one timestamp on the row that
 * survives recovery. `attempts` cannot serve: the 5-minute sweep resets it to 0
 * every time it re-drives a TRANSIENT row, so it never grows past
 * `PROFILE_SYNC_MAX_ATTEMPTS` no matter how long the drift has lasted.
 * `startedAt` is rewritten per lease and `recoveryData` is cleared on claim.
 *
 * Exported so the tests pin behaviour either side of the boundary without
 * re-hardcoding the number.
 */
export const SCHEMA_DRIFT_GRACE_MS = 30 * 60 * 1000;

/** True while `driftAnchor` is recent enough that a deploy is still plausible. */
function isWithinSchemaDriftGrace(driftAnchor: Date | null | undefined): boolean {
  if (!(driftAnchor instanceof Date) || Number.isNaN(driftAnchor.getTime())) return false;
  return Date.now() - driftAnchor.getTime() <= SCHEMA_DRIFT_GRACE_MS;
}

/**
 * Matches on the STRUCTURED Prisma error code, never on message text — message
 * matching is exactly the weakness this guards against. Follows the
 * `PrismaClientKnownRequestError` idiom used throughout this repo.
 *
 * `driftAnchor` is the job's `createdAt`. Schema-drift codes are retryable only
 * while it is inside `SCHEMA_DRIFT_GRACE_MS`; a missing anchor cannot prove we
 * are in a deploy window, so drift is treated as permanent — the direction that
 * tells an operator rather than the one that goes quiet.
 */
function isRetryablePrismaError(error: unknown, driftAnchor: Date | null | undefined): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (SCHEMA_DRIFT_PRISMA_CODES.has(error.code)) {
      return isWithinSchemaDriftGrace(driftAnchor);
    }
    // The raw-query counterpart of the two codes above, narrowed to the
    // SQLSTATEs that mean the object is missing — see `SCHEMA_DRIFT_SQLSTATES`.
    if (error.code === 'P2010') {
      return isUndefinedSchemaObject(error.meta) && isWithinSchemaDriftGrace(driftAnchor);
    }
    return TRANSIENT_PRISMA_CONNECTIVITY_CODES.has(error.code);
  }
  // Connectivity failures raised while the pool is opening a connection arrive
  // as an initialization error, which carries its code on `errorCode` rather
  // than `code`. Consulting only the connectivity set here loses nothing:
  // P2021/P2022 are raised by the query engine while executing a statement and
  // always surface as `PrismaClientKnownRequestError`, so they can never reach
  // this branch. (`PrismaClientKnownRequestError` has no `errorCode` property
  // at all, and Prisma only constructs an initialization error with startup
  // codes.) The grace window therefore needs no counterpart here.
  if (error instanceof Prisma.PrismaClientInitializationError) {
    return (
      error.errorCode !== undefined && TRANSIENT_PRISMA_CONNECTIVITY_CODES.has(error.errorCode)
    );
  }
  return false;
}

function classifyRecovery(
  error: unknown,
  driftAnchor: Date | null | undefined,
): RecoveryClassification {
  // THE CLASS IS THE CLASSIFICATION, and that is why the panel calls above
  // build their exception through `panelFailure` instead of throwing whatever
  // the failure looked like. The panel ANSWERED and refused (400/401/403/409/…,
  // or an endpoint it does not serve): re-sending identical bytes every 5
  // minutes cannot change that answer, and TRANSIENT would mean nobody is ever
  // told — the recovery sweep resets the row to PENDING/attempts=0
  // indefinitely, the operator alert in `reportFailure` requires TERMINAL, and
  // checkout keeps reporting PROFILE_PENDING instead of PROFILE_SYNC_FAILED.
  //
  // Checked BEFORE the message scan below, which would otherwise read a
  // refusal that merely NAMES a profile whose id contains `502` as retryable.
  if (error instanceof PanelRefusedError) return 'TERMINAL';
  if (error instanceof ServiceUnavailableException) return 'TRANSIENT';
  if (isRetryablePrismaError(error, driftAnchor)) return 'TRANSIENT';
  const message = error instanceof Error ? error.message.toLowerCase() : '';
  return /timeout|temporar|econn|429|502|503|504|unavailable/.test(message)
    ? 'TRANSIENT'
    : 'TERMINAL';
}

/**
 * «Почему это важно» and «Что проверить дальше» for a sync job that failed for
 * good — raised from both failure paths, before and after the claim.
 *
 * The incident card prints nothing else a human wrote, and without these it
 * read «Необработанная ошибка в панели администратора» over a Remnawave
 * refusal. What is lost depends on the action, and so does the remedy — and
 * the remedy has to be a button that PUSHES:
 *   - «Синхронизировать все» on the user's «Подписки» tab queues a CREATE or
 *     UPDATE for each subscription (and an UPDATE re-creates a missing profile);
 *   - the ↻ on a single subscription does the opposite: it reads the profile
 *     back and writes Remnawave's expiry INTO the row, so after a failed
 *     UPDATE it would roll a paid term back to the old date. Never name it here.
 *   - A DELETE's subscription is already DELETED — «Удалить» again is a no-op —
 *     and one refusal («Refusing to delete…») means the profile is another live
 *     subscription's, which no one may delete by hand.
 */
export function syncFailedForGoodCopy(
  action: SyncAction | string,
  attempts: number,
  errorMessage: string,
): { readonly why: string; readonly nextSteps: string } {
  // Short on purpose. Sent as a document caption the card is clipped to 1024
  // characters, and after this block comes «💬 Сообщение» — the reason these
  // texts point at. Every sentence here is one the message does not get.
  const failed = `Задача «${SYNC_ACTION_LABELS[action] ?? action}» не прошла ${attempts} раз подряд, и панель больше не повторяет её сама. `;
  const cause = 'Причина — в «💬 Сообщение» ниже (обычно отказ Remnawave). ';
  const pushAgain =
    `${cause}Устраните её и нажмите «Синхронизировать все» на вкладке «Подписки» у пользователя. ` +
    'Не значок ↻ у подписки: он забирает данные из Remnawave, включая старый срок.';
  switch (action) {
    case SyncAction.CREATE:
      return {
        why: `${failed}Профиля в Remnawave нет — подписчик не может подключиться.`,
        nextSteps: pushAgain,
      };
    case SyncAction.DELETE:
      // The processor's own guards refuse before Remnawave is asked. Two say
      // the profile is another subscription's; one, that an identity which is
      // not a decimal (a 2.x uuid) would now resolve to whoever is live at that
      // address.
      if (errorMessage.startsWith(`${SUBSCRIPTION_DELETE_STALE_PANEL_LINK_CODE}:`)) {
        return {
          why:
            `${failed}Панель не стала удалять профиль: у подписки сохранён идентификатор Remnawave 2.x, и ` +
            'по нему панель 3.x нашла бы чужой профиль.',
          nextSteps:
            'Подписка в панели уже удалена, а её профиль, скорее всего, остался в Remnawave: найдите его ' +
            'там по имени профиля этого пользователя и удалите вручную. Повторять задачу не нужно — ' +
            'по этому идентификатору панель 3.x профиль не найдёт.',
        };
      }
      return /^Refusing to delete Remnawave profile/.test(errorMessage)
        ? {
            why:
              `${failed}Панель не стала удалять профиль в Remnawave: им пользуется другая подписка, живая или ` +
              'только что заведённая, и удаление отключило бы её.',
            nextSteps:
              'Не удаляйте этот профиль в Remnawave: он нужен другой подписке. Если у этого пользователя ' +
              'остался ещё и лишний профиль, его можно удалить вручную.',
          }
        : {
            why: `${failed}Профиль в Remnawave не удалён и продолжает работать.`,
            nextSteps:
              `${cause}Удалите профиль этого пользователя в Remnawave вручную: подписка в панели уже удалена, ` +
              'и повторное «Удалить» ничего не сделает.',
          };
    case SyncAction.TRAFFIC_RESET:
      return {
        why: `${failed}Трафик в Remnawave не сброшен.`,
        nextSteps:
          `${cause}Устраните её, затем на вкладке «Подписки» у пользователя: «Быстрые действия» → «Сброс трафика» → «Сбросить».`,
      };
    default:
      return {
        why: `${failed}В Remnawave у подписчика прежние срок, лимиты и сквады — изменения из панели до него не дошли.`,
        nextSteps: pushAgain,
      };
  }
}

const SYNC_ACTION_LABELS: Readonly<Record<string, string>> = {
  [SyncAction.CREATE]: 'создание профиля',
  [SyncAction.UPDATE]: 'обновление профиля',
  [SyncAction.DELETE]: 'удаление профиля',
  [SyncAction.TRAFFIC_RESET]: 'сброс трафика',
};

function readRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readOptionalString(record: Record<string, unknown>, key: string): string | null {
  const candidate = record[key];
  if (typeof candidate === 'string' && candidate.trim().length > 0) {
    return candidate.trim();
  }
  return null;
}

function readBoolean(record: Record<string, unknown>, key: string): boolean {
  return record[key] === true;
}

/**
 * What a sync job says about the autopay grace: the grace sweep queued it to
 * end a grace the profile holds (`AUTOPAY_GRACE_ENDED_SOURCE`).
 */
function autopayGracePushOptions(payload: unknown): AutopayGracePushOptions {
  return { endsGrace: readOptionalString(readRecord(payload), 'source') === AUTOPAY_GRACE_ENDED_SOURCE };
}

/**
 * Which profile(s) of a subscription a TRAFFIC_RESET job zeroes — its
 * `payload.part`: `primary` the subscription's own, `secondary` the second
 * part's, anything else `both`. A job names a part only when a customer chose
 * one (`add-on-target-part.ts`); every other job says nothing and means both.
 */
export function readTrafficResetPart(payload: unknown): 'primary' | 'secondary' | 'both' {
  const part = readRecord(payload)['part'];
  return part === 'primary' || part === 'secondary' ? part : 'both';
}

function readTargetRemnawaveId(value: unknown): string | null {
  return readOptionalString(readRecord(value), 'targetRemnawaveId');
}

/**
 * The full identity a DELETE job carries, when whoever enqueued it recorded one.
 *
 * The job OUTLIVES the row it was derived from: by the time it runs, the
 * subscription may have been retired with its identity columns cleared, or
 * re-provisioned onto a different profile. So the identity has to travel WITH
 * the job — a re-read would either find nothing or, worse, address the live
 * replacement. `subscription-deletion.service.ts` writes these two keys beside
 * `targetRemnawaveId`; older jobs already in the queue carry only the string and
 * degrade to it, which is the pre-existing behaviour and still correct on 2.x.
 */
function readTargetIdentity(value: unknown, target: string): StoredPanelIdentity {
  const record = readRecord(value);
  const panelId = record['targetRemnawavePanelId'];
  return {
    remnawaveId: target,
    panelId: typeof panelId === 'number' && Number.isSafeInteger(panelId) ? panelId : null,
    panelUsername: readOptionalString(record, 'targetRemnawavePanelUsername'),
  };
}

/**
 * Remnawave declares `username` as `minLength: 3, maxLength: 36` on both 2.7.4
 * and 2.8.0. `RemnawaveProfileNamingService` joins prefix + identifier + suffix
 * with no cap, and a web login may be 64 characters — so with the default
 * config (`rz` + `_` + login + `_sub`) any login of 30+ characters produces a
 * name the panel rejects with 400, forever.
 */
export const PANEL_USERNAME_MIN_LENGTH = 3;
export const PANEL_USERNAME_MAX_LENGTH = 36;

/** Width of the disambiguating digest appended when a name has to be cut. */
const PANEL_USERNAME_DIGEST_LENGTH = 10;

/**
 * Fits a generated profile name inside Remnawave's 3–36 window.
 *
 * Two properties this function MUST keep, in order of how much they cost if
 * broken:
 *
 *  1. **Identity for every name that already fits.** The name is the
 *     crash-recovery idempotency key — `handleCreate` looks the panel profile
 *     up by it (`getPanelUserByUsername`) before creating one. Rewriting a name
 *     that was already legal would make every previously-provisioned profile
 *     unfindable, and the CREATE that follows would collide with the profile
 *     that is still sitting there under the old name.
 *  2. **Determinism.** The same input must map to the same output on every run
 *     and every process, for the same reason.
 *
 * Truncation alone would break a third property — injectivity. Two logins
 * sharing a long prefix would collapse onto ONE panel name, and customer B
 * would find customer A's profile where theirs should be. So the cut name
 * carries a digest of the WHOLE original: same input → same name, and two
 * different originals share a name only on a 40-bit hash collision. The second
 * half of that defence is `findOwnPanelProfile`, which adopts nothing whose
 * `reiwa_id` line does not name this customer.
 *
 * Every name the naming service produces fits after this clamp — primary,
 * previous-rule and fallback names, ordinals included, under any settings the
 * settings form accepts (`test/remnawave-profile-naming.service.spec.ts`).
 */
export function clampPanelUsername(username: string): string {
  if (username.length >= PANEL_USERNAME_MIN_LENGTH && username.length <= PANEL_USERNAME_MAX_LENGTH) {
    return username;
  }
  if (username.length < PANEL_USERNAME_MIN_LENGTH) {
    // Defensive only: the naming service always joins a non-empty prefix,
    // identifier and suffix around two separators, so it cannot emit fewer
    // than five characters. `_` is inside the panel's allowed alphabet.
    return username.padEnd(PANEL_USERNAME_MIN_LENGTH, '_');
  }
  const digest = createHash('sha256')
    .update(username)
    .digest('hex')
    .slice(0, PANEL_USERNAME_DIGEST_LENGTH);
  const head = username.slice(0, PANEL_USERNAME_MAX_LENGTH - PANEL_USERNAME_DIGEST_LENGTH - 1);
  return `${head}_${digest}`;
}

/** The non-empty names in order, each once: one lookup per name is enough. */
function distinctPanelUsernames(names: ReadonlyArray<string | null>): string[] {
  const distinct: string[] = [];
  for (const name of names) {
    if (name !== null && name.length > 0 && !distinct.includes(name)) distinct.push(name);
  }
  return distinct;
}

/**
 * Refuses to link a panel profile unless its description PROVES it belongs to
 * `expectedUserId`.
 *
 * Used by the panel-link reconciliation and the duplicate-subscription merge.
 * Both are run by an operator, preview first, and both report a refusal as a
 * `notOwned` row carrying this message. `handleCreate` does not use it; a
 * CREATE applies the same proof itself (see `findOwnPanelProfile`). Linking
 * customer A's profile to customer B's subscription hands over their traffic,
 * their devices and their config URL.
 *
 * THE OWNER COMES FROM THE MARKER LINE (`readProfileOwnerMarkers`), never from
 * the first `reiwa_id:` anywhere in the text. The display name sits on the line
 * above the marker and is the customer's own text: a Telegram first name of
 * `reiwa_id: <victim>` used to make Mallory's profile read as the victim's —
 * and made the victim's real owner a stranger to their own profile.
 *
 * PROOF, NOT "NO PROVEN MISMATCH". A description with no marker line used to
 * pass as "indeterminate", which let both callers link whatever answered — the
 * reconciliation resolves a row without a short uuid by its stored NAME, and
 * our own naming can hand that name to a different customer. It is refused
 * now, with a reason that says what to do. Every profile rezeis creates has
 * carried the line since the naming service arrived (34205982, 21.05.2026) and
 * every sync rewrites it, so what this refuses are profiles rezeis did not
 * make, or ones edited by hand. Throwing a plain `Error` classifies TERMINAL.
 */
export function assertPanelProfileOwnership(
  panelUsername: string,
  description: string | null | undefined,
  expectedUserId: string,
): void {
  const owners = [...new Set(readProfileOwnerMarkers(description))];
  if (owners.length === 1 && owners[0] === expectedUserId) return;
  if (owners.length === 1) {
    throw new Error(
      `Remnawave profile '${panelUsername}' is owned by reiwa_id ${owners[0]}, not ${expectedUserId} — refusing to link`,
    );
  }
  if (owners.length === 0) {
    throw new Error(
      `Remnawave profile '${panelUsername}' has no 'reiwa_id: <id>' line naming its owner, so it is not ` +
        `proven to be ${expectedUserId}'s — refusing to link it automatically. If it is this customer's, ` +
        "link it on the customer's card with «Link an existing Remnawave profile»: a matching Telegram id, " +
        'e-mail or verified web-account e-mail proves it, and with none of them you can confirm it yourself',
    );
  }
  throw new Error(
    `Remnawave profile '${panelUsername}' names more than one owner in its 'reiwa_id' lines ` +
      `(${owners.join(', ')}) — refusing to link it to ${expectedUserId} automatically. Correct the lines ` +
      'in Remnawave first: nothing links a profile while a line names somebody else',
  );
}

/**
 * Remnawave declares `status` as `enum: ["ACTIVE","DISABLED"]` on `PATCH
 * /api/users` for both 2.7.4 and 2.8.0. rezeis' own column carries three more
 * values, and the sync forwards the column as it reads at PROCESSING time —
 * not the value the operator submitted — while `AutoRenewService` flips rows to
 * EXPIRED every minute. So an admin edit could reach the panel carrying
 * `EXPIRED` and 400 forever.
 *
 * EXPIRED / LIMITED / DELETED therefore propagate NOTHING rather than being
 * translated:
 *  - both are states Remnawave DERIVES itself, EXPIRED from the very `expireAt`
 *    this same PATCH sends and LIMITED from the traffic counter, so there is
 *    nothing for us to assert;
 *  - mapping them onto `DISABLED` would be a write nothing ever undoes —
 *    renewal deliberately does not propagate status
 *    (`payment-reconciliation.service.ts`), so a renewed customer would stay
 *    disabled on the panel;
 *  - DELETED retires the profile through a DELETE job, not a status write.
 */
function toPanelStatus(status: SubscriptionStatus | null | undefined): 'ACTIVE' | 'DISABLED' | null {
  if (status === SubscriptionStatus.ACTIVE) return 'ACTIVE';
  if (status === SubscriptionStatus.DISABLED) return 'DISABLED';
  return null;
}

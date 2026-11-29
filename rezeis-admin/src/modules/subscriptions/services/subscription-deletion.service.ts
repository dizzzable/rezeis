import { ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import {
  Prisma,
  SubscriptionStatus,
  SyncAction,
  SyncJobStatus,
} from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { EVENT_TYPES, SystemEventsService } from '../../../common/services/system-events.service';
import { planNamesMetadata } from '../../../common/utils/plan-snapshot.util';
import { AddOnEntitlementService } from '../../add-on-entitlements/services/add-on-entitlement.service';
import { retireDurableRowsInTransaction } from '../../add-on-entitlements/services/durable-retirement.util';
import { SubscriptionTermService } from '../../add-on-entitlements/services/subscription-term.service';
import { ProfileSyncQueueService } from '../../profile-sync/profile-sync-queue.service';
import { secondPanelProfileRef } from '../../remnawave/services/second-panel-profile';
import {
  isStalePanelIdentity,
  SUBSCRIPTION_DELETE_STALE_PANEL_LINK_CODE,
  SUBSCRIPTION_DELETE_STALE_PANEL_LINK_MESSAGE,
  UNLINKED_SUBSCRIPTIONS_PATH,
} from '../../remnawave/services/stale-panel-link';

export interface SubscriptionDeleteInput {
  readonly userId?: string;
  readonly telegramId?: string;
  readonly subscriptionId: string;
}

export interface SubscriptionDeleteResult {
  readonly deleted: true;
}

export interface OperatorSubscriptionDeleteResult extends SubscriptionDeleteResult {
  readonly userId: string;
  readonly hadRemnawaveProfile: boolean;
}

type DeletableSubscription = {
  readonly id: string;
  readonly userId: string;
  readonly status: SubscriptionStatus;
  readonly remnawaveId: string | null;
  readonly expiresAt: Date | null;
};

/**
 * The row as read under `FOR UPDATE`, which carries two columns the callers'
 * own snapshots do not.
 *
 * They are read here, in the same locked read that decides whether a DELETE job
 * is created at all, because this is the last moment they can be trusted — see
 * the payload note in {@link SubscriptionDeletionService.deleteSubscription}.
 */
type LockedSubscription = DeletableSubscription & {
  readonly remnawavePanelId: number | null;
  readonly remnawavePanelUsername: string | null;
  /**
   * Read for one reason: together with a null `remnawaveId` it is half the
   * signature of a row whose panel profile is LIVE but whose link was lost —
   * see {@link orphanRiskOf}.
   */
  readonly configUrl: string | null;
  /**
   * Read so the «Подписка удалена» card can say WHICH subscription was
   * deleted. It comes off the row already being locked, so it costs nothing,
   * and it has to be read HERE: after the transaction the row is DELETED and
   * the snapshot is no longer anybody's to fetch.
   */
  readonly planSnapshot: unknown;
  /**
   * The second profile of a subscription of two parts. Read for the one row a
   * test of `remnawaveId` alone would leave behind: a second profile whose
   * first one is no longer linked — see the job's condition below.
   */
  readonly secondRemnawaveId?: string | null;
};

/**
 * True when retiring this row leaves a panel profile behind that nothing will
 * ever come back for.
 *
 * THE ROW HAS NO ID TO DELETE BY, AND THAT IS NOT THE SAME AS HAVING NO
 * PROFILE. The create/update decoder used to CAST an undecoded panel body into
 * the typed shape; on 3.x that yielded `uuid === undefined` and
 * `id === undefined`, both of which Prisma reads as "leave the column alone",
 * while `remnawavePanelUsername` and `configUrl` came from arguments and DID
 * land. The write succeeded, the sync job reported COMPLETED, and the row was
 * left owning a live profile it cannot name. The automatic panel-link check
 * (`PanelLinkReconciliationService`) selects on exactly this signature, and it
 * is the only thing that can repair such a row — and it skips `DELETED` rows,
 * so the retirement below closes the repair window for good.
 *
 * Narrow on purpose. A row that was never provisioned has neither column, and
 * every path that detaches a profile (`reprovisionMissingProfile`, the DELETE
 * worker's retirement, the manual re-link) clears all of them in one statement.
 * So this asks a question only the damaged rows answer yes to, which is what
 * keeps the alert worth reading.
 */
function orphanRiskOf(current: LockedSubscription): boolean {
  return (
    current.remnawaveId === null &&
    typeof current.remnawavePanelUsername === 'string' &&
    current.remnawavePanelUsername.length > 0 &&
    typeof current.configUrl === 'string' &&
    current.configUrl.length > 0
  );
}

export interface ExpiredSubscriptionDeleteInput {
  readonly subscriptionId: string;
  readonly expectedExpiresAt: Date;
  readonly expectedRemnawaveId: string | null;
  readonly cutoff: Date;
}

export interface ExpiredSubscriptionDeleteResult {
  readonly deleted: boolean;
  readonly syncJobId: string | null;
  /**
   * Separates the ONE deferral the sweep cannot fix by waiting from the several
   * it can. A compare-and-swap that lost is a race the next sweep wins; a stale
   * panel link stays refused until the row is linked to its numeric id — by the
   * automatic link check, or by hand — so it is counted and named rather than
   * folded into "nothing to do".
   */
  readonly refusedStalePanelLink: boolean;
}

interface LifecycleDeleteOptions {
  readonly source: 'SELF_SERVICE_DELETE' | 'ADMIN_PANEL' | 'EXPIRED_PROFILE_CLEANUP';
  readonly correlationId: string;
  /**
   * The operator who ordered it, for the card. Only `ADMIN_PANEL` has one:
   * a self-service delete is the customer's own act and the expiry sweep is
   * nobody's, and naming a person on either would be a lie.
   */
  readonly adminId?: string | null;
}

interface LifecycleDeleteOutcome {
  readonly committed: boolean;
  readonly syncJobId: string | null;
  readonly userId: string | null;
  /**
   * Set only when the row was retired WITHOUT a revocation job while still
   * carrying the fingerprint of a live panel profile. Carried out of the
   * transaction rather than reported inside it: the event write must not be
   * able to roll the deletion back, and must not fire for a transaction that
   * later aborts.
   */
  readonly orphanedPanelUsername?: string | null;
  /**
   * Set only when the panel-side deletion was REFUSED because the row's stored
   * identity names nobody on a supported panel. Nothing was written: the row is
   * still live, still linked, and still repairable — by the automatic link
   * check, or with «Привязать профиль» from the list the refusal names.
   */
  readonly stalePanelLinkRefused?: boolean;
  /** The deleted row's plan snapshot, carried out for the operator's card. */
  readonly planSnapshot?: unknown;
}

/**
 * The refusal, as the operator's client sees it.
 *
 * 409, matching `USER_DELETE_PROTECTED_HISTORY` — the other deletion this panel
 * refuses on the state of the data rather than on the request. Not 400: the
 * request is well formed and will succeed unchanged once the link is repaired.
 */
function stalePanelLinkConflict(): ConflictException {
  return new ConflictException({
    code: SUBSCRIPTION_DELETE_STALE_PANEL_LINK_CODE,
    message: SUBSCRIPTION_DELETE_STALE_PANEL_LINK_MESSAGE,
  });
}

/**
 * SubscriptionDeletionService
 * ───────────────────────────
 * Self-service subscription deletion. The user chose to delete, so deletion is
 * final and no refund is issued (digital goods, no-refund policy).
 *
 * Flow:
 *   1. Resolve the canonical user from `userId` (reiwa_id) or `telegramId`.
 *   2. Ownership-check the target subscription (must belong to that user).
 *   3. Already DELETED → idempotent no-op.
 *   4. In one transaction: close commercial lifecycle, supersede narrower
 *      projection/device/sync work, enqueue a Remnawave revocation job
 *      (`ProfileSyncJob` with `SyncAction.DELETE`) and flip the subscription to
 *      `DELETED`. After commit the job is pushed to BullMQ on a best-effort
 *      basis; a durable PENDING row is recovered by the queue sweep if that
 *      immediate push fails. The revocation job reads
 *      `subscription.remnawaveId` (left intact), so revoking after the status
 *      flip is safe — there is never a `DELETED` row with a live profile that
 *      isn't already queued for removal.
 */
@Injectable()
export class SubscriptionDeletionService {
  private readonly logger = new Logger(SubscriptionDeletionService.name);

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly profileSyncQueueService: ProfileSyncQueueService,
    private readonly addOnEntitlementService: AddOnEntitlementService,
    private readonly subscriptionTermService: SubscriptionTermService,
    // No panel adapter any more. It was here for one call — the panel era the
    // stale-link refusal used to read — and the refusal now reads no era at
    // all (`isStalePanelIdentity`): this service never calls the panel.
    @Optional()
    private readonly systemEventsService?: SystemEventsService,
  ) {}

  public async delete(input: SubscriptionDeleteInput): Promise<SubscriptionDeleteResult> {
    const userId = await this.resolveUserId(input);
    const subscription = await this.findSubscription(input.subscriptionId);

    // Ownership check: unknown id or foreign owner → 404 (no existence leak).
    if (subscription.userId !== userId) {
      throw new NotFoundException('Subscription not found');
    }
    const outcome = await this.deleteSubscription(subscription, {
      source: 'SELF_SERVICE_DELETE',
      correlationId: `subscription-delete:${subscription.id}`,
    });

    if (outcome.committed) {
      this.logger.log(`Subscription ${subscription.id} deleted by owner ${userId}`);
    }
    return { deleted: true };
  }

  /**
   * `adminId` is optional so the nine test call sites and any future caller
   * without an actor still compile — but the ONE production caller
   * (`admin-user-subscriptions.controller.ts`) passes it, and the card is
   * the poorer without it: «Подписка удалена!» named the panel as the
   * source and nobody as the cause.
   */
  public async deleteByOperator(
    subscriptionId: string,
    adminId?: string | null,
  ): Promise<OperatorSubscriptionDeleteResult> {
    const subscription = await this.findSubscription(subscriptionId);
    await this.deleteSubscription(subscription, {
      source: 'ADMIN_PANEL',
      adminId: adminId ?? null,
      correlationId: `subscription-delete:${subscription.id}`,
    });
    return {
      deleted: true,
      userId: subscription.userId,
      hadRemnawaveProfile: subscription.remnawaveId !== null,
    };
  }

  private async findSubscription(subscriptionId: string): Promise<DeletableSubscription> {
    const subscription = await this.prismaService.subscription.findUnique({
      where: { id: subscriptionId },
      select: { id: true, userId: true, status: true, remnawaveId: true, expiresAt: true },
    });
    if (subscription === null) {
      throw new NotFoundException('Subscription not found');
    }
    return subscription;
  }

  public async deleteExpiredIfUnchanged(
    input: ExpiredSubscriptionDeleteInput,
  ): Promise<ExpiredSubscriptionDeleteResult> {
    const subscription: DeletableSubscription = {
      id: input.subscriptionId,
      userId: '',
      status: SubscriptionStatus.EXPIRED,
      remnawaveId: input.expectedRemnawaveId,
      expiresAt: input.expectedExpiresAt,
    };
    const outcome = await this.deleteSubscription(
      subscription,
      {
        source: 'EXPIRED_PROFILE_CLEANUP',
        correlationId: `expired-profile-cleanup:${input.subscriptionId}:${input.expectedExpiresAt.toISOString()}`,
      },
      input,
    );
    return {
      deleted: outcome.committed,
      syncJobId: outcome.syncJobId,
      refusedStalePanelLink: outcome.stalePanelLinkRefused === true,
    };
  }

  private async deleteSubscription(
    subscription: DeletableSubscription,
    options: LifecycleDeleteOptions,
    expiryGuard?: ExpiredSubscriptionDeleteInput,
  ): Promise<LifecycleDeleteOutcome> {
    // Idempotent: deleting an already-deleted subscription is a no-op.
    if (subscription.status === SubscriptionStatus.DELETED) {
      return {
        committed: false,
        syncJobId: null,
        userId: subscription.userId || null,
      };
    }

    // ── THE STALE-LINK REFUSAL ───────────────────────────────────────────────
    //
    // BEFORE THE TRANSACTION: refusing here means not one statement runs, so
    // there is nothing to roll back and no window in which the row is retired.
    //
    // CHECKED ON THE SNAPSHOT, NOT ON THE LOCKED ROW, and that is exact rather
    // than merely close enough. The only value the guard would read
    // differently is `remnawaveId`, and a 3.x panel — the only one this build
    // talks to — has no uuid to hand out, so nothing can write a non-decimal
    // one. The value can therefore only move decimal → decimal, → null, or
    // stale → decimal (a relink landing mid-flight). The last one makes this
    // refuse a delete that would have been safe; the operator presses again and
    // it goes through. It cannot drift the other way, which is the direction
    // that would cost a live profile.
    //
    // WHY THE WHOLE OPERATION IS REFUSED RATHER THAN "RETIRE LOCALLY, SKIP THE
    // PANEL DELETE". The local retirement is not the harmless half. Writing
    // `status = DELETED` takes the row out of the automatic panel-link check
    // (`PanelLinkReconciliationService`), which selects `status <> DELETED` and
    // is what puts a trustworthy identity back — so the "safe" variant
    // permanently destroys the repair this refusal sends the operator to, and
    // leaves an unbilled panel profile with nothing pointing at it. Refusing loses
    // nothing at all: the row keeps its history, keeps its link, stays
    // repairable, and the same delete succeeds the moment the link is fixed.
    // The cost is one extra step for an operator who wanted the row gone; the
    // alternative charges that step to a customer who is still paying.
    if (this.panelLinkIsStale(subscription, options)) {
      // The SWEEP DEFERS, the operator is TOLD. Same decision, two deliveries.
      // A cron has no one to answer to and cannot act on a remedy, so throwing
      // there would only convert a refusal into an unhandled rejection the
      // caller logs as "failed to schedule cleanup" — the row is left exactly
      // as a deferral leaves it either way, and it re-enters the next sweep as
      // soon as the link is repaired.
      if (options.source !== 'EXPIRED_PROFILE_CLEANUP') {
        throw stalePanelLinkConflict();
      }
      return {
        committed: false,
        syncJobId: null,
        userId: subscription.userId || null,
        stalePanelLinkRefused: true,
      };
    }

    const outcome = await this.prismaService.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<LockedSubscription[]>(Prisma.sql`
        SELECT
          "id",
          "user_id" AS "userId",
          "status"::text AS "status",
          "remnawave_id" AS "remnawaveId",
          "remnawave_panel_id" AS "remnawavePanelId",
          "remnawave_panel_username" AS "remnawavePanelUsername",
          "config_url" AS "configUrl",
          "plan_snapshot" AS "planSnapshot",
          "second_remnawave_id" AS "secondRemnawaveId",
          "expires_at" AS "expiresAt"
        FROM "subscriptions"
        WHERE "id" = ${subscription.id}
        FOR UPDATE
      `);
      const current = locked[0];
      if (current === undefined) {
        throw new NotFoundException('Subscription not found');
      }
      if (current.status === SubscriptionStatus.DELETED) {
        return {
          committed: false,
          syncJobId: null,
          userId: current.userId,
        };
      }
      if (
        expiryGuard !== undefined &&
        (current.expiresAt === null ||
          current.expiresAt.getTime() !== expiryGuard.expectedExpiresAt.getTime() ||
          current.expiresAt.getTime() >= expiryGuard.cutoff.getTime() ||
          current.remnawaveId !== expiryGuard.expectedRemnawaveId)
      ) {
        return {
          committed: false,
          syncJobId: null,
          userId: current.userId,
        };
      }
      // What a subscription that is going away owes the term model — its live
      // add-ons reversed, its terms closed, its projection DELETED, its open
      // device plans superseded — through the one helper every deletion path
      // shares (user deletion and the boundary sweep's retirement call it too).
      await retireDurableRowsInTransaction(
        tx,
        { entitlements: this.addOnEntitlementService, terms: this.subscriptionTermService },
        {
          subscriptionId: subscription.id,
          correlationId: options.correlationId,
          reason: 'SUBSCRIPTION_DELETED',
        },
      );

      const supersededAt = new Date();
      await tx.profileSyncJob.updateMany({
        where: {
          subscriptionId: subscription.id,
          action: { not: SyncAction.DELETE },
          status: { in: [SyncJobStatus.PENDING, SyncJobStatus.RUNNING, SyncJobStatus.FAILED] },
          supersededAt: null,
        },
        data: { supersededAt },
      });

      let createdJobId: string | null = null;
      // NOT a bare `else`. Most rows that reach here with a null id never had a
      // profile, and warning about those would bury the ones that did — so the
      // question asked is the narrow one {@link orphanRiskOf} defines.
      const orphanedPanelUsername = orphanRiskOf(current) ? current.remnawavePanelUsername : null;
      // THE SECOND PROFILE OF A SUBSCRIPTION OF TWO PARTS GOES BY THE SAME JOB:
      // its worker removes the second profile right after the first
      // (`SecondProfileSyncService.remove`). So a row whose first profile is no
      // longer linked but whose second one is still gets a job — this service
      // never calls the panel, a DELETED row is never synced again, and without
      // the job that profile would keep serving for a subscription nobody is
      // billed for. The job then names no first profile, which the worker
      // reports and survives before it reaches the second.
      const secondProfileOnly =
        current.remnawaveId === null && secondPanelProfileRef(current) !== null;
      if (current.remnawaveId !== null || secondProfileOnly) {
        const job = await tx.profileSyncJob.create({
          data: {
            subscriptionId: subscription.id,
            action: SyncAction.DELETE,
            status: SyncJobStatus.PENDING,
            // The WHOLE panel identity travels in the payload, not just the id.
            //
            // This job outlives the row it was built from. By the time the
            // worker runs, the subscription may have been retired and its
            // identity columns cleared, or re-provisioned onto a DIFFERENT
            // panel profile — so a worker that re-read the row would either
            // find nothing to address the doomed profile with, or address the
            // live replacement and delete that instead. The three fields are
            // captured together, under the same `FOR UPDATE`, so they can only
            // ever describe one profile: the one that existed when the operator
            // (or the sweep) asked for it to go.
            payload: {
              source: options.source,
              targetRemnawaveId: current.remnawaveId,
              targetRemnawavePanelId: current.remnawavePanelId ?? null,
              targetRemnawavePanelUsername: current.remnawavePanelUsername ?? null,
            } as Prisma.InputJsonObject,
          },
          select: { id: true },
        });
        createdJobId = job.id;
      }
      await tx.subscription.update({
        where: { id: subscription.id },
        data: { status: SubscriptionStatus.DELETED },
      });
      return {
        committed: true,
        syncJobId: createdJobId,
        userId: current.userId,
        orphanedPanelUsername,
        planSnapshot: current.planSnapshot,
      };
    });

    if (!outcome.committed) {
      return outcome;
    }

    this.publishDeletedEvent(
      subscription.id,
      outcome.userId,
      options.source,
      outcome.planSnapshot,
      options.adminId ?? null,
    );
    this.publishOrphanRiskEvent(subscription.id, outcome, options.source);

    if (outcome.syncJobId !== null) {
      try {
        await this.profileSyncQueueService.enqueue(outcome.syncJobId);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : 'Unknown error';
        this.logger.error(
          `Profile sync DELETE job ${outcome.syncJobId} was committed but could not be enqueued; ` +
            `the pending-job sweep will retry it: ${message}`,
        );
      }
    }
    return outcome;
  }

  /**
   * True when this row's stored identity names nobody on a supported panel
   * (`isStalePanelIdentity`: not a decimal), so the panel-side deletion must not
   * be armed. It reads no panel version, so no reading of one can loosen it.
   *
   * ASKED ONLY OF A ROW THAT NAMES A PROFILE. A null `remnawaveId` never
   * reaches the `SyncAction.DELETE` branch below, so there is no deletion to
   * refuse.
   */
  private panelLinkIsStale(
    subscription: DeletableSubscription,
    options: LifecycleDeleteOptions,
  ): boolean {
    const remnawaveId = subscription.remnawaveId;
    if (remnawaveId === null || !isStalePanelIdentity(remnawaveId)) {
      return false;
    }
    this.publishStalePanelLinkRefusal(subscription, remnawaveId, options.source);
    return true;
  }

  /**
   * Says out loud that a delete was refused, and why.
   *
   * THE LOG LINE IS UNCONDITIONAL; THE SYSTEM EVENT IS NOT. An event is
   * delivered onward (audit log, and Telegram when the operator has wired it
   * up), and the expired-profile sweep runs every thirty minutes over a
   * population that stays refused until somebody repairs it — so emitting one
   * per row per sweep would page the operator forty-eight times a day about a
   * row they already know about, which is how an alert stops being read. The
   * same trade is already made, for the same reason, by
   * `ExpiredProfileCleanupService.softDeleteDetachedExpired`, which reports its
   * skipped population once per sweep with a count instead of once per row.
   *
   * An OPERATOR-driven refusal is the opposite case: it happens because a human
   * just pressed delete, it is rare, and the event puts the incident on record
   * beside the list the refusal sends them to.
   */
  private publishStalePanelLinkRefusal(
    subscription: DeletableSubscription,
    remnawaveId: string,
    source: LifecycleDeleteOptions['source'],
  ): void {
    const message =
      `Refused the Remnawave deletion for subscription ${subscription.id}: its stored identity ` +
      `'${remnawaveId}' is not a 3.x numeric id (a 2.x uuid, or imported junk), so it names no ` +
      'profile on a supported panel — deleting would remove whatever the address fallback ' +
      'resolves to, which on an unrepaired duplicate pair is a live customer. Nothing was ' +
      'written. Link the subscription to its numeric id (the automatic link check does it when ' +
      `it can prove the owner; the rest are listed in ${UNLINKED_SUBSCRIPTIONS_PATH}), then ` +
      'delete again.';
    this.logger.warn(message);
    if (source === 'EXPIRED_PROFILE_CLEANUP' || this.systemEventsService === undefined) {
      return;
    }
    try {
      this.systemEventsService.warn(
        EVENT_TYPES.SYSTEM_REMNAWAVE_SYNC,
        'SYSTEM',
        'Subscription deletion refused: the stored panel link is stale',
        {
          subscriptionId: subscription.id,
          userId: subscription.userId || null,
          remnawaveId,
          source,
          code: SUBSCRIPTION_DELETE_STALE_PANEL_LINK_CODE,
          // The card prints no message; the remedy is its note.
          note:
            'У подписки сохранён нечисловой идентификатор Remnawave (такие выдавала панель 2.x), ' +
            'поэтому не удалены ни профиль в Remnawave, ни подписка. Автоматическая проверка ' +
            'привязки сама привязывает такие подписки, когда ' +
            `может доказать владельца; остальные — в ${UNLINKED_SUBSCRIPTIONS_PATH}, кнопка ` +
            '«Привязать профиль». После привязки удалите подписку ещё раз.',
        },
      );
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Could not publish the stale-panel-link refusal for subscription ${subscription.id}: ${detail}`,
      );
    }
  }

  /**
   * Says out loud that a subscription was retired with a live panel profile
   * still behind it.
   *
   * This is the one outcome of the `remnawaveId !== null` branch above that
   * nothing downstream can notice on its own. The row is now `DELETED`, so it
   * is out of the cabinet, out of every sweep, and — because
   * `PanelLinkReconciliationService` skips `DELETED` rows — out of reach of the
   * only repair that could have named the profile again. The profile keeps
   * serving traffic for a customer who is no longer being billed, and the
   * previous behaviour was to say nothing at all: `deleteSubscription` simply
   * did not enter the branch, and returned `syncJobId: null` exactly as it does
   * for the ordinary never-provisioned row.
   *
   * WARNING, not ERROR: nothing is broken in rezeis and the deletion itself is
   * correct and final. What is needed is a human going to the panel with the
   * username below.
   */
  private publishOrphanRiskEvent(
    subscriptionId: string,
    outcome: LifecycleDeleteOutcome,
    source: LifecycleDeleteOptions['source'],
  ): void {
    const panelUsername = outcome.orphanedPanelUsername ?? null;
    if (panelUsername === null) {
      return;
    }
    const message =
      `Subscription ${subscriptionId} was retired without a Remnawave revocation: its panel ` +
      `link was lost, so the profile '${panelUsername}' is still live on the panel and nothing ` +
      'points at it any more. Delete it by hand.';
    this.logger.warn(message);
    if (this.systemEventsService === undefined) {
      return;
    }
    try {
      this.systemEventsService.warn(
        EVENT_TYPES.SYSTEM_REMNAWAVE_SYNC,
        'SYSTEM',
        'Subscription deleted with an orphaned Remnawave profile',
        {
          subscriptionId,
          userId: outcome.userId,
          panelUsername,
          source,
          // The operator card prints no message; the instruction is its note.
          note: 'Подписка удалена, а её профиль на панели остался и работает без оплаты — удалите его в Remnawave вручную.',
        },
      );
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Could not publish the orphaned-profile warning for subscription ${subscriptionId}: ${detail}`,
      );
    }
  }

  private publishDeletedEvent(
    subscriptionId: string,
    userId: string | null,
    source: LifecycleDeleteOptions['source'],
    planSnapshot: unknown,
    adminId: string | null,
  ): void {
    if (userId === null || this.systemEventsService === undefined) {
      return;
    }
    try {
      // `emit` rather than `info`, for one field: `info` cannot carry an
      // `adminId`, and without it the card has no way to name the operator.
      this.systemEventsService.emit({
        type: EVENT_TYPES.SUBSCRIPTION_DELETED,
        category: 'SUBSCRIPTION',
        severity: 'INFO',
        message: 'Subscription deleted',
        adminId,
        metadata: { subscriptionId, userId, source, ...planNamesMetadata([planSnapshot]) },
      });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Subscription ${subscriptionId} was deleted but its realtime event could not be published: ${message}`,
      );
    }
  }

  private async resolveUserId(input: SubscriptionDeleteInput): Promise<string> {
    if (typeof input.userId === 'string' && input.userId.length > 0) {
      return input.userId;
    }
    if (typeof input.telegramId === 'string' && input.telegramId.length > 0) {
      const user = await this.prismaService.user.findFirst({
        where: { telegramId: BigInt(input.telegramId) },
        select: { id: true },
      });
      if (user === null) {
        throw new NotFoundException('User not found');
      }
      return user.id;
    }
    throw new NotFoundException('A userId or telegramId is required');
  }
}

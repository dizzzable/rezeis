import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import {
  Currency,
  ImportStatus,
  Locale,
  PaymentGatewayType,
  Prisma,
  PurchaseChannel,
  PurchaseType,
  ReferralInviteSource,
  ReferralRewardType,
  SubscriptionStatus,
  TransactionStatus,
  TrialClaimSource,
} from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { withAutopayGraceKept } from '../../autopay-grace/autopay-grace.util';
import { RemnawaveApiService } from '../../remnawave/services/remnawave-api.service';
import {
  finishTermModelReadback,
  judgePanelRowReadback,
  TERM_MODEL_MARKER_SELECT,
  withoutWithheldReadbackFields,
} from '../../remnawave/services/term-model-readback';
import {
  lockTrialClaimUser,
  recordConsumedLegacyTrialAvailability,
  recordConsumedTrialSubscription,
} from '../../subscriptions/services/trial-claim-ledger.util';
import { ImportSummary } from '../interfaces/import-summary.interface';
import { loadSecondProfileIndex } from '../../profile-sync/second-profile-ownership.util';
import { panelProfileClaims } from './remnawave-importer.service';
import {
  buildPanelLookup,
  isLivePanelStatus,
  namesSecondProfile,
  overlaidProfileFactsColumns,
  panelSubscriptionState,
  reconcileMissingPanelStatus,
  resolvePanelProfile,
  stampOverlaidProfileFacts,
  type PanelAbsenceProbe,
  type PanelLookup,
} from '../utils/remnawave-overlay.util';
import {
  decidePanelRelationship,
  panelRelationshipReport,
  type PanelIdentitySample,
  type PanelRelationship,
  type PanelWriteOutcome,
} from '../utils/panel-relationship.util';
import { reimportPlanSnapshot } from '../utils/reimport-plan-snapshot.util';
import {
  RemnashopPlan,
  RemnashopPlanDuration,
  RemnashopPlanPrice,
} from '../utils/remnashop-backup-parser';

/**
 * Shape of a remnashop user record as exported from the remnashop PostgreSQL DB.
 * Matches the `users` table joined with `subscriptions`.
 */
export interface RemnashopUser {
  /** Auto-increment PK from remnashop */
  readonly id: number;
  /** Telegram user ID */
  readonly telegram_id: number;
  /** Telegram @username */
  readonly username: string | null;
  /** Personal referral code */
  readonly referral_code: string | null;
  /** Display name */
  readonly name: string | null;
  /** Role enum: USER=1, PREVIEW=2, ADMIN=3, DEV=4, OWNER=5, SYSTEM=6 */
  readonly role: number;
  /** Locale code (e.g. 'EN', 'RU') */
  readonly language: string | null;
  /** Personal discount percent */
  readonly personal_discount: number;
  /** Purchase discount percent */
  readonly purchase_discount: number;
  /** Loyalty/referral points */
  readonly points: number;
  /** Admin-blocked flag */
  readonly is_blocked: boolean;
  /** User blocked the bot */
  readonly is_bot_blocked: boolean;
  /** Rules acceptance flag */
  readonly is_rules_accepted: boolean;
  /** Whether trial is available */
  readonly is_trial_available: boolean;
  /** ISO timestamp */
  readonly created_at: string;
  /** ISO timestamp */
  readonly updated_at: string;
}

/**
 * Shape of a remnashop subscription record.
 */
export interface RemnashopSubscription {
  /** Auto-increment PK */
  readonly id: number;
  /** Remnawave user UUID */
  readonly user_remna_id: string | null;
  /** Owner's telegram_id */
  readonly user_telegram_id: number;
  /** Status: ACTIVE, DISABLED, LIMITED, EXPIRED, DELETED */
  readonly status: string;
  /** Trial subscription flag */
  readonly is_trial: boolean;
  /** Traffic limit (bytes or GB depending on version) */
  readonly traffic_limit: number;
  /** Max devices */
  readonly device_limit: number;
  /** Traffic limit strategy: NO_RESET, DAY, WEEK, MONTH, YEAR */
  readonly traffic_limit_strategy: string | null;
  /** Optional tag */
  readonly tag: string | null;
  /** Remnawave inbound squad UUIDs */
  readonly internal_squads: string[];
  /** External squad UUID */
  readonly external_squad: string | null;
  /** Expiration timestamp (ISO) */
  readonly expire_at: string | null;
  /** Subscription connect URL */
  readonly url: string | null;
  /** Frozen plan data at purchase time */
  readonly plan_snapshot: Record<string, unknown> | null;
  /** ISO timestamp */
  readonly created_at: string;
}

/** Historical checkout row. It is imported as an audit-only transaction. */
export interface RemnashopTransaction {
  readonly id: number;
  readonly payment_id: string | null;
  readonly user_telegram_id: number;
  readonly status: string;
  readonly is_test: boolean;
  readonly purchase_type: string;
  readonly gateway_type: string;
  readonly pricing: Record<string, unknown> | null;
  readonly currency: string;
  readonly plan_snapshot: Record<string, unknown> | null;
  readonly created_at: string;
}

/** Direct referral edge from the RemnaShop bot database. */
export interface RemnashopReferral {
  readonly id: number;
  readonly referrer_telegram_id: number;
  readonly referred_telegram_id: number;
  readonly level: string;
  readonly created_at: string;
}

/** Historical referral reward. Creating it must never credit points again. */
export interface RemnashopReferralReward {
  readonly id: number;
  readonly referral_id: number;
  readonly user_telegram_id: number;
  readonly type: string;
  readonly amount: number;
  readonly is_issued: boolean;
  readonly created_at: string;
}

/** Counts of intentionally excluded secret-bearing or runtime-only donor data. */
export interface RemnashopExcludedDataSummary {
  readonly settings: number;
  readonly paymentGateways: number;
  readonly broadcasts: number;
  readonly broadcastMessages: number;
}

interface RunInput {
  readonly mode: 'import' | 'sync';
  readonly createdBy: string | null;
  /** Pre-allocated `ImportRecord.id` to update instead of creating new. */
  readonly importRecordId?: string | null;
  readonly users: readonly RemnashopUser[];
  readonly subscriptions: readonly RemnashopSubscription[];
  readonly transactions?: readonly RemnashopTransaction[];
  readonly referrals?: readonly RemnashopReferral[];
  readonly referralRewards?: readonly RemnashopReferralReward[];
  readonly excludedData?: RemnashopExcludedDataSummary;
  /** See remnashop-backup-parser.ts for shape. */
  readonly plans?: readonly RemnashopPlan[];
  readonly planDurations?: readonly RemnashopPlanDuration[];
  readonly planPrices?: readonly RemnashopPlanPrice[];
}

/**
 * Importer for remnashop (Python/SQLAlchemy) data.
 *
 * Expects two JSON arrays: users + subscriptions (exported from remnashop's
 * PostgreSQL database).
 *
 * Matching priority:
 *   1. telegram_id → match by telegramId
 *   2. No match → create new User (import mode only)
 *
 * After matching/creating a User:
 *   - Creates or updates Subscriptions linked by user_remna_id (Remnawave UUID)
 */
@Injectable()
export class RemnashopImporterService {
  private readonly logger = new Logger(RemnashopImporterService.name);

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly remnawaveApiService: RemnawaveApiService,
  ) {}

  public async run(input: RunInput): Promise<ImportSummary> {
    const {
      users,
      subscriptions,
      transactions = [],
      referrals = [],
      referralRewards = [],
      excludedData,
      mode,
      createdBy,
      importRecordId,
      plans,
      planDurations,
      planPrices,
    } = input;

    if (!users || users.length === 0) {
      throw new BadRequestException('No user records provided');
    }

    // Index subscriptions by telegram_id for fast lookup
    const subsByTelegramId = new Map<number, RemnashopSubscription[]>();
    for (const sub of subscriptions ?? []) {
      const existing = subsByTelegramId.get(sub.user_telegram_id) ?? [];
      existing.push(sub);
      subsByTelegramId.set(sub.user_telegram_id, existing);
    }

    const transactionsByTelegramId = new Map<number, RemnashopTransaction[]>();
    for (const transaction of transactions) {
      const existing = transactionsByTelegramId.get(transaction.user_telegram_id) ?? [];
      existing.push(transaction);
      transactionsByTelegramId.set(transaction.user_telegram_id, existing);
    }

    // Live Remnawave snapshot for the read-only cross-check (scales past the
    // bulk ceiling via per-UUID fallback; fail-soft to backup if unreachable —
    // which now includes a read the adapter could not vouch for, so a lossy
    // bulk read can no longer masquerade as "these profiles are gone").
    const panelLookup = await buildPanelLookup(
      () => this.remnawaveApiService.strictGetAllPanelUsers(),
      // The second profiles of this install's subscriptions of two parts: a
      // backup row is never linked to one (`namesSecondProfile`).
      () => loadSecondProfileIndex(this.prismaService),
    );

    // …and only if it is the panel these customers were actually on. On a
    // different installation the backup's identifiers name no profile here, the
    // overlay below reads that as "the panel proves it is gone", and every live
    // subscription in the file is written EXPIRED on a run that reports
    // success. Decided once — see `panel-relationship.util`.
    const panelVerdict = await decidePanelRelationship({
      samples: (subscriptions ?? []).reduce<PanelIdentitySample[]>((acc, row) => {
        if (row.user_remna_id) {
          acc.push({
            anchor: row.user_remna_id,
            telegramId: row.user_telegram_id > 0 ? row.user_telegram_id : null,
          });
        }
        return acc;
      }, []),
      lookup: panelLookup,
      resolve: (anchor) =>
        resolvePanelProfile(
          anchor,
          panelLookup,
          (uuid) => this.remnawaveApiService.getPanelUser(uuid),
          this.panelAbsenceProbe(),
        ),
    });
    this.logger.log(
      `Remnashop import: panel relationship = ${panelVerdict.relationship} (${panelVerdict.reason})`,
    );
    /** Subscriptions left unlinked on purpose, for the sync to provision. */
    let panelProfilesToCreate = 0;

    const errors: string[] = [];
    let created = 0;
    let updated = 0;
    let skipped = 0;
    let subscriptionsCreated = 0;
    let subscriptionsUpdated = 0;
    let transactionsCreated = 0;
    let transactionsExisting = 0;
    let transactionsSkipped = 0;
    const createdUserIds: string[] = [];
    const userIdsByTelegramId = new Map<number, string>();
    const conflictCounts = {
      missingStableIdentity: 0,
      subscriptionOwnerMismatch: 0,
      panelOwnerMismatch: 0,
      nonDirectReferral: 0,
      referralConflict: 0,
      partnerAttribution: 0,
      referralRewardSkipped: 0,
    };

    for (const remnashopUser of users) {
      try {
        const user = await this.matchOrCreateUser(remnashopUser, mode);
        if (user === null) {
          skipped += 1;
          conflictCounts.missingStableIdentity += 1;
          continue;
        }
        const userId = user.id;
        userIdsByTelegramId.set(remnashopUser.telegram_id, userId);

        if (user.created) {
          created += 1;
          createdUserIds.push(userId);
        } else {
          updated += 1;
        }

        // Sync subscriptions for this user
        const userSubs = subsByTelegramId.get(remnashopUser.telegram_id) ?? [];
        for (const sub of userSubs) {
          const subResult = await this.syncSubscription(
            userId,
            remnashopUser.telegram_id,
            sub,
            panelLookup,
            panelVerdict.relationship,
            importRecordId ?? null,
          );
          const outcome = subResult.outcome;
          if (outcome === 'created') subscriptionsCreated += 1;
          if (outcome === 'updated') subscriptionsUpdated += 1;
          if (outcome === 'owner-mismatch') conflictCounts.subscriptionOwnerMismatch += 1;
          if (outcome === 'panel-owner-mismatch') conflictCounts.panelOwnerMismatch += 1;
          if (subResult.leftUnlinked) panelProfilesToCreate += 1;
        }

        if (remnashopUser.is_trial_available === false) {
          await this.prismaService.$transaction(async (tx) => {
            await lockTrialClaimUser(tx, userId);
            await recordConsumedLegacyTrialAvailability(tx, {
              userId,
              consumedAt: this.parseOptionalDate(remnashopUser.created_at) ?? new Date(),
            });
          });
        }

        // Historical rows are imported for audit only: no checkout, payment
        // provider or subscription fulfillment code is invoked here.
        const userTransactions = transactionsByTelegramId.get(remnashopUser.telegram_id) ?? [];
        for (const transaction of userTransactions) {
          const outcome = await this.importTransaction(userId, transaction);
          if (outcome === 'created') transactionsCreated += 1;
          else if (outcome === 'existing') transactionsExisting += 1;
          else transactionsSkipped += 1;
        }
      } catch (err) {
        const message = `source user ${remnashopUser.id}: ${(err as Error).message}`;
        if (errors.length < 50) errors.push(message);
        this.logger.warn(`remnashop importer row failed: ${message}`);
      }
    }

    let referralResult = { created: 0, existing: 0, rewardsCreated: 0, rewardsExisting: 0 };
    try {
      referralResult = await this.importReferrals({
        referrals,
        referralRewards,
        userIdsByTelegramId,
        conflictCounts,
      });
    } catch (error) {
      const message = `referral history failed: ${(error as Error).message}`;
      if (errors.length < 50) errors.push(message);
      this.logger.error(`remnashop import ${message}`);
    }

    const finalStatus = errors.length === 0 ? ImportStatus.COMMITTED : ImportStatus.FAILED;
    const resultPayload: Prisma.InputJsonValue = {
      mode,
      fetched: users.length,
      created,
      updated,
      skipped,
      subscriptionsCreated,
      subscriptionsUpdated,
      transactionsProcessed: transactions.length,
      transactionsCreated,
      transactionsExisting,
      transactionsSkipped,
      referralsProcessed: referrals.length,
      referralsCreated: referralResult.created,
      referralsExisting: referralResult.existing,
      referralRewardsProcessed: referralRewards.length,
      referralRewardsCreated: referralResult.rewardsCreated,
      referralRewardsExisting: referralResult.rewardsExisting,
      // Which panel these customers turned out to be on. Surfaced rather than
      // logged: on a `different` verdict every migrated subscription gets a NEW
      // connection link, and the operator has to hear that from the import.
      panelRelationship: panelRelationshipReport(panelVerdict, panelProfilesToCreate),
      conflictCounts,
      excludedData: JSON.parse(
        JSON.stringify(
          excludedData ?? {
            settings: 0,
            paymentGateways: 0,
            broadcasts: 0,
            broadcastMessages: 0,
          },
        ),
      ) as Prisma.InputJsonValue,
      errors,
      // We never claim to undo history written onto matched local users: their
      // pre-import state is unknown, so rollback must fail closed for that run.
      rollback: { createdUserIds, hasMatchedWrites: updated > 0 },
      // Catalog snapshot — see altshop-importer.service.ts.
      catalog: JSON.parse(
        JSON.stringify({
          plans: plans ?? [],
          planDurations: planDurations ?? [],
          planPrices: planPrices ?? [],
        }),
      ),
    };
    const errorMessage = errors.length === 0 ? null : errors.slice(0, 5).join('; ');

    // See remnawave-importer.service.ts for rationale: when a pre-allocated
    // ImportRecord exists (queue producer made one), update it instead of
    // creating a parallel row that the SPA cannot find.
    const importRecord = importRecordId
      ? await this.prismaService.importRecord.update({
          where: { id: importRecordId },
          data: {
            status: finalStatus,
            recordsTotal: users.length,
            recordsOk: created + updated,
            recordsFailed: errors.length,
            result: resultPayload,
            errorMessage,
            committedAt: new Date(),
          },
        })
      : await this.prismaService.importRecord.create({
          data: {
            filename: `remnashop-${mode}-${new Date().toISOString()}.json`,
            sourceType: 'remnashop',
            status: finalStatus,
            recordsTotal: users.length,
            recordsOk: created + updated,
            recordsFailed: errors.length,
            result: resultPayload,
            errorMessage,
            createdBy,
            committedAt: new Date(),
          },
        });

    return {
      importRecordId: importRecord.id,
      fetched: users.length,
      created,
      updated,
      skipped,
      subscriptionsCreated,
      subscriptionsUpdated,
      errors,
    };
  }

  // ── User matching ─────────────────────────────────────────────────────────

  private async matchOrCreateUser(
    remnashopUser: RemnashopUser,
    mode: 'import' | 'sync',
  ): Promise<{ id: string; created: boolean } | null> {
    // The donor auto-increment id is not a safe cross-system identity. A
    // missing Telegram id would create a duplicate on every retry.
    if (!Number.isSafeInteger(remnashopUser.telegram_id) || remnashopUser.telegram_id <= 0) {
      return null;
    }

    const user = await this.prismaService.user.findUnique({
      where: { telegramId: BigInt(remnashopUser.telegram_id) },
      select: { id: true },
    });
    if (user) {
      await this.updateUserFields(user.id, remnashopUser);
      return { id: user.id, created: false };
    }

    // No match — create (import mode only)
    if (mode === 'sync') {
      return null;
    }

    const newUser = await this.prismaService.user.create({
      data: {
        telegramId: BigInt(remnashopUser.telegram_id),
        username: remnashopUser.username || null,
        name: remnashopUser.name || remnashopUser.username || `remnashop-${remnashopUser.id}`,
        language: this.mapLocale(remnashopUser.language),
        personalDiscount: remnashopUser.personal_discount,
        purchaseDiscount: remnashopUser.purchase_discount,
        // Matched accounts retain their current balance. Fresh accounts start
        // with legacy points; imported reward rows are audit-only.
        points: Math.max(0, remnashopUser.points),
        isBlocked: remnashopUser.is_blocked,
        isBotBlocked: remnashopUser.is_bot_blocked,
        isRulesAccepted: remnashopUser.is_rules_accepted,
      },
    });
    return { id: newUser.id, created: true };
  }

  private async updateUserFields(userId: string, remnashopUser: RemnashopUser): Promise<void> {
    const data: Prisma.UserUpdateInput = {};
    if (remnashopUser.username) data.username = remnashopUser.username;
    if (remnashopUser.name) data.name = remnashopUser.name;
    if (remnashopUser.personal_discount > 0)
      data.personalDiscount = remnashopUser.personal_discount;
    if (remnashopUser.purchase_discount > 0)
      data.purchaseDiscount = remnashopUser.purchase_discount;
    data.isBlocked = remnashopUser.is_blocked;
    data.isBotBlocked = remnashopUser.is_bot_blocked;
    if (Object.keys(data).length > 0) {
      await this.prismaService.user.update({ where: { id: userId }, data });
    }
  }

  // ── Subscription sync ─────────────────────────────────────────────────────

  /**
   * The strict half of a per-UUID miss confirmation (see
   * {@link resolvePanelProfile}). `strictGetPanelUserExpiry` rather than
   * `strictGetPanelUser`: all we need from it is 404-vs-everything-else, and
   * the wide parser fails closed on nine fields this importer never reads
   * (`tag` shape, squad encoding, `trafficLimitStrategy`), so one unrelated
   * contract drift would turn EVERY confirmation into `invalidContract` and
   * quietly switch off the expiry half of the overlay for whole runs.
   */
  private panelAbsenceProbe(): PanelAbsenceProbe {
    return {
      confirmAbsence: (uuid) => this.remnawaveApiService.strictGetPanelUserExpiry(uuid),
      onUnconfirmed: (uuid, reason) =>
        this.logger.warn(
          `Remnashop import: panel state for ${uuid} is unconfirmed (${reason}) — keeping the backup value instead of expiring it`,
        ),
    };
  }

  private async syncSubscription(
    userId: string,
    expectedTelegramId: number,
    sub: RemnashopSubscription,
    panelLookup: PanelLookup,
    panelRelationship: PanelRelationship,
    importRecordId: string | null,
  ): Promise<
    PanelWriteOutcome<'created' | 'updated' | 'skipped' | 'owner-mismatch' | 'panel-owner-mismatch'>
  > {
    /** The run proved these identities are not this panel's. */
    const foreignPanel = panelRelationship === 'different';
    // If subscription has a Remnawave UUID, use it as the unique key
    if (sub.user_remna_id) {
      // …except on a FOREIGN panel, where that identifier names no profile here
      // and so is not a key at all. The durable one across re-runs is the stamp
      // this importer itself wrote: without it a second import finds nothing
      // and mints a duplicate subscription for every customer, with a duplicate
      // panel profile behind it once the sync runs.
      // With what `judgePanelRowReadback` needs below: a row in the term model
      // takes the panel overlay by the rule every Remnawave read-back shares.
      const existingSelect = {
        id: true,
        userId: true,
        planSnapshot: true,
        remnawaveId: true,
        trafficLimit: true,
        deviceLimit: true,
        // The row's own end, which a stated AUTOPAY GRACE must not move
        // (`autopay-grace.util.ts`).
        expiresAt: true,
        ...TERM_MODEL_MARKER_SELECT,
      } as const;
      const existing = foreignPanel
        ? await this.prismaService.subscription.findFirst({
            where: { userId, planSnapshot: { path: ['sourceSubscriptionId'], equals: sub.id } },
            select: existingSelect,
          })
        : await this.prismaService.subscription.findFirst({
            where: { remnawaveId: sub.user_remna_id },
            select: existingSelect,
          });

      // Remnawave is the truth: if the panel still has this profile, overlay
      // its FRESH state (active subscriptions become accurate). If it's gone,
      // keep the backup's own (stale) state as-is — the user re-buys via bot.
      //
      // A foreign panel is asked nothing: every answer it could give is about
      // somebody else's profile, and the one this reads — "no such user" —
      // becomes EXPIRED written over a paying customer. A row a previous run
      // already migrated carries the id the sync wrote back when it created the
      // profile, and THAT id is this panel's.
      const linkedHere = existing?.remnawaveId ?? null;
      const panelAnchor = foreignPanel ? linkedHere : sub.user_remna_id;
      const { panel, known } =
        panelAnchor === null
          ? { panel: null, known: false }
          : await resolvePanelProfile(
              panelAnchor,
              panelLookup,
              (uuid) => this.remnawaveApiService.getPanelUser(uuid),
              this.panelAbsenceProbe(),
            );
      // The second profile of a subscription of two parts here is never a
      // backup row's profile (`namesSecondProfile`). It carries no Telegram
      // id, so the owner check below would let it through.
      if (namesSecondProfile(panelLookup, panelAnchor, panel)) {
        return { outcome: 'panel-owner-mismatch', leftUnlinked: false };
      }
      // A donor backup is only a snapshot. It cannot authorize a transfer of a
      // live profile or overwrite an existing local ownership relation.
      if (panel && panel.telegramId !== null && panel.telegramId !== expectedTelegramId) {
        return { outcome: 'panel-owner-mismatch', leftUnlinked: false };
      }
      if (existing && existing.userId !== userId) {
        return { outcome: 'owner-mismatch', leftUnlinked: false };
      }
      const fresh = panel ? panelSubscriptionState(panel) : null;
      const status = fresh
        ? fresh.status
        : reconcileMissingPanelStatus(known, this.mapStatus(sub.status));
      const expiresAt = fresh ? fresh.expiresAt : this.parseOptionalDate(sub.expire_at);
      const trafficLimit = fresh
        ? fresh.trafficLimit
        : sub.traffic_limit > 0
          ? sub.traffic_limit
          : null;
      const deviceLimit = fresh ? fresh.deviceLimit : sub.device_limit;
      // Squad uuids and the connection link belong to the panel that issued
      // them. On a DIFFERENT panel the uuids name nothing, so pushing them
      // would fail the profile CREATE outright, and the link is a dead address
      // the customer would be shown as though it worked — a new row starts
      // empty and "Назначить план всем" plus the sync fill both in. An UPDATE
      // on a foreign panel writes neither, because by then the columns hold
      // what this panel itself reported and a re-import must not wipe a working
      // link.
      const panelOwned = fresh
        ? {
            internalSquads: fresh.internalSquads,
            externalSquad: fresh.externalSquad,
            configUrl: fresh.configUrl,
          }
        : foreignPanel
          ? { internalSquads: [], externalSquad: null, configUrl: null }
          : {
              internalSquads: sub.internal_squads ?? [],
              externalSquad: sub.external_squad ?? null,
              configUrl: sub.url || null,
            };

      const subscriptionData: Prisma.SubscriptionUpdateInput = {
        status,
        isTrial: sub.is_trial,
        trafficLimit,
        deviceLimit,
        expiresAt,
        planSnapshot: this.buildSubscriptionPlanSnapshot(sub, importRecordId, existing?.planSnapshot),
        ...(foreignPanel && !fresh ? {} : panelOwned),
      };

      if (existing) {
        // In the term model the overlaid limits are not taken, nor the overlaid
        // expiry when the panel's own push is newer than the read; everything
        // else, and every row outside the model, is written as before.
        const verdict = await judgePanelRowReadback(this.prismaService, {
          existing,
          panel,
          readAt: panelLookup.readAt,
          claims: panel === null ? [] : panelProfileClaims(panel),
        });
        const data =
          verdict === null
            ? withAutopayGraceKept(subscriptionData, existing.expiresAt, panelLookup.readAt)
            : withoutWithheldReadbackFields(subscriptionData, verdict);
        if (sub.is_trial) {
          await this.prismaService.$transaction(async (tx) => {
            await lockTrialClaimUser(tx, userId);
            await tx.subscription.update({
              where: { id: existing.id },
              data,
            });
            await recordConsumedTrialSubscription(tx, {
              userId,
              planId: null,
              subscriptionId: existing.id,
              source: TrialClaimSource.LEGACY,
              consumedAt: this.parseOptionalDate(sub.created_at) ?? new Date(),
            });
          });
        } else {
          await this.prismaService.subscription.update({
            where: { id: existing.id },
            data,
          });
        }
        // The profile's `createdAt` and `lastTrafficResetAt`, from the user the
        // overlay read — whatever the read-back rule took of the rest.
        await stampOverlaidProfileFacts(this.prismaService, existing.id, panel, (message) => this.logger.warn(message));
        if (verdict !== null) {
          await finishTermModelReadback(this.prismaService, verdict, {
            subscriptionId: existing.id,
            profile: panelAnchor ?? existing.id,
            source: 'Remnashop import',
            logger: this.logger,
          });
        }
        return { outcome: 'updated', leftUnlinked: foreignPanel && linkedHere === null };
      }

      const createData: Prisma.SubscriptionCreateInput = {
          user: { connect: { id: userId } },
          // Left NULL on a foreign panel, and that is the whole mechanism:
          // `enqueuePostImportSync` reads an unlinked subscription as
          // `SyncAction.CREATE`, so the operator's "синхронизировать с панелью"
          // provisions a fresh profile instead of updating one that is not
          // there.
          remnawaveId: foreignPanel ? null : sub.user_remna_id,
          status,
          isTrial: sub.is_trial,
          trafficLimit,
          deviceLimit,
          expiresAt,
          startedAt: this.parseOptionalDate(sub.created_at) ?? new Date(),
          planSnapshot: this.buildSubscriptionPlanSnapshot(sub, importRecordId),
          ...panelOwned,
          // A new row has no earlier fact to keep (none on a foreign panel,
          // whose answer the overlay never reads).
          ...overlaidProfileFactsColumns(panel),
      };
      const newSub = sub.is_trial
        ? await this.prismaService.$transaction(async (tx) => {
            await lockTrialClaimUser(tx, userId);
            const created = await tx.subscription.create({ data: createData });
            await recordConsumedTrialSubscription(tx, {
              userId,
              planId: null,
              subscriptionId: created.id,
              source: TrialClaimSource.LEGACY,
              consumedAt: this.parseOptionalDate(sub.created_at) ?? new Date(),
            });
            return created;
          })
        : await this.prismaService.subscription.create({ data: createData });

      // No ProfileSyncJob: import is READ-ONLY toward Remnawave (the truth) —
      // it never pushes the backup's possibly-stale state back, and gone/expired
      // profiles are not re-provisioned (the user re-buys via the bot).

      // Set as current subscription if user doesn't have one
      const user = await this.prismaService.user.findUnique({
        where: { id: userId },
        select: { currentSubscriptionId: true },
      });
      if (!user?.currentSubscriptionId && isLivePanelStatus(status)) {
        await this.prismaService.user.update({
          where: { id: userId },
          data: { currentSubscriptionId: newSub.id },
        });
      }

      return { outcome: 'created', leftUnlinked: foreignPanel };
    }

    return { outcome: 'skipped', leftUnlinked: false };
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  private async importTransaction(
    userId: string,
    transaction: RemnashopTransaction,
  ): Promise<'created' | 'existing' | 'skipped'> {
    if (!Number.isSafeInteger(transaction.id) || transaction.id <= 0) return 'skipped';

    // Source payment ids are provider-local. Namespace the immutable donor row
    // id so it cannot collide with a live Rezeis checkout.
    const paymentId = 'remnashop:' + transaction.id;
    const existing = await this.prismaService.transaction.findUnique({
      where: { paymentId },
      select: { id: true },
    });
    if (existing) return 'existing';

    const gatewayType = this.mapGatewayType(transaction.gateway_type);
    const currency = this.mapCurrency(transaction.currency);
    const amount = this.extractAmount(transaction.pricing);
    if (!gatewayType || !currency || amount === null) return 'skipped';

    const status = this.mapTransactionStatus(transaction.status);
    const createdAt = this.parseOptionalDate(transaction.created_at) ?? new Date();
    await this.prismaService.transaction.create({
      data: {
        user: { connect: { id: userId } },
        paymentId,
        status,
        // A completed donor payment is stamped delivered, on the Bedolaga
        // importer's rule — the donor's completion time, else its creation
        // time, else now; RemnaShop records only the creation time. It WAS
        // delivered, by the other bot, and `fulfilledAt: null` is not inert:
        // it is the "paid, not delivered yet" marker. Left null, an ADDITIONAL
        // payment sat in the add-on recovery sweep's window for ever (a hundred
        // of them and a genuinely stranded add-on was never reached), and a
        // provider notification resolving to the row drove it back into
        // fulfilment. For a NEW row the stamp does not settle that last one:
        // the webhook reconciler reads an old stamp on a row with no
        // subscription as an abandoned checkout claim (`reconcileWebhookEvent`).
        ...(status === TransactionStatus.COMPLETED ? { fulfilledAt: createdAt } : {}),
        purchaseType: this.mapPurchaseType(transaction.purchase_type),
        gatewayType,
        amount,
        currency,
        channel: PurchaseChannel.TELEGRAM,
        planSnapshot: {
          importedFrom: 'remnashop',
          sourceTransactionId: transaction.id,
          sourcePaymentId: transaction.payment_id,
          sourceIsTest: transaction.is_test,
          originalPricing: transaction.pricing as Prisma.InputJsonValue,
          originalPlanSnapshot: transaction.plan_snapshot as Prisma.InputJsonValue,
        },
        createdAt,
      },
    });
    return 'created';
  }

  private async importReferrals(input: {
    readonly referrals: readonly RemnashopReferral[];
    readonly referralRewards: readonly RemnashopReferralReward[];
    readonly userIdsByTelegramId: ReadonlyMap<number, string>;
    readonly conflictCounts: {
      nonDirectReferral: number;
      referralConflict: number;
      partnerAttribution: number;
      referralRewardSkipped: number;
    };
  }): Promise<{
    readonly created: number;
    readonly existing: number;
    readonly rewardsCreated: number;
    readonly rewardsExisting: number;
  }> {
    const referralIdsBySourceId = new Map<number, { id: string; referrerId: string }>();
    let created = 0;
    let existing = 0;

    for (const referral of input.referrals) {
      if (!this.isDirectReferral(referral.level)) {
        input.conflictCounts.nonDirectReferral += 1;
        continue;
      }
      const referrerId = input.userIdsByTelegramId.get(referral.referrer_telegram_id);
      const referredId = input.userIdsByTelegramId.get(referral.referred_telegram_id);
      if (!referrerId || !referredId || referrerId === referredId) {
        input.conflictCounts.referralConflict += 1;
        continue;
      }

      const stored = await this.prismaService.referral.findUnique({
        where: { referredId },
        select: { id: true, referrerId: true },
      });
      if (stored) {
        if (stored.referrerId === referrerId) {
          existing += 1;
          referralIdsBySourceId.set(referral.id, stored);
        } else {
          input.conflictCounts.referralConflict += 1;
        }
        continue;
      }

      const partnerAttribution = await this.prismaService.partnerReferral.findFirst({
        where: { referralUserId: referredId },
        select: { id: true },
      });
      if (partnerAttribution) {
        input.conflictCounts.partnerAttribution += 1;
        continue;
      }

      try {
        const importedAt = this.parseOptionalDate(referral.created_at);
        const storedReferral = await this.prismaService.referral.create({
          data: {
            referrerId,
            referredId,
            level: 1,
            inviteSource: ReferralInviteSource.UNKNOWN,
            ...(importedAt ? { createdAt: importedAt } : {}),
          },
          select: { id: true, referrerId: true },
        });
        created += 1;
        referralIdsBySourceId.set(referral.id, storedReferral);
      } catch (error) {
        if (this.isUniqueConstraintError(error)) {
          const concurrent = await this.prismaService.referral.findUnique({
            where: { referredId },
            select: { id: true, referrerId: true },
          });
          if (concurrent?.referrerId === referrerId) {
            existing += 1;
            referralIdsBySourceId.set(referral.id, concurrent);
          } else {
            input.conflictCounts.referralConflict += 1;
          }
        } else {
          throw error;
        }
      }
    }

    let rewardsCreated = 0;
    let rewardsExisting = 0;
    for (const reward of input.referralRewards) {
      const sourceKey = 'remnashop:referral-reward:' + reward.id;
      const alreadyImported = await this.prismaService.referralReward.findUnique({
        where: { sourceKey },
        select: { id: true },
      });
      if (alreadyImported) {
        rewardsExisting += 1;
        continue;
      }

      const referral = referralIdsBySourceId.get(reward.referral_id);
      const sourceUserId = input.userIdsByTelegramId.get(reward.user_telegram_id);
      const type = this.mapReferralRewardType(reward.type);
      if (
        !referral ||
        !sourceUserId ||
        sourceUserId !== referral.referrerId ||
        !type ||
        reward.amount <= 0
      ) {
        input.conflictCounts.referralRewardSkipped += 1;
        continue;
      }

      const createdAt = this.parseOptionalDate(reward.created_at) ?? new Date();
      try {
        await this.prismaService.referralReward.create({
          data: {
            referralId: referral.id,
            userId: referral.referrerId,
            type,
            amount: reward.amount,
            isIssued: reward.is_issued,
            issuedAt: reward.is_issued ? createdAt : null,
            createdAt,
            sourceKey,
          },
        });
        rewardsCreated += 1;
      } catch (error) {
        if (this.isUniqueConstraintError(error)) rewardsExisting += 1;
        else throw error;
      }
    }

    return { created, existing, rewardsCreated, rewardsExisting };
  }

  private buildSubscriptionPlanSnapshot(
    sub: RemnashopSubscription,
    importRecordId: string | null,
    existingSnapshot?: Prisma.JsonValue,
  ): Prisma.InputJsonValue {
    // A plan cloned or selected locally after a previous import is target
    // state, not donor state: merged into what the row holds
    // (`reimportPlanSnapshot`), a retry keeps that plan — its `planId` link,
    // `id`, name and limits — so the catalog linker cannot overwrite an
    // operator's choice and the customer keeps their plan's name.
    return reimportPlanSnapshot(existingSnapshot, {
      own: {
        importedFrom: 'remnashop',
        // Durable link for bulk plan re-assignment (see BulkPlanAssignmentService).
        ...(importRecordId ? { importRecordId } : {}),
        // The donor's own row id. On a panel that never issued these identifiers
        // it is the ONLY key a second import can find this row by — without it a
        // re-run mints a duplicate subscription for every customer.
        sourceSubscriptionId: sub.id,
        originalPlanSnapshot: sub.plan_snapshot as Prisma.InputJsonValue,
      },
      planFacts: {
        tag: sub.tag,
        trafficLimitStrategy: sub.traffic_limit_strategy,
      },
    });
  }

  private mapStatus(status: string): SubscriptionStatus {
    switch (status.toUpperCase()) {
      case 'ACTIVE':
        return SubscriptionStatus.ACTIVE;
      case 'DISABLED':
        return SubscriptionStatus.DISABLED;
      case 'LIMITED':
        return SubscriptionStatus.LIMITED;
      case 'EXPIRED':
        return SubscriptionStatus.EXPIRED;
      case 'DELETED':
        return SubscriptionStatus.DELETED;
      default:
        return SubscriptionStatus.ACTIVE;
    }
  }

  private mapLocale(locale: string | null): Locale {
    if (!locale) return Locale.EN;
    const upper = locale.toUpperCase();
    if (upper in Locale) return upper as Locale;
    return Locale.EN;
  }

  private mapTransactionStatus(status: string): TransactionStatus {
    switch (status.toUpperCase()) {
      case 'COMPLETED':
        return TransactionStatus.COMPLETED;
      case 'PENDING':
        return TransactionStatus.PENDING;
      case 'CANCELED':
      case 'CANCELLED':
      case 'REFUNDED':
        return TransactionStatus.CANCELED;
      case 'FAILED':
        return TransactionStatus.FAILED;
      default:
        return TransactionStatus.PENDING;
    }
  }

  private mapPurchaseType(type: string): PurchaseType {
    switch (type.toUpperCase()) {
      case 'RENEW':
        return PurchaseType.RENEW;
      case 'CHANGE':
      case 'UPGRADE':
        return PurchaseType.UPGRADE;
      case 'ADDITIONAL':
        return PurchaseType.ADDITIONAL;
      default:
        return PurchaseType.NEW;
    }
  }

  private mapGatewayType(gateway: string): PaymentGatewayType | null {
    const normalized = gateway.toUpperCase();
    const gatewayTypes: Record<string, PaymentGatewayType> = {
      YOOKASSA: PaymentGatewayType.YOOKASSA,
      TELEGRAM_STARS: PaymentGatewayType.TELEGRAM_STARS,
      PLATEGA: PaymentGatewayType.PLATEGA,
      HELEKET: PaymentGatewayType.HELEKET,
      CRYPTOMUS: PaymentGatewayType.CRYPTOMUS,
      MULENPAY: PaymentGatewayType.MULENPAY,
      ANTILOPAY: PaymentGatewayType.ANTILOPAY,
      OVERPAY: PaymentGatewayType.OVERPAY,
      PAYPALYCH: PaymentGatewayType.PAYPALYCH,
      RIOPAY: PaymentGatewayType.RIOPAY,
      VALUTIX: PaymentGatewayType.VALUTIX,
      WATA: PaymentGatewayType.WATA,
      AURAPAY: PaymentGatewayType.AURAPAY,
      ROLLYPAY: PaymentGatewayType.ROLLYPAY,
      SEVERPAY: PaymentGatewayType.SEVERPAY,
      LAVA: PaymentGatewayType.LAVA,
      CRYPTOPAY: PaymentGatewayType.CRYPTOPAY,
    };
    return gatewayTypes[normalized] ?? null;
  }

  private mapCurrency(currency: string): Currency | null {
    const normalized = currency.toUpperCase();
    if (normalized in Currency) return normalized as Currency;
    return null;
  }

  private mapReferralRewardType(type: string): ReferralRewardType | null {
    switch (type.toUpperCase()) {
      case 'POINTS':
        return ReferralRewardType.POINTS;
      case 'DAYS':
      case 'EXTRA_DAYS':
        return ReferralRewardType.EXTRA_DAYS;
      default:
        return null;
    }
  }

  private isDirectReferral(level: string): boolean {
    const normalized = level.toUpperCase();
    return (
      normalized === 'FIRST' ||
      normalized === 'DIRECT' ||
      normalized === '1' ||
      normalized === 'LEVEL_1'
    );
  }

  private extractAmount(pricing: Record<string, unknown> | null): number | null {
    if (!pricing) return null;
    const value =
      pricing.final_amount ??
      pricing.amount ??
      pricing.total ??
      pricing.price ??
      pricing.original_amount;
    const amount =
      typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
    return Number.isFinite(amount) && amount >= 0 ? amount : null;
  }

  private parseOptionalDate(value: string | null | undefined): Date | null {
    if (!value) return null;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  private isUniqueConstraintError(error: unknown): boolean {
    return (
      typeof error === 'object' && error !== null && (error as { code?: unknown }).code === 'P2002'
    );
  }
}

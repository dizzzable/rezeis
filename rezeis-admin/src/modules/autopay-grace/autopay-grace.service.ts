import { Injectable, Logger } from '@nestjs/common';
import { Prisma, ProviderSubscriptionStatus, TransactionStatus } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { readJsonObject } from '../../common/utils/read-json-object.util';
import { toPanelExpireAt } from '../remnawave/services/panel-expiry';
import { SettingsService } from '../settings/services/settings.service';
import {
  AUTOPAY_GRACE_SENT_KEY,
  type AutopayGraceDecision,
  type AutopayGraceRow,
  decideAutopayGrace,
  readAutopayGraceSent,
} from './autopay-grace.util';

/** The columns of a subscription a push decides its expiry from. */
export interface AutopayGraceSubscription {
  readonly id: string;
  readonly userId: string;
  readonly expiresAt: Date | null;
}

export interface AutopayGracePushOptions {
  /** The push was queued because a grace the profile holds ended (`AUTOPAY_GRACE_ENDED_SOURCE`). */
  readonly endsGrace?: boolean;
}

/** What one push sends as the profile's `expireAt`. */
export interface AutopayGracePanelExpiry {
  /**
   * The wire value: the row's own end (the 2099 sentinel for none), the grace,
   * or its early end. `undefined` only for a push that ends a grace which has
   * already run out by itself — Remnawave refuses a past date, and the
   * profile's own date has ended the access.
   */
  readonly expireAt: string | undefined;
  /** The date sent past the row's own end — the grace or its early end — for the job's record; `null` otherwise. */
  readonly sentPastEnd: Date | null;
}

/** The provider-subscription columns the rule reads. */
const AUTOPAY_GRACE_ROW_SELECT = {
  status: true,
  nextChargeAt: true,
  cancelledAt: true,
  cancelledBy: true,
  endsAt: true,
} satisfies Prisma.ProviderSubscriptionSelect;

/** The row's own end: what every push sent before the grace. */
export function ownPanelExpiry(expiresAt: Date | null): AutopayGracePanelExpiry {
  return { expireAt: toPanelExpireAt(expiresAt), sentPastEnd: null };
}

/**
 * THE ONE QUESTION every push of a subscription's expiry to Remnawave asks —
 * the profile-sync CREATE and UPDATE of its first profile, and the second
 * profile of a plan of two parts (`SecondProfileSyncService`). A caller built
 * without the service (a spec that builds it by hand) sends the row's own end,
 * as every push did before the grace.
 */
export async function panelExpiryOf(
  grace: AutopayGraceService | undefined,
  subscription: AutopayGraceSubscription,
  options: AutopayGracePushOptions = {},
): Promise<AutopayGracePanelExpiry> {
  return grace === undefined ? ownPanelExpiry(subscription.expiresAt) : grace.panelExpiry(subscription, options);
}

/**
 * «Отсрочка отключения при автоплатеже» against the panel's own state: the
 * provider subscriptions of a subscription and the operator's switch, read for
 * each push (`autopay-grace.util.ts` holds the rule and says why).
 */
@Injectable()
export class AutopayGraceService {
  private readonly logger = new Logger(AutopayGraceService.name);

  public constructor(
    private readonly prismaService: PrismaService,
    /** The switch lives with the Remnawave expiry policy (`remnawave-cleanup-settings.util.ts`), behind its cache. */
    private readonly settingsService: SettingsService,
  ) {}

  /**
   * What a push sends as `expireAt` for this subscription now. A read that
   * fails sends the row's own end: a grace that cannot be established is not
   * given — and the push it is part of still goes out.
   */
  public async panelExpiry(
    subscription: AutopayGraceSubscription,
    options: AutopayGracePushOptions = {},
  ): Promise<AutopayGracePanelExpiry> {
    let decision: AutopayGraceDecision;
    try {
      decision = await this.decide(subscription, new Date(), options.endsGrace === true);
    } catch (error: unknown) {
      this.logger.warn(
        `Autopay grace of subscription ${subscription.id} could not be read; its own end is pushed: ${describe(error)}`,
      );
      return ownPanelExpiry(subscription.expiresAt);
    }
    switch (decision.kind) {
      case 'GRACE':
        return { expireAt: decision.until.toISOString(), sentPastEnd: decision.until };
      case 'CUT':
        return { expireAt: decision.at.toISOString(), sentPastEnd: decision.at };
      case 'LEAVE':
        return { expireAt: undefined, sentPastEnd: null };
      default:
        return ownPanelExpiry(subscription.expiresAt);
    }
  }

  /** The rule for this subscription at `now` (`decideAutopayGrace`). */
  public async decide(
    subscription: AutopayGraceSubscription,
    now: Date,
    endsGrace: boolean,
  ): Promise<AutopayGraceDecision> {
    const dated = subscription.expiresAt !== null;
    const enabled = dated && (await this.isEnabled());
    return decideAutopayGrace({
      expiresAt: subscription.expiresAt,
      autopays: enabled ? await this.readAutopays(subscription) : [],
      enabled,
      now,
      endsGrace,
    });
  }

  /** The operator's «Отсрочка отключения при автоплатеже»: ON unless switched off. */
  public async isEnabled(): Promise<boolean> {
    return (await this.settingsService.getRemnawaveCleanupSettings()).autopayGrace;
  }

  /**
   * Writes onto a sync job the date its push sent past the row's own end
   * ({@link AUTOPAY_GRACE_SENT_KEY}), or takes away one an earlier attempt of
   * the same job wrote — once the push has succeeded. The grace sweep reads it
   * as what the profile holds. Read fresh and merged, so the job's other keys
   * (its `statusSent` among them) stay as they are. Best-effort: a record that
   * is lost costs at most one more push from the sweep, or a grace that runs
   * out by itself instead of being ended early.
   */
  public async recordSent(job: { readonly id: string; readonly payload: unknown }, sentPastEnd: Date | null): Promise<void> {
    if (sentPastEnd === null && readAutopayGraceSent(job.payload) === null) return;
    try {
      const row = await this.prismaService.profileSyncJob.findUnique({
        where: { id: job.id },
        select: { payload: true },
      });
      if (row === null) return;
      const { [AUTOPAY_GRACE_SENT_KEY]: _previous, ...rest } = readJsonObject(row.payload);
      await this.prismaService.profileSyncJob.update({
        where: { id: job.id },
        data: {
          payload: (sentPastEnd === null
            ? rest
            : { ...rest, [AUTOPAY_GRACE_SENT_KEY]: sentPastEnd.toISOString() }) as Prisma.InputJsonObject,
        },
      });
    } catch (error: unknown) {
      this.logger.warn(`Sync job ${job.id}: the autopay grace it sent was not recorded: ${describe(error)}`);
    }
  }

  /**
   * The live autopays of a subscription: the provider subscriptions linked to
   * it, and a sign-up whose first charge delivered it while the provider sync
   * has not linked the row yet — the same rule `resolveSubscriptionId` reads
   * in `provider-subscription.service.ts`. Only ACTIVE rows can keep a grace.
   */
  private async readAutopays(subscription: AutopayGraceSubscription): Promise<AutopayGraceRow[]> {
    const rows = await this.prismaService.providerSubscription.findMany({
      where: {
        status: ProviderSubscriptionStatus.ACTIVE,
        OR: [{ subscriptionId: subscription.id }, { subscriptionId: null, userId: subscription.userId }],
      },
      select: { ...AUTOPAY_GRACE_ROW_SELECT, subscriptionId: true, firstTransactionId: true },
    });
    const unlinked = rows.filter((row) => row.subscriptionId === null);
    if (unlinked.length === 0) return rows;
    const delivered = await this.prismaService.transaction.findMany({
      where: {
        id: { in: unlinked.map((row) => row.firstTransactionId) },
        subscriptionId: subscription.id,
        status: TransactionStatus.COMPLETED,
        fulfilledAt: { not: null },
      },
      select: { id: true },
    });
    const deliveredIds = new Set(delivered.map((transaction) => transaction.id));
    return rows.filter((row) => row.subscriptionId !== null || deliveredIds.has(row.firstTransactionId));
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

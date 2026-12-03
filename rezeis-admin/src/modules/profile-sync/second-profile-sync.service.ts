import { randomBytes } from 'node:crypto';

import { Injectable, Logger, Optional } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Prisma, SubscriptionStatus } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
import { shouldRunSchedules } from '../../common/runtime/process-role.util';
import {
  type AutopayGracePushOptions,
  AutopayGraceService,
  panelExpiryOf,
} from '../autopay-grace/autopay-grace.service';
import { readPlanSecondPart } from '../plans/utils/plan-second-part.util';
import type { PanelCommandOutcome } from '../remnawave/services/panel-command.executor';
import { toPanelExpireAt } from '../remnawave/services/panel-expiry';
import {
  PanelUsersClient,
  type PanelUserResponse,
  type UpdatePanelUserBody,
} from '../remnawave/services/panel-users.client';
import { toPanelDeviceLimit, toPanelTrafficLimitBytes } from '../remnawave/utils/panel-limit-wire.util';
import { readRemnawaveProfileFacts } from '../remnawave/utils/remnawave-profile-facts.util';
import {
  expectedSecondProfileUsername,
  readSecondProfileMarker,
  SECOND_PROFILE_DESCRIPTION_PREFIX,
} from './second-profile-ownership.util';

type PanelResetPeriod = NonNullable<UpdatePanelUserBody['trafficLimitStrategy']>;

const PANEL_RESET_PERIODS: ReadonlySet<string> = new Set(['NO_RESET', 'DAY', 'WEEK', 'MONTH', 'MONTH_ROLLING']);

/** Rows one sweep asks again, per question: a stuck panel costs a bounded number of calls. */
const SWEEP_BATCH = 25;

const SECOND_PROFILE_SELECT = {
  id: true,
  // Whose autopays keep a grace (`panelExpiryOf`).
  userId: true,
  status: true,
  expiresAt: true,
  deviceLimit: true,
  externalSquad: true,
  planSnapshot: true,
  remnawaveId: true,
  remnawavePanelUsername: true,
  secondPart: true,
  secondTrafficLimit: true,
  secondRemnawaveId: true,
  secondRemnawaveProfileCreatedAt: true,
  secondConfigUrl: true,
  mergedLinkToken: true,
} satisfies Prisma.SubscriptionSelect;

type SecondProfileRow = Prisma.SubscriptionGetPayload<{ select: typeof SECOND_PROFILE_SELECT }>;

/** The second profile's name: one spelling, `second-profile-ownership.util.ts`'s. */
export function secondProfileUsername(primary: string): string {
  return expectedSecondProfileUsername(primary);
}

@Injectable()
export class SecondProfileSyncService {
  private readonly logger = new Logger(SecondProfileSyncService.name);

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly panelUsers: PanelUsersClient,
    /**
     * The `expireAt` of the second profile: the first profile's, autopay grace
     * and all (`panelExpiryOf`). `@Optional()` and last for the specs that
     * build this service positionally; absent, the row's own end.
     */
    @Optional() private readonly autopayGrace?: AutopayGraceService,
  ) {}

  /** `options`: what the profile-sync job says about the autopay grace — the first profile's push, told alike. */
  public async sync(subscriptionId: string, options: AutopayGracePushOptions = {}): Promise<void> {
    const row = await this.read(subscriptionId);
    if (row === null) return;
    const part = readPlanSecondPart(row.secondPart);
    if (part === null || row.status === SubscriptionStatus.DELETED) {
      if (row.secondRemnawaveId !== null) await this.remove(subscriptionId);
      return;
    }
    const strategy = readResetPeriod(row.planSnapshot);
    // The first profile's expiry, by the same helper: the two parts are one
    // subscription and end together, the autopay grace included. Left out
    // only by a push that ends a grace which has already run out by itself
    // (`autopay-grace.util.ts`); a CREATE then takes the row's own end.
    const expiry = await panelExpiryOf(this.autopayGrace, row, options);
    const limits = {
      ...(expiry.expireAt === undefined ? {} : { expireAt: expiry.expireAt }),
      // The EFFECTIVE limit, not `part.trafficLimit`: that one is what the plan
      // issued, and a traffic add-on addressed to the second part — or an
      // operator's edit — raises the column, never the snapshot.
      trafficLimitBytes: toPanelTrafficLimitBytes(row.secondTrafficLimit),
      hwidDeviceLimit: toPanelDeviceLimit(row.deviceLimit),
      activeInternalSquads: [...part.internalSquads],
      externalSquadUuid: row.externalSquad,
      ...(strategy === null ? {} : { trafficLimitStrategy: strategy }),
    };
    const disabled = row.status === SubscriptionStatus.DISABLED;
    const panelId = readSecondPanelId(row);

    if (panelId === null) {
      const primary = row.remnawavePanelUsername;
      if (primary === null || row.remnawaveId === null) return;
      const username = secondProfileUsername(primary);
      const created = await this.panelUsers.createUser({
        username,
        description: `${SECOND_PROFILE_DESCRIPTION_PREFIX}${primary}`,
        ...(disabled ? { status: 'DISABLED' as const } : {}),
        ...limits,
        expireAt: expiry.expireAt ?? toPanelExpireAt(row.expiresAt),
      });
      if (created.kind === 'ok') {
        await this.link(row, created.data);
        this.logger.log(`Created the second Remnawave profile '${username}' for subscription ${row.id}`);
        return;
      }
      const existing = await this.panelUsers.getUserByUsername(username);
      if (existing.kind !== 'ok') {
        throw new Error(
          `Creating the second Remnawave profile '${username}' for subscription ${row.id} failed: ${describe(created)}`,
        );
      }
      // Taken: adopted only when it is THIS first profile's second part by the
      // sync's own description — an earlier create that answered too late. A
      // profile anybody else holds under the name (an import, a hand-made
      // user) is never linked and PATCHed into this subscription.
      if (readSecondProfileMarker(existing.data.response.description) !== primary) {
        throw new Error(
          `The Remnawave username '${username}' for the second profile of subscription ${row.id} is taken by a ` +
            'profile that is not its second part; it was not adopted. Rename or remove that profile in Remnawave.',
        );
      }
      await this.link(row, existing.data);
      await this.sync(subscriptionId, options);
      return;
    }

    const current = await this.panelUsers.getUserById(panelId);
    if (current.kind !== 'ok') {
      if (current.kind === 'rejected' && current.status === 404) {
        await this.prismaService.subscription.update({
          where: { id: row.id },
          data: { secondRemnawaveId: null, secondConfigUrl: null, secondRemnawaveProfileCreatedAt: null },
        });
        await this.sync(subscriptionId, options);
        return;
      }
      throw new Error(`Reading the second Remnawave profile ${panelId} of subscription ${row.id} failed: ${describe(current)}`);
    }
    const status = current.data.response.status;
    const statusPatch =
      disabled && status !== 'DISABLED'
        ? { status: 'DISABLED' as const }
        : !disabled && status === 'DISABLED'
          ? { status: 'ACTIVE' as const }
          : {};
    const patched = await this.panelUsers.updateUser({ id: panelId, ...statusPatch, ...limits });
    if (patched.kind !== 'ok') {
      throw new Error(`Updating the second Remnawave profile ${panelId} of subscription ${row.id} failed: ${describe(patched)}`);
    }
    await this.link(row, patched.data);
  }

  public async remove(subscriptionId: string): Promise<void> {
    const row = await this.read(subscriptionId);
    if (row === null) return;
    const panelId = readSecondPanelId(row);
    // Never a profile another live row still records: a duplicate merge
    // retires a row that names the survivor's second profile, and its late
    // job would delete the survivor's servers. This row only lets go of it.
    const sharedWith =
      panelId === null
        ? null
        : await this.prismaService.subscription.findFirst({
            where: {
              id: { not: row.id },
              status: { not: SubscriptionStatus.DELETED },
              secondRemnawaveId: row.secondRemnawaveId,
            },
            select: { id: true },
          });
    if (sharedWith !== null && sharedWith !== undefined) {
      this.logger.warn(
        `The second Remnawave profile ${panelId} of subscription ${row.id} is also subscription ` +
          `${sharedWith.id}'s; it is kept, and only this row lets go of it.`,
      );
    } else if (panelId !== null) {
      const outcome = await this.panelUsers.deleteUser(panelId);
      const gone = outcome.kind === 'ok' || (outcome.kind === 'rejected' && outcome.status === 404);
      if (!gone) {
        throw new Error(`Deleting the second Remnawave profile ${panelId} of subscription ${row.id} failed: ${describe(outcome)}`);
      }
    }
    await this.prismaService.subscription.update({
      where: { id: row.id },
      data: { secondRemnawaveId: null, secondConfigUrl: null, secondRemnawaveProfileCreatedAt: null },
    });
  }

  public async resetTraffic(subscriptionId: string): Promise<void> {
    const row = await this.read(subscriptionId);
    const panelId = row === null ? null : readSecondPanelId(row);
    if (row === null || panelId === null) return;
    const outcome = await this.panelUsers.resetTraffic(panelId);
    if (outcome.kind !== 'ok') {
      throw new Error(`Resetting the traffic of the second Remnawave profile ${panelId} failed: ${describe(outcome)}`);
    }
  }

  /**
   * What a failed second step leaves behind, asked again — nothing else
   * would: the job that failed it completed (the first profile is
   * authoritative), and a DELETED row is never synced again.
   *
   *  - a DELETED row that still records a second profile: `remove`, so the
   *    servers of a subscription nobody has any more stop answering;
   *  - a live row of two parts whose first profile is linked and whose
   *    second is not (its creation failed, or Remnawave lost it): `sync`.
   *
   * Worker process only, like the profile-sync sweep; each row on its own,
   * so one profile Remnawave refuses does not hold up the rest.
   */
  @Cron(CronExpression.EVERY_10_MINUTES, { name: 'second-profile-sweep' })
  public async sweep(): Promise<void> {
    if (!shouldRunSchedules()) return;
    try {
      const orphaned = await this.prismaService.subscription.findMany({
        where: { status: SubscriptionStatus.DELETED, secondRemnawaveId: { not: null } },
        select: { id: true },
        orderBy: { updatedAt: 'asc' },
        take: SWEEP_BATCH,
      });
      const unlinked = await this.prismaService.subscription.findMany({
        where: {
          status: { not: SubscriptionStatus.DELETED },
          secondPart: { not: Prisma.DbNull },
          secondRemnawaveId: null,
          remnawaveId: { not: null },
          remnawavePanelUsername: { not: null },
        },
        select: { id: true, secondPart: true },
        orderBy: { updatedAt: 'asc' },
        take: SWEEP_BATCH,
      });
      let settled = 0;
      for (const { id } of orphaned) {
        if (await this.sweepOne(id, 'remove')) settled += 1;
      }
      for (const row of unlinked) {
        if (readPlanSecondPart(row.secondPart) !== null && (await this.sweepOne(row.id, 'sync'))) settled += 1;
      }
      if (orphaned.length + unlinked.length > 0) {
        this.logger.log(
          `Second-profile sweep: ${orphaned.length} left on a deleted subscription, ${unlinked.length} not linked; ${settled} settled`,
        );
      }
    } catch (err: unknown) {
      this.logger.error(`Second-profile sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async sweepOne(subscriptionId: string, step: 'remove' | 'sync'): Promise<boolean> {
    try {
      await this[step](subscriptionId);
      return true;
    } catch (err: unknown) {
      this.logger.warn(
        `Second-profile sweep (${step}) of subscription ${subscriptionId} failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return false;
    }
  }

  private read(subscriptionId: string): Promise<SecondProfileRow | null> {
    return this.prismaService.subscription.findUnique({ where: { id: subscriptionId }, select: SECOND_PROFILE_SELECT });
  }

  private async link(row: SecondProfileRow, answer: PanelUserResponse): Promise<void> {
    const user = answer.response;
    const secondRemnawaveId = String(user.id);
    const secondConfigUrl = typeof user.subscriptionUrl === 'string' && user.subscriptionUrl !== '' ? user.subscriptionUrl : null;
    const mergedLinkToken = row.mergedLinkToken ?? randomBytes(24).toString('base64url');
    // The profile's own `createdAt`, the fact a rolling reset is counted from
    // (`add-on-target-part.ts`). It belongs to the PROFILE: another profile
    // linked in its place brings its own, and an answer that carries none
    // leaves a known one of the same profile alone.
    const answered = readRemnawaveProfileFacts(user).createdAt;
    const secondRemnawaveProfileCreatedAt =
      answered ?? (row.secondRemnawaveId === secondRemnawaveId ? row.secondRemnawaveProfileCreatedAt : null);
    if (
      row.secondRemnawaveId === secondRemnawaveId &&
      row.secondConfigUrl === secondConfigUrl &&
      row.mergedLinkToken === mergedLinkToken &&
      row.secondRemnawaveProfileCreatedAt?.getTime() === secondRemnawaveProfileCreatedAt?.getTime()
    ) {
      return;
    }
    await this.prismaService.subscription.update({
      where: { id: row.id },
      data: { secondRemnawaveId, secondConfigUrl, mergedLinkToken, secondRemnawaveProfileCreatedAt },
    });
  }
}

function readSecondPanelId(row: SecondProfileRow): number | null {
  if (row.secondRemnawaveId === null) return null;
  const id = Number(row.secondRemnawaveId);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function readResetPeriod(planSnapshot: Prisma.JsonValue): PanelResetPeriod | null {
  if (typeof planSnapshot !== 'object' || planSnapshot === null || Array.isArray(planSnapshot)) return null;
  const strategy = (planSnapshot as Record<string, unknown>)['trafficLimitStrategy'];
  return typeof strategy === 'string' && PANEL_RESET_PERIODS.has(strategy) ? (strategy as PanelResetPeriod) : null;
}

function describe(outcome: PanelCommandOutcome<unknown>): string {
  switch (outcome.kind) {
    case 'ok':
      return 'ok';
    case 'rejected':
      return `HTTP ${outcome.status}${outcome.code ? ` ${outcome.code}` : ''}${outcome.detail ? `: ${outcome.detail}` : ''}`;
    case 'network':
      return `network: ${outcome.detail}`;
    default:
      return `${outcome.kind}: ${'detail' in outcome ? String(outcome.detail) : ''}`;
  }
}

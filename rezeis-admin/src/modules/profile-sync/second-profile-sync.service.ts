import { randomBytes } from 'node:crypto';

import { Injectable, Logger } from '@nestjs/common';
import { Prisma, SubscriptionStatus } from '@prisma/client';

import { PrismaService } from '../../common/prisma/prisma.service';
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

type PanelResetPeriod = NonNullable<UpdatePanelUserBody['trafficLimitStrategy']>;

const PANEL_RESET_PERIODS: ReadonlySet<string> = new Set(['NO_RESET', 'DAY', 'WEEK', 'MONTH', 'MONTH_ROLLING']);

const SECOND_PROFILE_SELECT = {
  id: true,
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

export function secondProfileUsername(primary: string): string {
  const base = primary.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
  return `${base.length >= 3 ? base : `sub${base}`}-2`;
}

@Injectable()
export class SecondProfileSyncService {
  private readonly logger = new Logger(SecondProfileSyncService.name);

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly panelUsers: PanelUsersClient,
  ) {}

  public async sync(subscriptionId: string): Promise<void> {
    const row = await this.read(subscriptionId);
    if (row === null) return;
    const part = readPlanSecondPart(row.secondPart);
    if (part === null || row.status === SubscriptionStatus.DELETED) {
      if (row.secondRemnawaveId !== null) await this.remove(subscriptionId);
      return;
    }
    const strategy = readResetPeriod(row.planSnapshot);
    const limits = {
      expireAt: toPanelExpireAt(row.expiresAt),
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
        description: `Rezeis: вторая часть ${primary}`,
        ...(disabled ? { status: 'DISABLED' as const } : {}),
        ...limits,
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
      await this.link(row, existing.data);
      await this.sync(subscriptionId);
      return;
    }

    const current = await this.panelUsers.getUserById(panelId);
    if (current.kind !== 'ok') {
      if (current.kind === 'rejected' && current.status === 404) {
        await this.prismaService.subscription.update({
          where: { id: row.id },
          data: { secondRemnawaveId: null, secondConfigUrl: null, secondRemnawaveProfileCreatedAt: null },
        });
        await this.sync(subscriptionId);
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
    if (panelId !== null) {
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

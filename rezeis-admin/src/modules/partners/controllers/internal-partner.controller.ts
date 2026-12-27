import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';

import { InternalAdminAuthGuard } from '../../auth/guards/internal-admin-auth.guard';
import { PrismaService } from '../../../common/prisma/prisma.service';
import { buildUserReferenceWhere } from '../../internal-user/utils/user-reference.util';
import { readPlatformBranding } from '../../settings/utils/platform-branding.util';
import { findRecoveryWithdrawalHold } from '../../web-auth/utils/recovery-withdrawal-hold.util';
import { PartnerWithdrawalInterface } from '../interfaces/partner.interface';
import { PartnersService } from '../services/partners.service';
import {
  partnerNotFound,
  partnerProgramInvitedOnly,
  readMinWithdrawalAmount,
} from '../utils/partner-withdrawal-rules';

/**
 * Internal partner endpoints consumed by reiwa (user-facing edge).
 *
 * All endpoints require the internal API token (InternalAdminAuthGuard).
 * The `:telegramId` param identifies the user by their Telegram ID.
 */
@Controller('internal/user/:telegramId/partner')
@UseGuards(InternalAdminAuthGuard)
// NOT THROTTLED PER ADDRESS. Every call here comes from the cabinet’s
// backend — one address, on behalf of every customer at once — so the global
// 600/minute per-IP limit was 600 requests a minute for the whole customer
// base together, and past it the cabinet stopped working for everybody. The
// argument in full, including why a per-address limit protects nothing on a
// route behind `InternalAdminAuthGuard`, is on
// `src/modules/user-hints/controllers/internal-user-hints.controller.ts`.
@SkipThrottle()
export class InternalPartnerController {
  public constructor(
    private readonly prismaService: PrismaService,
    private readonly partnersService: PartnersService,
  ) {}

  /**
   * Returns the partner info for the user (balance, earnings, status).
   * Returns null if the user is not a partner.
   */
  @Get('info')
  public async getInfo(@Param('telegramId') telegramId: string) {
    const user = await this.resolveUser(telegramId);
    if (!user) return null;

    const partner = await this.prismaService.partner.findUnique({
      where: { userId: user.id },
    });
    if (!partner) return null;

    const [settingsRow, userRow, holdUntil] = await Promise.all([
      this.prismaService.settings.findUnique({
        where: { id: 1 },
        select: { partnerSettings: true, defaultCurrency: true, platformPolicy: true },
      }),
      this.prismaService.user.findUnique({
        where: { id: user.id },
        select: { partnerBalanceCurrencyOverride: true },
      }),
      findRecoveryWithdrawalHold(this.prismaService, user.id, new Date()),
    ]);
    const partnerSettings = (settingsRow?.partnerSettings ?? {}) as Record<string, unknown>;
    const balanceCurrency =
      userRow?.partnerBalanceCurrencyOverride ?? settingsRow?.defaultCurrency ?? null;

    return {
      id: partner.id,
      isActive: partner.isActive,
      balance: partner.balance,
      totalEarned: partner.totalEarned,
      totalWithdrawn: partner.totalWithdrawn,
      programAvailable: await this.isPartnerProgramAvailable(user.id),
      /** Whether the operator allows paying for subscriptions with the balance. */
      balancePaymentEnabled: partnerSettings['allowBalancePayment'] === true,
      /** Currency the partner balance is denominated in (override → default). */
      balanceCurrency,
      /**
       * The operator's minimum withdrawal, in minor units of `balanceCurrency`
       * — «Правила вывода» → «Минимальная сумма вывода». `0` when none is set,
       * which is the default: nothing below one minor unit is ever accepted
       * anyway. ALWAYS sent, for the reason `referralPoints` gives: a key that
       * disappears at zero would read the same as a panel too old to send it.
       * The withdraw route refuses below it (`WITHDRAWAL_BELOW_MINIMUM`); this
       * lets the cabinet say so before anybody asks.
       */
      minWithdrawalAmount: readMinWithdrawalAmount(partnerSettings),
      /**
       * Referral points (`User.points`) — a DIMENSIONLESS integer, the same
       * single pool quests and operator adjustments write to. It is NOT money
       * and has no relationship to `balance` above, which is minor units of
       * `balanceCurrency`. No conversion between the two exists; a consumer
       * that adds them, divides this by 100, or prints it with a currency
       * symbol is wrong. Named `referralPoints` rather than the ecosystem's
       * usual `pointsBalance` (quests, exchange options) precisely because
       * this is the one payload that already carries a money `balance`.
       *
       * ALWAYS sent, `0` included. An appointed partner stops accruing
       * referral rewards but keeps whatever they had, and whether they are
       * SHOWN the number is a presentation rule ("only while > 0") that
       * belongs to the surface, not the wire: reiwa ships independently of
       * this panel, and rezeis serves installs on mixed panel versions, so a
       * key that disappears at zero would be indistinguishable from a key an
       * older panel never sent.
       */
      referralPoints: user.points,
      /**
       * The hold after a password recovery by login alone, while it
       * stands: no withdrawal and no purchase paid with the balance until
       * `until`. `timezone` is the operator's own (Settings → Branding), for
       * showing that moment the way the operator's other dates are shown;
       * `null` means none is set and the moment is UTC. ALWAYS sent, `null`
       * when there is no hold — for the reason `referralPoints` gives.
       */
      balanceHold:
        holdUntil === null
          ? null
          : {
              until: holdUntil.toISOString(),
              timezone: readPlatformBranding(settingsRow?.platformPolicy ?? null).timezone,
            },
      createdAt: partner.createdAt.toISOString(),
    };
  }

  /**
   * Returns a paginated list of users referred under this partner, newest
   * first. Each entry carries the referred user's display label (login →
   * username → name → masked telegram/email) and their accrual level (L1/L2/L3).
   * Mirrors the referral program's invited-users list shape.
   */
  @Get('referrals')
  public async getReferrals(
    @Param('telegramId') telegramId: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    const user = await this.resolveUser(telegramId);
    if (!user) return { items: [], total: 0, page: 1, limit: 20 };

    const partner = await this.prismaService.partner.findUnique({
      where: { userId: user.id },
      select: { id: true },
    });
    if (!partner) return { items: [], total: 0, page: 1, limit: 20 };

    const parsedLimit = Math.min(Math.max(Number(limit) || 20, 1), 50);
    const parsedPage = Math.max(Number(page) || 1, 1);
    const skip = (parsedPage - 1) * parsedLimit;

    // The counters describe the complete list, independent of the current page.
    const [counts, referrals] = await Promise.all([
      this.prismaService.partnerReferral.groupBy({
        by: ['level'],
        where: { partnerId: partner.id },
        _count: { _all: true },
      }),
      this.prismaService.partnerReferral.findMany({
        where: { partnerId: partner.id },
        orderBy: { createdAt: 'desc' },
        skip,
        take: parsedLimit,
        select: {
          id: true,
          level: true,
          createdAt: true,
          referral: {
            select: {
              id: true,
              name: true,
              username: true,
              telegramId: true,
              email: true,
              webAccount: { select: { login: true } },
            },
          },
        },
      }),
    ]);

    const items = referrals.map((r) => {
      const u = r.referral;
      const label =
        u.webAccount?.login ??
        u.username ??
        (u.name && u.name.length > 0 ? u.name : null) ??
        (u.telegramId !== null ? `tg:${u.telegramId.toString()}` : null) ??
        maskPartnerEmail(u.email) ??
        `id:${u.id.slice(0, 8)}`;
      return {
        id: r.id,
        label,
        level: r.level,
        invitedAt: r.createdAt.toISOString(),
      };
    });

    const total = counts.reduce((sum, group) => sum + group._count._all, 0);
    const countAt = (level: number) => counts.find(group => group.level === level)?._count._all ?? 0;
    return {
      items, total, page: parsedPage, limit: parsedLimit,
      byLevel: { 1: countAt(1), 2: countAt(2), 3: countAt(3) },
    };
  }

  /**
   * Returns the partner's earnings history.
   */
  @Get('earnings')
  public async getEarnings(@Param('telegramId') telegramId: string) {
    const user = await this.resolveUser(telegramId);
    if (!user) return { earnings: [] };

    const partner = await this.prismaService.partner.findUnique({
      where: { userId: user.id },
      select: { id: true },
    });
    if (!partner) return { earnings: [] };

    const transactions = await this.prismaService.partnerTransaction.findMany({
      where: { partnerId: partner.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    return {
      earnings: transactions.map((t) => ({
        id: t.id,
        level: t.level,
        paymentAmount: t.paymentAmount,
        percent: Number(t.percent),
        earnedAmount: t.earnedAmount,
        description: t.description,
        createdAt: t.createdAt.toISOString(),
      })),
    };
  }

  /**
   * Returns the partner's withdrawal history.
   */
  @Get('withdrawals')
  public async getWithdrawals(@Param('telegramId') telegramId: string) {
    const user = await this.resolveUser(telegramId);
    if (!user) return { withdrawals: [] };

    const partner = await this.prismaService.partner.findUnique({
      where: { userId: user.id },
      select: { id: true },
    });
    if (!partner) return { withdrawals: [] };

    const withdrawals = await this.prismaService.partnerWithdrawal.findMany({
      where: { partnerId: partner.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });

    return {
      withdrawals: withdrawals.map((w) => ({
        id: w.id,
        amount: w.amount,
        status: w.status,
        method: w.method,
        requisites: w.requisites,
        adminComment: w.adminComment,
        processedAt: w.processedAt?.toISOString() ?? null,
        createdAt: w.createdAt.toISOString(),
      })),
    };
  }

  /**
   * Creates a withdrawal request. Deducts the amount from the partner's
   * balance immediately (altshop pattern). If the admin later rejects it,
   * the balance is restored.
   *
   * Every refusal is an HTTP error with a `code` (`partner-withdrawal-rules.ts`).
   * The first three used to be a 2xx `{ error }` body — an unknown user, a user
   * who is not a partner, the invited-only program — and a caller that only
   * catches read each of them as a created request. The only caller is the
   * cabinet's withdrawal dialog; a cabinet from before it has no caller at all.
   */
  @Post('withdraw')
  public async withdraw(
    @Param('telegramId') telegramId: string,
    @Body() body: { amount: number; method: string; requisites: string },
  ) {
    const user = await this.resolveUser(telegramId);
    if (!user) {
      throw partnerNotFound();
    }

    const partner = await this.prismaService.partner.findUnique({
      where: { userId: user.id },
      select: { id: true },
    });
    if (!partner) {
      throw partnerNotFound();
    }

    // Invited-only gate: when the operator restricts the partner program to
    // invited users, a non-invited partner cannot withdraw.
    if (!(await this.isPartnerProgramAvailable(user.id))) {
      throw partnerProgramInvitedOnly();
    }

    // Three days after the password was reset by login alone, money waits: for
    // an account with no Telegram and no e-mail nothing but a login (no secret)
    // was asked, and before that a subscription link, which is often shared.
    // The check lives in
    // `createWithdrawalRequest` itself, before its debit — as it does in
    // `PartnerBalancePaymentService.pay` — so it holds for every caller; its
    // refusal carries `WITHDRAWAL_HOLD_AFTER_RECOVERY` and `holdUntil`.
    const withdrawal = await this.partnersService.createWithdrawalRequest({
      partnerId: partner.id,
      amount: body.amount,
      method: body.method ?? '',
      requisites: body.requisites ?? '',
    });

    return withdrawal;
  }

  /**
   * The customer cancels their own pending withdrawal.
   *
   * The balance was debited at request time (`createWithdrawalRequest`), so a
   * cancel credits it back in the same transaction that moves the status —
   * `WithdrawalStatus.CANCELED` had no writer at all before this, and the only
   * way to get money back was to ask an operator to reject the request.
   */
  @Post('withdrawals/:withdrawalId/cancel')
  @HttpCode(HttpStatus.OK)
  public async cancelWithdrawal(
    @Param('telegramId') telegramId: string,
    @Param('withdrawalId') withdrawalId: string,
  ): Promise<PartnerWithdrawalInterface> {
    const user = await this.resolveUser(telegramId);
    if (!user) {
      throw partnerNotFound();
    }
    const partner = await this.prismaService.partner.findUnique({
      where: { userId: user.id },
      select: { id: true },
    });
    if (!partner) {
      throw partnerNotFound();
    }
    // The partner id rides into the guard, so this cannot cancel somebody
    // else's request even if the withdrawal id leaks.
    return this.partnersService.cancelWithdrawal({
      partnerId: partner.id,
      withdrawalId,
    });
  }

  /**
   * Resolves the caller to a `User` row. `points` rides along with `id`
   * because it is the referral-points balance the partner payload reports —
   * one extra `int` column on a `findUnique` this controller already issues
   * on every endpoint, and selecting it here keeps `getInfo` free of a
   * nullable second read (the row is already proven to exist).
   */
  private async resolveUser(telegramId: string) {
    return this.prismaService.user.findUnique({
      where: buildUserReferenceWhere(telegramId),
      select: { id: true, points: true },
    });
  }

  /**
   * Whether the partner program is available to this user. When the operator
   * sets `partnerSettings.invitedOnly = true`, only users who were themselves
   * invited (have a `Referral` edge as the referred party) may participate.
   */
  private async isPartnerProgramAvailable(userId: string): Promise<boolean> {
    const settings = await this.prismaService.settings.findUnique({
      where: { id: 1 },
      select: { partnerSettings: true },
    });
    const partnerSettings = (settings?.partnerSettings ?? {}) as Record<string, unknown>;
    if (partnerSettings['invitedOnly'] !== true) {
      return true;
    }
    const invitedEdge = await this.prismaService.referral.findUnique({
      where: { referredId: userId },
      select: { id: true },
    });
    return invitedEdge !== null;
  }
}

/**
 * Masks an email for display in the referred-users list: keeps the first
 * char of the local part + the domain (`a***@example.com`). Returns null
 * when there's nothing to mask.
 */
function maskPartnerEmail(email: string | null): string | null {
  if (!email || email.length === 0) return null;
  const [local, domain] = email.split('@');
  if (!domain) return null;
  const head = local.slice(0, 1);
  return `${head}***@${domain}`;
}

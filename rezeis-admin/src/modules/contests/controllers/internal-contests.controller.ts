import { readReplay, type ReplayFrame } from '../contest-replay';
import { spendBalances, type SpendProgress } from '../contest-spend';
import {
  Body,
  ConflictException,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { ContestKind, ContestMetric, ContestStatus, Prisma, WheelSpinStatus } from '@prisma/client';
import { IsBoolean, IsOptional, ValidateIf } from 'class-validator';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { InternalAdminAuthGuard } from '../../auth/guards/internal-admin-auth.guard';
import { buildUserReferenceWhere } from '../../internal-user/utils/user-reference.util';
import { maskPublicName } from '../contest-public-name.util';
import { ContestService, readClosedReason, type EntryRefusal } from '../services/contest.service';

/** How long a finished contest stays on everybody's screen. Entrants keep theirs. */
const PUBLIC_RESULTS_DAYS = 30;

/** A contest as the person sees it. No entrant list, no odds beyond their own tickets. */
interface CabinetContest {
  readonly replay?: { autoplay: boolean; repeat: boolean; viewed: boolean; style: string; drawnAt: string };
  readonly manualDraw?: boolean;
  readonly poolTickets?: number | null;
  readonly serverTime?: string;
  readonly winningTicket?: number | null;
  readonly id: string;
  readonly title: Prisma.JsonValue;
  readonly description: Prisma.JsonValue;
  readonly status: ContestStatus;
  readonly startAt: string;
  readonly endAt: string;
  /** How many have entered — the one number that makes a contest feel real. */
  readonly entries: number;
  readonly prizes: ReadonlyArray<{
    readonly place: number;
    /** The last place of a range — «4–10 место»; `null` for one place. */
    readonly placeTo: number | null;
    readonly kind: string;
    readonly title: Prisma.JsonValue;
    readonly amount: number;
  }>;
  readonly kind: ContestKind;
  /**
   * A leaderboard's board: the top with names masked, where this person
   * stands, and how far they are from a prize. `null` on a draw.
   */
  readonly leaderboard: {
    readonly metric: ContestMetric | null;
    /** The base currency a payments score is in, as minor units. */
    readonly currency: string;
    /** The least score that wins a place, in the metric's unit. */
    readonly minScore: number | null;
    readonly top: ReadonlyArray<{ readonly rank: number; readonly name: string | null; readonly score: number; readonly me: boolean }>;
    readonly total: number;
    readonly mine: { readonly rank: number; readonly score: number } | null;
    readonly toPrize: number | null;
  } | null;
  readonly entered: boolean;
  /** Why the button is not there, when it is not. */
  readonly closed: EntryRefusal | null;
  /** This person's own result, once drawn. */
  readonly myResult: {
    readonly place: number;
    readonly prizeTitle: Prisma.JsonValue;
    readonly status: WheelSpinStatus;
    readonly prize: Record<string, unknown> | null;
    readonly ticketId: string | null;
    /** Waiting for the operator's check before it is paid. */
    readonly held: boolean;
    /** The leaderboard score that won it. */
    readonly score: number | null;
  } | null;
  /** The channel entering needs, so the screen can link to it. */
  readonly channel: { readonly joinUrl: string } | null;
  /**
   * What earns extra chances, and how many this person holds — as the draw
   * counted them, or before it as it would count them now. `null` when the
   * contest gives one chance each.
   */
  readonly tickets: {
    readonly spend?: SpendProgress;
    readonly perPurchase: number;
    readonly perReferral: number;
    readonly max: number | null;
    readonly mine: number;
  } | null;
  /** SHA-256 of the draw's seed: promised from the start. */
  readonly seedHash: string | null;
  /** The seed itself, once the draw has used it. */
  readonly seed: string | null;
  /** Everybody's view of a finished contest: who won what, names masked. */
  readonly winners: ReadonlyArray<{
    readonly place: number;
    readonly name: string | null;
    readonly prizeTitle: Prisma.JsonValue;
    readonly score: number | null;
  }> | null;
  readonly drawnEntries: number | null;
  readonly drawnTickets: number | null;
}

/**
 * `true` / `false` — what Telegram said about the person and the contest's
 * channel; `null` — Telegram could not be asked. Absent from a cabinet that
 * does not check channels.
 */
class EnterContestDto {
  @IsOptional()
  @ValidateIf((_dto: EnterContestDto, value: unknown) => value !== null)
  @IsBoolean()
  public channelMember?: boolean | null;
}

/**
 * Contests, for the person entering them. Consumed by reiwa.
 *
 * Auth as everywhere on this surface: the BFF proves itself with the api
 * token, the person is whoever reiwa's session says, and every read is scoped
 * to them. What is deliberately NOT here: who else entered, and anything
 * about the odds beyond the entry count and the person's own tickets.
 *
 * Who won IS here, for a finished contest, with the names masked — the owner
 * (29.10.2026) wants everybody to be able to see that a draw happened and
 * went to real people. Only for a cabinet that asks (`?results=all`): an
 * older one draws every finished contest as "how you did", and would tell
 * somebody who never entered that they were unlucky.
 *
 * The same cabinet is the first to know a leaderboard. An older one is never
 * shown one: it would offer «Участвовать» on a contest nobody enters.
 */
@ApiTags('internal/user/contests')
@UseGuards(InternalAdminAuthGuard)
@Controller('internal/contests')
// NOT THROTTLED PER ADDRESS. Every call here comes from the cabinet’s
// backend — one address, on behalf of every customer at once — so the global
// 600/minute per-IP limit was 600 requests a minute for the whole customer
// base together, and past it the cabinet stopped working for everybody. The
// argument in full, including why a per-address limit protects nothing on a
// route behind `InternalAdminAuthGuard`, is on
// `src/modules/user-hints/controllers/internal-user-hints.controller.ts`.
@SkipThrottle()
export class InternalContestsController {
  public constructor(
    private readonly prismaService: PrismaService,
    private readonly contests: ContestService,
  ) {}

  @Get(':userRef')
  @ApiOperation({ summary: 'Идущие конкурсы, итоги прошедших и мои результаты' })
  public async list(
    @Param('userRef') userRef: string,
    @Query('results') results?: string,
    @Query('view') view?: string,
  ): Promise<readonly CabinetContest[]> {
    const person = await this.resolveUser(userRef);
    const userId = person.id;
    const now = new Date();
    const everybodysResults = results === 'all';
    const iconOnly = view === 'icon';
    const recent = new Date(now.getTime() - PUBLIC_RESULTS_DAYS * 24 * 60 * 60 * 1000);

    // Live contests; drawn ones this person took part in — they want to find
    // out how they did; and, for a cabinet that shows them, every contest
    // drawn lately, plus a recent cancellation this person had entered, so it
    // does not simply vanish from their screen.
    const rows = await this.prismaService.contest.findMany({
      where: iconOnly ? { status: ContestStatus.ACTIVE } : {
        ...(everybodysResults ? {} : { kind: ContestKind.DRAW }),
        OR: [
          { status: ContestStatus.ACTIVE },
          // A leaderboard "enters" everybody it ranks; only its winners keep
          // it on their screen past the public month.
          { status: ContestStatus.DRAWN, kind: ContestKind.DRAW, entries: { some: { userId } } },
          { status: ContestStatus.DRAWN, winners: { some: { userId } } },
          ...(everybodysResults
            ? [
                { status: ContestStatus.DRAWN, drawnAt: { gte: recent }, OR: [
                  { replayOptions: { equals: Prisma.DbNull } },
                  { replayOptions: { path: ['audience'], equals: 'ALL' } },
                ] },
                { status: ContestStatus.CANCELLED, updatedAt: { gte: recent }, entries: { some: { userId } } },
              ]
            : []),
        ],
      },
      orderBy: [{ status: 'asc' }, { endAt: 'desc' }],
      take: 50,
      select: {
        id: true,
        title: true,
        description: true,
        status: true,
        startAt: true,
        endAt: true,
        audienceFilter: true,
        replayOptions: true,
        drawStyle: true,
        drawnAt: true,
        manualDraw: true,
        showOdds: true,
        spendTickets: true,
        ticketsPerPurchase: true,
        ticketsPerReferral: true,
        maxTicketsPerUser: true,
        maxEntries: true,
        channelChatId: true,
        channelJoinUrl: true,
        drawSeed: true,
        drawSeedHash: true,
        drawnEntries: true,
        drawnTickets: true,
        kind: true,
        metric: true,
        minScore: true,
        leaderboardSize: true,
        prizes: {
          orderBy: { place: 'asc' },
          select: { place: true, placeTo: true, kind: true, title: true, amount: true },
        },
        entries: { where: { userId }, select: { id: true, tickets: true } },
        _count: { select: { entries: true } },
      },
    });

    // Who this person may actually enter. Without it the screen offers the
    // button to everybody and the audience filter refuses on tap, which reads
    // as a broken button rather than as a contest that is not for them.
    const eligible = await this.contests.eligibleAmong(
      userId,
      rows.filter((row) => row.status === ContestStatus.ACTIVE),
    );

    const ids = rows.map((row) => row.id);
    const drawnIds = rows.filter((row) => row.status === ContestStatus.DRAWN).map((row) => row.id);
    const replayIds = rows.filter(r => r.replayOptions && r.status === ContestStatus.DRAWN).map(r => r.id);
    const [mine, allWinners, watched] = await Promise.all([
      iconOnly ? Promise.resolve([]) : this.prismaService.contestWinner.findMany({
        where: { userId, contestId: { in: ids } },
        select: {
          contestId: true,
          place: true,
          status: true,
          prizeSnapshot: true,
          outcome: true,
          manualTicketId: true,
          heldForReview: true,
          score: true,
          key: { select: { value: true } },
        },
      }),
      everybodysResults && drawnIds.length > 0
        ? this.prismaService.contestWinner.findMany({
            where: { contestId: { in: drawnIds } },
            orderBy: { place: 'asc' },
            select: {
              contestId: true,
              place: true,
              prizeSnapshot: true,
              score: true,
              user: { select: { name: true, username: true } },
            },
          })
        : Promise.resolve([]),
      !iconOnly && replayIds.length ? this.prismaService.contestReplayView.findMany({
        where: { userId, contestId: { in: replayIds } }, select: { contestId: true },
      }) : Promise.resolve([]),
    ]);
    const seen = new Set(watched.map(r => r.contestId));
    const myWins = new Map(mine.map((win) => [win.contestId, win]));
    const winnersOf = new Map<
      string,
      Array<{ place: number; name: string | null; prizeTitle: Prisma.JsonValue; score: number | null }>
    >();
    for (const win of allWinners) {
      const list = winnersOf.get(win.contestId) ?? [];
      list.push({
        place: win.place,
        name: maskPublicName(win.user.name, win.user.username),
        prizeTitle: (readObject(win.prizeSnapshot)['title'] ?? {}) as Prisma.JsonValue,
        score: win.score === null ? null : Number(win.score),
      });
      winnersOf.set(win.contestId, list);
    }

    const views: CabinetContest[] = [];
    for (const row of rows) {
      const ranked = row.kind === ContestKind.LEADERBOARD;
      const board = !iconOnly && ranked ? await this.contests.leaderboardFor({ ...row, id: row.id }, userId, now) : null;
      const win = myWins.get(row.id) ?? null;
      const entry = row.entries[0] ?? null;
      const replay = !ranked && row.status === ContestStatus.DRAWN ? readReplay(row.replayOptions) : null;
      if (replay && replay.audience === 'ENTRANTS' && !entry) continue;
      const viewed = seen.has(row.id);
      const closed: EntryRefusal | null = readClosedReason(row, now) ??
        (!eligible.has(row.id) ? 'NOT_ELIGIBLE'
          : ranked ? 'AUTOMATIC'
          : !entry && row.maxEntries !== null && row._count.entries >= row.maxEntries ? 'FULL'
          : row.channelChatId !== null && person.telegramId === null ? 'NEEDS_TELEGRAM'
          : null);
      const canPreview = entry !== null || closed === null;
      const spend = !iconOnly && canPreview && row.spendTickets && row.status === ContestStatus.ACTIVE
        ? (await spendBalances(this.prismaService, row, [userId], true)).get(userId)
        : undefined;
      const hasTickets = !iconOnly && canPreview && (!!row.spendTickets || row.ticketsPerPurchase > 0 || row.ticketsPerReferral > 0);
      const myTickets = !hasTickets
        ? 1
        : entry?.tickets != null
          ? entry.tickets
          : row.status === ContestStatus.ACTIVE
            ? spend?.count ?? await this.contests.ticketsOf(row, userId)
            : row.spendTickets ? 0 : 1;
      const poolTickets = !iconOnly && !ranked && row.showOdds && entry
        ? row.status === ContestStatus.DRAWN ? row.drawnTickets
          : row.status === ContestStatus.ACTIVE ? await this.contests.ticketTotal(row) : null
        : null;
      const serial = win ? readObject(win.prizeSnapshot)['winningTicket'] : null;
      views.push({
        ...(iconOnly ? {} : {
          serverTime: now.toISOString(),
          manualDraw: row.manualDraw,
          poolTickets,
          winningTicket: (!replay || replay.showTickets) && typeof serial === 'number' ? serial : null,
          ...(replay && row.drawnAt && winnersOf.get(row.id)?.length ? { replay: {
            style: row.drawStyle, drawnAt: row.drawnAt.toISOString(), viewed,
            autoplay: replay.autoplay && !viewed, repeat: replay.repeat,
          } } : {}),
        }),
        id: row.id,
        title: row.title,
        description: row.description,
        status: row.status,
        startAt: row.startAt.toISOString(),
        endAt: row.endAt.toISOString(),
        entries: board === null ? row._count.entries : board.total,
        prizes: row.prizes,
        kind: row.kind,
        leaderboard:
          board === null
            ? null
            : {
                metric: row.metric,
                currency: board.currency,
                minScore: row.minScore === null ? null : Number(row.minScore),
                top: board.top.map((place) => ({
                  rank: place.rank,
                  name: maskPublicName(place.name, place.username),
                  score: place.score,
                  me: place.userId === userId,
                })),
                total: board.total,
                mine: board.mine,
                toPrize: closed === 'AUTOMATIC' ? board.toPrize : null,
              },
        entered: entry !== null,
        closed,
        myResult:
          win === null
            ? null
            : {
                place: win.place,
                prizeTitle: (readObject(win.prizeSnapshot)['title'] ?? {}) as Prisma.JsonValue,
                status: win.status,
                prize: buildPrize(win.outcome, win.key?.value ?? null),
                ticketId: win.manualTicketId,
                held: win.heldForReview,
                score: win.score === null ? null : Number(win.score),
              },
        channel: row.channelJoinUrl === null ? null : { joinUrl: row.channelJoinUrl },
        tickets: hasTickets
          ? {
              perPurchase: row.ticketsPerPurchase,
              perReferral: row.ticketsPerReferral,
              max: row.maxTicketsPerUser,
              mine: myTickets,
              ...(spend ? { spend } : {}),
            }
          : null,
        seedHash: row.drawSeedHash,
        seed: row.status === ContestStatus.DRAWN ? row.drawSeed : null,
        winners: row.status === ContestStatus.DRAWN && everybodysResults ? (winnersOf.get(row.id) ?? []) : null,
        drawnEntries: row.status === ContestStatus.DRAWN ? row.drawnEntries : null,
        drawnTickets: row.status === ContestStatus.DRAWN && entry && row.showOdds ? row.drawnTickets : null,
      });
    }
    return views;
  }

  @Post(':userRef/:contestId/replay')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Посмотреть сохранённую жеребьёвку без повторной выдачи призов' })
  public async replay(
    @Param('userRef') userRef: string,
    @Param('contestId') contestId: string,
    @Query('auto') auto?: string,
  ) {
    const { id: userId } = await this.resolveUser(userRef);
    const contest = await this.prismaService.contest.findFirst({
      where: { id: contestId, kind: ContestKind.DRAW, status: ContestStatus.DRAWN },
      select: {
        drawnAt: true, replayOptions: true, drawStyle: true, replayFrames: true,
        entries: { where: { userId }, select: { id: true } },
        winners: { orderBy: { place: 'asc' }, select: {
          place: true, userId: true, prizeSnapshot: true,
          user: { select: { name: true, username: true } },
        } },
      },
    });
    const options = readReplay(contest?.replayOptions);
    const recent = Date.now() - PUBLIC_RESULTS_DAYS * 86_400_000;
    if (!contest || !options || (auto === '1' && !options.autoplay) ||
        (!contest.entries.length && (options.audience !== 'ALL' || !contest.drawnAt || contest.drawnAt.getTime() < recent)) ||
        !Array.isArray(contest.replayFrames) || !contest.winners.length ||
        contest.replayFrames.length !== contest.winners.length) {
      throw new NotFoundException('CONTEST_REPLAY_UNAVAILABLE');
    }
    const frames = contest.replayFrames as ReplayFrame[];
    const rounds = contest.winners.map((winner,i) => {
      const frame = frames[i]!;
      return {
        place: winner.place,
        name: maskPublicName(winner.user.name, winner.user.username),
        mine: winner.userId === userId,
        prizeTitle: readObject(winner.prizeSnapshot)['title'] ?? {},
        color: frame.color,
        ...(options.showTickets ? { serial: frame.serial, reel: frame.reel } : {}),
        ...(options.showChances ? { chance: frame.chance, sectors: frame.sectors, landing: frame.landing } : {}),
      };
    });
    // The unique constraint makes two simultaneous first opens on different devices atomic.
    const viewed = await this.prismaService.contestReplayView.createMany({
      data: [{ userId, contestId }], skipDuplicates: true,
    });
    if (!viewed.count && (!options.repeat || auto === '1')) {
      throw new ConflictException('CONTEST_REPLAY_VIEWED');
    }
    return { style: contest.drawStyle, rounds };
  }

  /**
   * Take part. A contest that needs a channel and was not told what Telegram
   * says is refused with the channel attached — and the person's Telegram id,
   * which the cabinet would otherwise have to look up: the cabinet holds the
   * bot token, asks Telegram about exactly that chat and that person, and
   * comes back with the answer in `channelMember`. The id is for the cabinet's
   * backend; it does not pass it on to the browser.
   */
  @Post(':userRef/:contestId/enter')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Участвовать' })
  public async enter(
    @Param('userRef') userRef: string,
    @Param('contestId') contestId: string,
    @Body() dto: EnterContestDto,
  ): Promise<{
    readonly entered: boolean;
    readonly reason: EntryRefusal | null;
    readonly channel?: { readonly chatId: string; readonly joinUrl: string; readonly telegramId: string | null };
  }> {
    const { id: userId, telegramId } = await this.resolveUser(userRef);
    const result = await this.contests.enter({
      contestId,
      userId,
      ...(dto.channelMember === undefined ? {} : { channelMember: dto.channelMember }),
    });
    if (result.reason !== 'CHANNEL_REQUIRED') return result;
    const contest = await this.prismaService.contest.findUnique({
      where: { id: contestId },
      select: { channelChatId: true, channelJoinUrl: true },
    });
    if (contest?.channelChatId == null || contest.channelJoinUrl == null) return result;
    return {
      ...result,
      channel: {
        chatId: contest.channelChatId,
        joinUrl: contest.channelJoinUrl,
        telegramId: telegramId === null ? null : telegramId.toString(),
      },
    };
  }

  private async resolveUser(userRef: string): Promise<{ readonly id: string; readonly telegramId: bigint | null }> {
    const user = await this.prismaService.user.findUnique({
      where: buildUserReferenceWhere(userRef),
      select: { id: true, telegramId: true, isBlocked: true },
    });
    if (user === null || user.isBlocked) throw new NotFoundException('User not found');
    return user;
  }
}

/** What the person actually received. The operator's note never passes through. */
function buildPrize(outcome: Prisma.JsonValue | null, keyValue: string | null): Record<string, unknown> | null {
  const raw = readObject(outcome);
  if (keyValue !== null) return { key: keyValue };
  if (raw['manual'] === true) return null;
  const { points, days, trafficGb, discountPercent, promoCode, spins } = raw;
  const prize = {
    ...(points === undefined ? {} : { points }),
    ...(days === undefined ? {} : { days }),
    ...(trafficGb === undefined ? {} : { trafficGb }),
    ...(discountPercent === undefined ? {} : { discountPercent }),
    ...(promoCode === undefined ? {} : { promoCode }),
    ...(spins === undefined ? {} : { spins }),
  };
  return Object.keys(prize).length === 0 ? null : prize;
}

function readObject(value: Prisma.JsonValue | null): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

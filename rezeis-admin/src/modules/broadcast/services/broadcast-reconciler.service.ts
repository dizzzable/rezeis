import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { BroadcastMessageStatus, BroadcastStatus } from '@prisma/client';

import { PrismaService } from '../../../common/prisma/prisma.service';
import { EVENT_TYPES, SystemEventsService } from '../../../common/services/system-events.service';
import { shouldRunSchedules } from '../../../common/runtime/process-role.util';
import { BroadcastQueueService } from './broadcast-queue.service';
import { BroadcastDeliveryService } from './broadcast-delivery.service';

/**
 * The counterpart to `checkAndFinalize`: what to do about a broadcast that will
 * never finalize on its own.
 *
 * ── Why this exists ───────────────────────────────────────────────────────
 *
 * Two states had no way out, and both were reached in one incident:
 *
 *  - **Stuck in PROCESSING.** A start job that dies partway through its fan-out
 *    leaves recipients PENDING; `checkAndFinalize` returns early while any
 *    remain, so the broadcast never completes, its counters are never written,
 *    and the panel shows `0/400` for ever. The fan-out resumes on a retry now —
 *    but only if a retry comes. When the job is gone entirely, nothing does.
 *  - **A schedule whose job vanished.** `scheduled_at` is the intent; the job is
 *    the mechanism. If the mechanism is lost — a queue wiped, a job removed by
 *    hand — the intent used to be lost with it, silently, because the intent was
 *    never written down. It is now, so it can be noticed.
 *
 * ── Why it re-enqueues rather than failing the row ────────────────────────
 *
 * Both cases are "the work was never done", not "the work was refused". The
 * recipients are still PENDING and still deliverable, and delivery skips anyone
 * already SENT — so the safe move is to put the job back. A broadcast that keeps
 * coming back here is reported, not retried for ever.
 */
@Injectable()
export class BroadcastReconcilerService {
  private readonly logger = new Logger(BroadcastReconcilerService.name);

  /** How long a broadcast may sit in PROCESSING before it is treated as stuck. */
  private static readonly STALE_PROCESSING_MINUTES = 180;

  /** How late a schedule may be before its missing job is treated as lost. */
  private static readonly OVERDUE_SCHEDULE_MINUTES = 5;

  /** Times one broadcast is put back before it is reported instead. */
  private static readonly MAX_REVIVALS = 3;

  private readonly revivals = new Map<string, number>();

  /**
   * Broadcasts this process has already given up on, and said so.
   *
   * The give-up card tells the operator «Автоматически её больше не
   * перезапустят», and the broadcast stays SCHEDULED or PROCESSING — on
   * purpose, so «Рассылки» still offers the same cancel and rebuild. Which
   * means every later pass finds it stranded again: with only the counter,
   * `attempts` went 5, 6, … and the card went out again every ten minutes.
   *
   * In memory, like `revivals`. A restart forgets both, so a broadcast still
   * stranded then gets up to MAX_REVIVALS more attempts and one more card — at
   * most once per process start. Persisting it would need a column the
   * broadcast does not have, and marking it FAILED instead would change what
   * the operator can do with it.
   */
  private readonly givenUp = new Set<string>();

  public constructor(
    private readonly prismaService: PrismaService,
    private readonly queueService: BroadcastQueueService,
    private readonly systemEvents: SystemEventsService,
    // Required, not `@Optional()`: without it the "waiting for its finaliser"
    // branch below would go back to being a silent `continue`, which is the
    // dead end this class exists to remove.
    private readonly deliveryService: BroadcastDeliveryService,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES)
  public async reconcile(): Promise<void> {
    if (!shouldRunSchedules()) return;
    await this.reviveOverdueSchedules();
    await this.reviveStalledDeliveries();
  }

  /** A schedule whose time has passed and whose job is not in the queue. */
  private async reviveOverdueSchedules(): Promise<void> {
    const due = new Date(Date.now() - BroadcastReconcilerService.OVERDUE_SCHEDULE_MINUTES * 60_000);
    const overdue = await this.prismaService.broadcast.findMany({
      where: { status: BroadcastStatus.SCHEDULED, scheduledAt: { lt: due } },
      select: { id: true, scheduledAt: true },
      take: 50,
    });

    for (const broadcast of overdue) {
      // The job may simply be late — a worker that was down comes back and
      // BullMQ promotes it. Only a schedule with NO job behind it is lost.
      if (await this.queueService.hasPendingStart(broadcast.id)) continue;
      await this.revive(broadcast.id, `schedule was due ${broadcast.scheduledAt?.toISOString()}`, 'schedule');
    }
  }

  /**
   * A broadcast that has been mid-flight far too long with work still owed.
   *
   * "Far too long" has to outlast a legitimately slow send, not just a stalled
   * one: a large audience against an unwell relay spends ten seconds per
   * recipient, so a batch alone can run for minutes. Reviving one of those adds
   * a second full set of batch jobs on top of the ones still working — and with
   * the email leg deduplicated but the feed leg only read-then-written, that is
   * how a rescue becomes a duplicate.
   */
  private async reviveStalledDeliveries(): Promise<void> {
    const cutoff = new Date(Date.now() - BroadcastReconcilerService.STALE_PROCESSING_MINUTES * 60_000);
    const stalled = await this.prismaService.broadcast.findMany({
      // A PAUSED broadcast is not stalled (D4): its PENDING rows wait for the
      // operator's resume, and reviving it would undo the pause.
      where: { status: BroadcastStatus.PROCESSING, startedAt: { lt: cutoff }, pausedAt: null },
      select: { id: true },
      take: 50,
    });

    for (const broadcast of stalled) {
      const [pending, total] = await Promise.all([
        this.prismaService.broadcastMessage.count({
          where: { broadcastId: broadcast.id, status: BroadcastMessageStatus.PENDING },
        }),
        this.prismaService.broadcastMessage.count({ where: { broadcastId: broadcast.id } }),
      ]);

      if (pending === 0) {
        // ── "NOTHING PENDING" HAD TWO MEANINGS AND ONE ANSWER ─────────────
        //
        // `continue` was right for only one of them, and the other was a dead
        // end nothing else could reach. Staging CLAIMS the broadcast
        // (DRAFT → PROCESSING) before it resolves the audience, so a container
        // that dies in that window — a deploy, an OOM kill; not a throw, so the
        // catch never runs — leaves PROCESSING with no recipient rows at all.
        // The start job's retry then takes the resume path, finds nothing
        // pending, and completes green. This loop skipped it as "waiting for
        // its finaliser". Nobody was ever messaged, the panel showed 0/0
        // in-flight for ever, and no alert was raised anywhere — while the
        // channel post, queued inside the same claim, had already announced it
        // publicly.
        await (total === 0
          ? this.reportStagingNeverRan(broadcast.id)
          : this.deliveryService.checkAndFinalize(broadcast.id));
        continue;
      }

      if (await this.queueService.hasPendingStart(broadcast.id)) continue;
      await this.revive(broadcast.id, `${pending} recipients still undispatched`, 'stalled');
    }
  }

  /**
   * A broadcast that owns no recipients at all cannot be resumed or finished.
   *
   * Not revived: the claim already happened, so staging will refuse to run
   * again, and re-opening it would risk a second channel post. FAILED is the
   * truthful terminal state — nobody was reached — and it is the one that puts
   * the row somewhere the operator can see and act on.
   */
  private async reportStagingNeverRan(broadcastId: string): Promise<void> {
    const { count } = await this.prismaService.broadcast.updateMany({
      where: { id: broadcastId, status: BroadcastStatus.PROCESSING },
      data: { status: BroadcastStatus.FAILED, completedAt: new Date() },
    });
    if (count === 0) return;
    this.logger.error(`Broadcast ${broadcastId} was claimed but never staged a single recipient`);
    this.systemEvents.error(
      EVENT_TYPES.BROADCAST_STARTED,
      'SYSTEM',
      `Broadcast ${broadcastId} reached NOBODY: it was claimed for sending but no recipients were ever staged. ` +
        'Compose it again — and check the operator channel, which may already carry the announcement.',
      {
        broadcastId,
        reason: 'staging_never_ran',
        // The sentence above is the audit log's English. This is the one the
        // card prints, and on a card titled «Проблема с рассылкой» it is the only
        // text an operator can act on.
        why:
          'Рассылку взяли в работу, но ни один получатель в неё так и не попал — она помечена ' +
          'неудачной.',
        nextSteps:
          'Соберите рассылку заново на странице «Рассылки» и проверьте канал ' +
          'оператора: объявление могло уже выйти.',
      },
    );
  }

  /**
   * `kind` is which of the two rescues this is, and the operator's card says
   * different things for them: a schedule whose job was lost never started, and
   * «остановилась на полпути» — true of a stalled delivery — was a false
   * account of it.
   */
  private async revive(broadcastId: string, why: string, kind: 'schedule' | 'stalled'): Promise<void> {
    // Said once already (`givenUp`): the promise on that card is kept by
    // leaving the broadcast alone, not by repeating the card.
    if (this.givenUp.has(broadcastId)) return;
    const attempts = (this.revivals.get(broadcastId) ?? 0) + 1;
    this.revivals.set(broadcastId, attempts);

    if (attempts > BroadcastReconcilerService.MAX_REVIVALS) {
      this.givenUp.add(broadcastId);
      // Putting it back is not working. Say so once, plainly, and stop — an
      // endless revival loop is how a broken broadcast becomes background noise.
      // NOT `SYSTEM_BROADCAST_SENT`: that type renders as 📢 «Рассылка
      // отправлена», so a rescue notice arrived titled as a successful send and
      // fired the broadcast-sent webhook to every automation subscriber. Exactly
      // the mislabelling the finaliser was fixed for one commit earlier.
      //
      // The reason it was stuck travels as `detail`, not `why`. The incident
      // card prints `why` under «Почему это важно», so «12 recipients still
      // undispatched» stood where the card explains what is at stake; `why` is
      // that explanation, and it is written here for a person.
      this.systemEvents.error(
        EVENT_TYPES.BROADCAST_STARTED,
        'SYSTEM',
        `Broadcast ${broadcastId} could not be resumed after ${BroadcastReconcilerService.MAX_REVIVALS} attempts (${why})`,
        {
          broadcastId,
          attempts,
          detail: why,
          why:
            kind === 'schedule'
              ? 'Запланированную рассылку уже несколько раз ставили в очередь заново, но она так ' +
                'и не стартовала. Автоматически её больше не перезапустят: пока вы не разберётесь ' +
                'с рассылкой, её не получит никто.'
              : 'Рассылку уже несколько раз возвращали в очередь, и она снова останавливалась. ' +
                'Автоматически её больше не перезапустят: кому она ещё не отправлена, те её не ' +
                'получат, пока вы не разберётесь с рассылкой.',
          // Same card, same default to displace: without this it advised opening
          // a .txt with a stack trace, and a queue that stalled has no stack.
          nextSteps:
            'Откройте рассылку на странице «Рассылки» и решите, отменить её или ' +
            'собрать заново; проверьте очередь и связь с ботом.',
        },
      );
      return;
    }

    this.logger.warn(`Reviving broadcast ${broadcastId}: ${why}`);
    await this.queueService.enqueueStart({ broadcastId, adminId: null });
    this.systemEvents.warn(
      EVENT_TYPES.BROADCAST_STARTED,
      'SYSTEM',
      `Broadcast ${broadcastId} was picked up again: ${why}`,
      {
        broadcastId,
        attempts,
        detail: why,
        reason: 'revived',
        // Two different things with one name: the local `why` is the English
        // detail («12 recipients still undispatched») and travels as `detail`;
        // the metadata `why` is what the card prints. Without it the card was
        // «Проблема с рассылкой» and an attempt number, with nothing saying
        // whether the operator has to do anything. They do not.
        why:
          kind === 'schedule'
            ? 'Запланированная рассылка не стартовала в срок: в очереди нет задачи на её запуск. ' +
              'Её поставили в очередь заново — отправка начнётся сама. Вмешиваться не нужно; если ' +
              'не получится снова, придёт отдельная карточка.'
            : 'Рассылка остановилась на полпути, и её вернули в очередь — доставка продолжится ' +
              'сама. Вмешиваться не нужно; если она остановится снова, придёт отдельная карточка.',
      },
    );
  }
}

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BroadcastAudience, BroadcastMessageStatus, BroadcastStatus } from '@prisma/client';

import { EVENT_TYPES } from '../src/common/services/system-events.service';
import { BroadcastDeliveryService } from '../src/modules/broadcast/services/broadcast-delivery.service';
import {
  REIWA_RELAY_QUEUE,
  type ReiwaRelayJobData,
} from '../src/modules/notifications/reiwa-relay.constants';
import { emitRelayUndelivered } from '../src/modules/notifications/reiwa-relay.processor';
import {
  ReiwaRelayQueueService,
  type RelaySubmission,
} from '../src/modules/notifications/services/reiwa-relay-queue.service';
import {
  createUndeliveredRecorder,
  UndeliveredAlertGate,
} from '../src/modules/notifications/undelivered-alert-gate';
import { describeRelayRepeats } from '../src/modules/notifications/undelivered-record';
import { OfflineBullMqQueue } from './helpers/bullmq-offline-queue';

/**
 * Minimal BotNotifierClient stub.
 *
 * `messageId` is what the reiwa bot echoed back, and it now decides the relay
 * STATUS as well: an id is the only evidence a Telegram message exists, so
 * `messageId !== null` is `confirmed` and a bare 2xx is `unconfirmed`. Pass
 * `relayStatus` to model the outcomes an id cannot express — a timeout, a
 * refused connection, a relay that was never configured.
 */
function botNotifier(
  messageId: number | null,
  calls?: unknown[],
  options?: {
    readonly isEnabled?: boolean;
    /**
     * Calls to the fire-and-forget `notifyBroadcast`. The channel post is a
     * `durable` relay event and must go through the queue, so on the paths
     * below this list staying EMPTY is the assertion, not a recording.
     */
    readonly broadcastCalls?: unknown[];
    readonly relayStatus?: string;
    /** Calls to `notifyDev`, which returns `Promise<void>` and drops its outcome. */
    readonly devNotifyCalls?: unknown[];
    /** Calls to `deliverRelayEvent`, the one entry point that reports an outcome. */
    readonly relayEventCalls?: Array<{ event: string; metadata: Record<string, unknown> }>;
    /** Status `deliverRelayEvent` answers with (default: a bodiless 204). */
    readonly devRelayStatus?: string;
  },
): never {
  const status = options?.relayStatus ?? (messageId !== null ? 'confirmed' : 'unconfirmed');
  return {
    notifyUser: async (input: unknown) => {
      calls?.push(input);
      return {
        status,
        messageId,
        // `rejected` always names its HTTP status (the real client does), and
        // the retry classifier reads a `rejected` with NO status as transient.
        httpStatus: status === 'confirmed' ? 200 : status === 'unconfirmed' ? 204 : status === 'rejected' ? 400 : null,
        detail: status === 'rejected' ? 'HTTP 400 Bad Request' : null,
      };
    },
    notifyBroadcast: async (input: unknown) => {
      options?.broadcastCalls?.push(input);
    },
    notifyDev: async (input: unknown) => {
      options?.devNotifyCalls?.push(input);
    },
    deliverRelayEvent: async (event: string, metadata: Record<string, unknown>) => {
      options?.relayEventCalls?.push({ event, metadata });
      const devStatus = options?.devRelayStatus ?? 'unconfirmed';
      return {
        status: devStatus,
        messageId: null,
        httpStatus: devStatus === 'unconfirmed' ? 204 : devStatus === 'confirmed' ? 200 : null,
        detail: devStatus === 'rejected' ? 'HTTP 400 Bad Request' : null,
      };
    },
    isEnabled: options?.isEnabled ?? true,
  } as never;
}

/**
 * Minimal ReiwaRelayQueueService stub.
 *
 * `submit` answers what became of the relay (`RelaySubmission`), and `enqueue`
 * the boolean derived from it — in hand or not. The channel post reads
 * `submit`, because a lost post needs the one fact the boolean drops: whether
 * the relay already recorded the loss. The stub can produce every answer.
 */
function relayQueue(options?: {
  readonly enqueued?: Array<{ event: string; metadata: Record<string, unknown> }>;
  readonly isEnabled?: boolean;
  /** Shorthand for `submission`: `false` is a loss nobody recorded. */
  readonly accepted?: boolean;
  readonly submission?: RelaySubmission;
}): never {
  const submission: RelaySubmission =
    options?.submission ?? (options?.accepted === false ? 'lost-unrecorded' : 'queued');
  return {
    isEnabled: options?.isEnabled ?? true,
    enqueue: async (event: string, metadata: Record<string, unknown>) => {
      options?.enqueued?.push({ event, metadata });
      return submission === 'queued' || submission === 'delivered';
    },
    submit: async (event: string, metadata: Record<string, unknown>) => {
      options?.enqueued?.push({ event, metadata });
      return submission;
    },
  } as never;
}

/**
 * Minimal ReiwaPeerRegistry stub, for the media-relay gate. `can` answers the
 * `bot.broadcast-media-notify` capability for the bot surface — the one
 * `canRelayMedia()` consults. Absent (constructor position 10), the gate is
 * fail-safe: every pre-capability test below runs media through the direct
 * Bot API send exactly as it did before the capability existed.
 */
function reiwaPeers(canBroadcastMedia: boolean): never {
  return {
    view: async (surface: string) => ({
      basis: `stub ${surface}`,
      can: (id: string) => canBroadcastMedia && surface === 'bot' && id === 'bot.broadcast-media-notify',
    }),
  } as never;
}

describe('BroadcastDeliveryService', () => {
  it('stages current audience recipients and transitions draft broadcasts to processing', async () => {
    const createManyCalls: unknown[] = [];
    const broadcastUpdates: unknown[] = [];
    const eventCalls: unknown[] = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async (args: unknown) => {
            assert.deepStrictEqual(args, {
              where: { id: 'broadcast-1' },
              select: {
                id: true,
                status: true,
                audience: true,
                audienceFilter: true,
                // «Тариф» (`audiencePlanId`) is read so the staged recipients can
                // be narrowed by it — it used to be stored, returned and ignored.
                audiencePlanId: true,
                payload: true,
                promoCode: true,
                // Read so a start job that fires while the broadcast is paused
                // stands down instead of staging.
                pausedAt: true,
              },
            });
            return {
              id: 'broadcast-1',
              status: BroadcastStatus.DRAFT,
              audience: BroadcastAudience.TRIAL,
              audienceFilter: null,
              audiencePlanId: null,
              payload: null,
              promoCode: null,
            };
          },
          updateMany: async (args: unknown) => {
            broadcastUpdates.push(args);
            return { count: 1 };
          },
          update: async (args: unknown) => {
            broadcastUpdates.push(args);
          },
        },
        user: {
          findMany: async (args: { readonly where?: { readonly notificationPrefs?: unknown } }) => {
            // Staging asks TWO questions now: the audience, and then who has
            // turned «Рассылки» off (a tiny, JSON-path query subtracted in
            // memory — see `resolveRecipients`). Nobody has, here.
            if (args.where?.notificationPrefs !== undefined) {
              assert.deepStrictEqual(args, {
                where: { notificationPrefs: { path: ['broadcast'], equals: false } },
                select: { id: true },
              });
              return [];
            }
            assert.deepStrictEqual(args, {
              where: {
                isBlocked: false,
                subscriptions: { some: { isTrial: true, status: 'ACTIVE' } },
              },
              select: { id: true },
            });
            return [{ id: 'user-1' }, { id: 'user-2' }];
          },
        },
        broadcastMessage: {
          // The status re-read the delivery loop does before each recipient, so
          // a cancellation landing mid-batch stops the rest. Answers PENDING:
          // these cases are about delivery, not about cancelling.
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          createMany: async (args: unknown) => {
            createManyCalls.push(args);
          },
          findMany: async (args: unknown) => {
            assert.deepStrictEqual(args, {
              where: { broadcastId: 'broadcast-1', status: BroadcastMessageStatus.PENDING },
              select: { id: true },
              orderBy: { createdAt: 'asc' },
            });
            return [{ id: 'message-1' }, { id: 'message-2' }];
          },
        },
      } as never,
      configService('bot-token'),
      { info: (...args: unknown[]) => eventCalls.push(args) } as never,
      { create: async () => 'evt' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(null),
      relayQueue(),
      // Promo gate dependency (position 8). Answers "usable" so these tests
      // exercise what they are about; the gate itself is covered separately.
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    );

    assert.deepStrictEqual(await service.stageRecipients('broadcast-1'), ['message-1', 'message-2']);
    assert.deepStrictEqual(createManyCalls, [
      {
        data: [
          { broadcastId: 'broadcast-1', userId: 'user-1', status: BroadcastMessageStatus.PENDING },
          { broadcastId: 'broadcast-1', userId: 'user-2', status: BroadcastMessageStatus.PENDING },
        ],
      },
    ]);
    assert.equal(JSON.stringify(broadcastUpdates).includes(BroadcastStatus.PROCESSING), true);
    assert.equal(JSON.stringify(eventCalls).includes('recipientCount'), true);
    // The staging progress event keeps `system.broadcast_sent`: splitting the
    // undelivered channel post off into its own type must not quietly move
    // this one too, or every subscriber to "broadcast sent" goes silent.
    const staging = eventCalls.find((args) =>
      JSON.stringify(args).includes('recipientCount'),
    ) as readonly unknown[] | undefined;
    // Staging raises BROADCAST_STARTED. It used to raise the very card the
    // finaliser raises — 📢 «Рассылка отправлена» — before a single message
    // had gone anywhere, so the operator was told a broadcast was sent twice
    // per broadcast and the first one was a lie.
    assert.equal(staging?.[0], EVENT_TYPES.BROADCAST_STARTED);
  });

  it('hands the channel post to the durable relay queue, never to a one-shot notifier call', async () => {
    // The operator-channel copy used to go out through
    // `BotNotifierClient.notifyBroadcast`, which made it the only producer of
    // `reiwa.channel.broadcast` — a `durable`, four-attempt event — that got
    // exactly one attempt, and the only one whose failure was unobservable
    // (the method returns `Promise<void>`; `deliver()` never throws).
    const broadcastCalls: unknown[] = [];
    const enqueued: Array<{ event: string; metadata: Record<string, unknown> }> = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async () => ({
            id: 'broadcast-1',
            status: BroadcastStatus.DRAFT,
            audience: BroadcastAudience.ALL,
            audienceFilter: null,
            payload: { text: 'Channel news', telegramChannelChatId: '-100123' },
            promoCode: null,
          }),
          updateMany: async () => ({ count: 1 }),
          update: async () => undefined,
        },
        user: {
          findMany: async () => [{ id: 'user-1' }],
        },
        broadcastMessage: {
          // The status re-read the delivery loop does before each recipient, so
          // a cancellation landing mid-batch stops the rest. Answers PENDING:
          // these cases are about delivery, not about cancelling.
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          createMany: async () => undefined,
          findMany: async () => [{ id: 'message-1' }],
        },
      } as never,
      configService('bot-token'),
      { info: () => undefined } as never,
      { create: async () => 'evt' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(null, undefined, { isEnabled: true, broadcastCalls }),
      relayQueue({ enqueued }),
      // Promo gate dependency (position 8). Answers "usable" so these tests
      // exercise what they are about; the gate itself is covered separately.
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    );

    await service.stageRecipients('broadcast-1');

    assert.deepStrictEqual(
      broadcastCalls,
      [],
      'the channel post must not bypass the queue with a direct notifier call',
    );
    assert.equal(enqueued.length, 1, 'exactly one channel post per staged broadcast');
    const job = enqueued[0];
    assert.equal(job?.event, 'reiwa.channel.broadcast');
    assert.equal(job?.metadata['chatId'], '-100123');
    assert.equal(String(job?.metadata['text']).includes('Channel news'), true);
    // The stable key is what makes the retries safe: the queue derives its
    // `jobId` from it and the bot dedups replays on it, so no attempt of this
    // job can become a second post in the channel.
    assert.equal(job?.metadata['eventId'], 'broadcast-channel:broadcast-1');
  });

  it('records a channel post the queue would not accept, instead of losing it', async () => {
    // A post the relay lost WITHOUT recording it (`lost-unrecorded`). Nothing
    // durable is holding it, nothing has reported it, and the operator asked
    // for it — so it has to reach a surface they can see. The old code could
    // not report this at all: its `catch` was unreachable on a delivery
    // failure.
    const events: Array<{ type: string; severity: string; message: string; metadata?: unknown }> = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async () => ({
            id: 'broadcast-1',
            status: BroadcastStatus.DRAFT,
            audience: BroadcastAudience.ALL,
            audienceFilter: null,
            payload: { text: 'Channel news', telegramChannelChatId: '-100123' },
            promoCode: null,
          }),
          updateMany: async () => ({ count: 1 }),
          update: async () => undefined,
        },
        user: { findMany: async () => [] },
        broadcastMessage: { createMany: async () => undefined, findMany: async () => [] },
      } as never,
      configService('bot-token'),
      {
        info: (type: string, _c: string, message: string, metadata?: unknown) =>
          events.push({ type, severity: 'INFO', message, metadata }),
        warn: (type: string, _c: string, message: string, metadata?: unknown) =>
          events.push({ type, severity: 'WARNING', message, metadata }),
      } as never,
      { create: async () => 'evt' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(null, undefined, { isEnabled: true }),
      relayQueue({ accepted: false }),
      // Promo gate dependency (position 8). Answers "usable" so these tests
      // exercise what they are about; the gate itself is covered separately.
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    );

    await service.stageRecipients('broadcast-1');

    const warning = events.find((e) => e.severity === 'WARNING');
    assert.ok(
      warning,
      'a channel post that never entered durable delivery must raise an operator-visible event',
    );
    assert.equal(
      JSON.stringify(warning.metadata).includes('dropped'),
      true,
      `the event must say what happened; got ${JSON.stringify(warning)}`,
    );

    // …and under its own name. This warning used to be emitted as
    // `system.broadcast_sent`, whose card is presented as 📢 «Рассылка
    // отправлена» — a headline claiming the exact thing the body denies. Worse
    // than cosmetic: every tick-box, filter and automation rule watching for
    // "broadcast sent" fired here, in the middle of staging, on a failure.
    assert.equal(
      warning.type,
      EVENT_TYPES.BROADCAST_CHANNEL_POST_UNDELIVERED,
      'an undelivered channel post needs a type that says so',
    );
    assert.notEqual(
      warning.type,
      EVENT_TYPES.SYSTEM_BROADCAST_SENT,
      'a failure must not be filed under the success everyone subscribes to',
    );
  });

  it('never queues a channel post when the reiwa relay is disabled, and says so', async () => {
    const broadcastCalls: unknown[] = [];
    const enqueued: Array<{ event: string; metadata: Record<string, unknown> }> = [];
    const events: Array<{ type: string; severity: string; metadata?: unknown }> = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async () => ({
            id: 'broadcast-1',
            status: BroadcastStatus.DRAFT,
            audience: BroadcastAudience.ALL,
            audienceFilter: null,
            payload: { text: 'Channel news', telegramChannelChatId: '-100123' },
            promoCode: null,
          }),
          updateMany: async () => ({ count: 1 }),
          update: async () => undefined,
        },
        user: { findMany: async () => [] },
        broadcastMessage: { createMany: async () => undefined, findMany: async () => [] },
      } as never,
      configService('bot-token'),
      {
        info: (type: string, _c: string, _m: string, metadata?: unknown) =>
          events.push({ type, severity: 'INFO', metadata }),
        warn: (type: string, _c: string, _m: string, metadata?: unknown) =>
          events.push({ type, severity: 'WARNING', metadata }),
      } as never,
      { create: async () => 'evt' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(null, undefined, { isEnabled: false, broadcastCalls }),
      relayQueue({ enqueued, isEnabled: false }),
      // Promo gate dependency (position 8). Answers "usable" so these tests
      // exercise what they are about; the gate itself is covered separately.
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    );

    await service.stageRecipients('broadcast-1');

    assert.deepStrictEqual(broadcastCalls, []);
    assert.deepStrictEqual(
      enqueued,
      [],
      'queuing against an unconfigured relay banks jobs that can only fail',
    );
    // Silent about the network, not about the operator: they set a channel id
    // on this broadcast and it is never going to be posted.
    const warning = events.find((e) => e.severity === 'WARNING');
    assert.ok(warning, 'a configured channel that cannot be reached must be reported');
    assert.equal(JSON.stringify(warning.metadata).includes('disabled'), true);
    assert.equal(warning.type, EVENT_TYPES.BROADCAST_CHANNEL_POST_UNDELIVERED);
  });

  /**
   * One lost post, one card, and it names the post. When Redis refuses the job
   * and the relay's one direct attempt fails too, the relay records
   * `reiwa.relay_undelivered` for the post — and this service used to add
   * `broadcast.channel_post_undelivered` for the same post, two cards for one
   * loss. Then it stopped adding its own whenever the relay had "recorded" the
   * loss — and the relay's alert gate may only have COUNTED it into an earlier
   * card, so a second broadcast's lost post produced no card at all.
   *
   * Run through the REAL producer and the REAL alert gate, over one broadcast
   * table the relay and this service both write, because every one of those
   * defects lived in a seam between them.
   */
  function broadcastTable(ids: readonly string[]) {
    const rows = new Map(
      ids.map((id) => [
        id,
        {
          id,
          status: BroadcastStatus.DRAFT as BroadcastStatus,
          audience: BroadcastAudience.ALL,
          audienceFilter: null,
          payload: { text: `News ${id}`, telegramChannelChatId: '-100123' },
          promoCode: null,
          channelChatId: null as string | null,
          channelMessageId: null as bigint | null,
        },
      ]),
    );
    const broadcast = {
      findUnique: async (args: { where: { id: string } }) => rows.get(args.where.id) ?? null,
      // Honours the two conditions the writers use: the staging claim's status,
      // and the channel-post write's `channelMessageId: null`.
      updateMany: async (args: {
        where: { id: string; status?: { in: readonly string[] }; channelMessageId?: null };
        data: Record<string, unknown>;
      }) => {
        const row = rows.get(args.where.id);
        if (row === undefined) return { count: 0 };
        if (args.where.status !== undefined && !args.where.status.in.includes(row.status)) return { count: 0 };
        if ('channelMessageId' in args.where && row.channelMessageId !== null) return { count: 0 };
        Object.assign(row, args.data);
        return { count: 1 };
      },
      update: async () => undefined,
    };
    return { rows, broadcast };
  }

  function stagingWithRealRelay(
    cabinet: () => Promise<Record<string, unknown>>,
    ids: readonly string[] = ['broadcast-1'],
  ) {
    const alerts: Array<{ readonly type: string; readonly message: string; readonly metadata?: Record<string, unknown> }> =
      [];
    const events = {
      info: () => undefined,
      warn: (type: string, _c: string, message: string, metadata?: Record<string, unknown>) =>
        alerts.push({ type, message, metadata }),
    };
    const table = broadcastTable(ids);
    const queue = new OfflineBullMqQueue<ReiwaRelayJobData>(REIWA_RELAY_QUEUE);
    queue.goDown();
    const relay = new ReiwaRelayQueueService(
      queue.asQueue(),
      { isEnabled: true, deliverRelayEvent: cabinet } as never,
      // The recorder as `ReiwaRelayModule` binds it: the gate, then the emit.
      createUndeliveredRecorder({
        gate: new UndeliveredAlertGate(null),
        emit: (record) => emitRelayUndelivered(events, record),
        describeRepeats: describeRelayRepeats,
      }),
      { broadcast: table.broadcast } as never,
    );
    const service = new BroadcastDeliveryService(
      {
        broadcast: table.broadcast,
        user: { findMany: async () => [] },
        broadcastMessage: { createMany: async () => undefined, findMany: async () => [] },
      } as never,
      configService('bot-token'),
      events as never,
      { create: async () => 'evt' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(null, undefined, { isEnabled: true }),
      relay,
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    );
    return { service, alerts, rows: table.rows };
  }

  /** The cards that name this broadcast's channel post, whichever producer raised them. */
  function cardsNaming(
    alerts: ReadonlyArray<{ readonly type: string; readonly metadata?: Record<string, unknown> }>,
    broadcastId: string,
  ) {
    return alerts.filter(
      (alert) =>
        (alert.type === EVENT_TYPES.REIWA_RELAY_UNDELIVERED ||
          alert.type === EVENT_TYPES.BROADCAST_CHANNEL_POST_UNDELIVERED) &&
        alert.metadata?.['broadcastId'] === broadcastId,
    );
  }

  it('raises one alert for a post the relay lost and carded, not two', async () => {
    const { service, alerts } = stagingWithRealRelay(async () => ({
      status: 'rejected',
      messageId: null,
      httpStatus: 422,
      detail: 'HTTP 422 Unprocessable Entity: Bad Request: chat not found',
    }));

    await service.stageRecipients('broadcast-1');

    assert.deepStrictEqual(
      alerts.map((alert) => alert.type),
      [EVENT_TYPES.REIWA_RELAY_UNDELIVERED],
      'the relay already said the post was lost, and why',
    );
    assert.equal(cardsNaming(alerts, 'broadcast-1').length, 1, 'and that card names the broadcast');
  });

  it('cards the second broadcast’s lost post too, while the cabinet stays unreachable', async () => {
    // The reviewer's reproduction: Redis refuses the add, the cabinet is down,
    // two broadcasts post to one channel within the cooldown. Broadcast B's
    // post used to vanish without a card.
    const { service, alerts, rows } = stagingWithRealRelay(
      async () => ({ status: 'failed', messageId: null, httpStatus: null, detail: 'fetch failed' }),
      ['broadcast-A', 'broadcast-B'],
    );

    await service.stageRecipients('broadcast-A');
    await service.stageRecipients('broadcast-B');

    for (const id of ['broadcast-A', 'broadcast-B']) {
      assert.equal(cardsNaming(alerts, id).length, 1, `exactly one card names ${id}: ${JSON.stringify(alerts)}`);
    }
    assert.equal(alerts.length, 2, 'and nothing else');
    // Neither post went up, and the page must not say one did.
    for (const id of ['broadcast-A', 'broadcast-B']) {
      assert.equal(await service.channelPostState(id), 'no-post', id);
      assert.equal(rows.get(id)?.channelMessageId, null);
    }
  });

  it('keeps presenting a post that may have gone up as one it cannot address', async () => {
    // A timeout: the cabinet may have posted it after the panel stopped
    // waiting. "No post" would hide a public copy.
    const { service } = stagingWithRealRelay(async () => ({
      status: 'timeout',
      messageId: null,
      httpStatus: null,
      detail: 'timed out after 10000ms',
    }));

    await service.stageRecipients('broadcast-1');

    assert.equal(await service.channelPostState('broadcast-1'), 'unaddressable');
  });

  it('raises none for a post the relay’s direct attempt delivered', async () => {
    const { service, alerts } = stagingWithRealRelay(async () => ({
      status: 'confirmed',
      messageId: 91,
      httpStatus: 200,
      detail: null,
    }));

    await service.stageRecipients('broadcast-1');

    assert.deepStrictEqual(alerts, []);
    assert.equal(await service.channelPostState('broadcast-1'), 'addressable');
  });

  it('raises its own card, naming the broadcast, when the relay’s record was only counted', async () => {
    const events: Array<{ type: string; message: string; metadata?: Record<string, unknown> }> = [];
    const table = broadcastTable(['broadcast-1']);
    const service = new BroadcastDeliveryService(
      {
        broadcast: table.broadcast,
        user: { findMany: async () => [] },
        broadcastMessage: { createMany: async () => undefined, findMany: async () => [] },
      } as never,
      configService('bot-token'),
      {
        info: () => undefined,
        warn: (type: string, _c: string, message: string, metadata?: Record<string, unknown>) =>
          events.push({ type, message, metadata }),
      } as never,
      { create: async () => 'evt' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(null, undefined, { isEnabled: true }),
      relayQueue({ submission: 'lost-counted' }),
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    );

    await service.stageRecipients('broadcast-1');

    assert.deepStrictEqual(
      events.map((event) => event.type),
      [EVENT_TYPES.BROADCAST_CHANNEL_POST_UNDELIVERED],
      'counted is not carded: no card named this post yet',
    );
    assert.match(events[0]?.message ?? '', /broadcast-1/);
  });

  it('records a post the relay never saw as never published', async () => {
    // The relay not configured: nothing was attempted, so there is no copy to
    // recall or to remove by hand.
    const table = broadcastTable(['broadcast-1']);
    const service = new BroadcastDeliveryService(
      {
        broadcast: table.broadcast,
        user: { findMany: async () => [] },
        broadcastMessage: { createMany: async () => undefined, findMany: async () => [] },
      } as never,
      configService('bot-token'),
      { info: () => undefined, warn: () => undefined } as never,
      { create: async () => 'evt' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(null, undefined, { isEnabled: false }),
      relayQueue({ isEnabled: false }),
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    );

    await service.stageRecipients('broadcast-1');

    assert.equal(await service.channelPostState('broadcast-1'), 'no-post');
  });

  it('still raises its own alert for a post nobody else recorded', async () => {
    for (const submission of ['lost-unrecorded', 'lost-counted', 'disabled'] as const) {
      const events: Array<{ type: string; severity: string; metadata?: unknown }> = [];
      const service = new BroadcastDeliveryService(
        {
          broadcast: {
            findUnique: async () => ({
              id: 'broadcast-1',
              status: BroadcastStatus.DRAFT,
              audience: BroadcastAudience.ALL,
              audienceFilter: null,
              payload: { text: 'Channel news', telegramChannelChatId: '-100123' },
              promoCode: null,
            }),
            updateMany: async () => ({ count: 1 }),
            update: async () => undefined,
          },
          user: { findMany: async () => [] },
          broadcastMessage: { createMany: async () => undefined, findMany: async () => [] },
        } as never,
        configService('bot-token'),
        {
          info: (type: string, _c: string, _m: string, metadata?: unknown) =>
            events.push({ type, severity: 'INFO', metadata }),
          warn: (type: string, _c: string, _m: string, metadata?: unknown) =>
            events.push({ type, severity: 'WARNING', metadata }),
        } as never,
        { create: async () => 'evt' } as never,
        { getDecryptedBotToken: async () => null } as never,
        botNotifier(null, undefined, { isEnabled: true }),
        relayQueue({ submission }),
        { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
      );

      await service.stageRecipients('broadcast-1');

      const warnings = events.filter((e) => e.severity === 'WARNING');
      assert.deepStrictEqual(
        warnings.map((w) => w.type),
        [EVENT_TYPES.BROADCAST_CHANNEL_POST_UNDELIVERED],
        submission,
      );
    }
  });

  it('no-ops staging (no channel post, no rows) when the atomic claim is lost to a retry', async () => {
    const broadcastCalls: unknown[] = [];
    const enqueued: Array<{ event: string; metadata: Record<string, unknown> }> = [];
    const createManyCalls: unknown[] = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async () => ({
            id: 'broadcast-1',
            status: BroadcastStatus.DRAFT,
            audience: BroadcastAudience.ALL,
            audienceFilter: null,
            payload: { text: 'Channel news', telegramChannelChatId: '-100123' },
            promoCode: null,
          }),
          // Claim lost (another attempt already flipped DRAFT→PROCESSING).
          updateMany: async () => ({ count: 0 }),
          update: async () => undefined,
        },
        user: { findMany: async () => [{ id: 'user-1' }] },
        broadcastMessage: {
          // The status re-read the delivery loop does before each recipient, so
          // a cancellation landing mid-batch stops the rest. Answers PENDING:
          // these cases are about delivery, not about cancelling.
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          createMany: async (args: unknown) => {
            createManyCalls.push(args);
          },
          findMany: async () => [{ id: 'message-1' }],
        },
      } as never,
      configService('bot-token'),
      { info: () => undefined } as never,
      { create: async () => 'evt' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(null, undefined, { isEnabled: true, broadcastCalls }),
      relayQueue({ enqueued }),
      // Promo gate dependency (position 8). Answers "usable" so these tests
      // exercise what they are about; the gate itself is covered separately.
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    );

    assert.deepStrictEqual(await service.stageRecipients('broadcast-1'), []);
    // Neither a channel post nor recipient rows on a lost claim. The claim is
    // what makes queuing the post safe: it is the guarantee that exactly one
    // job is ever enqueued for this broadcast.
    assert.equal(broadcastCalls.length, 0);
    assert.deepStrictEqual(enqueued, []);
    assert.equal(createManyCalls.length, 0);
  });

  it('marks the broadcast FAILED (never stuck PROCESSING) when staging throws after the claim', async () => {
    const broadcastUpdates: unknown[] = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async () => ({
            id: 'broadcast-1',
            status: BroadcastStatus.DRAFT,
            audience: BroadcastAudience.ALL,
            audienceFilter: null,
            payload: { text: 'News' },
            promoCode: null,
          }),
          updateMany: async () => ({ count: 1 }),
          update: async (args: unknown) => {
            broadcastUpdates.push(args);
          },
        },
        // resolveRecipients throws → post-claim failure path.
        user: {
          findMany: async () => {
            throw new Error('db down');
          },
        },
        broadcastMessage: {
          // The status re-read the delivery loop does before each recipient, so
          // a cancellation landing mid-batch stops the rest. Answers PENDING:
          // these cases are about delivery, not about cancelling.
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          createMany: async () => undefined,
          findMany: async () => [],
        },
      } as never,
      configService('bot-token'),
      { info: () => undefined } as never,
      { create: async () => 'evt' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(null, undefined, { isEnabled: false }),
      relayQueue(),
      // Promo gate dependency (position 8). Answers "usable" so these tests
      // exercise what they are about; the gate itself is covered separately.
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    );

    assert.deepStrictEqual(await service.stageRecipients('broadcast-1'), []);
    // The catch path set a terminal FAILED status (no stuck PROCESSING).
    const failedWrite = broadcastUpdates.find((u) => {
      const data = (u as { data?: { status?: string } }).data;
      return data?.status === BroadcastStatus.FAILED;
    });
    assert.notEqual(failedWrite, undefined);
  });

  it('delivers text broadcasts via the reiwa bot and persists the returned message id', async () => {
    const fetchCalls: unknown[] = [];
    const messageUpdates: unknown[] = [];
    const broadcastUpdates: unknown[] = [];
    const createCalls: Array<{ skipTelegram?: boolean }> = [];
    const notifyCalls: unknown[] = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) => {
            if (args.select?.payload) {
              return {
                id: 'broadcast-1',
                status: BroadcastStatus.PROCESSING,
                payload: { text: 'Hello user', mediaType: 'none', parseMode: 'HTML' },
              };
            }
            return { status: BroadcastStatus.PROCESSING };
          },
          update: async (args: unknown) => {
            broadcastUpdates.push(args);
          },
        },
        broadcastMessage: {
          // The status re-read the delivery loop does before each recipient, so
          // a cancellation landing mid-batch stops the rest. Answers PENDING:
          // these cases are about delivery, not about cancelling.
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          findMany: async () => [{ id: 'message-1', userId: 'user-1' }],
          // `markFailed` writes conditionally now (`where { id, status: PENDING }`)
          // so it cannot overwrite a CANCELED the operator just set. Recorded
          // into the same list, so the assertions below still see the write.
          updateMany: async (args: unknown) => {
            messageUpdates.push(args);
            return { count: 1 };
          },
          update: async (args: unknown) => {
            messageUpdates.push(args);
          },
          count: async (args: { readonly where: { readonly status: BroadcastMessageStatus } }) => {
            if (args.where.status === BroadcastMessageStatus.PENDING) return 0;
            if (args.where.status === BroadcastMessageStatus.SENT) return 1;
            return 0;
          },
        },
        // `deliverBatch` asks the feed which recipients already have their row
        // for this broadcast; nobody does on a first pass.
        userNotificationEvent: { findMany: async () => [] },
        user: {
          findUnique: async () => ({ telegramId: 12345n }),
        },
      } as never,
      configService('bot-token'),
      { info: () => undefined } as never,
      {
        create: async (input: { skipTelegram?: boolean }) => {
          createCalls.push(input);
          return 'evt';
        },
      } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(777, notifyCalls),
      relayQueue(),
      // Promo gate dependency (position 8). Answers "usable" so these tests
      // exercise what they are about; the gate itself is covered separately.
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    );

    await withFetch(async (input, init) => {
      fetchCalls.push({ input, init });
      return { ok: true, json: async () => ({}), text: async () => '' } as Response;
    }, async () => {
      assert.deepStrictEqual(await service.deliverBatch('broadcast-1', ['message-1']), {
        sent: 1,
        failed: 0,
        unresolved: 0,
        emailAttempted: 0,
        emailSent: 0,
      });
    });

    // Text goes through the reiwa bot (botNotifier), not a direct
    // api.telegram.org call. The feed create skips the fanout's Telegram leg.
    assert.equal(fetchCalls.length, 0);
    assert.equal(createCalls[0]?.skipTelegram, true);
    assert.equal(notifyCalls.length, 1);
    const messageUpdate = messageUpdates[0] as {
      readonly data: { readonly status: BroadcastMessageStatus; readonly telegramMessageId: bigint | null };
    };
    assert.equal(messageUpdate.data.status, BroadcastMessageStatus.SENT);
    // The bot-returned message id is persisted for later edit/delete.
    assert.equal(messageUpdate.data.telegramMessageId, 777n);
    assert.equal(JSON.stringify(broadcastUpdates).includes(BroadcastStatus.COMPLETED), true);
  });

  it('delivers text broadcasts even when BOT_TOKEN is missing (via the reiwa bot)', async () => {
    const messageUpdates: unknown[] = [];
    const createCalls: Array<{ skipTelegram?: boolean }> = [];
    const fetchCalls: unknown[] = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) => {
            if (args.select?.payload) {
              return {
                id: 'broadcast-1',
                status: BroadcastStatus.PROCESSING,
                payload: { text: 'Important news', mediaType: 'none' },
              };
            }
            return { status: BroadcastStatus.PROCESSING };
          },
          update: async () => undefined,
        },
        broadcastMessage: {
          // The status re-read the delivery loop does before each recipient, so
          // a cancellation landing mid-batch stops the rest. Answers PENDING:
          // these cases are about delivery, not about cancelling.
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          findMany: async () => [{ id: 'message-1', userId: 'user-1' }],
          // `markFailed` writes conditionally now (`where { id, status: PENDING }`)
          // so it cannot overwrite a CANCELED the operator just set. Recorded
          // into the same list, so the assertions below still see the write.
          updateMany: async (args: unknown) => {
            messageUpdates.push(args);
            return { count: 1 };
          },
          update: async (args: unknown) => {
            messageUpdates.push(args);
          },
          count: async (args: { readonly where: { readonly status: BroadcastMessageStatus } }) => {
            if (args.where.status === BroadcastMessageStatus.PENDING) return 0;
            if (args.where.status === BroadcastMessageStatus.SENT) return 1;
            return 0;
          },
        },
        // `deliverBatch` asks the feed which recipients already have their row
        // for this broadcast; nobody does on a first pass.
        userNotificationEvent: { findMany: async () => [] },
        user: {
          findUnique: async () => ({ telegramId: 12345n }),
        },
      } as never,
      configService(null),
      { info: () => undefined } as never,
      {
        create: async (input: { skipTelegram?: boolean }) => {
          createCalls.push(input);
          return 'evt';
        },
      } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(888),
      relayQueue(),
      // Promo gate dependency (position 8). Answers "usable" so these tests
      // exercise what they are about; the gate itself is covered separately.
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    );

    await withFetch(async (input, init) => {
      fetchCalls.push({ input, init });
      return { ok: true, json: async () => ({}), text: async () => '' } as Response;
    }, async () => {
      assert.deepStrictEqual(await service.deliverBatch('broadcast-1', ['message-1']), {
        sent: 1,
        failed: 0,
        unresolved: 0,
        emailAttempted: 0,
        emailSent: 0,
      });
    });

    // No direct Telegram call (no token), but the reiwa bot delivered it.
    assert.equal(fetchCalls.length, 0);
    assert.equal(createCalls.length, 1);
    const update = messageUpdates[0] as { readonly data: { readonly status: BroadcastMessageStatus } };
    assert.equal(update.data.status, BroadcastMessageStatus.SENT);
  });

  it('emails recipients with an address when emailEnabled is set, without affecting SENT/FAILED outcome', async () => {
    const messageUpdates: unknown[] = [];
    const emailCalls: unknown[] = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) => {
            if (args.select?.payload) {
              return {
                id: 'broadcast-1',
                status: BroadcastStatus.PROCESSING,
                payload: { title: 'Hi', text: 'Hello user', mediaType: 'none', emailEnabled: true },
              };
            }
            return { status: BroadcastStatus.PROCESSING };
          },
          update: async () => undefined,
        },
        broadcastMessage: {
          // The status re-read the delivery loop does before each recipient, so
          // a cancellation landing mid-batch stops the rest. Answers PENDING:
          // these cases are about delivery, not about cancelling.
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          findMany: async () => [{ id: 'message-1', userId: 'user-1' }],
          // `markFailed` writes conditionally now (`where { id, status: PENDING }`)
          // so it cannot overwrite a CANCELED the operator just set. Recorded
          // into the same list, so the assertions below still see the write.
          updateMany: async (args: unknown) => {
            messageUpdates.push(args);
            return { count: 1 };
          },
          update: async (args: unknown) => {
            messageUpdates.push(args);
          },
          count: async (args: { readonly where: { readonly status: BroadcastMessageStatus } }) => {
            if (args.where.status === BroadcastMessageStatus.PENDING) return 0;
            if (args.where.status === BroadcastMessageStatus.SENT) return 1;
            return 0;
          },
        },
        // `deliverBatch` asks the feed which recipients already have their row
        // for this broadcast; nobody does on a first pass.
        userNotificationEvent: { findMany: async () => [] },
        user: {
          // The address is the WEB ACCOUNT's, and only once it is verified —
          // the same rule the notification fanout applies. `User.email` has no
          // verification column, so it is not a candidate any more.
          findUnique: async () => ({
            telegramId: null,
            notificationPrefs: null,
            webAccount: { email: '[email protected]', emailVerifiedAt: new Date() },
          }),
        },
      } as never,
      configService('bot-token'),
      { info: () => undefined } as never,
      { create: async () => 'evt' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(null),
      relayQueue(),
      // Promo gate dependency (position 8). Answers "usable" so these tests
      // exercise what they are about; the gate itself is covered separately.
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
      undefined,
      {
        isEnabled: async () => true,
        send: async (input: unknown) => {
          emailCalls.push(input);
        },
      } as never,
    );

    // The tally is the point: the channel had no counter of any kind, so an
    // operator could not tell one letter sent from none, and a broadcast with
    // SMTP switched off still reported completion.
    assert.deepStrictEqual(await service.deliverBatch('broadcast-1', ['message-1']), {
      sent: 1,
      failed: 0,
      unresolved: 0,
      emailAttempted: 1,
      emailSent: 1,
    });
    assert.equal(emailCalls.length, 1);
    const email = emailCalls[0] as { readonly to: string; readonly subject: string };
    assert.equal(email.to, '[email protected]');
    assert.equal(email.subject, 'Hi');
    const update = messageUpdates[0] as { readonly data: { readonly status: BroadcastMessageStatus } };
    assert.equal(update.data.status, BroadcastMessageStatus.SENT);
  });

  it('skips email delivery when emailEnabled is unset, even with an address on file', async () => {
    const emailCalls: unknown[] = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) => {
            if (args.select?.payload) {
              return {
                id: 'broadcast-1',
                status: BroadcastStatus.PROCESSING,
                payload: { text: 'Hello user', mediaType: 'none' },
              };
            }
            return { status: BroadcastStatus.PROCESSING };
          },
          update: async () => undefined,
        },
        broadcastMessage: {
          // The status re-read the delivery loop does before each recipient, so
          // a cancellation landing mid-batch stops the rest. Answers PENDING:
          // these cases are about delivery, not about cancelling.
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          findMany: async () => [{ id: 'message-1', userId: 'user-1' }],
          update: async () => undefined,
          count: async () => 0,
        },
        // `deliverBatch` asks the feed which recipients already have their row
        // for this broadcast; nobody does on a first pass.
        userNotificationEvent: { findMany: async () => [] },
        user: {
          // The address is the WEB ACCOUNT's, and only once it is verified —
          // the same rule the notification fanout applies. `User.email` has no
          // verification column, so it is not a candidate any more.
          findUnique: async () => ({
            telegramId: null,
            notificationPrefs: null,
            webAccount: { email: '[email protected]', emailVerifiedAt: new Date() },
          }),
        },
      } as never,
      configService('bot-token'),
      { info: () => undefined } as never,
      { create: async () => 'evt' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(null),
      relayQueue(),
      // Promo gate dependency (position 8). Answers "usable" so these tests
      // exercise what they are about; the gate itself is covered separately.
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
      undefined,
      {
        isEnabled: async () => true,
        send: async (input: unknown) => {
          emailCalls.push(input);
        },
      } as never,
    );

    await service.deliverBatch('broadcast-1', ['message-1']);
    assert.equal(emailCalls.length, 0);
  });

  it('sanitizes Telegram provider failures on the media path before persisting errors', async () => {
    const messageUpdates: unknown[] = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) => {
            if (args.select?.payload) {
              return {
                id: 'broadcast-1',
                status: BroadcastStatus.PROCESSING,
                payload: { text: 'Hello user', mediaType: 'photo', mediaFileId: 'file-1' },
              };
            }
            return { status: BroadcastStatus.PROCESSING };
          },
          update: async () => undefined,
        },
        broadcastMessage: {
          // The status re-read the delivery loop does before each recipient, so
          // a cancellation landing mid-batch stops the rest. Answers PENDING:
          // these cases are about delivery, not about cancelling.
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          findMany: async () => [{ id: 'message-1', userId: 'user-1' }],
          // `markFailed` writes conditionally now (`where { id, status: PENDING }`)
          // so it cannot overwrite a CANCELED the operator just set. Recorded
          // into the same list, so the assertions below still see the write.
          updateMany: async (args: unknown) => {
            messageUpdates.push(args);
            return { count: 1 };
          },
          update: async (args: unknown) => {
            messageUpdates.push(args);
          },
          count: async () => 0,
        },
        // `deliverBatch` asks the feed which recipients already have their row
        // for this broadcast; nobody does on a first pass.
        userNotificationEvent: { findMany: async () => [] },
        user: {
          findUnique: async () => ({ telegramId: 12345n }),
        },
      } as never,
      configService('bot-token'),
      { info: () => undefined } as never,
      // Feed write fails too, so the message is FAILED with the (sanitized)
      // media Telegram error rather than SENT via the feed fallback.
      { create: async () => { throw new Error('feed down'); } } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(null),
      relayQueue(),
      // Promo gate dependency (position 8). Answers "usable" so these tests
      // exercise what they are about; the gate itself is covered separately.
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    );

    await withFetch(async () => {
      throw new Error('telegram outage https://api.telegram.org/botbot-token/sendMessage chat 12345 secret');
    }, async () => {
      assert.deepStrictEqual(await service.deliverBatch('broadcast-1', ['message-1']), {
        sent: 0,
        failed: 1,
        unresolved: 0,
        emailAttempted: 0,
        emailSent: 0,
      });
    });

    const persisted = JSON.stringify(messageUpdates);
    assert.equal(persisted.includes('bot-token'), false);
    assert.equal(persisted.includes('12345'), false);
    assert.equal(persisted.includes('api.telegram.org'), false);
    assert.equal(persisted.includes('[telegram api url hidden]'), true);
    assert.equal(persisted.includes('[chat-id hidden]'), true);
  });

  it('marks FAILED when the media Telegram send fails, even though the feed row landed', async () => {
    const messageUpdates: Array<{ data: Record<string, unknown> }> = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) => {
            if (args.select?.payload) {
              return {
                id: 'broadcast-1',
                status: BroadcastStatus.PROCESSING,
                payload: { text: 'Hello', mediaType: 'photo', mediaFileId: 'file-1' },
              };
            }
            return { status: BroadcastStatus.PROCESSING };
          },
          update: async () => undefined,
        },
        broadcastMessage: {
          // The status re-read the delivery loop does before each recipient, so
          // a cancellation landing mid-batch stops the rest. Answers PENDING:
          // these cases are about delivery, not about cancelling.
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          findMany: async () => [{ id: 'message-1', userId: 'user-1' }],
          updateMany: async (args: { data: Record<string, unknown> }) => {
            messageUpdates.push(args);
            return { count: 1 };
          },
          update: async (args: { data: Record<string, unknown> }) => {
            messageUpdates.push(args);
          },
          count: async () => 0,
        },
        // `deliverBatch` asks the feed which recipients already have their row
        // for this broadcast; nobody does on a first pass.
        userNotificationEvent: { findMany: async () => [] },
        user: {
          findUnique: async () => ({ telegramId: 12345n }),
        },
      } as never,
      configService('bot-token'),
      { info: () => undefined } as never,
      // Cabinet feed row succeeds → the message is a real in-app surface.
      { create: async () => 'event-1' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(null),
      relayQueue(),
      // Promo gate dependency (position 8). Answers "usable" so these tests
      // exercise what they are about; the gate itself is covered separately.
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    );

    // Media Telegram send fails.
    //
    // This used to be SENT-with-an-errorMessage: the cabinet feed row counted
    // as delivery, and the photo that never arrived was a footnote on a green
    // row. It is now FAILED. A Telegram delivery WAS attempted for this
    // recipient and did not happen, and an operator counting a media
    // broadcast's reach must not be handed a success for it. The feed row
    // still exists either way — what changed is which number they are given.
    await withFetch(async () => {
      throw new Error('telegram outage');
    }, async () => {
      assert.deepStrictEqual(await service.deliverBatch('broadcast-1', ['message-1']), {
        sent: 0,
        failed: 1,
        unresolved: 0,
        emailAttempted: 0,
        emailSent: 0,
      });
    });

    const sentRow = messageUpdates.find((u) => u.data.status === BroadcastMessageStatus.SENT);
    assert.equal(sentRow, undefined, 'an unproven Telegram attempt must not read as SENT');
    const failed = messageUpdates.find((u) => u.data.status === BroadcastMessageStatus.FAILED);
    assert.ok(failed, 'the attempted-and-unproven delivery is recorded as failed');
    assert.ok(
      typeof failed.data.errorMessage === 'string' &&
        (failed.data.errorMessage as string).length > 0,
      'with the media failure as the reason',
    );
  });

  it('delivers a media broadcast through the relay when the cabinet renders media captions', async () => {
    const notifyCalls: unknown[] = [];
    const fetchCalls: unknown[] = [];
    const messageUpdates: unknown[] = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) => {
            if (args.select?.payload) {
              return {
                id: 'broadcast-1',
                status: BroadcastStatus.PROCESSING,
                payload: {
                  title: 'Обновление',
                  text: 'Hello',
                  mediaType: 'photo',
                  mediaFileId: 'file-1',
                  menuButton: true,
                },
                // The row deliverBatch loads is the same call — `select.payload`
                // is set on it, so the promo code rides here.
                promoCode: 'SUMMER',
              };
            }
            return { status: BroadcastStatus.PROCESSING };
          },
          update: async () => undefined,
        },
        broadcastMessage: {
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          findMany: async () => [{ id: 'message-1', userId: 'user-1' }],
          updateMany: async (args: unknown) => {
            messageUpdates.push(args);
            return { count: 1 };
          },
          update: async (args: unknown) => {
            messageUpdates.push(args);
          },
          count: async () => 0,
        },
        userNotificationEvent: { findMany: async () => [] },
        user: {
          findUnique: async () => ({ telegramId: 12345n }),
        },
      } as never,
      // NO token on the panel: the relay path is what makes media deliverable
      // here at all — the pre-capability behaviour would have failed every row.
      configService(null),
      { info: () => undefined } as never,
      { create: async () => 'event-1' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(777, notifyCalls),
      relayQueue(),
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
      undefined,
      undefined,
      reiwaPeers(true),
    );

    await withFetch(async (...args: unknown[]) => {
      fetchCalls.push(args);
      return { ok: true, json: async () => ({}), text: async () => '' } as Response;
    }, async () => {
      assert.deepStrictEqual(await service.deliverBatch('broadcast-1', ['message-1']), {
        sent: 1,
        failed: 0,
        unresolved: 0,
        emailAttempted: 0,
        emailSent: 0,
      });
    });

    // No direct Bot API call — the photo went through the bot, not the panel.
    assert.equal(fetchCalls.length, 0);
    assert.equal(notifyCalls.length, 1);
    const notify = notifyCalls[0] as {
      readonly eventId: string;
      readonly telegramId: string;
      readonly text: string;
      readonly parseMode?: string;
      readonly media?: { readonly type: string; readonly fileId: string };
      readonly buttons?: ReadonlyArray<{ readonly text: string; readonly webAppPath?: string; readonly callbackData?: string }>;
    };
    assert.equal(notify.eventId, 'broadcast:message-1');
    assert.equal(notify.telegramId, '12345');
    // The relay caption is composed the way the direct send, the test send and
    // an edit compose it: this operator chose no mode, so it is plain text.
    assert.equal(notify.text, 'Обновление\n\nHello');
    assert.equal(notify.parseMode, undefined);
    assert.deepStrictEqual(notify.media, { type: 'photo', fileId: 'file-1' });
    // The promo button the direct Bot API path cannot build rides along now.
    assert.deepStrictEqual(notify.buttons, [
      { text: '🎁 Активировать промокод', webAppPath: '/promo?code=SUMMER' },
      { text: '🏠 Главное меню', callbackData: 'menu:new' },
    ]);
    const update = messageUpdates[0] as { readonly data: { readonly status: BroadcastMessageStatus; readonly telegramMessageId: bigint } };
    assert.equal(update.data.status, BroadcastMessageStatus.SENT);
    assert.equal(update.data.telegramMessageId, 777n);
  });

  it('keeps the direct Bot API media send when the cabinet does not declare the capability', async () => {
    const notifyCalls: unknown[] = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) => {
            if (args.select?.payload) {
              return {
                id: 'broadcast-1',
                status: BroadcastStatus.PROCESSING,
                payload: { text: 'Hello', mediaType: 'photo', mediaFileId: 'file-1' },
              };
            }
            return { status: BroadcastStatus.PROCESSING };
          },
          update: async () => undefined,
        },
        broadcastMessage: {
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          findMany: async () => [{ id: 'message-1', userId: 'user-1' }],
          updateMany: async () => ({ count: 1 }),
          update: async () => undefined,
          count: async () => 0,
        },
        userNotificationEvent: { findMany: async () => [] },
        user: {
          findUnique: async () => ({ telegramId: 12345n }),
        },
      } as never,
      configService('bot-token'),
      { info: () => undefined } as never,
      { create: async () => 'event-1' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(777, notifyCalls),
      relayQueue(),
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
      undefined,
      undefined,
      reiwaPeers(false),
    );

    let fetchBody = '';
    await withFetch(async (_input, init) => {
      fetchBody = String(init?.body ?? '');
      return { ok: true, json: async () => ({ result: { message_id: 5 } }), text: async () => '' } as Response;
    }, async () => {
      assert.deepStrictEqual(await service.deliverBatch('broadcast-1', ['message-1']), {
        sent: 1,
        failed: 0,
        unresolved: 0,
        emailAttempted: 0,
        emailSent: 0,
      });
    });

    // The direct send happened, and the relay was never asked for the media.
    assert.ok(fetchBody.includes('"photo"'), 'sendPhoto with the file id');
    assert.ok(fetchBody.includes('file-1'));
    assert.equal(notifyCalls.length, 0);
  });

  it('marks a relay-carried media recipient FAILED when the relay refuses the send', async () => {
    const notifyCalls: unknown[] = [];
    const messageUpdates: Array<{ data: Record<string, unknown> }> = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) => {
            if (args.select?.payload) {
              return {
                id: 'broadcast-1',
                status: BroadcastStatus.PROCESSING,
                payload: { text: 'Hello', mediaType: 'video', mediaFileId: 'file-1' },
              };
            }
            return { status: BroadcastStatus.PROCESSING };
          },
          update: async () => undefined,
        },
        broadcastMessage: {
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          findMany: async () => [{ id: 'message-1', userId: 'user-1' }],
          updateMany: async (args: { data: Record<string, unknown> }) => {
            messageUpdates.push(args);
            return { count: 1 };
          },
          update: async (args: { data: Record<string, unknown> }) => {
            messageUpdates.push(args);
          },
          count: async () => 0,
        },
        userNotificationEvent: { findMany: async () => [] },
        user: {
          findUnique: async () => ({ telegramId: 12345n, isBotBlocked: false }),
        },
      } as never,
      configService(null),
      { info: () => undefined } as never,
      { create: async () => 'event-1' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(null, notifyCalls, { relayStatus: 'rejected' }),
      relayQueue(),
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
      undefined,
      undefined,
      reiwaPeers(true),
    );

    await service.deliverBatch('broadcast-1', ['message-1']);

    // No text fallback, no SENT: a media broadcast's Telegram leg IS the
    // delivery, so the refusal is the recipient's outcome, named by the relay.
    const failed = messageUpdates.find((u) => u.data.status === BroadcastMessageStatus.FAILED);
    assert.ok(failed, 'a refused media relay is FAILED');
    assert.ok(
      String(failed.data.errorMessage).startsWith('telegram_relay_rejected'),
      `with the relay refusal as the reason, got ${String(failed.data.errorMessage)}`,
    );
  });

  it('reads isBotBlocked back for a relay-carried media recipient the bot answered 204 for', async () => {
    const notifyCalls: unknown[] = [];
    const messageUpdates: Array<{ data: Record<string, unknown> }> = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) => {
            if (args.select?.payload) {
              return {
                id: 'broadcast-1',
                status: BroadcastStatus.PROCESSING,
                payload: { text: 'Hello', mediaType: 'photo', mediaFileId: 'file-1' },
              };
            }
            return { status: BroadcastStatus.PROCESSING };
          },
          update: async () => undefined,
        },
        broadcastMessage: {
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          findMany: async () => [{ id: 'message-1', userId: 'user-1' }],
          updateMany: async (args: { data: Record<string, unknown> }) => {
            messageUpdates.push(args);
            return { count: 1 };
          },
          update: async (args: { data: Record<string, unknown> }) => {
            messageUpdates.push(args);
          },
          count: async () => 0,
        },
        userNotificationEvent: { findMany: async () => [] },
        user: {
          findUnique: async () => ({ telegramId: 12345n, isBotBlocked: true }),
        },
      } as never,
      configService(null),
      { info: () => undefined } as never,
      { create: async () => 'event-1' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(null, notifyCalls, { relayStatus: 'unconfirmed' }),
      relayQueue(),
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
      undefined,
      undefined,
      reiwaPeers(true),
    );

    await service.deliverBatch('broadcast-1', ['message-1']);

    const failed = messageUpdates.find((u) => u.data.status === BroadcastMessageStatus.FAILED);
    assert.ok(failed, 'a blocked recipient is FAILED');
    assert.equal(failed.data.errorMessage, 'telegram_blocked_by_user');
  });

  /** A service whose only Prisma need is a broadcast row: an addressable post, and a media payload. */
  function channelEditService(canBroadcastMedia: boolean): BroadcastDeliveryService {
    return new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async (args: { readonly select?: Record<string, boolean> }) => {
            // `channelPostAddress` selects three columns; `syncChannelPost`
            // selects the payload alone — that is the discriminator.
            if (args.select?.payload === true && Object.keys(args.select).length === 1) {
              return {
                payload: {
                  title: 'Обновление',
                  text: 'Hello',
                  mediaType: 'photo',
                  mediaFileId: 'file-1',
                },
              };
            }
            return {
              channelChatId: '-100123',
              channelMessageId: 55n,
              payload: { telegramChannelChatId: '-100123' },
            };
          },
          update: async () => undefined,
        },
      } as never,
      configService('bot-token'),
      { info: () => undefined } as never,
      { create: async () => 'event-1' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(777, []),
      relayQueue(),
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
      undefined,
      undefined,
      reiwaPeers(canBroadcastMedia),
    );
  }

  it('edits a media broadcast’s channel copy as a caption when the cabinet takes media', async () => {
    const calls: Array<{ readonly url: string; readonly body: string }> = [];
    const service = channelEditService(true);

    await withFetch(async (input, init) => {
      calls.push({ url: String(input), body: String(init?.body ?? '') });
      return { ok: true, json: async () => ({}), text: async () => '' } as Response;
    }, async () => {
      assert.equal(await service.syncChannelPost('broadcast-1', 'Fixed', 'HTML'), 'edited');
    });

    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith('/editMessageCaption'), calls[0].url);
    // The caption is the composed text — headline included — and the photo
    // itself is untouched.
    assert.ok(calls[0].body.includes('"caption":"<b>Обновление</b>\\n\\nFixed"'), calls[0].body);
  });

  it('edits that same channel copy as text when the cabinet takes no media', async () => {
    const calls: Array<{ readonly url: string; readonly body: string }> = [];
    // The post went up as a plain text message (the capability was absent at
    // post time), so a caption edit would be refused — the edit follows the post.
    const service = channelEditService(false);

    await withFetch(async (input, init) => {
      calls.push({ url: String(input), body: String(init?.body ?? '') });
      return { ok: true, json: async () => ({}), text: async () => '' } as Response;
    }, async () => {
      assert.equal(await service.syncChannelPost('broadcast-1', 'Fixed', 'HTML'), 'edited');
    });

    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.endsWith('/editMessageText'), calls[0].url);
    assert.ok(calls[0].body.includes('"text":"<b>Обновление</b>\\n\\nFixed"'), calls[0].body);
  });

  function relayMediaService(payload: Record<string, unknown>, notifyCalls: unknown[]): BroadcastDeliveryService {
    return new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) =>
            args.select?.payload
              ? { id: 'broadcast-1', status: BroadcastStatus.PROCESSING, payload, promoCode: null }
              : { status: BroadcastStatus.PROCESSING },
          update: async () => undefined,
        },
        broadcastMessage: {
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          findMany: async () => [{ id: 'message-1', userId: 'user-1' }],
          updateMany: async () => ({ count: 1 }),
          update: async () => undefined,
          count: async () => 0,
        },
        userNotificationEvent: { findMany: async () => [] },
        user: { findUnique: async () => ({ telegramId: 12345n }) },
      } as never,
      configService(null),
      { info: () => undefined } as never,
      { create: async () => 'event-1' } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(777, notifyCalls),
      relayQueue(),
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
      undefined,
      undefined,
      reiwaPeers(true),
    );
  }

  it('keeps the operator’s caption mode on the relay, as the direct send and an edit do', async () => {
    const html: Array<{ readonly text: string; readonly parseMode?: string }> = [];
    await relayMediaService(
      { title: 'Обновление', text: '<i>Hello</i>', mediaType: 'photo', mediaFileId: 'file-1', parseMode: 'HTML' },
      html,
    ).deliverBatch('broadcast-1', ['message-1']);
    assert.equal(html[0]?.text, '<b>Обновление</b>\n\n<i>Hello</i>');
    assert.equal(html[0]?.parseMode, 'HTML');

    const markdown: Array<{ readonly text: string; readonly parseMode?: string }> = [];
    await relayMediaService(
      { text: '*Hello*', mediaType: 'video', mediaFileId: 'file-2', parseMode: 'MarkdownV2' },
      markdown,
    ).deliverBatch('broadcast-1', ['message-1']);
    assert.equal(markdown[0]?.text, '*Hello*');
    assert.equal(markdown[0]?.parseMode, 'MarkdownV2');
  });

  it('relays a plain caption with a bare < or & as plain text, which Telegram takes', async () => {
    const plain: Array<{ readonly text: string; readonly parseMode?: string }> = [];
    await relayMediaService(
      { title: 'A & B', text: 'Цены < 100 ₽', mediaType: 'photo', mediaFileId: 'file-1' },
      plain,
    ).deliverBatch('broadcast-1', ['message-1']);
    assert.equal(plain[0]?.text, 'A & B\n\nЦены < 100 ₽');
    assert.equal(plain[0]?.parseMode, undefined);
  });

  function telegramRefusal(description: string): Response {
    const body = JSON.stringify({ ok: false, error_code: 400, description });
    return { ok: false, json: async () => JSON.parse(body), text: async () => body } as Response;
  }

  it('edits the channel copy as text when the cabinet takes media now but the post went up as text', async () => {
    const urls: string[] = [];
    const service = channelEditService(true);

    await withFetch(async (input) => {
      urls.push(String(input));
      return String(input).endsWith('/editMessageCaption')
        ? telegramRefusal('Bad Request: there is no caption in the message to edit')
        : ({ ok: true, json: async () => ({}), text: async () => '' } as Response);
    }, async () => {
      assert.equal(await service.syncChannelPost('broadcast-1', 'Fixed', 'HTML'), 'edited');
    });

    assert.deepStrictEqual(urls.map((url) => url.slice(url.lastIndexOf('/'))), ['/editMessageCaption', '/editMessageText']);
  });

  it('edits the channel copy as a caption when the cabinet reads no media but the post went up as a photo', async () => {
    const urls: string[] = [];
    const service = channelEditService(false);

    await withFetch(async (input) => {
      urls.push(String(input));
      return String(input).endsWith('/editMessageText')
        ? telegramRefusal('Bad Request: there is no text in the message to edit')
        : ({ ok: true, json: async () => ({}), text: async () => '' } as Response);
    }, async () => {
      assert.equal(await service.syncChannelPost('broadcast-1', 'Fixed', 'HTML'), 'edited');
    });

    assert.deepStrictEqual(urls.map((url) => url.slice(url.lastIndexOf('/'))), ['/editMessageText', '/editMessageCaption']);
  });

  it('does not try the other endpoint when Telegram refused the channel edit for another reason', async () => {
    const urls: string[] = [];
    const service = channelEditService(true);

    await withFetch(async (input) => {
      urls.push(String(input));
      return telegramRefusal('Bad Request: chat not found');
    }, async () => {
      assert.equal(await service.syncChannelPost('broadcast-1', 'Fixed', 'HTML'), 'failed');
    });

    assert.equal(urls.length, 1);
  });

  it('delivers to web-only users via the cabinet feed without Telegram', async () => {
    const messageUpdates: unknown[] = [];
    const createCalls: Array<{ userId: string; skipTelegram?: boolean }> = [];
    const fetchCalls: unknown[] = [];
    const notifyCalls: unknown[] = [];
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) => {
            if (args.select?.payload) {
              return {
                id: 'broadcast-1',
                status: BroadcastStatus.PROCESSING,
                payload: { text: 'News for everyone', mediaType: 'none' },
              };
            }
            return { status: BroadcastStatus.PROCESSING };
          },
          update: async () => undefined,
        },
        broadcastMessage: {
          // The status re-read the delivery loop does before each recipient, so
          // a cancellation landing mid-batch stops the rest. Answers PENDING:
          // these cases are about delivery, not about cancelling.
          findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
          findMany: async () => [{ id: 'message-1', userId: 'web-user-1' }],
          // `markFailed` writes conditionally now (`where { id, status: PENDING }`)
          // so it cannot overwrite a CANCELED the operator just set. Recorded
          // into the same list, so the assertions below still see the write.
          updateMany: async (args: unknown) => {
            messageUpdates.push(args);
            return { count: 1 };
          },
          update: async (args: unknown) => {
            messageUpdates.push(args);
          },
          count: async (args: { readonly where: { readonly status: BroadcastMessageStatus } }) => {
            if (args.where.status === BroadcastMessageStatus.PENDING) return 0;
            if (args.where.status === BroadcastMessageStatus.SENT) return 1;
            return 0;
          },
        },
        // `deliverBatch` asks the feed which recipients already have their row
        // for this broadcast; nobody does on a first pass.
        userNotificationEvent: { findMany: async () => [] },
        user: {
          // Web-only user: no Telegram.
          findUnique: async () => ({ telegramId: null }),
        },
      } as never,
      configService('bot-token'),
      { info: () => undefined } as never,
      {
        create: async (input: { userId: string; skipTelegram?: boolean }) => {
          createCalls.push(input);
          return 'evt-1';
        },
      } as never,
      { getDecryptedBotToken: async () => null } as never,
      botNotifier(999, notifyCalls),
      relayQueue(),
      // Promo gate dependency (position 8). Answers "usable" so these tests
      // exercise what they are about; the gate itself is covered separately.
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    );

    await withFetch(
      async (input, init) => {
        fetchCalls.push({ input, init });
        return { ok: true, json: async () => ({}), text: async () => '' } as Response;
      },
      async () => {
        assert.deepStrictEqual(await service.deliverBatch('broadcast-1', ['message-1']), {
          sent: 1,
          failed: 0,
          unresolved: 0,
          emailAttempted: 0,
          emailSent: 0,
        });
      },
    );

    // No Telegram at all for a web-only user — neither a direct call nor the
    // reiwa bot notify (the user has no telegramId).
    assert.equal(fetchCalls.length, 0);
    assert.equal(notifyCalls.length, 0);
    assert.equal(createCalls.length, 1);
    assert.equal(createCalls[0]?.userId, 'web-user-1');
    assert.equal(createCalls[0]?.skipTelegram, true);
    // Message marked SENT via the feed channel.
    const update = messageUpdates[0] as { readonly data: { readonly status: BroadcastMessageStatus } };
    assert.equal(update.data.status, BroadcastMessageStatus.SENT);
  });

  // ═══════════════════════════════════════════════════════════════════════
  //  TEST SEND — the button reports what its attempts proved
  // ═══════════════════════════════════════════════════════════════════════

  it('reports the dev preview through the entry point that returns an outcome', async () => {
    const devNotifyCalls: unknown[] = [];
    const relayEventCalls: Array<{ event: string; metadata: Record<string, unknown> }> = [];
    const service = testSendService({
      devUsers: [],
      notifier: { devNotifyCalls, relayEventCalls, devRelayStatus: 'unconfirmed' },
    });

    assert.deepStrictEqual(await service.sendTestToDev('broadcast-1'), { ok: true });
    assert.deepStrictEqual(
      devNotifyCalls,
      [],
      '`notifyDev` returns Promise<void> — a button cannot report an outcome it never receives',
    );
    assert.equal(relayEventCalls.length, 1);
    assert.equal(relayEventCalls[0]?.event, 'reiwa.dev.notify');
    assert.equal(String(relayEventCalls[0]?.metadata['text']).includes('Preview body'), true);
  });

  it('shows the promo button in a media test send exactly when recipients get it', async () => {
    const media = { title: 'Preview', text: 'Preview body', mediaType: 'photo', mediaFileId: 'file-1' };
    const viaRelay: Array<{ event: string; metadata: Record<string, unknown> }> = [];
    const direct: Array<{ event: string; metadata: Record<string, unknown> }> = [];
    await testSendService({
      devUsers: [],
      payload: media,
      promoCode: 'SUMMER',
      canBroadcastMedia: true,
      notifier: { relayEventCalls: viaRelay },
    }).sendTestToDev('broadcast-1');
    await testSendService({
      devUsers: [],
      payload: media,
      promoCode: 'SUMMER',
      canBroadcastMedia: false,
      notifier: { relayEventCalls: direct },
    }).sendTestToDev('broadcast-1');

    const labels = (calls: ReadonlyArray<{ metadata: Record<string, unknown> }>): string[] =>
      ((calls[0]?.metadata['buttons'] ?? []) as ReadonlyArray<{ readonly text: string }>).map((button) => button.text);
    assert.ok(labels(viaRelay).includes('🎁 Активировать промокод'), labels(viaRelay).join(', '));
    assert.ok(!labels(direct).includes('🎁 Активировать промокод'), labels(direct).join(', '));
  });

  it('does not report a test preview as sent when the dev relay refused it', async () => {
    // No DEV users, so the cabinet leg cannot rescue the answer: the relay is
    // the only surface, and it said no. `relayed = true` used to be set
    // unconditionally right after the call, so the operator saw `{ ok: true }`.
    const service = testSendService({
      devUsers: [],
      notifier: { devRelayStatus: 'rejected' },
    });

    assert.deepStrictEqual(await service.sendTestToDev('broadcast-1'), {
      ok: false,
      reason: 'relay-rejected',
    });
  });

  it('does not report a test preview as sent when every dev cabinet write failed', async () => {
    // The same lie on the other leg: the count that decided success was the
    // number of DEV rows FOUND, while each `create()` sits in a `catch` that
    // logs and moves on. Two DEV users and zero deliveries used to read as ok.
    const service = testSendService({
      devUsers: ['dev-1', 'dev-2'],
      relayEnabled: false,
      cabinetThrows: true,
    });

    assert.deepStrictEqual(await service.sendTestToDev('broadcast-1'), {
      ok: false,
      reason: 'cabinet-failed',
    });
  });

  it('still reports success when one surface delivered', async () => {
    // The point is not to make the button pessimistic. A refused relay with a
    // cabinet row that landed is a preview the dev can actually read.
    const service = testSendService({
      devUsers: ['dev-1'],
      notifier: { devRelayStatus: 'timeout' },
    });

    assert.deepStrictEqual(await service.sendTestToDev('broadcast-1'), { ok: true });
  });
});

/**
 * `sendTestToDev` harness. The draft has content, so the only things that vary
 * are what the two delivery surfaces answer.
 */
function testSendService(input: {
  readonly devUsers: readonly string[];
  readonly relayEnabled?: boolean;
  readonly cabinetThrows?: boolean;
  readonly payload?: Record<string, unknown>;
  readonly promoCode?: string | null;
  readonly canBroadcastMedia?: boolean;
  readonly notifier?: {
    readonly devNotifyCalls?: unknown[];
    readonly relayEventCalls?: Array<{ event: string; metadata: Record<string, unknown> }>;
    readonly devRelayStatus?: string;
  };
}): BroadcastDeliveryService {
  return new BroadcastDeliveryService(
    {
      broadcast: {
        findUnique: async () => ({ payload: input.payload ?? { title: 'Preview', text: 'Preview body' }, promoCode: input.promoCode ?? null }),
      },
      user: {
        findMany: async () => input.devUsers.map((id) => ({ id })),
      },
    } as never,
    configService(null),
    { info: () => undefined, warn: () => undefined } as never,
    {
      create: async () => {
        if (input.cabinetThrows === true) throw new Error('cabinet down');
        return 'evt';
      },
    } as never,
    { getDecryptedBotToken: async () => null } as never,
    botNotifier(null, undefined, {
      isEnabled: input.relayEnabled ?? true,
      devNotifyCalls: input.notifier?.devNotifyCalls,
      relayEventCalls: input.notifier?.relayEventCalls,
      devRelayStatus: input.notifier?.devRelayStatus,
    }),
    relayQueue(),
      // Promo gate dependency (position 8). Answers "usable" so these tests
      // exercise what they are about; the gate itself is covered separately.
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    undefined,
    undefined,
    input.canBroadcastMedia === undefined ? undefined : reiwaPeers(input.canBroadcastMedia),
  );
}

function configService(botToken: string | null): never {
  return {
    get: (key: string) => (key === 'BOT_TOKEN' ? botToken : undefined),
  } as never;
}

async function withFetch(
  fetchImpl: typeof fetch,
  callback: () => Promise<void>,
): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    await callback();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

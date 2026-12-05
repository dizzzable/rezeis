import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BroadcastMessageStatus, BroadcastStatus } from '@prisma/client';

import { BroadcastDeliveryService } from '../src/modules/broadcast/services/broadcast-delivery.service';
import { EmailDeliveryService } from '../src/modules/email/services/email-delivery.service';

/**
 * «Писем: отправлено N из M» — the broadcast's own email counters.
 *
 * The email leg has always computed a tally per batch (`emailAttempted` /
 * `emailSent`), but the only thing that ever read it was the
 * `broadcast.batch_completed` event metadata: an operator looking at «Рассылки»
 * could not tell fifty letters queued from zero, and a broadcast with SMTP off
 * completed looking exactly like one whose letters had gone out.
 *
 * The pair is now stored on the broadcast row (`Broadcast.emailAttempted`,
 * `Broadcast.emailSent`) and written by two different places, because the two
 * facts are learned at different moments:
 *
 *  1. ATTEMPTS, per delivery batch, by
 *     {@link BroadcastDeliveryService.recordEmailAttempts};
 *  2. DELIVERIES, one letter at a time, by the mail path
 *     ({@link EmailDeliveryService.sendImmediate}) after SMTP accepted the
 *     letter — `send()` only enqueues, and counting that as "sent" is the very
 *     defect this counter removes.
 *
 * And the two properties that make the number believable: a refusal is an
 * attempt with no delivery (not a silent nothing), and a recipient whose letter
 * the mail queue already has — a re-run of the same batch, the operator's
 * "retry failed" — is not counted again.
 */

interface Hooks {
  readonly payload: Record<string, unknown>;
  readonly user: Record<string, unknown>;
  /** Whether `EmailDeliveryService.isEnabled()` answers true. */
  readonly smtpEnabled?: boolean;
  /** What `send()` does — a throw is SMTP refusing the letter. */
  readonly sendThrows?: boolean;
  /**
   * Message ids that ALREADY have their cabinet-feed row, i.e. recipients an
   * earlier pass has been through.
   */
  readonly feedRowsFor?: readonly string[];
}

function makeService(hooks: Hooks) {
  const emailCalls: Array<Record<string, unknown>> = [];
  const broadcastUpdates: Array<{ readonly where?: unknown; readonly data?: unknown }> = [];

  const service = new BroadcastDeliveryService(
    {
      broadcast: {
        findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) => {
          if (args.select?.payload) {
            return { id: 'broadcast-1', status: BroadcastStatus.PROCESSING, payload: hooks.payload };
          }
          return { status: BroadcastStatus.PROCESSING };
        },
        update: async (args: { readonly where?: unknown; readonly data?: unknown }) => {
          broadcastUpdates.push(args);
        },
      },
      broadcastMessage: {
        findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
        findMany: async () => [{ id: 'message-1', userId: 'user-1' }],
        updateMany: async () => ({ count: 1 }),
        update: async () => undefined,
        count: async () => 0,
      },
      userNotificationEvent: {
        findMany: async () =>
          (hooks.feedRowsFor ?? []).map((broadcastMessageId) => ({
            payload: { broadcastId: 'broadcast-1', broadcastMessageId },
          })),
      },
      user: {
        findUnique: async () => hooks.user,
        findMany: async () => [],
      },
    } as never,
    { get: () => null } as never,
    { info: () => undefined, warn: () => undefined, error: () => undefined } as never,
    { create: async () => 'evt-1' } as never,
    { getDecryptedBotToken: async () => null } as never,
    {
      isEnabled: true,
      notifyUser: async () => ({ status: 'confirmed', messageId: 42, detail: null }),
    } as never,
    { enqueue: async () => undefined } as never,
    { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    undefined,
    {
      isEnabled: async () => hooks.smtpEnabled ?? true,
      send: async (input: Record<string, unknown>) => {
        emailCalls.push(input);
        if (hooks.sendThrows === true) throw new Error('550 mailbox unavailable');
      },
    } as never,
    undefined,
  );

  return { service, emailCalls, broadcastUpdates };
}

const mailboxRecipient = {
  telegramId: null,
  notificationPrefs: null,
  webAccount: { email: 'verified@example.com', emailVerifiedAt: new Date() },
};

const emailPayload = {
  title: 'Hi',
  text: 'Hello',
  mediaType: 'none',
  emailEnabled: true,
};

describe('the batch tally grows on a letter and on a refusal', () => {
  it('counts one attempt and one delivery when SMTP accepts the letter', async () => {
    const { service, emailCalls } = makeService({ payload: emailPayload, user: mailboxRecipient });

    const result = await service.deliverBatch('broadcast-1', ['message-1']);

    assert.equal(emailCalls.length, 1);
    assert.equal(result.emailAttempted, 1);
    assert.equal(result.emailSent, 1);
  });

  it('counts the attempt but NOT a delivery when the send is refused', async () => {
    // The failure this counter exists for: a letter SMTP would not take is an
    // attempt with no delivery, and the panel used to show neither.
    const { service, emailCalls } = makeService({
      payload: emailPayload,
      user: mailboxRecipient,
      sendThrows: true,
    });

    const result = await service.deliverBatch('broadcast-1', ['message-1']);

    assert.equal(emailCalls.length, 1, 'the attempt was made');
    assert.equal(result.emailAttempted, 1);
    assert.equal(result.emailSent, 0);
  });

  it('counts nothing for a broadcast that does not mail', async () => {
    const { service } = makeService({
      payload: { ...emailPayload, emailEnabled: false },
      user: mailboxRecipient,
    });

    const result = await service.deliverBatch('broadcast-1', ['message-1']);

    assert.equal(result.emailAttempted, 0);
    assert.equal(result.emailSent, 0);
  });
});

describe('a letter already queued is not counted twice', () => {
  it('reports no new tally for a recipient an earlier pass already mailed', async () => {
    // A re-run — the batch job's own retry, or "retry failed" — reads the same
    // PENDING rows again and calls `send()` again. The queue collapses it by
    // `dedupeKey: broadcast:<message id>`, so no second letter exists; counting
    // it again would report more letters than the audience has people.
    const { service, emailCalls } = makeService({
      payload: emailPayload,
      user: mailboxRecipient,
      feedRowsFor: ['message-1'],
    });

    const result = await service.deliverBatch('broadcast-1', ['message-1']);

    assert.equal(emailCalls.length, 1, 'the send is still attempted (it is deduplicated)');
    assert.equal(result.emailAttempted, 0, 'the attempt was counted on the earlier pass');
    assert.equal(result.emailSent, 0);
  });
});

describe('recordEmailAttempts writes the broadcast total', () => {
  it('increments the attempt column in one atomic update', async () => {
    const { service, broadcastUpdates } = makeService({ payload: emailPayload, user: mailboxRecipient });

    await service.recordEmailAttempts('broadcast-1', 3);

    assert.deepStrictEqual(broadcastUpdates, [
      {
        where: { id: 'broadcast-1' },
        // `increment`, not a value: two batches of one broadcast run
        // concurrently, and a read-then-write loses one of them.
        //
        // ATTEMPTS ONLY. Whether a letter was delivered is decided later, by
        // the mail worker, and written by the mail path itself — counting it
        // here would say "sent" the moment the queue took the job.
        data: { emailAttempted: { increment: 3 } },
      },
    ]);
  });

  it('writes nothing when the batch mailed nobody', async () => {
    const { service, broadcastUpdates } = makeService({ payload: emailPayload, user: mailboxRecipient });

    await service.recordEmailAttempts('broadcast-1', 0);

    assert.deepStrictEqual(broadcastUpdates, []);
  });

  it('does not fail the batch when the counter write itself fails', async () => {
    // Bookkeeping happens after the recipient rows are settled. Throwing here
    // would make BullMQ re-run a batch that has nothing left to deliver.
    const service = new BroadcastDeliveryService(
      {
        broadcast: {
          update: async () => {
            throw new Error('database is on fire');
          },
        },
      } as never,
      { get: () => null } as never,
      { info: () => undefined, warn: () => undefined, error: () => undefined } as never,
      { create: async () => 'evt-1' } as never,
      { getDecryptedBotToken: async () => null } as never,
      { isEnabled: false } as never,
      { enqueue: async () => undefined } as never,
      { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    );

    await assert.doesNotReject(() => service.recordEmailAttempts('broadcast-1', 1));
  });
});

/**
 * «Отправлено» must be what SMTP accepted, not what the queue took.
 *
 * `send()` returns as soon as the BullMQ job exists — the whole B7 defect — so
 * the broadcast's `emailSent` is written by the MAIL PATH after
 * `transporter.sendMail` resolved. These tests drive the real `sendImmediate`
 * with the SMTP socket replaced (the pattern
 * `email-delivery-pinned-date.spec.ts` uses).
 */
describe('a delivered broadcast letter is counted, a refused one is not', () => {
  function makeEmailService(options: {
    readonly accept: boolean;
    readonly updates: Array<{ readonly where?: unknown; readonly data?: unknown }>;
  }) {
    const service = new EmailDeliveryService(
      {
        enabled: true,
        host: 'smtp.example.com',
        port: 587,
        username: null,
        password: null,
        fromAddress: 'no-reply@example.com',
        fromName: 'Acme VPN',
        useTls: true,
        useSsl: false,
      } as never,
      {
        settings: { findFirst: async () => ({ systemNotifications: {}, brandingSettings: {} }) },
        broadcast: {
          update: async (args: { readonly where?: unknown; readonly data?: unknown }) => {
            options.updates.push(args);
          },
        },
      } as never,
      { render: async () => ({ subject: 'Hi', html: '<p>Hello</p>' }) } as never,
    );
    (service as unknown as { transporter: unknown }).transporter = {
      sendMail: async () => {
        if (!options.accept) throw new Error('550 mailbox unavailable');
        return { accepted: ['verified@example.com'] };
      },
    };
    return service;
  }

  const letter = {
    to: 'verified@example.com',
    templateType: '__broadcast__',
    variables: {},
    rawHtml: '<p>Hello</p>',
    broadcastId: 'broadcast-1',
  };

  it('increments emailSent once SMTP accepted the letter', async () => {
    const updates: Array<{ readonly where?: unknown; readonly data?: unknown }> = [];
    const service = makeEmailService({ accept: true, updates });

    const result = await service.sendImmediate(letter);

    assert.equal(result.success, true);
    assert.deepStrictEqual(updates, [
      { where: { id: 'broadcast-1' }, data: { emailSent: { increment: 1 } } },
    ]);
  });

  it('leaves emailSent alone when SMTP refused the letter', async () => {
    const updates: Array<{ readonly where?: unknown; readonly data?: unknown }> = [];
    const service = makeEmailService({ accept: false, updates });

    const result = await service.sendImmediate(letter);

    assert.equal(result.success, false);
    assert.deepStrictEqual(updates, [], 'a refusal is an attempt, never a delivery');
  });

  it('counts nothing for a letter that is not a broadcast', async () => {
    const updates: Array<{ readonly where?: unknown; readonly data?: unknown }> = [];
    const service = makeEmailService({ accept: true, updates });

    const result = await service.sendImmediate({ ...letter, broadcastId: undefined });

    assert.equal(result.success, true);
    assert.deepStrictEqual(updates, []);
  });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BroadcastMessageStatus, BroadcastStatus } from '@prisma/client';

import { BroadcastDeliveryService } from '../src/modules/broadcast/services/broadcast-delivery.service';

/**
 * The email leg of a broadcast, and the subscriber switch that stops it.
 *
 * Both were missing and both are mass-mail problems, not cosmetic ones:
 *
 *  - the leg mailed `User.email ?? WebAccount.email` with NO verification, so
 *    an address typed at sign-up and never confirmed (possibly a typo, so a
 *    stranger) received every broadcast;
 *  - it bypassed every subscriber switch, because a broadcast is written with
 *    `preRenderedText`, which skips the notification fanout's gates — a person
 *    who had turned broadcasts off still got the Telegram DM and the letter;
 *  - with SMTP switched off `send()` returned quietly and the batch counted
 *    the attempt, so the panel reported letters sent when none could be.
 *
 * Plus the caption format: an absent `parse_mode` used to mean "no formatting
 * at all", while the compose form promised HTML — so `<b>` reached recipients
 * as literal tags.
 */

interface Hooks {
  readonly payload: Record<string, unknown>;
  readonly user: Record<string, unknown>;
  /** What `EmailDeliveryService.isEnabled()` answers. */
  readonly smtpEnabled?: boolean;
  /** Whether the cabinet declares the media-relay capability. */
  readonly relayMedia?: boolean;
  readonly relayStatus?: string;
}

function makeService(hooks: Hooks) {
  const relayCalls: Array<Record<string, unknown>> = [];
  const emailCalls: Array<Record<string, unknown>> = [];
  const messageUpdates: Array<{ readonly data: Record<string, unknown> }> = [];

  const service = new BroadcastDeliveryService(
    {
      broadcast: {
        findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) => {
          if (args.select?.payload) {
            return { id: 'broadcast-1', status: BroadcastStatus.PROCESSING, payload: hooks.payload };
          }
          return { status: BroadcastStatus.PROCESSING };
        },
        update: async () => undefined,
      },
      broadcastMessage: {
        findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
        findMany: async () => [{ id: 'message-1', userId: 'user-1' }],
        updateMany: async (args: { readonly data: Record<string, unknown> }) => {
          messageUpdates.push(args);
          return { count: 1 };
        },
        update: async (args: { readonly data: Record<string, unknown> }) => {
          messageUpdates.push(args);
        },
        count: async () => 0,
      },
      // Nobody has a feed row for this broadcast on the first pass.
      userNotificationEvent: { findMany: async () => [] },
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
      notifyUser: async (input: Record<string, unknown>) => {
        relayCalls.push(input);
        return { status: hooks.relayStatus ?? 'confirmed', messageId: 42, detail: null };
      },
    } as never,
    { enqueue: async () => undefined } as never,
    { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    undefined,
    {
      isEnabled: async () => hooks.smtpEnabled ?? true,
      send: async (input: Record<string, unknown>) => {
        emailCalls.push(input);
      },
    } as never,
    hooks.relayMedia === true
      ? ({ view: async () => ({ can: () => true }) } as never)
      : undefined,
  );

  return { service, relayCalls, emailCalls, messageUpdates };
}

describe('the email leg mails a VERIFIED web-account address only', () => {
  it('sends to the verified address, with an unsubscribe link and headers', async () => {
    const previousDomain = process.env.REZEIS_DOMAIN;
    const previousKey = process.env.REZEIS_CRYPT_KEY;
    process.env.REZEIS_DOMAIN = 'panel.example.com';
    process.env.REZEIS_CRYPT_KEY = 'test-key';
    try {
      const { service, emailCalls } = makeService({
        payload: { title: 'Hi', text: 'Hello', mediaType: 'none', emailEnabled: true },
        user: {
          telegramId: null,
          notificationPrefs: null,
          webAccount: { email: 'verified@example.com', emailVerifiedAt: new Date() },
        },
      });
      const result = await service.deliverBatch('broadcast-1', ['message-1']);
      assert.equal(result.emailAttempted, 1);
      assert.equal(result.emailSent, 1);
      assert.equal(emailCalls.length, 1);
      const email = emailCalls[0] as {
        readonly to: string;
        readonly headers?: Record<string, string>;
        readonly rawHtml?: string;
      };
      assert.equal(email.to, 'verified@example.com');
      const unsubscribe = email.headers?.['List-Unsubscribe'] ?? '';
      assert.match(
        unsubscribe,
        /^<https:\/\/panel\.example\.com\/api\/broadcast\/unsubscribe\?token=[^>]+>$/,
      );
      assert.equal(email.headers?.['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
      assert.match(email.rawHtml ?? '', /Отписаться от рассылок/);
    } finally {
      restore('REZEIS_DOMAIN', previousDomain);
      restore('REZEIS_CRYPT_KEY', previousKey);
    }
  });

  it('skips an address that was never confirmed', async () => {
    const { service, emailCalls } = makeService({
      payload: { title: 'Hi', text: 'Hello', mediaType: 'none', emailEnabled: true },
      user: {
        telegramId: null,
        notificationPrefs: null,
        webAccount: { email: 'unconfirmed@example.com', emailVerifiedAt: null },
      },
    });
    const result = await service.deliverBatch('broadcast-1', ['message-1']);
    assert.equal(result.emailAttempted, 0);
    assert.equal(result.emailSent, 0);
    assert.equal(emailCalls.length, 0);
  });
});

describe('the subscriber «Рассылки» switch stops the outbound legs', () => {
  it('does not mail or message a recipient whose switch is off, and does not fail them', async () => {
    const { service, relayCalls, emailCalls, messageUpdates } = makeService({
      payload: {
        title: 'Hi',
        text: 'Hello',
        mediaType: 'photo',
        mediaFileId: 'file-1',
        emailEnabled: true,
      },
      user: {
        telegramId: 77n,
        notificationPrefs: { broadcast: false },
        webAccount: { email: 'verified@example.com', emailVerifiedAt: new Date() },
      },
    });
    const result = await service.deliverBatch('broadcast-1', ['message-1']);

    assert.equal(relayCalls.length, 0, 'no Telegram DM');
    assert.equal(emailCalls.length, 0, 'no letter');
    assert.equal(result.sent, 1);
    assert.equal(result.failed, 0);
    const writtenMessages = messageUpdates[messageUpdates.length - 1]?.data as {
      readonly status?: string;
      readonly errorMessage?: string;
    };
    assert.equal(writtenMessages.status, BroadcastMessageStatus.SENT);
    assert.equal(writtenMessages.errorMessage, 'broadcasts_opted_out');
  });
});

describe('SMTP switched off is not "letter sent"', () => {
  it('counts no attempt when the channel is disabled', async () => {
    const { service, emailCalls } = makeService({
      payload: { title: 'Hi', text: 'Hello', mediaType: 'none', emailEnabled: true },
      user: {
        telegramId: null,
        notificationPrefs: null,
        webAccount: { email: 'verified@example.com', emailVerifiedAt: new Date() },
      },
      smtpEnabled: false,
    });
    const result = await service.deliverBatch('broadcast-1', ['message-1']);
    assert.equal(result.emailAttempted, 0);
    assert.equal(result.emailSent, 0);
    assert.equal(emailCalls.length, 0);
  });
});

describe('a media caption goes out with the operator’s chosen markup', () => {
  it('passes HTML through when the form sent it', async () => {
    const { service, relayCalls } = makeService({
      payload: {
        text: 'Caption with <b>bold</b>',
        mediaType: 'photo',
        mediaFileId: 'file-1',
        parseMode: 'HTML',
      },
      user: { telegramId: 77n, notificationPrefs: null, webAccount: null },
      relayMedia: true,
    });
    await service.deliverBatch('broadcast-1', ['message-1']);
    assert.equal(relayCalls.length, 1);
    assert.equal(relayCalls[0]?.['parseMode'], 'HTML');
  });

  it('sends no parse_mode for a caption the operator left unformatted', async () => {
    const { service, relayCalls } = makeService({
      payload: {
        // A bare `<` would make Telegram refuse an HTML message.
        text: 'Цены < 100 ₽',
        mediaType: 'photo',
        mediaFileId: 'file-1',
        parseMode: 'none',
      },
      user: { telegramId: 77n, notificationPrefs: null, webAccount: null },
      relayMedia: true,
    });
    await service.deliverBatch('broadcast-1', ['message-1']);
    assert.equal(relayCalls.length, 1);
    assert.equal('parseMode' in (relayCalls[0] ?? {}), false);
  });
});

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

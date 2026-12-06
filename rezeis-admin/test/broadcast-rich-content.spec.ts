import 'reflect-metadata';

import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { BroadcastMessageStatus, BroadcastStatus } from '@prisma/client';

import { BroadcastDeliveryService } from '../src/modules/broadcast/services/broadcast-delivery.service';
import { BroadcastMediaUploadService } from '../src/modules/broadcast/services/broadcast-media-upload.service';
import {
  renderBroadcastEmailHtml,
  renderBroadcastEmailText,
} from '../src/modules/broadcast/utils/broadcast-email-html.util';
import {
  absoluteEmailLink,
  broadcastLinkButtons,
  resolveBroadcastMedia,
} from '../src/modules/broadcast/utils/broadcast-rich-content.util';

/**
 * C3: a broadcast's media and buttons reached Telegram only. The cabinet feed
 * row and the letter carried the title and the text, so a photo announcement
 * arrived everywhere else as a caption with no photo, and the promo's
 * «Активировать промокод» existed in the chat alone.
 */

describe('resolveBroadcastMedia — an ADDRESS, never a file_id', () => {
  it('uses the panel upload copy and its declared kind', () => {
    assert.deepEqual(
      resolveBroadcastMedia({
        mediaType: 'photo',
        mediaFileId: 'AgACAgIAAxk',
        mediaUrl: '/uploads/broadcast/abc.gif',
        mediaKind: 'animation',
      }),
      { url: '/uploads/broadcast/abc.gif', kind: 'animation' },
    );
  });

  it('uses an https link from the «Ссылка» mode, a GIF by its name', () => {
    assert.deepEqual(
      resolveBroadcastMedia({ mediaType: 'photo', mediaFileId: 'https://cdn.example.com/x.gif' }),
      { url: 'https://cdn.example.com/x.gif', kind: 'animation' },
    );
    assert.deepEqual(
      resolveBroadcastMedia({ mediaType: 'video', mediaFileId: 'https://cdn.example.com/v.mp4' }),
      { url: 'https://cdn.example.com/v.mp4', kind: 'video' },
    );
  });

  it('has nothing for a bare file_id, an http link, a foreign path or no media', () => {
    assert.equal(resolveBroadcastMedia({ mediaType: 'photo', mediaFileId: 'AgACAgIAAxk' }), null);
    assert.equal(resolveBroadcastMedia({ mediaType: 'photo', mediaFileId: 'http://x.example/a.png' }), null);
    assert.equal(
      resolveBroadcastMedia({ mediaType: 'photo', mediaFileId: 'f', mediaUrl: '/uploads/faq/a.png' }),
      null,
    );
    assert.equal(
      resolveBroadcastMedia({ mediaType: 'photo', mediaFileId: 'f', mediaUrl: '/uploads/broadcast/../x' }),
      null,
    );
    assert.equal(resolveBroadcastMedia({ mediaType: 'none', mediaUrl: '/uploads/broadcast/a.png' }), null);
  });
});

describe('broadcastLinkButtons — links travel, callbacks do not', () => {
  it('keeps https urls and Mini App paths, drops callback-only buttons', () => {
    assert.deepEqual(
      broadcastLinkButtons([
        { text: '🎁 Активировать промокод', webAppPath: '/promo?code=SALE' },
        { text: '🏠 Главное меню', callbackData: 'menu:new' },
        { text: 'Site', url: 'https://example.com/a' },
        { text: 'Bad', url: 'javascript:alert(1)' },
      ]),
      [
        { label: '🎁 Активировать промокод', url: '/promo?code=SALE' },
        { label: 'Site', url: 'https://example.com/a' },
      ],
    );
  });

  it('a letter link is absolute or absent — never the admin panel', () => {
    const upload = (p: string): string => `https://cab.example.com${p}`;
    assert.equal(absoluteEmailLink('/promo?code=A', 'https://cab.example.com', upload), 'https://cab.example.com/promo?code=A');
    assert.equal(absoluteEmailLink('/promo?code=A', null, upload), null);
    assert.equal(
      absoluteEmailLink('/uploads/broadcast/a.png', null, upload),
      'https://cab.example.com/uploads/broadcast/a.png',
    );
    assert.equal(absoluteEmailLink('https://x.example/v.mp4', null, upload), 'https://x.example/v.mp4');
  });
});

describe('the letter shows the picture, links the video, and keeps the unsubscribe footer', () => {
  it('image as <img>, buttons as links, footer last', () => {
    const html = renderBroadcastEmailHtml('Hi', 'Body', undefined, 'https://p.example.com/u?token=1', {
      media: { url: 'https://cab.example.com/uploads/broadcast/a.png', kind: 'image' },
      buttons: [{ label: '🎁 Активировать промокод', url: 'https://cab.example.com/promo?code=A' }],
    });
    assert.match(html, /<img src="https:\/\/cab\.example\.com\/uploads\/broadcast\/a\.png"/);
    assert.match(html, /<a href="https:\/\/cab\.example\.com\/promo\?code=A"[^>]*>🎁 Активировать промокод<\/a>/);
    assert.ok(html.indexOf('Отписаться') > html.indexOf('promo?code=A'), 'the footer stays last');
  });

  it('video and GIF become a «Смотреть» link, not an <img>', () => {
    for (const kind of ['video', 'animation'] as const) {
      const html = renderBroadcastEmailHtml(null, 'Body', undefined, null, {
        media: { url: 'https://x.example/v.mp4', kind },
      });
      assert.doesNotMatch(html, /<img/);
      assert.match(html, /<a href="https:\/\/x\.example\/v\.mp4"[^>]*>▶ Смотреть · Watch<\/a>/);
    }
  });

  it('never renders a non-https address and escapes labels', () => {
    const html = renderBroadcastEmailHtml(null, 'Body', undefined, null, {
      media: { url: 'javascript:alert(1)', kind: 'image' },
      buttons: [{ label: '<b>x</b>', url: 'https://ok.example/' }],
    });
    assert.doesNotMatch(html, /javascript:/);
    assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  });

  it('the text part writes the addresses out', () => {
    const text = renderBroadcastEmailText('Hi', 'Body', 'https://p.example.com/u', {
      media: { url: 'https://x.example/v.mp4', kind: 'video' },
      buttons: [{ label: 'Go', url: 'https://cab.example.com/promo' }],
    });
    assert.match(text, /Смотреть · Watch: https:\/\/x\.example\/v\.mp4/);
    assert.match(text, /Go: https:\/\/cab\.example\.com\/promo/);
    assert.ok(text.trimEnd().endsWith('https://p.example.com/u'));
  });
});

interface Hooks {
  readonly payload: Record<string, unknown>;
  readonly promoCode?: string | null;
  readonly user: Record<string, unknown>;
  readonly cabinetBase?: string | null;
}

function makeService(hooks: Hooks) {
  const feedRows: Array<Record<string, unknown>> = [];
  const emailCalls: Array<Record<string, unknown>> = [];
  const messageUpdates: Array<Record<string, unknown>> = [];
  const service = new BroadcastDeliveryService(
    {
      broadcast: {
        findUnique: async (args: { readonly select?: { readonly payload?: boolean } }) =>
          args.select?.payload
            ? {
                id: 'broadcast-1',
                status: BroadcastStatus.PROCESSING,
                payload: hooks.payload,
                promoCode: hooks.promoCode ?? null,
              }
            : { status: BroadcastStatus.PROCESSING },
        update: async () => undefined,
      },
      broadcastMessage: {
        findUnique: async () => ({ status: BroadcastMessageStatus.PENDING }),
        findMany: async () => [{ id: 'message-1', userId: 'user-1' }],
        updateMany: async () => ({ count: 1 }),
        update: async (args: { readonly data: Record<string, unknown> }) => {
          messageUpdates.push(args.data);
        },
        count: async () => 0,
      },
      userNotificationEvent: { findMany: async () => [] },
      user: { findUnique: async () => hooks.user, findMany: async () => [] },
    } as never,
    { get: () => null } as never,
    { info: () => undefined, warn: () => undefined, error: () => undefined } as never,
    {
      create: async (input: { readonly payload: Record<string, unknown> }) => {
        feedRows.push(input.payload);
        return 'evt-1';
      },
    } as never,
    { getDecryptedBotToken: async () => null } as never,
    {
      isEnabled: true,
      notifyUser: async () => ({ status: 'confirmed', messageId: 42, detail: null }),
    } as never,
    { enqueue: async () => undefined } as never,
    { checkPromoCodeDispatchable: async () => ({ ok: true }) } as never,
    undefined,
    {
      isEnabled: async () => true,
      send: async (input: Record<string, unknown>) => {
        emailCalls.push(input);
      },
    } as never,
    undefined,
    { resolveCabinetWebBaseUrl: async () => hooks.cabinetBase ?? null } as never,
  );
  return { service, feedRows, emailCalls, messageUpdates };
}

const VERIFIED = { email: 'v@example.com', emailVerifiedAt: new Date() };

describe('deliverBatch carries media and link buttons into the feed row and the letter', () => {
  it('a photo broadcast with an upload copy and a promo: feed row + letter', async () => {
    const { service, feedRows, emailCalls } = makeService({
      payload: {
        title: 'Sale',
        text: 'Caption',
        mediaType: 'photo',
        mediaFileId: 'AgACAgIAAxk',
        mediaUrl: '/uploads/broadcast/abc.png',
        mediaKind: 'image',
        emailEnabled: true,
        menuButton: true,
      },
      promoCode: 'SALE',
      user: { telegramId: null, notificationPrefs: null, webAccount: VERIFIED },
      cabinetBase: 'https://cab.example.com',
    });
    await service.deliverBatch('broadcast-1', ['message-1']);

    assert.equal(feedRows.length, 1);
    assert.deepEqual(feedRows[0]?.['media'], { url: '/uploads/broadcast/abc.png', kind: 'image' });
    // The menu button is a Telegram callback: not in the feed.
    assert.deepEqual(feedRows[0]?.['buttons'], [
      { label: '🎁 Активировать промокод', url: '/promo?code=SALE' },
    ]);

    const html = String(emailCalls[0]?.['rawHtml'] ?? '');
    assert.match(html, /<img src="https:\/\/cab\.example\.com\/uploads\/broadcast\/abc\.png"/);
    assert.match(html, /href="https:\/\/cab\.example\.com\/promo\?code=SALE"/);
    assert.doesNotMatch(html, /Главное меню/);
  });

  it('a recipient with no Telegram account got the photo in the cabinet: SENT, reason kept', async () => {
    const { service, messageUpdates } = makeService({
      payload: { text: 'Caption', mediaType: 'photo', mediaFileId: 'https://cdn.example.com/a.jpg' },
      user: { telegramId: null, notificationPrefs: null, webAccount: null },
    });
    const result = await service.deliverBatch('broadcast-1', ['message-1']);
    assert.equal(result.sent, 1);
    assert.equal(result.failed, 0);
    const last = messageUpdates[messageUpdates.length - 1];
    assert.equal(last?.['status'], BroadcastMessageStatus.SENT);
    assert.equal(last?.['errorMessage'], 'telegram_skipped_no_account');
  });

  it('a text broadcast row is exactly what it was — no media, no buttons keys', async () => {
    const { service, feedRows } = makeService({
      payload: { title: 'Hi', text: 'Hello', mediaType: 'none' },
      user: { telegramId: 7n, notificationPrefs: null, webAccount: null },
    });
    await service.deliverBatch('broadcast-1', ['message-1']);
    assert.equal('media' in (feedRows[0] ?? {}), false);
    assert.equal('buttons' in (feedRows[0] ?? {}), false);
  });
});

describe('upload-media keeps a copy the feed and the letter can show', () => {
  // A real 1x1 GIF header is enough for the signature check.
  const GIF = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'binary');

  function service(): BroadcastMediaUploadService {
    (globalThis as { fetch: unknown }).fetch = async () => ({
      json: async () => ({ ok: true, result: { photo: [{ file_id: 'FILE', file_size: 1 }] } }),
    });
    return new BroadcastMediaUploadService(
      {
        settings: {
          findFirst: async () => ({ systemNotifications: { telegram: { chatId: '1' } } }),
        },
      } as never,
      { botToken: 'T' } as never,
      { getDecryptedBotToken: async () => 'T' } as never,
    );
  }

  it('writes /uploads/broadcast/<file> under ADMIN_UPLOADS_DIR and marks a GIF as animation', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bc-upload-'));
    const previousDir = process.env.ADMIN_UPLOADS_DIR;
    const previousFetch = (globalThis as { fetch?: unknown }).fetch;
    process.env.ADMIN_UPLOADS_DIR = dir;
    try {
      const res = await service().upload({
        buffer: GIF,
        originalName: 'a.gif',
        mimeType: 'image/gif',
        mediaType: 'photo',
      });
      assert.equal(res.fileId, 'FILE');
      assert.equal(res.mediaKind, 'animation');
      assert.match(res.mediaUrl ?? '', /^\/uploads\/broadcast\/[0-9a-f]{32}\.gif$/);
      assert.equal(readdirSync(join(dir, 'broadcast')).length, 1);
    } finally {
      if (previousDir === undefined) delete process.env.ADMIN_UPLOADS_DIR;
      else process.env.ADMIN_UPLOADS_DIR = previousDir;
      (globalThis as { fetch?: unknown }).fetch = previousFetch;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps no copy when the bytes are not what the browser declared', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bc-upload-'));
    const previousDir = process.env.ADMIN_UPLOADS_DIR;
    const previousFetch = (globalThis as { fetch?: unknown }).fetch;
    process.env.ADMIN_UPLOADS_DIR = dir;
    try {
      const res = await service().upload({
        buffer: GIF,
        originalName: 'a.png',
        mimeType: 'image/png',
        mediaType: 'photo',
      });
      assert.equal(res.fileId, 'FILE');
      assert.equal(res.mediaUrl, null);
    } finally {
      if (previousDir === undefined) delete process.env.ADMIN_UPLOADS_DIR;
      else process.env.ADMIN_UPLOADS_DIR = previousDir;
      (globalThis as { fetch?: unknown }).fetch = previousFetch;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

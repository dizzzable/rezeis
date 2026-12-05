import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BroadcastService } from '../src/modules/broadcast/services/broadcast.service';
import {
  signBroadcastUnsubscribeToken,
  verifyBroadcastUnsubscribeToken,
} from '../src/modules/broadcast/utils/broadcast-unsubscribe-token.util';
import {
  renderBroadcastEmailHtml,
  renderBroadcastEmailText,
} from '../src/modules/broadcast/utils/broadcast-email-html.util';
import {
  isSubscriberNotificationEnabled,
  readSubscriberNotificationPrefs,
  subscriberSwitchesOffered,
  SUBSCRIBER_MUTABLE_NOTIFICATION_TYPES,
} from '../src/modules/notifications/utils/notification-toggle.util';

/**
 * The «стоп» a broadcast carries.
 *
 * Three surfaces, one promise: a person who does not want mass mail must be
 * able to stop it from the letter itself (the signed link), and the panel must
 * honour the answer everywhere (the cabinet switch, the audience stage, the
 * Telegram and email legs). These tests pin the pieces that do not need a
 * database: the token, the rendered footer, the switch registry, and the feed
 * deletion a recall performs.
 */

describe('signed unsubscribe link', () => {
  const secret = 'test-crypt-key';

  it('round-trips the user id', () => {
    const token = signBroadcastUnsubscribeToken('user-1', secret);
    assert.ok(token !== null);
    assert.equal(verifyBroadcastUnsubscribeToken(token, secret), 'user-1');
  });

  it('refuses a token signed with another key', () => {
    const token = signBroadcastUnsubscribeToken('user-1', secret);
    assert.ok(token !== null);
    assert.equal(verifyBroadcastUnsubscribeToken(token, 'another-key'), null);
  });

  it('refuses a token whose payload was swapped', () => {
    const token = signBroadcastUnsubscribeToken('user-1', secret);
    assert.ok(token !== null);
    const decoded = Buffer.from(token.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
    const forged = decoded.replace('user-1', 'user-2');
    const encoded = Buffer.from(forged).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    assert.equal(verifyBroadcastUnsubscribeToken(encoded, secret), null);
  });

  it('refuses to sign without a key, and refuses empty input', () => {
    assert.equal(signBroadcastUnsubscribeToken('user-1', ''), null);
    assert.equal(signBroadcastUnsubscribeToken('', secret), null);
    assert.equal(verifyBroadcastUnsubscribeToken('', secret), null);
    assert.equal(verifyBroadcastUnsubscribeToken('not-a-token', secret), null);
  });
});

describe('the unsubscribe footer in the letter', () => {
  it('appears in the HTML part when there is an address to point at', () => {
    const html = renderBroadcastEmailHtml('Hi', 'Body', undefined, 'https://panel.example.com/api/broadcast/unsubscribe?token=abc');
    assert.match(html, /<a href="https:\/\/panel\.example\.com\/api\/broadcast\/unsubscribe\?token=abc"/);
    assert.match(html, /Отписаться от рассылок/);
    assert.match(html, /Unsubscribe from broadcasts/);
  });

  it('is absent when no public address is configured', () => {
    const html = renderBroadcastEmailHtml('Hi', 'Body', undefined, null);
    assert.doesNotMatch(html, /unsubscribe/);
  });

  it('is written out in the plain-text alternative too', () => {
    const text = renderBroadcastEmailText('Hi', 'Body', 'https://panel.example.com/unsub?token=abc');
    assert.match(text, /Unsubscribe from broadcasts:/);
    assert.match(text, /https:\/\/panel\.example\.com\/unsub\?token=abc/);
  });
});

describe('«Рассылки» is a switch the subscriber owns', () => {
  it('is on the closed list the cabinet draws from', () => {
    assert.ok((SUBSCRIBER_MUTABLE_NOTIFICATION_TYPES as readonly string[]).includes('broadcast'));
    assert.deepEqual(subscriberSwitchesOffered({}).includes('broadcast'), true);
  });

  it('is stored by the cabinet patch narrow', () => {
    assert.deepEqual(readSubscriberNotificationPrefs({ broadcast: false, unknown: true }), {
      broadcast: false,
    });
  });

  it('silences the broadcast legs only when explicitly false', () => {
    assert.equal(isSubscriberNotificationEnabled({ broadcast: false }, 'broadcast'), false);
    assert.equal(isSubscriberNotificationEnabled({ broadcast: true }, 'broadcast'), true);
    assert.equal(isSubscriberNotificationEnabled({}, 'broadcast'), true);
    assert.equal(isSubscriberNotificationEnabled(null, 'broadcast'), true);
  });
});

describe('recall removes the cabinet-feed rows', () => {
  it('deletes the feed rows by broadcast id in one statement', async () => {
    const calls: unknown[] = [];
    const service = new BroadcastService(
      {
        userNotificationEvent: {
          deleteMany: async (args: unknown) => {
            calls.push(args);
            return { count: 3 };
          },
        },
      } as never,
      {} as never,
    );
    const removed = await service.deleteBroadcastFeedRows('b-1');
    assert.equal(removed, 3);
    assert.deepEqual(calls, [
      {
        where: {
          type: 'broadcast',
          payload: { path: ['broadcastId'], equals: 'b-1' },
        },
      },
    ]);
  });
});

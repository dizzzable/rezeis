import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { SendEmailPayload } from '../src/modules/email/interfaces/email.interface';
import { EmailDeliveryService } from '../src/modules/email/services/email-delivery.service';

/**
 * The code letter speaks the recipient's language.
 *
 * `sendPasswordResetLink` has taken a `locale` since it was written;
 * `sendVerificationCode` never did, and every code letter went out in Russian
 * to every customer — the one transactional email that ignored the language
 * the person had already chosen in the cabinet. The heading, the intro, the
 * validity line and the subject were Russian literals in the source.
 */
describe('sendVerificationCode follows the recipient language', () => {
  function capture(): { readonly service: EmailDeliveryService; readonly sent: SendEmailPayload[] } {
    const sent: SendEmailPayload[] = [];
    const service = new EmailDeliveryService({} as never, {} as never, {} as never);
    service.sendImmediate = async (payload: SendEmailPayload) => {
      sent.push(payload);
      return { success: true };
    };
    return { service, sent };
  }

  const expiresAt = new Date(Date.now() + 10 * 60_000);

  it('writes a Russian letter when no locale is given', async () => {
    const { service, sent } = capture();
    await service.sendVerificationCode({ to: 'ru@example.com', code: '123456', expiresAt });
    assert.equal(sent.length, 1);
    assert.match(sent[0]?.subject ?? '', /код подтверждения$/);
    assert.match(sent[0]?.rawHtml ?? '', /Код подтверждения/);
    assert.match(sent[0]?.rawHtml ?? '', /Код действует/);
  });

  it('writes an English letter for an English recipient', async () => {
    const { service, sent } = capture();
    await service.sendVerificationCode({
      to: 'en@example.com',
      code: '123456',
      expiresAt,
      locale: 'en',
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.locale, 'en');
    assert.match(sent[0]?.subject ?? '', /confirmation code$/);
    assert.match(sent[0]?.rawHtml ?? '', /Confirmation code/);
    assert.match(sent[0]?.rawHtml ?? '', /Do not share it with anyone/);
    assert.doesNotMatch(sent[0]?.rawHtml ?? '', /Код/);
  });
});

import 'reflect-metadata';

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { NotFoundException } from '@nestjs/common';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';

import { AdminNotificationTemplatesController } from '../src/modules/notifications/controllers/admin-notification-templates.controller';
import { UserNotificationsService } from '../src/modules/notifications/services/user-notifications.service';
import { buildTemplateSamplePayload } from '../src/modules/notifications/utils/notification-template-sample.util';
import { REQUIRE_PERMISSION_KEY } from '../src/modules/rbac/decorators/require-permission.decorator';

/**
 * D2: a notification template could only be edited blind — no preview with
 * values, no way to see it in Telegram before a customer did. The preview
 * renders through the delivery renderer with sample facts; «Отправить себе»
 * sends it through the broadcast test's routes.
 */

const TEMPLATE = {
  id: 'tpl-1',
  type: 'expires_in_3_days',
  title: 'Подписка истекает',
  body: 'Привет, {{name}}! Тариф {{planName}}: {{traffic}}. Код {{secretWord}}.',
  titleEn: 'Expiring',
  bodyEn: 'Hi {{name}}, {{planName}}',
  buttons: [
    { labelRu: '🔄 Продлить', labelEn: '🔄 Renew', kind: 'webApp', target: '/renew' },
    { labelRu: '🏠 Меню', kind: 'callback', target: 'menu:main' },
  ],
  isActive: true,
};

function makeService(relay: { status: string; messageId?: number | null }) {
  const relayCalls: Array<{ kind: string; input: Record<string, unknown> }> = [];
  const service = new UserNotificationsService(
    {
      notificationTemplate: {
        findUnique: async (args: { readonly where: { readonly id: string } }) =>
          args.where.id === TEMPLATE.id ? TEMPLATE : null,
      },
      settings: { findUnique: async () => null },
    } as never,
    {} as never,
    {
      isEnabled: true,
      notifyUser: async (input: Record<string, unknown>) => {
        relayCalls.push({ kind: 'notifyUser', input });
        return { status: relay.status, messageId: relay.messageId ?? null, detail: null };
      },
      deliverRelayEvent: async (event: string, input: Record<string, unknown>) => {
        relayCalls.push({ kind: event, input });
        return { status: relay.status, messageId: null, detail: null };
      },
    } as never,
    {} as never,
    {
      substituteTelegramHtml: async (text: string) => text,
      substituteFallbacks: async (text: string) => text,
    } as never,
    {} as never,
    {} as never,
  );
  return { service, relayCalls };
}

describe('the sample payload', () => {
  it('uses the event clock, a synthetic profile and realistic traffic without reading a subscriber', () => {
    const now = new Date('2026-12-27T12:00:00Z');
    const sample = (type: string) => buildTemplateSamplePayload(['{{profile}}'], 'ru', now, type);
    assert.equal(sample('expired')['profile'], 'anna');
    assert.equal(sample('expired')['expiresAt'], '2026-12-27T11:00:00.000Z');
    assert.equal(sample('expired_1_day_ago')['expiresAt'], '2026-12-26T12:00:00.000Z');
    assert.equal(sample('expired_14_days_ago')['expiresAt'], '2026-12-13T12:00:00.000Z');
    assert.equal(sample('expires_in_1_hour')['expiresAt'], '2026-12-27T13:00:00.000Z');
    assert.equal(sample('expires_in_2_days')['expiresAt'], '2026-12-29T12:00:00.000Z');
    assert.equal(sample('limited')['trafficUsedGb'], 100);
  });

  it('fills an unknown placeholder with its own name, never with nothing', () => {
    const payload = buildTemplateSamplePayload(['{{secretWord}} and {{planName}} and {{name}}'], 'ru');
    assert.equal(payload['secretWord'], '‹secretWord›');
    assert.equal(payload['planName'], 'Стандарт');
    assert.equal('name' in payload, false, 'the renderer supplies {{name}} itself');
  });
});

describe('previewTemplate renders through the delivery renderer', () => {
  it('substitutes sample values, derives the traffic line, resolves buttons per locale', async () => {
    const { service } = makeService({ status: 'confirmed' });
    const preview = await service.previewTemplate('tpl-1', 'ru');
    assert.match(preview.body, /Привет, Анна! Тариф Стандарт:/);
    assert.doesNotMatch(preview.body, /\{\{/);
    assert.match(preview.body, /‹secretWord›/);
    assert.match(preview.html, /^<b>Подписка истекает<\/b>/);
    assert.deepEqual(
      preview.buttons.map((b) => b.text),
      ['🔄 Продлить', '🏠 Меню'],
    );
    const en = await service.previewTemplate('tpl-1', 'en');
    assert.match(en.body, /Hi Anna, Standard/);
    assert.equal(en.buttons[0]?.text, '🔄 Renew');
  });

  it('previews the editor’s unsaved text when given', async () => {
    const { service } = makeService({ status: 'confirmed' });
    const preview = await service.previewTemplate('tpl-1', 'ru', { body: 'Новый текст для {{name}}' });
    assert.equal(preview.body, 'Новый текст для Анна');
  });

  it('is a 404 for an unknown template', async () => {
    const { service } = makeService({ status: 'confirmed' });
    await assert.rejects(service.previewTemplate('nope', 'ru'), NotFoundException);
  });
});

describe('«Отправить себе» uses the broadcast test routes', () => {
  it('an explicit Telegram id: notifyUser with the HTML and the buttons, ok only when confirmed', async () => {
    const { service, relayCalls } = makeService({ status: 'confirmed', messageId: 7 });
    const result = await service.sendTemplateTest('tpl-1', { telegramId: '123456', locale: 'ru' });
    assert.deepEqual(result, { ok: true, addressed: true });
    assert.equal(relayCalls[0]?.kind, 'notifyUser');
    assert.equal(relayCalls[0]?.input['telegramId'], '123456');
    assert.equal(relayCalls[0]?.input['parseMode'], 'HTML');
    assert.match(String(relayCalls[0]?.input['eventId']), /^template-test:tpl-1:123456:\d+$/);
    assert.equal((relayCalls[0]?.input['buttons'] as unknown[]).length, 2);
  });

  it('an unconfirmed relay is not reported as sent', async () => {
    const { service } = makeService({ status: 'unconfirmed' });
    const result = await service.sendTemplateTest('tpl-1', { telegramId: '123456', locale: 'ru' });
    assert.deepEqual(result, { ok: false, reason: 'relay-unconfirmed', addressed: true });
  });

  it('no id: the bot developer relay, as the broadcast test does', async () => {
    const { service, relayCalls } = makeService({ status: 'confirmed' });
    await service.sendTemplateTest('tpl-1', { locale: 'ru' });
    assert.equal(relayCalls[0]?.kind, 'reiwa.dev.notify');
    assert.equal(relayCalls[0]?.input['preview'], true);
  });
});

describe('the routes', () => {
  it('preview is view-level (class permission), send-test needs notifications:edit', () => {
    const proto = AdminNotificationTemplatesController.prototype;
    assert.equal(Reflect.getMetadata(PATH_METADATA, proto.preview), ':id/preview');
    assert.equal(Reflect.getMetadata(METHOD_METADATA, proto.preview), RequestMethod.POST);
    assert.equal(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.preview), undefined);
    assert.equal(Reflect.getMetadata(PATH_METADATA, proto.sendTest), ':id/send-test');
    assert.deepEqual(Reflect.getMetadata(REQUIRE_PERMISSION_KEY, proto.sendTest), [
      { resource: 'notifications', action: 'edit' },
    ]);
  });
});

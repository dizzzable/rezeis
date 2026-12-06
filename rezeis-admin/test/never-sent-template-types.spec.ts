import 'reflect-metadata';

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, it } from 'node:test';

import { AdminNotificationTemplatesController } from '../src/modules/notifications/controllers/admin-notification-templates.controller';
import { DEFAULT_NOTIFICATION_TEMPLATES } from '../src/modules/notifications/catalog/default-templates.catalog';
import { NEVER_SENT_TEMPLATE_TYPES } from '../src/modules/notifications/catalog/never-sent-template-types';
import { isSubscriberMailableType } from '../src/modules/notifications/utils/notification-toggle.util';

/**
 * B4: the template list marks the catalog types nothing ever sends. The list
 * is pinned (`never-sent-template-types.ts`), so this spec is what keeps it
 * true: it scans the server source for each type as a quoted literal outside
 * the files that only DECLARE or GROUP types, and fails the day an emitter
 * appears — at which point the type must leave the list and lose the badge.
 */

const SRC = join(__dirname, '..', 'src');

/** Files that name a type without sending it. */
const NON_EMITTERS = new Set(
  [
    'modules/notifications/catalog/default-templates.catalog.ts',
    'modules/notifications/catalog/never-sent-template-types.ts',
    // Groups types into lanes for «Карта бота»; sends nothing.
    'modules/bot-map/services/notification-target-resolver.ts',
    // A retired operator toggle key; validated, read by nothing that sends.
    'modules/settings/dto/update-notifications-toggles.dto.ts',
  ].map((path) => path.split('/').join(sep)),
);

/**
 * `subscription` is also an ordinary word all over the code (a quick-search
 * result kind, a section name…), so for it only an emitter-shaped use counts:
 * a notification created or sent with that type.
 */
const EMITTER_SHAPED = /(?:userNotifications|notifications|notificationService)\.\w+\(\s*\{[^}]*type:\s*['"`]subscription['"`]/s;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (name.endsWith('.ts')) out.push(full);
  }
  return out;
}

describe('catalog types nothing sends', () => {
  const files = sourceFiles(SRC).map((full) => ({
    path: relative(SRC, full),
    text: readFileSync(full, 'utf8'),
  }));

  it('every listed type is in the catalog (a typo would badge nothing)', () => {
    const catalog = new Set(DEFAULT_NOTIFICATION_TEMPLATES.map((template) => template.type));
    for (const type of NEVER_SENT_TEMPLATE_TYPES) assert.ok(catalog.has(type), `${type} is not a catalog type`);
  });

  for (const type of NEVER_SENT_TEMPLATE_TYPES) {
    it(`no code path sends «${type}» — if one does now, take it off the list`, () => {
      const literal = new RegExp(`['"\`]${type}['"\`]`);
      const emitters = files
        .filter((file) => !NON_EMITTERS.has(file.path))
        .filter((file) => (type === 'subscription' ? EMITTER_SHAPED.test(file.text) : literal.test(file.text)))
        .map((file) => file.path);
      assert.deepEqual(emitters, [], `«${type}» appears in ${emitters.join(', ')}`);
    });
  }

  it('the catalog type that IS sent somewhere is not on the list (the scan finds real emitters)', () => {
    // A control for the scan itself: `expires_in_3_days` has emitters, so the
    // literal search must find it outside the non-emitter files.
    const found = files
      .filter((file) => !NON_EMITTERS.has(file.path))
      .some((file) => /['"`]expires_in_3_days['"`]/.test(file.text));
    assert.equal(found, true);
    assert.equal(NEVER_SENT_TEMPLATE_TYPES.includes('expires_in_3_days'), false);
  });
});

describe('the template list carries both badges (B4, B35)', () => {
  it('neverSent from the pinned list, mailable from isSubscriberMailableType', async () => {
    const controller = new AdminNotificationTemplatesController(
      {
        listAll: async () => [
          { id: '1', type: 'user_hwid', title: 'a', body: 'b' },
          { id: '2', type: 'expires_in_3_days', title: 'a', body: 'b' },
        ],
      } as never,
      {} as never,
    );
    const rows = await controller.list();
    assert.equal(rows[0]?.neverSent, true);
    assert.equal(rows[1]?.neverSent, false);
    assert.equal(rows[0]?.mailable, isSubscriberMailableType('user_hwid'));
    assert.equal(rows[1]?.mailable, isSubscriberMailableType('expires_in_3_days'));
    assert.equal(rows[1]?.mailable, true, 'an expiry reminder is a subscriber switch, so it is mailable');
  });
});

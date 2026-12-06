/**
 * Sample values for a notification template's preview (completeness D2).
 *
 * A template is `{{placeholders}}` the emitter fills at send time, so the
 * operator edited it blind and waited for a real notification to see it. The
 * preview renders it through THE renderer delivery uses
 * (`UserNotificationsService.renderFromTemplate`), with a payload made of
 * plausible raw facts — the same shape emitters store — so the derived lines
 * (`{{traffic}}`, `{{expiresDate}}`…) come out exactly as a customer would see
 * them, in the chosen language.
 *
 * A placeholder this list does not know is filled with its own name in
 * brackets, `‹key›`: the renderer would otherwise print nothing, and an empty
 * gap in a preview hides precisely the spot the operator needs to check.
 */
import type { NotificationLocale } from './notification-template-locale.util';

const PLACEHOLDER = /\{\{\s*([\w.]+)\s*\}\}/g;

const DAY_MS = 24 * 60 * 60 * 1000;

/** The keys every template preview gets, raw like an emitter's payload. */
function baseSample(locale: NotificationLocale, now: Date): Record<string, unknown> {
  const ru = locale !== 'en';
  return {
    // Raw subscription facts: the renderer derives the display lines from them.
    expiresAt: new Date(now.getTime() + 3 * DAY_MS).toISOString(),
    trafficLimitGb: 100,
    trafficUsedGb: 42.5,
    deviceLimit: 3,
    devicesUsed: 1,
    daysLeft: 3,
    hoursLeft: 3,
    planName: ru ? 'Стандарт' : 'Standard',
    plan: ru ? 'Стандарт' : 'Standard',
    amount: 299,
    price: 299,
    currency: 'RUB',
    code: 'SPRING2026',
    promocode: 'SPRING2026',
    days: 30,
    points: 150,
    balance: 1200,
    reward: 100,
    referralName: ru ? 'Иван' : 'John',
    username: 'anna',
    email: 'anna@example.com',
    subject: ru ? 'Не подключается VPN' : 'VPN does not connect',
    ticketId: 'T-1042',
  };
}

/** The display name the preview's `{{name}}` gets. */
export function sampleUserName(locale: NotificationLocale): string {
  return locale === 'en' ? 'Anna' : 'Анна';
}

/**
 * The sample payload for these template texts: the base facts, plus `‹key›`
 * for every placeholder they use that the base does not cover. Derived facts
 * override the payload in the renderer, so a key it knows how to compute
 * still shows the computed value.
 */
export function buildTemplateSamplePayload(
  texts: readonly (string | null | undefined)[],
  locale: NotificationLocale,
  now: Date = new Date(),
): Record<string, unknown> {
  const sample = baseSample(locale, now);
  const derivedByRenderer = new Set(['name', 'project_name', 'projectName']);
  for (const text of texts) {
    if (typeof text !== 'string') continue;
    for (const match of text.matchAll(PLACEHOLDER)) {
      const key = match[1];
      if (key in sample || derivedByRenderer.has(key)) continue;
      sample[key] = `‹${key}›`;
    }
  }
  return sample;
}

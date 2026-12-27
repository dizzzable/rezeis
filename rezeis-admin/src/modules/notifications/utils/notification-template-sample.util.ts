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
function baseSample(locale: NotificationLocale, now: Date, type: string): Record<string, unknown> {
  const hourMs = DAY_MS / 24;
  const expired = /^expired(?:_(1|3|7|14)_days?_ago)?$/.exec(type);
  const reminder = /^expires_in_([123])_(days|hours?)$/.exec(type);
  const interval = reminder?.[2].startsWith('hour') ? hourMs : DAY_MS;
  const offset = expired
    ? -(expired[1] ? Number(expired[1]) * DAY_MS : hourMs)
    : Number(reminder?.[1] ?? 3) * interval;
  const ru = locale !== 'en';
  return {
    // Raw subscription facts: the renderer derives the display lines from them.
    expiresAt: new Date(now.getTime() + offset).toISOString(),
    profile: 'anna',
    trafficLimitGb: 100,
    trafficUsedGb: type === 'limited' ? 100 : 42.5,
    deviceLimit: 3,
    devicesUsed: 1,
    daysLeft: Math.max(0, Math.floor(offset / DAY_MS)),
    hoursLeft: Math.max(0, Math.floor(offset / hourMs)),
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
  type = '',
): Record<string, unknown> {
  const sample = baseSample(locale, now, type);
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

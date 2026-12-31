import { ConflictException } from '@nestjs/common';
import type { ExtensionJobPolicy } from '@prisma/client';
import { z } from 'zod';
import { serviceEventKinds70, type Fullstack70, type Schedule70 } from './platform-spec50';
import { endpoints50, open50 } from './platform-webhook50';
import { active35, type Tx35 } from './game35-shared';
import { policy50 } from './platform-data50';

const minute = 60_000;
const dayNames = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
const distinct = (v: string[]) => new Set(v).size === v.length;
const header = {
  generation: z.int().positive(), revision: z.uuid().nullable(), confirm: z.literal(true),
};
export const configureJobs70 = z.discriminatedUnion('action', [
  z.strictObject({ ...header, action: z.literal('stop') }),
  z.strictObject({ ...header, action: z.literal('configure'),
    kinds: z.array(z.enum(serviceEventKinds70)).max(4).refine(distinct),
    schedules: z.array(z.string().max(32)).max(8).refine(distinct),
    endpoints: endpoints50.refine(rows => rows.length > 0 && rows.length <= 2),
  }),
]);
export function rejectJobs70(): never { throw new ConflictException('EXTENSION_JOBS_CONFLICT'); }

export function aliases70(spec: Fullstack70, kinds: string[], schedules: string[]) {
  if (kinds.some(k => !spec.events?.kinds.some(name => name === k)) ||
      schedules.some(id => !spec.calendar?.schedules.some(item => item.id === id)) ||
      kinds.includes('purchaseConfirmed') !== kinds.includes('paymentReversed') ||
      (kinds.includes('planChanged') && !kinds.includes('purchaseConfirmed')) ||
      !distinct(kinds) || !distinct(schedules) || (!kinds.length && !schedules.length)) rejectJobs70();
  return [...new Set([...(kinds.length ? [spec.events!.alias] : []),
    ...(schedules.length ? [spec.calendar!.alias] : [])])];
}

export async function activeJobs70(tx: Tx35, id: string, generation: number, key: string) {
  const game = await active35(tx, id, key);
  const full = game.spec.platform?.fullstack;
  const has = (grant: string) => game.row.grants.includes(grant);
  if (!full?.service || !game.spec.sdk70 || game.row.generation !== generation ||
      !has('platform.webhook') || !has('fullstack.service') || (!full.events && !full.calendar) ||
      (full.events && !has('fullstack.events')) || (full.calendar && !has('fullstack.calendar'))) rejectJobs70();
  const platform = await policy50(tx, game);
  return { game, full, platform };
}

export const sealScope70 = (id: string, revision: string) => 'jobs70:' + id + ':' + revision;
export function targets70(policy: ExtensionJobPolicy, key: string) {
  return open50(policy.destinations, key, sealScope70(policy.installationId, policy.revision), policy.generation);
}

// Project local wall time back through each applicable UTC offset. Check the
// projection again before enqueueing: a spring gap has no matching instant,
// while repeated fall hours share a durable token for the same local date.
// Only the unexpired window (up to 24 h) is scanned, even after long outages.
export function calendarSlots70(rule: Schedule70, after: Date, now: Date) {
  const ttl = rule.ttlMinutes * minute;
  const first = Math.floor(Math.max(+after, +now - ttl) / minute) * minute + minute;
  const last = Math.floor(+now / minute) * minute;
  if (first > last) return [];
  const zone = new Intl.DateTimeFormat('en-GB', {
    timeZone: rule.timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const local = (ms: number) => Object.fromEntries(zone.formatToParts(ms).map(p => [p.type, p.value]));
  const offsets = new Set<number>();
  // Sample both ends and intervening hours. Using the full date preserves
  // half-hour changes, quarter-hour zones and date-line transitions.
  for (let ms = first; ; ms = Math.min(ms + 60 * minute, last)) {
    const p = local(ms);
    offsets.add(Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - ms);
    if (ms === last) break;
  }
  const [hours, minutes] = rule.time.split(':').map(Number);
  const target = (hours * 60 + minutes) * minute;
  const date = 1440 * minute;
  const candidates = new Set<number>();
  for (const offset of offsets) {
    const start = Math.ceil((first + offset - target) / date) * date + target - offset;
    if (start <= last) candidates.add(start);
  }
  const emitted = new Set<string>();
  const result = [];
  for (const instant of [...candidates].sort((a,b) => a - b)) {
    const parts = local(instant);
    if (parts.hour + ':' + parts.minute !== rule.time || !rule.days.includes(dayNames.indexOf(parts.weekday) + 1)) continue;
    const token = [rule.id, parts.year, parts.month, parts.day].join(':');
    if (emitted.has(token)) continue;
    emitted.add(token);
    result.push({ at: new Date(instant), expiresAt: new Date(instant + ttl), token });
  }
  return result;
}

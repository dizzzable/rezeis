import { matchesKnownEvent, type CatalogEvent } from './event-catalog-api'

/**
 * stale-trigger
 * ─────────────
 * «Этот триггер здесь ни разу не срабатывал» — для правила В СПИСКЕ.
 *
 * ── Почему в списке, а не только в редакторе ────────────────────────────────
 *
 * `TriggerCatalogHint` отвечает на тот же вопрос, но живёт под полем шаблона
 * события и только пока редактор открыт на правиле с триггером REALTIME. Правило,
 * привязанное к событию, которого здесь не бывает, при этом выглядит в списке
 * «Включено» годами: фильтр по шаблону такое правило не выбирает, поэтому у него
 * нет ни строки запуска, ни ошибки, ни строки в журнале. Единственным способом
 * узнать было «клиенты ни разу не пожаловались», что не способ.
 *
 * ── Считаем, а не утверждаем ────────────────────────────────────────────────
 *
 * «Панель не отправляет это событие» — не факт, который этот файл может
 * утверждать: событие, отправленное через переменную или алиас константы, не
 * видно никакому разбору исходников, а правило, объявившее живое событие мёртвым,
 * заставляет оператора обходить работающий триггер. Поэтому вывод один:
 * «за окно каталога здесь — ноль», и он опирается только на аудит-лог установки.
 */

/** The types this rule's pattern actually selects, out of the events seen here. */
export function triggerMatches(
  triggerSpec: string,
  events: readonly CatalogEvent[],
): readonly CatalogEvent[] {
  const trimmed = triggerSpec.trim()
  if (trimmed.length === 0) return []
  return events.filter((event) => matchesKnownEvent(trimmed, event.type))
}

/**
 * Whether a rule can be marked «не срабатывало»: only a REALTIME rule whose
 * pattern selects at least one KNOWN event, none of which has fired here inside
 * the catalogue window.
 *
 * A schedule and a manual rule get no mark — «не срабатывало» about a cron says
 * nothing about the panel — and an unknown pattern gets none either, because a
 * custom event raised through the internal API is legitimate and is not in the
 * catalogue at all. Zero is a fact about the operator's own history, not a
 * verdict about the event.
 */
export function neverFired(rule: {
  readonly triggerKind: string
  readonly triggerSpec: string
}, events: readonly CatalogEvent[], windowDays: number): boolean {
  if (rule.triggerKind !== 'REALTIME') return false
  if (windowDays <= 0) return false
  const matched = triggerMatches(rule.triggerSpec, events)
  if (matched.length === 0) return false
  return matched.every((event) => event.seen === 0)
}

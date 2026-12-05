/**
 * json-field
 * ──────────
 * Разбор JSON-полей формы правила — так, чтобы НЕВАЛИДНЫЙ ввод было видно.
 *
 * ── Что было ────────────────────────────────────────────────────────────────
 *
 * Обработчики `onChange` у «Условий» и у параметров действия ловили ошибку
 * разбора и молчали: «Ignore parse errors mid-typing … we just keep the previous
 * valid value». Введённое не применялось, поле продолжало показывать одно, а
 * `setDraft` хранил другое — и «Сохранить» отправляло СТАРОЕ значение. Оператор
 * видел на экране опечатку, сохранял правило и получал не то, что читал.
 *
 * Поэтому разбор отдаёт результат, а не глотает ошибку: страница держит введённый
 * текст отдельно от значения и блокирует сохранение, пока текст не разобран.
 *
 * ── Почему причина кодом, а не текстом движка ───────────────────────────────
 *
 * `JSON.parse` бросает английскую фразу («Unexpected token …»), и она попала бы
 * на русский экран внутри русского предложения. Здесь только то, что панель
 * умеет сказать сама: не разбирается вовсе, или разбирается, но не в объект.
 */

export type JsonFieldProblem = 'syntax' | 'notObject'

export type ParsedJsonField =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly problem: JsonFieldProblem }

/**
 * Условия: пустое поле — «условий нет» (`null`), а не ошибка.
 *
 * `null` — то самое значение, с которым правило сохраняется без условий, и то,
 * что `evaluateCondition` читает как «совпадает всегда».
 */
export function parseConditionsField(raw: string): ParsedJsonField {
  const text = raw.trim()
  if (text.length === 0) return { ok: true, value: null }
  try {
    return { ok: true, value: JSON.parse(text) }
  } catch {
    return { ok: false, problem: 'syntax' }
  }
}

/** Параметры действия: пустое поле — `{}`, и значение обязано быть объектом. */
export function parseParamsField(
  raw: string,
): { readonly ok: true; readonly value: Record<string, unknown> } | { readonly ok: false; readonly problem: JsonFieldProblem } {
  const text = raw.trim()
  if (text.length === 0) return { ok: true, value: {} }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, problem: 'syntax' }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return { ok: false, problem: 'notObject' }
  }
  return { ok: true, value: parsed as Record<string, unknown> }
}

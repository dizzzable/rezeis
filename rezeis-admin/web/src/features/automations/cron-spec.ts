/**
 * cron-spec
 * ─────────
 * Проверка cron-выражения ДО сохранения — на панели, а не на сервере.
 *
 * ── Зачем, если сервер проверяет ────────────────────────────────────────────
 *
 * Сервер проверяет настоящим парсером (`nextCronFire`) и отказывает по-английски
 * («Invalid cron expression: …»). До этой проверки оператор узнавал об опечатке,
 * только нажав «Сохранить» и прочитав английский отказ. Поле здесь свободное, без
 * подсказок, а `61 * * * *`, `0 25 * * *` и `abc` раньше сохранялись и потом не
 * запускались ни разу.
 *
 * ── Чего этот файл НЕ делает ────────────────────────────────────────────────
 *
 * Не притворяется парсером. Он ловит то, в чём уверен, и молчит обо всём
 * остальном: пропущенное выражение всё равно проверит сервер, а вот ЛОЖНЫЙ отказ
 * заблокировал бы сохранение рабочего правила. Поэтому `L`, `W`, `#`, `?` и
 * прочие расширения cron-parser не разбираются — они проходят.
 */

/** Пять полей: минута, час, день месяца, месяц, день недели; шестое — секунды. */
interface Field {
  readonly min: number
  readonly max: number
  /** Имена, которые понимает cron (`JAN`…/`MON`…), — значение, которое они значат. */
  readonly names?: Readonly<Record<string, number>>
}

const MONTH_NAMES: Readonly<Record<string, number>> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
}

const DAY_NAMES: Readonly<Record<string, number>> = {
  SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6,
}

/** Поля после необязательных секунд. */
const FIELDS: readonly Field[] = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12, names: MONTH_NAMES },
  // 7 — воскресенье наравне с 0, так его понимает cron.
  { min: 0, max: 7, names: DAY_NAMES },
]

const SECONDS: Field = { min: 0, max: 59 }

/**
 * Что не так с выражением, или `null`, когда этот файл не видит в нём проблемы.
 *
 * Коды, а не готовые фразы: слова живут в словаре (`config.cronProblems.*`), и
 * `value` нужен подстановкой.
 */
export type CronProblem =
  | { readonly code: 'empty' }
  | { readonly code: 'fieldCount' }
  | { readonly code: 'outOfRange'; readonly value: string }
  | { readonly code: 'chars'; readonly value: string }

export function cronProblem(spec: string): CronProblem | null {
  const trimmed = spec.trim()
  if (trimmed.length === 0) return { code: 'empty' }
  const parts = trimmed.split(/\s+/)
  // Пять полей или шесть (с секундами). Всё остальное cron-parser тоже не
  // примет, и это единственное, о чём здесь можно говорить с уверенностью.
  if (parts.length !== 5 && parts.length !== 6) return { code: 'fieldCount' }

  const fields = parts.length === 6 ? [SECONDS, ...FIELDS] : FIELDS
  for (const [index, text] of parts.entries()) {
    const problem = checkField(text, fields[index])
    if (problem !== null) return problem
  }
  return null
}

function checkField(text: string, field: Field): CronProblem | null {
  for (const item of text.split(',')) {
    // Шаг: `*/5`, `1-30/2`. Не число шага — ошибка; пустое поле шага — тоже.
    const [base, step, ...rest] = item.split('/')
    if (rest.length > 0) return { code: 'chars', value: item }
    if (step !== undefined) {
      if (!/^\d+$/.test(step) || Number(step) <= 0) return { code: 'chars', value: item }
    }
    const problem = checkBase(base ?? '', field)
    if (problem !== null) return problem
  }
  return null
}

function checkBase(base: string, field: Field): CronProblem | null {
  if (base === '*' || base === '?') return null
  // Расширения cron-parser (`L`, `W`, `#`, `C`) — не наша зона: сервер решает.
  if (/[LW#]/i.test(base)) return null

  const [from, to, ...rest] = base.split('-')
  if (rest.length > 0) return { code: 'chars', value: base }
  const range = to === undefined ? [from] : [from, to]
  for (const end of range) {
    const problem = checkValue(end ?? '', field)
    if (problem !== null) return problem
  }
  if (from !== undefined && to !== undefined) {
    const first = valueOf(from, field)
    const last = valueOf(to, field)
    if (first !== null && last !== null && first > last) {
      return { code: 'outOfRange', value: base }
    }
  }
  return null
}

function checkValue(value: string, field: Field): CronProblem | null {
  if (/^\d+$/.test(value)) {
    const number = Number(value)
    if (number < field.min || number > field.max) return { code: 'outOfRange', value }
    return null
  }
  if (/^[A-Za-z]+$/.test(value)) {
    if (field.names !== undefined && Object.hasOwn(field.names, value.toUpperCase())) return null
    return { code: 'chars', value }
  }
  return { code: 'chars', value }
}

function valueOf(value: string, field: Field): number | null {
  if (/^\d+$/.test(value)) return Number(value)
  const named = field.names?.[value.toUpperCase()]
  return named === undefined ? null : named
}

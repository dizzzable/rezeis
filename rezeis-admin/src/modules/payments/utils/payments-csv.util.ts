/**
 * The little CSV renderer the payments export needs.
 *
 * `partners/services/partner-csv-export.service.ts` has one, but it lives in a
 * service that pulls in the whole partner stack; a payment export importing it
 * would take that module's providers along for one pure function. This is the
 * same set of rules (RFC-4180-ish quoting, formula-injection guard, UTF-8 BOM
 * for Excel), and `payments-transactions-export.spec.ts` holds a field with a
 * comma, one with a quote, one with a newline and one starting with `=` to them.
 */

/** Excel-safe: without it every non-Latin name in the file renders as mojibake. */
export const CSV_BOM = '\ufeff';

/**
 * One CSV record, `\r\n`-terminated. A field is quoted when it carries a comma,
 * a quote or a line break, and a field starting with `=`, `+`, `-` or `@` is
 * prefixed with `'` — Excel would otherwise run it as a formula.
 */
export function csvLine(values: readonly string[]): string {
  return `${values.map(csvCell).join(',')}\r\n`;
}

function csvCell(value: string): string {
  let text = value;
  if (/^[=+\-@]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

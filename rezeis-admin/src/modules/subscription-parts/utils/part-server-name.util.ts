/**
 * How a server of the second part is named in the one list the app shows, the
 * same in every format: the part's label, « · », the server's own name
 * («Обход · Москва»). A server with no name is the label alone; without a
 * label the name stays as it is.
 */
export function labelPartServer(name: string, label: string): string {
  const prefix = label.trim();
  const own = name.trim();
  if (prefix === '') return name;
  return own === '' ? prefix : `${prefix} · ${own}`;
}

/**
 * `name` if nothing in `taken` has it yet, otherwise the first free of
 * «name (2)», «name (3)», … - and `taken` learns the answer.
 *
 * In a Clash or sing-box config a name IS the address of a server: groups and
 * selectors refer to it, and an app refuses a config where two things share
 * one. The first part's names are never touched, so a clash is always settled
 * on the second part's side.
 */
export function claimName(name: string, taken: Set<string>): string {
  let candidate = name;
  for (let copy = 2; taken.has(candidate); copy += 1) candidate = `${name} (${copy})`;
  taken.add(candidate);
  return candidate;
}

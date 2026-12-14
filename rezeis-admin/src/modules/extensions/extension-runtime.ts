import type { NoticePackage } from './extension-package';

export type PanelFix = NonNullable<NoticePackage['ui']['hotfix']>;
type SearchFix = Extract<PanelFix, { target: 'users.search' }>;
type Flow = NonNullable<NoticePackage['ui']['flow']>;

export function searchOverride(fix: SearchFix, input: string) {
  const text = input.trim();
  for (const rule of fix.rules) {
    if (!text.startsWith(rule.prefix)) continue;
    const rest = text.slice(rule.prefix.length);
    const value = rule.stripTrailingSlash ? rest.replace(/\/$/, '') : rest;
    if (/^[A-Za-z0-9_-]{1,128}$/.test(value)) return { field: rule.field, value };
  }
  return null;
}

// Replay decisions against the installed revision. Never trust a client-supplied step or score.
export function runFlow(steps: Flow, passPercent: number, path: number[]) {
  let index = 0;
  let score = 0;
  for (const answer of path) {
    const choice = steps[index]?.choices[answer];
    if (!choice) return null;
    score += choice.score;
    index = choice.next;
  }
  if (index === steps.length) {
    return { done: true, score, total: path.length, passed: 100 * score >= passPercent * path.length };
  }
  const step = steps[index];
  return { done: false, text: step.text, choices: step.choices.map(choice => choice.label) };
}

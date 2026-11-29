/**
 * The colours of the analytics charts — the operator's theme, given jobs.
 *
 * ONE SERIES IS THE THEME'S MAIN COLOUR (owner, 22.11.2026, the charts board):
 * a single series, the current period, a funnel, a heatmap and a ranking are
 * drawn in `--primary`, the previous period in the muted ink, the grid and the
 * tracks in the text colour at a whisper. So every operator theme recolours
 * them: white on the Rezeis dark card, ink on the paper, cyan on concept G,
 * orange on concept O. What only says a status keeps the status colour on
 * every theme — a failed payment is `--destructive`, a canceled one a neutral.
 *
 * CATEGORICAL: `SURFACE_HUES` from `surface-palette.ts`, the five hues the usage
 * rings already use, searched and measured there to stay apart from each other
 * and from every status colour. Re-measured for this page with the dataviz
 * validator (Machado 2009 CVD simulation, OKLab ΔE×100), all pairs, not just
 * neighbours — a colour here is keyed to its category, so any two of them can
 * end up side by side in a stack:
 *
 *   light card #ffffff: worst pair ΔE 16.0 as seen, 8.6 under deuteranopia;
 *     the sky and the pink sit under 3:1 against white (2.31, 2.53), so every
 *     chart that uses them also names its series in a legend and has a table;
 *   dark card #171717: the same separation, every hue above 3:1. The sky, the
 *     lavender and the pink sit above the 0.67 lightness a dark-only palette
 *     would choose; stepping them down into that band was measured too, and it
 *     drops the worst pair to 14.4 — under the hard floor of 15. Kept, as the
 *     surface palette keeps it.
 *
 * The stacks by currency, by kind of purchase and by kind of expiry keep these
 * hues for now, as the rings do: on the concept themes three of the five
 * `--chart-*` colours are greys, and five categories in three greys cannot be
 * told apart. Revenue over time in a single currency is one series, and is
 * drawn in the accent.
 *
 * KEYED BY WHAT IS DRAWN, NEVER BY RANK. RUB is blue in every chart of the page
 * and stays blue when USDT overtakes it; a renewal is sky wherever renewals are.
 *
 * ORDINAL (the funnel's steps) and SEQUENTIAL (the heatmaps) are the accent
 * mixed toward the card with `color-mix`, so they follow the theme the operator
 * runs, not a fixed white or black. Toward the CARD in both modes: the accent is
 * the colour that stands out from the card on every theme, so each step toward
 * it is a step back. Mixed IN OKLAB, never oklch: a theme may write its card as
 * `oklch(1 0 0)`, an explicit hue of 0°, not a missing one, so an oklch mix
 * swings the accent's hue round the wheel on its way (seen in the browser with
 * the old blue accent: the lighter steps came out lavender). Oklab is
 * rectangular: the mix walks straight toward the card and keeps the hue.
 *
 *   funnel: 100 / 83 / 67 / 51 % of the accent, as the board draws its steps;
 *   heatmaps: four steps, 20 / 40 / 60 / 80 % of the accent, as the board's
 *     scale «меньше ■ ■ ■ ■ больше»; a cell that prints its number takes the
 *     primary's own ink from the third step on (`heatInk`), where the theme's
 *     text colour stops reading on it.
 */
import { SURFACE_HUES, SURFACE_OTHER_COLOR, SURFACE_UNKNOWN_COLOR } from './surface-palette'
import type { PurchaseKind } from './analytics-api'

/** Every single-series chart, and the current period: the theme's main colour. */
export const ACCENT = 'var(--primary)'

/** The previous period, drawn dashed behind the current one: the theme's secondary ink. */
export const GHOST = 'var(--muted-foreground)'

/**
 * A series that is there but not the point — a payment the customer canceled:
 * the text colour at a quarter over the card, a grey on every neutral theme.
 */
export const MUTED_SERIES = 'color-mix(in oklab, var(--foreground) 26%, var(--card))'

/** The track a bar grows along: the text colour at a whisper. */
export const TRACK = 'color-mix(in oklab, var(--foreground) 8%, transparent)'

/** A currency the palette names; the rest fold into «Другие» in grey. */
const CURRENCY_COLORS: Readonly<Record<string, string>> = {
  RUB: SURFACE_HUES.blue,
  USDT: SURFACE_HUES.sky,
  USD: SURFACE_HUES.lavender,
  XTR: SURFACE_HUES.pink,
  TON: SURFACE_HUES.plum,
}

/** The order currencies stack in: fixed, so a bar never reshuffles between periods. */
export const CURRENCY_ORDER: readonly string[] = Object.keys(CURRENCY_COLORS)

export const OTHER_COLOR = SURFACE_OTHER_COLOR

export function currencyColor(currency: string): string {
  return Object.hasOwn(CURRENCY_COLORS, currency) ? (CURRENCY_COLORS[currency] as string) : OTHER_COLOR
}

/**
 * What a payment bought, in the order the stacks are drawn (and the legend
 * reads). Money withheld for refund bought nothing, so it wears the neutral,
 * not a hue that could read as one more kind of sale.
 */
export const PURCHASE_KIND_COLORS: Readonly<Record<PurchaseKind, string>> = {
  new: SURFACE_HUES.blue,
  renewal: SURFACE_HUES.sky,
  change: SURFACE_HUES.plum,
  addon: SURFACE_HUES.pink,
  withheld: SURFACE_OTHER_COLOR,
}

/**
 * The subscriptions ending soon. The one that needs the operator — paid, and
 * nothing will be charged — takes the strongest hue.
 */
export const EXPIRING_COLORS = {
  manual: SURFACE_HUES.blue,
  autopay: SURFACE_HUES.sky,
  trial: SURFACE_HUES.lavender,
} as const

/**
 * Outcomes of a payment attempt, as the board draws them: paid in the accent,
 * canceled in the muted grey — a customer changing their mind, not a fault —
 * and failed in the theme's `--destructive`, the one status here. Each is named
 * in the legend and the tooltip, never by colour alone.
 *
 * DRAWN paid | canceled | failed, so the grey always stands between the accent
 * and the red, with a 2 px gap of card between segments. The accent and the red
 * also differ in lightness on every theme the panel ships (white or ink against
 * a mid red), which a green beside a red did not: those two measured ΔE 5.2–5.8
 * under protanopia and deuteranopia, below the floor of 6, and needed the grey
 * between them to be told apart at all.
 */
export const OUTCOME_COLORS = {
  paid: ACCENT,
  failed: 'var(--destructive)',
  canceled: MUTED_SERIES,
  pending: SURFACE_UNKNOWN_COLOR,
} as const

/** The shares of the accent in the funnel's four steps — the board's, see the note at the top. */
const FUNNEL_STEPS = [100, 83, 67, 51] as const

export function funnelColor(step: number): string {
  const share = FUNNEL_STEPS[Math.min(step, FUNNEL_STEPS.length - 1)] as number
  return share === 100 ? ACCENT : `color-mix(in oklab, ${ACCENT} ${share}%, var(--card))`
}

/** How many steps a heatmap's scale has above «nothing». */
export const HEAT_LEVELS = 4
/** The heatmap's strongest step: the accent at 80 % over the card. */
export const HEAT_MAX_SHARE = 0.8

/**
 * The step of a value at `intensity` (0–1 of the table's largest value): 0 for
 * nothing, then 1–4 by quarters. Any value above zero is at least step 1, so a
 * single payment in a busy table still shows.
 */
export function heatLevel(intensity: number): number {
  if (!(intensity > 0)) return 0
  return Math.min(HEAT_LEVELS, Math.max(1, Math.ceil(Math.min(1, intensity) * HEAT_LEVELS)))
}

/**
 * A heatmap cell's background for a value at `intensity` (0–1 of the table's
 * largest value): one of four steps of the accent over the card. Zero is the
 * card itself.
 */
export function heatColor(intensity: number): string {
  const level = heatLevel(intensity)
  if (level === 0) return 'transparent'
  const share = Math.round(((HEAT_MAX_SHARE * level) / HEAT_LEVELS) * 100)
  return `color-mix(in oklab, ${ACCENT} ${share}%, var(--card))`
}

/**
 * The ink for the number printed on a heat cell: the theme's own text colour on
 * the two light steps, the primary's foreground on the two strong ones — the
 * text colour is the accent's neighbour on most themes (white on white-ish in
 * the dark, ink on ink in the light), and stops reading from 60 % on.
 * `undefined`: inherit.
 */
export function heatInk(intensity: number): string | undefined {
  return heatLevel(intensity) >= 3 ? 'var(--primary-foreground)' : undefined
}

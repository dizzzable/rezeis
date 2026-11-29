/**
 * Curated theme presets compatible with shadcn/ui 2024 OKLCH variables.
 *
 * Each preset stores the full `:root { … } .dark { … }` block as a raw
 * CSS string — exactly the format produced by:
 *   • https://ui.shadcn.com/themes
 *   • https://shadcnthemer.com
 *   • https://tweakcn.com
 *
 * They get injected verbatim through the same `<style>` element the
 * "Paste a theme" UI uses, so the runtime path is identical for both
 * curated presets and operator-supplied themes.
 */

import {
  CONCEPT_PRESETS,
  createConceptThemeCss,
  getConceptSourceMode,
  type ConceptClassification,
  type ConceptSourceMode,
} from './concept-presets'

export interface ThemePreset {
  /** Stable id stored in the theme store. */
  id: string
  /** Display name on the preset card. */
  name: string
  /** Short blurb shown under the name. */
  description: string
  /** Color used for the swatch chip in the preset gallery (any CSS color). */
  swatch: string
  /** Full `:root { … } .dark { … }` block. */
  css: string
  /** i18n key of the blurb, for a preset described in both languages. */
  descriptionKey?: string
  /** The radius the preset is drawn for, in rem; picking the preset applies it. */
  radiusRem?: number
  /** Present only for presets derived from the 104-concept source book. */
  kind?: 'concept'
  code?: string
  palette?: readonly string[]
  fonts?: readonly string[]
  sourcePage?: number
  mobileWidth?: number
  classification?: ConceptClassification
  sourceMode?: ConceptSourceMode
}

// ── Rezeis — the panel's own look: ink on paper, white on near-black ──────────
// Monochrome on purpose: the only saturated colours on a screen are the ones
// that carry meaning (status, charts). Kept in step with the `:root` / `.dark`
// blocks in index.css, which paint the first frame before this is injected.
const REZEIS_CSS = `:root {
  --background: #f5f5f6;
  --foreground: #0a0a0b;
  --card: #ffffff;
  --card-foreground: #0a0a0b;
  --popover: #ffffff;
  --popover-foreground: #0a0a0b;
  --primary: #0a0a0b;
  --primary-foreground: #fafafa;
  --secondary: #ebebee;
  --secondary-foreground: #0a0a0b;
  --muted: #ededf0;
  --muted-foreground: #62626d;
  --accent: #e8e8ec;
  --accent-foreground: #0a0a0b;
  --destructive: oklch(0.575 0.21 20);
  --destructive-foreground: #ffffff;
  --border: #e0e0e5;
  --input: #d4d4da;
  --ring: #0a0a0b;
  --chart-1: #3b5bdb;
  --chart-2: #0d9488;
  --chart-3: #d97706;
  --chart-4: #db2777;
  --chart-5: #7c3aed;
  --sidebar: #f5f5f6;
  --sidebar-foreground: #0a0a0b;
  --sidebar-primary: #0a0a0b;
  --sidebar-primary-foreground: #fafafa;
  --sidebar-accent: #e8e8ec;
  --sidebar-accent-foreground: #0a0a0b;
  --sidebar-border: #e0e0e5;
  --sidebar-ring: #0a0a0b;
}
.dark {
  --background: #050506;
  --foreground: #f4f4f5;
  --card: #0d0d0f;
  --card-foreground: #f4f4f5;
  --popover: #111114;
  --popover-foreground: #f4f4f5;
  --primary: #fafafa;
  --primary-foreground: #09090b;
  --secondary: #1b1b1f;
  --secondary-foreground: #f4f4f5;
  --muted: #17171a;
  --muted-foreground: #8f8f9a;
  --accent: #1e1e23;
  --accent-foreground: #fafafa;
  --destructive: oklch(0.644 0.205 18.7);
  --destructive-foreground: #ffffff;
  --border: rgb(255 255 255 / 9%);
  --input: rgb(255 255 255 / 13%);
  --ring: #d4d4d8;
  --chart-1: #7c9cff;
  --chart-2: #5eead4;
  --chart-3: #fbbf24;
  --chart-4: #f472b6;
  --chart-5: #a78bfa;
  --sidebar: #050506;
  --sidebar-foreground: #f4f4f5;
  --sidebar-primary: #fafafa;
  --sidebar-primary-foreground: #09090b;
  --sidebar-accent: #17171a;
  --sidebar-accent-foreground: #fafafa;
  --sidebar-border: rgb(255 255 255 / 9%);
  --sidebar-ring: #d4d4d8;
}`

// ── Default — shadcn 2024 neutral ────────────────────────────────────────────
const DEFAULT_CSS = `:root {
  --background: oklch(1 0 0);
  --foreground: oklch(0.145 0 0);
  --card: oklch(1 0 0);
  --card-foreground: oklch(0.145 0 0);
  --popover: oklch(1 0 0);
  --popover-foreground: oklch(0.145 0 0);
  --primary: oklch(0.205 0 0);
  --primary-foreground: oklch(0.985 0 0);
  --secondary: oklch(0.97 0 0);
  --secondary-foreground: oklch(0.205 0 0);
  --muted: oklch(0.97 0 0);
  --muted-foreground: oklch(0.556 0 0);
  --accent: oklch(0.97 0 0);
  --accent-foreground: oklch(0.205 0 0);
  --destructive: oklch(0.577 0.245 27.325);
  --destructive-foreground: oklch(0.985 0 0);
  --border: oklch(0.922 0 0);
  --input: oklch(0.922 0 0);
  --ring: oklch(0.708 0 0);
  --chart-1: oklch(0.646 0.222 41.116);
  --chart-2: oklch(0.6 0.118 184.704);
  --chart-3: oklch(0.398 0.07 227.392);
  --chart-4: oklch(0.828 0.189 84.429);
  --chart-5: oklch(0.769 0.188 70.08);
  --sidebar: oklch(0.985 0 0);
  --sidebar-foreground: oklch(0.145 0 0);
  --sidebar-primary: oklch(0.205 0 0);
  --sidebar-primary-foreground: oklch(0.985 0 0);
  --sidebar-accent: oklch(0.97 0 0);
  --sidebar-accent-foreground: oklch(0.205 0 0);
  --sidebar-border: oklch(0.922 0 0);
  --sidebar-ring: oklch(0.708 0 0);
}
.dark {
  --background: oklch(0.145 0 0);
  --foreground: oklch(0.985 0 0);
  --card: oklch(0.205 0 0);
  --card-foreground: oklch(0.985 0 0);
  --popover: oklch(0.205 0 0);
  --popover-foreground: oklch(0.985 0 0);
  --primary: oklch(0.922 0 0);
  --primary-foreground: oklch(0.205 0 0);
  --secondary: oklch(0.269 0 0);
  --secondary-foreground: oklch(0.985 0 0);
  --muted: oklch(0.269 0 0);
  --muted-foreground: oklch(0.708 0 0);
  --accent: oklch(0.269 0 0);
  --accent-foreground: oklch(0.985 0 0);
  --destructive: oklch(0.704 0.191 22.216);
  --destructive-foreground: oklch(0.985 0 0);
  --border: oklch(1 0 0 / 10%);
  --input: oklch(1 0 0 / 15%);
  --ring: oklch(0.556 0 0);
  --chart-1: oklch(0.488 0.243 264.376);
  --chart-2: oklch(0.696 0.17 162.48);
  --chart-3: oklch(0.769 0.188 70.08);
  --chart-4: oklch(0.627 0.265 303.9);
  --chart-5: oklch(0.645 0.246 16.439);
  --sidebar: oklch(0.205 0 0);
  --sidebar-foreground: oklch(0.985 0 0);
  --sidebar-primary: oklch(0.488 0.243 264.376);
  --sidebar-primary-foreground: oklch(0.985 0 0);
  --sidebar-accent: oklch(0.269 0 0);
  --sidebar-accent-foreground: oklch(0.985 0 0);
  --sidebar-border: oklch(1 0 0 / 10%);
  --sidebar-ring: oklch(0.556 0 0);
}`

// ── Mono — pure black/white from shadcnthemer ────────────────────────────────
const MONO_CSS = `:root {
  --background: oklch(0.99 0 0);
  --foreground: oklch(0 0 0);
  --card: oklch(1 0 0);
  --card-foreground: oklch(0 0 0);
  --popover: oklch(0.99 0 0);
  --popover-foreground: oklch(0 0 0);
  --primary: oklch(0 0 0);
  --primary-foreground: oklch(1 0 0);
  --secondary: oklch(0.94 0 0);
  --secondary-foreground: oklch(0 0 0);
  --muted: oklch(0.97 0 0);
  --muted-foreground: oklch(0.44 0 0);
  --accent: oklch(0.94 0 0);
  --accent-foreground: oklch(0 0 0);
  --destructive: oklch(0.63 0.19 23.03);
  --destructive-foreground: oklch(0.985 0 0);
  --border: oklch(0.92 0 0);
  --input: oklch(0.94 0 0);
  --ring: oklch(0 0 0);
  --chart-1: oklch(0.81 0.17 75.35);
  --chart-2: oklch(0.55 0.22 264.53);
  --chart-3: oklch(0.72 0 0);
  --chart-4: oklch(0.92 0 0);
  --chart-5: oklch(0.56 0 0);
  --sidebar: oklch(0.99 0 0);
  --sidebar-foreground: oklch(0 0 0);
  --sidebar-primary: oklch(0 0 0);
  --sidebar-primary-foreground: oklch(1 0 0);
  --sidebar-accent: oklch(0.94 0 0);
  --sidebar-accent-foreground: oklch(0 0 0);
  --sidebar-border: oklch(0.94 0 0);
  --sidebar-ring: oklch(0 0 0);
}
.dark {
  --background: oklch(0 0 0);
  --foreground: oklch(1 0 0);
  --card: oklch(0.14 0 0);
  --card-foreground: oklch(1 0 0);
  --popover: oklch(0.18 0 0);
  --popover-foreground: oklch(1 0 0);
  --primary: oklch(1 0 0);
  --primary-foreground: oklch(0 0 0);
  --secondary: oklch(0.25 0 0);
  --secondary-foreground: oklch(1 0 0);
  --muted: oklch(0.23 0 0);
  --muted-foreground: oklch(0.72 0 0);
  --accent: oklch(0.32 0 0);
  --accent-foreground: oklch(1 0 0);
  --destructive: oklch(0.69 0.20 23.91);
  --destructive-foreground: oklch(0.985 0 0);
  --border: oklch(0.26 0 0);
  --input: oklch(0.32 0 0);
  --ring: oklch(0.72 0 0);
  --chart-1: oklch(0.81 0.17 75.35);
  --chart-2: oklch(0.58 0.21 260.84);
  --chart-3: oklch(0.56 0 0);
  --chart-4: oklch(0.44 0 0);
  --chart-5: oklch(0.92 0 0);
  --sidebar: oklch(0.18 0 0);
  --sidebar-foreground: oklch(1 0 0);
  --sidebar-primary: oklch(1 0 0);
  --sidebar-primary-foreground: oklch(0 0 0);
  --sidebar-accent: oklch(0.32 0 0);
  --sidebar-accent-foreground: oklch(1 0 0);
  --sidebar-border: oklch(0.32 0 0);
  --sidebar-ring: oklch(0.72 0 0);
}`

// ── Blue — shadcn blue base color ────────────────────────────────────────────
const BLUE_CSS = `:root {
  --background: oklch(1 0 0);
  --foreground: oklch(0.13 0.028 261.692);
  --card: oklch(1 0 0);
  --card-foreground: oklch(0.13 0.028 261.692);
  --popover: oklch(1 0 0);
  --popover-foreground: oklch(0.13 0.028 261.692);
  --primary: oklch(0.546 0.245 262.881);
  --primary-foreground: oklch(0.984 0.018 246.232);
  --secondary: oklch(0.967 0.003 264.542);
  --secondary-foreground: oklch(0.21 0.034 264.665);
  --muted: oklch(0.967 0.003 264.542);
  --muted-foreground: oklch(0.551 0.027 264.364);
  --accent: oklch(0.967 0.003 264.542);
  --accent-foreground: oklch(0.21 0.034 264.665);
  --destructive: oklch(0.577 0.245 27.325);
  --destructive-foreground: oklch(0.984 0.018 246.232);
  --border: oklch(0.928 0.006 264.531);
  --input: oklch(0.928 0.006 264.531);
  --ring: oklch(0.546 0.245 262.881);
  --chart-1: oklch(0.546 0.245 262.881);
  --chart-2: oklch(0.6 0.118 184.704);
  --chart-3: oklch(0.398 0.07 227.392);
  --chart-4: oklch(0.828 0.189 84.429);
  --chart-5: oklch(0.769 0.188 70.08);
  --sidebar: oklch(0.984 0.003 247.858);
  --sidebar-foreground: oklch(0.13 0.028 261.692);
  --sidebar-primary: oklch(0.546 0.245 262.881);
  --sidebar-primary-foreground: oklch(0.984 0.018 246.232);
  --sidebar-accent: oklch(0.967 0.003 264.542);
  --sidebar-accent-foreground: oklch(0.21 0.034 264.665);
  --sidebar-border: oklch(0.928 0.006 264.531);
  --sidebar-ring: oklch(0.546 0.245 262.881);
}
.dark {
  --background: oklch(0.13 0.028 261.692);
  --foreground: oklch(0.984 0.003 247.858);
  --card: oklch(0.21 0.034 264.665);
  --card-foreground: oklch(0.984 0.003 247.858);
  --popover: oklch(0.21 0.034 264.665);
  --popover-foreground: oklch(0.984 0.003 247.858);
  --primary: oklch(0.623 0.214 259.815);
  --primary-foreground: oklch(0.984 0.018 246.232);
  --secondary: oklch(0.278 0.033 256.848);
  --secondary-foreground: oklch(0.984 0.003 247.858);
  --muted: oklch(0.278 0.033 256.848);
  --muted-foreground: oklch(0.707 0.022 261.325);
  --accent: oklch(0.278 0.033 256.848);
  --accent-foreground: oklch(0.984 0.003 247.858);
  --destructive: oklch(0.704 0.191 22.216);
  --destructive-foreground: oklch(0.984 0.018 246.232);
  --border: oklch(1 0 0 / 10%);
  --input: oklch(1 0 0 / 15%);
  --ring: oklch(0.623 0.214 259.815);
  --chart-1: oklch(0.488 0.243 264.376);
  --chart-2: oklch(0.696 0.17 162.48);
  --chart-3: oklch(0.769 0.188 70.08);
  --chart-4: oklch(0.627 0.265 303.9);
  --chart-5: oklch(0.645 0.246 16.439);
  --sidebar: oklch(0.21 0.034 264.665);
  --sidebar-foreground: oklch(0.984 0.003 247.858);
  --sidebar-primary: oklch(0.623 0.214 259.815);
  --sidebar-primary-foreground: oklch(0.984 0.018 246.232);
  --sidebar-accent: oklch(0.278 0.033 256.848);
  --sidebar-accent-foreground: oklch(0.984 0.003 247.858);
  --sidebar-border: oklch(1 0 0 / 10%);
  --sidebar-ring: oklch(0.623 0.214 259.815);
}`

// ── Green — shadcn green base color ──────────────────────────────────────────
const GREEN_CSS = `:root {
  --background: oklch(1 0 0);
  --foreground: oklch(0.145 0 0);
  --card: oklch(1 0 0);
  --card-foreground: oklch(0.145 0 0);
  --popover: oklch(1 0 0);
  --popover-foreground: oklch(0.145 0 0);
  --primary: oklch(0.696 0.17 162.48);
  --primary-foreground: oklch(0.13 0.028 261.692);
  --secondary: oklch(0.97 0 0);
  --secondary-foreground: oklch(0.205 0 0);
  --muted: oklch(0.97 0 0);
  --muted-foreground: oklch(0.556 0 0);
  --accent: oklch(0.97 0 0);
  --accent-foreground: oklch(0.205 0 0);
  --destructive: oklch(0.577 0.245 27.325);
  --destructive-foreground: oklch(0.985 0 0);
  --border: oklch(0.922 0 0);
  --input: oklch(0.922 0 0);
  --ring: oklch(0.696 0.17 162.48);
  --chart-1: oklch(0.696 0.17 162.48);
  --chart-2: oklch(0.6 0.118 184.704);
  --chart-3: oklch(0.398 0.07 227.392);
  --chart-4: oklch(0.828 0.189 84.429);
  --chart-5: oklch(0.769 0.188 70.08);
  --sidebar: oklch(0.985 0 0);
  --sidebar-foreground: oklch(0.145 0 0);
  --sidebar-primary: oklch(0.696 0.17 162.48);
  --sidebar-primary-foreground: oklch(0.13 0.028 261.692);
  --sidebar-accent: oklch(0.97 0 0);
  --sidebar-accent-foreground: oklch(0.205 0 0);
  --sidebar-border: oklch(0.922 0 0);
  --sidebar-ring: oklch(0.696 0.17 162.48);
}
.dark {
  --background: oklch(0.145 0 0);
  --foreground: oklch(0.985 0 0);
  --card: oklch(0.205 0 0);
  --card-foreground: oklch(0.985 0 0);
  --popover: oklch(0.205 0 0);
  --popover-foreground: oklch(0.985 0 0);
  --primary: oklch(0.696 0.17 162.48);
  --primary-foreground: oklch(0.13 0.028 261.692);
  --secondary: oklch(0.269 0 0);
  --secondary-foreground: oklch(0.985 0 0);
  --muted: oklch(0.269 0 0);
  --muted-foreground: oklch(0.708 0 0);
  --accent: oklch(0.269 0 0);
  --accent-foreground: oklch(0.985 0 0);
  --destructive: oklch(0.704 0.191 22.216);
  --destructive-foreground: oklch(0.985 0 0);
  --border: oklch(1 0 0 / 10%);
  --input: oklch(1 0 0 / 15%);
  --ring: oklch(0.696 0.17 162.48);
  --chart-1: oklch(0.696 0.17 162.48);
  --chart-2: oklch(0.6 0.118 184.704);
  --chart-3: oklch(0.769 0.188 70.08);
  --chart-4: oklch(0.627 0.265 303.9);
  --chart-5: oklch(0.645 0.246 16.439);
  --sidebar: oklch(0.205 0 0);
  --sidebar-foreground: oklch(0.985 0 0);
  --sidebar-primary: oklch(0.696 0.17 162.48);
  --sidebar-primary-foreground: oklch(0.13 0.028 261.692);
  --sidebar-accent: oklch(0.269 0 0);
  --sidebar-accent-foreground: oklch(0.985 0 0);
  --sidebar-border: oklch(1 0 0 / 10%);
  --sidebar-ring: oklch(0.696 0.17 162.48);
}`

// ── Rose — shadcn rose base color ────────────────────────────────────────────
const ROSE_CSS = `:root {
  --background: oklch(1 0 0);
  --foreground: oklch(0.13 0.028 261.692);
  --card: oklch(1 0 0);
  --card-foreground: oklch(0.13 0.028 261.692);
  --popover: oklch(1 0 0);
  --popover-foreground: oklch(0.13 0.028 261.692);
  --primary: oklch(0.645 0.246 16.439);
  --primary-foreground: oklch(0.984 0.018 246.232);
  --secondary: oklch(0.967 0.003 264.542);
  --secondary-foreground: oklch(0.21 0.034 264.665);
  --muted: oklch(0.967 0.003 264.542);
  --muted-foreground: oklch(0.551 0.027 264.364);
  --accent: oklch(0.967 0.003 264.542);
  --accent-foreground: oklch(0.21 0.034 264.665);
  --destructive: oklch(0.577 0.245 27.325);
  --destructive-foreground: oklch(0.984 0.018 246.232);
  --border: oklch(0.928 0.006 264.531);
  --input: oklch(0.928 0.006 264.531);
  --ring: oklch(0.645 0.246 16.439);
  --chart-1: oklch(0.645 0.246 16.439);
  --chart-2: oklch(0.6 0.118 184.704);
  --chart-3: oklch(0.398 0.07 227.392);
  --chart-4: oklch(0.828 0.189 84.429);
  --chart-5: oklch(0.769 0.188 70.08);
  --sidebar: oklch(0.984 0.003 247.858);
  --sidebar-foreground: oklch(0.13 0.028 261.692);
  --sidebar-primary: oklch(0.645 0.246 16.439);
  --sidebar-primary-foreground: oklch(0.984 0.018 246.232);
  --sidebar-accent: oklch(0.967 0.003 264.542);
  --sidebar-accent-foreground: oklch(0.21 0.034 264.665);
  --sidebar-border: oklch(0.928 0.006 264.531);
  --sidebar-ring: oklch(0.645 0.246 16.439);
}
.dark {
  --background: oklch(0.13 0.028 261.692);
  --foreground: oklch(0.984 0.003 247.858);
  --card: oklch(0.21 0.034 264.665);
  --card-foreground: oklch(0.984 0.003 247.858);
  --popover: oklch(0.21 0.034 264.665);
  --popover-foreground: oklch(0.984 0.003 247.858);
  --primary: oklch(0.645 0.246 16.439);
  --primary-foreground: oklch(0.984 0.018 246.232);
  --secondary: oklch(0.278 0.033 256.848);
  --secondary-foreground: oklch(0.984 0.003 247.858);
  --muted: oklch(0.278 0.033 256.848);
  --muted-foreground: oklch(0.707 0.022 261.325);
  --accent: oklch(0.278 0.033 256.848);
  --accent-foreground: oklch(0.984 0.003 247.858);
  --destructive: oklch(0.704 0.191 22.216);
  --destructive-foreground: oklch(0.984 0.018 246.232);
  --border: oklch(1 0 0 / 10%);
  --input: oklch(1 0 0 / 15%);
  --ring: oklch(0.645 0.246 16.439);
  --chart-1: oklch(0.645 0.246 16.439);
  --chart-2: oklch(0.696 0.17 162.48);
  --chart-3: oklch(0.769 0.188 70.08);
  --chart-4: oklch(0.627 0.265 303.9);
  --chart-5: oklch(0.488 0.243 264.376);
  --sidebar: oklch(0.21 0.034 264.665);
  --sidebar-foreground: oklch(0.984 0.003 247.858);
  --sidebar-primary: oklch(0.645 0.246 16.439);
  --sidebar-primary-foreground: oklch(0.984 0.018 246.232);
  --sidebar-accent: oklch(0.278 0.033 256.848);
  --sidebar-accent-foreground: oklch(0.984 0.003 247.858);
  --sidebar-border: oklch(1 0 0 / 10%);
  --sidebar-ring: oklch(0.645 0.246 16.439);
}`

// ── Violet — shadcn violet base color ────────────────────────────────────────
const VIOLET_CSS = `:root {
  --background: oklch(1 0 0);
  --foreground: oklch(0.13 0.028 261.692);
  --card: oklch(1 0 0);
  --card-foreground: oklch(0.13 0.028 261.692);
  --popover: oklch(1 0 0);
  --popover-foreground: oklch(0.13 0.028 261.692);
  --primary: oklch(0.541 0.281 293.009);
  --primary-foreground: oklch(0.984 0.018 246.232);
  --secondary: oklch(0.967 0.003 264.542);
  --secondary-foreground: oklch(0.21 0.034 264.665);
  --muted: oklch(0.967 0.003 264.542);
  --muted-foreground: oklch(0.551 0.027 264.364);
  --accent: oklch(0.967 0.003 264.542);
  --accent-foreground: oklch(0.21 0.034 264.665);
  --destructive: oklch(0.577 0.245 27.325);
  --destructive-foreground: oklch(0.984 0.018 246.232);
  --border: oklch(0.928 0.006 264.531);
  --input: oklch(0.928 0.006 264.531);
  --ring: oklch(0.541 0.281 293.009);
  --chart-1: oklch(0.541 0.281 293.009);
  --chart-2: oklch(0.6 0.118 184.704);
  --chart-3: oklch(0.398 0.07 227.392);
  --chart-4: oklch(0.828 0.189 84.429);
  --chart-5: oklch(0.769 0.188 70.08);
  --sidebar: oklch(0.984 0.003 247.858);
  --sidebar-foreground: oklch(0.13 0.028 261.692);
  --sidebar-primary: oklch(0.541 0.281 293.009);
  --sidebar-primary-foreground: oklch(0.984 0.018 246.232);
  --sidebar-accent: oklch(0.967 0.003 264.542);
  --sidebar-accent-foreground: oklch(0.21 0.034 264.665);
  --sidebar-border: oklch(0.928 0.006 264.531);
  --sidebar-ring: oklch(0.541 0.281 293.009);
}
.dark {
  --background: oklch(0.13 0.028 261.692);
  --foreground: oklch(0.984 0.003 247.858);
  --card: oklch(0.21 0.034 264.665);
  --card-foreground: oklch(0.984 0.003 247.858);
  --popover: oklch(0.21 0.034 264.665);
  --popover-foreground: oklch(0.984 0.003 247.858);
  --primary: oklch(0.541 0.281 293.009);
  --primary-foreground: oklch(0.984 0.018 246.232);
  --secondary: oklch(0.278 0.033 256.848);
  --secondary-foreground: oklch(0.984 0.003 247.858);
  --muted: oklch(0.278 0.033 256.848);
  --muted-foreground: oklch(0.707 0.022 261.325);
  --accent: oklch(0.278 0.033 256.848);
  --accent-foreground: oklch(0.984 0.003 247.858);
  --destructive: oklch(0.704 0.191 22.216);
  --destructive-foreground: oklch(0.984 0.018 246.232);
  --border: oklch(1 0 0 / 10%);
  --input: oklch(1 0 0 / 15%);
  --ring: oklch(0.541 0.281 293.009);
  --chart-1: oklch(0.541 0.281 293.009);
  --chart-2: oklch(0.696 0.17 162.48);
  --chart-3: oklch(0.769 0.188 70.08);
  --chart-4: oklch(0.627 0.265 303.9);
  --chart-5: oklch(0.645 0.246 16.439);
  --sidebar: oklch(0.21 0.034 264.665);
  --sidebar-foreground: oklch(0.984 0.003 247.858);
  --sidebar-primary: oklch(0.541 0.281 293.009);
  --sidebar-primary-foreground: oklch(0.984 0.018 246.232);
  --sidebar-accent: oklch(0.278 0.033 256.848);
  --sidebar-accent-foreground: oklch(0.984 0.003 247.858);
  --sidebar-border: oklch(1 0 0 / 10%);
  --sidebar-ring: oklch(0.541 0.281 293.009);
}`

// ── Orange — shadcn orange base color ────────────────────────────────────────
const ORANGE_CSS = `:root {
  --background: oklch(1 0 0);
  --foreground: oklch(0.145 0 0);
  --card: oklch(1 0 0);
  --card-foreground: oklch(0.145 0 0);
  --popover: oklch(1 0 0);
  --popover-foreground: oklch(0.145 0 0);
  --primary: oklch(0.646 0.222 41.116);
  --primary-foreground: oklch(0.985 0 0);
  --secondary: oklch(0.97 0 0);
  --secondary-foreground: oklch(0.205 0 0);
  --muted: oklch(0.97 0 0);
  --muted-foreground: oklch(0.556 0 0);
  --accent: oklch(0.97 0 0);
  --accent-foreground: oklch(0.205 0 0);
  --destructive: oklch(0.577 0.245 27.325);
  --destructive-foreground: oklch(0.985 0 0);
  --border: oklch(0.922 0 0);
  --input: oklch(0.922 0 0);
  --ring: oklch(0.646 0.222 41.116);
  --chart-1: oklch(0.646 0.222 41.116);
  --chart-2: oklch(0.6 0.118 184.704);
  --chart-3: oklch(0.398 0.07 227.392);
  --chart-4: oklch(0.828 0.189 84.429);
  --chart-5: oklch(0.769 0.188 70.08);
  --sidebar: oklch(0.985 0 0);
  --sidebar-foreground: oklch(0.145 0 0);
  --sidebar-primary: oklch(0.646 0.222 41.116);
  --sidebar-primary-foreground: oklch(0.985 0 0);
  --sidebar-accent: oklch(0.97 0 0);
  --sidebar-accent-foreground: oklch(0.205 0 0);
  --sidebar-border: oklch(0.922 0 0);
  --sidebar-ring: oklch(0.646 0.222 41.116);
}
.dark {
  --background: oklch(0.145 0 0);
  --foreground: oklch(0.985 0 0);
  --card: oklch(0.205 0 0);
  --card-foreground: oklch(0.985 0 0);
  --popover: oklch(0.205 0 0);
  --popover-foreground: oklch(0.985 0 0);
  --primary: oklch(0.646 0.222 41.116);
  --primary-foreground: oklch(0.985 0 0);
  --secondary: oklch(0.269 0 0);
  --secondary-foreground: oklch(0.985 0 0);
  --muted: oklch(0.269 0 0);
  --muted-foreground: oklch(0.708 0 0);
  --accent: oklch(0.269 0 0);
  --accent-foreground: oklch(0.985 0 0);
  --destructive: oklch(0.704 0.191 22.216);
  --destructive-foreground: oklch(0.985 0 0);
  --border: oklch(1 0 0 / 10%);
  --input: oklch(1 0 0 / 15%);
  --ring: oklch(0.646 0.222 41.116);
  --chart-1: oklch(0.646 0.222 41.116);
  --chart-2: oklch(0.696 0.17 162.48);
  --chart-3: oklch(0.769 0.188 70.08);
  --chart-4: oklch(0.627 0.265 303.9);
  --chart-5: oklch(0.645 0.246 16.439);
  --sidebar: oklch(0.205 0 0);
  --sidebar-foreground: oklch(0.985 0 0);
  --sidebar-primary: oklch(0.646 0.222 41.116);
  --sidebar-primary-foreground: oklch(0.985 0 0);
  --sidebar-accent: oklch(0.269 0 0);
  --sidebar-accent-foreground: oklch(0.985 0 0);
  --sidebar-border: oklch(1 0 0 / 10%);
  --sidebar-ring: oklch(0.646 0.222 41.116);
}`

// ── Liquid Glass — translucent frosted-glass aesthetic ────────────────────────
const LIQUID_GLASS_CSS = `:root {
  --background: oklch(0.97 0.01 240 / 85%);
  --foreground: oklch(0.145 0 0);
  --card: oklch(1 0 0 / 60%);
  --card-foreground: oklch(0.145 0 0);
  --popover: oklch(1 0 0 / 80%);
  --popover-foreground: oklch(0.145 0 0);
  --primary: oklch(0.546 0.245 262.881);
  --primary-foreground: oklch(0.984 0.018 246.232);
  --secondary: oklch(0.97 0.005 240 / 70%);
  --secondary-foreground: oklch(0.205 0 0);
  --muted: oklch(0.97 0.005 240 / 50%);
  --muted-foreground: oklch(0.556 0 0);
  --accent: oklch(0.97 0.01 240 / 60%);
  --accent-foreground: oklch(0.205 0 0);
  --destructive: oklch(0.577 0.245 27.325);
  --destructive-foreground: oklch(0.985 0 0);
  --border: oklch(1 0 0 / 30%);
  --input: oklch(1 0 0 / 40%);
  --ring: oklch(0.546 0.245 262.881);
  --chart-1: oklch(0.546 0.245 262.881);
  --chart-2: oklch(0.6 0.118 184.704);
  --chart-3: oklch(0.398 0.07 227.392);
  --chart-4: oklch(0.828 0.189 84.429);
  --chart-5: oklch(0.769 0.188 70.08);
  --sidebar: oklch(0.98 0.005 240 / 70%);
  --sidebar-foreground: oklch(0.145 0 0);
  --sidebar-primary: oklch(0.546 0.245 262.881);
  --sidebar-primary-foreground: oklch(0.984 0.018 246.232);
  --sidebar-accent: oklch(0.97 0.005 240 / 60%);
  --sidebar-accent-foreground: oklch(0.205 0 0);
  --sidebar-border: oklch(1 0 0 / 25%);
  --sidebar-ring: oklch(0.546 0.245 262.881);
}
.dark {
  --background: oklch(0.15 0.02 260 / 90%);
  --foreground: oklch(0.985 0 0);
  --card: oklch(0.2 0.015 260 / 50%);
  --card-foreground: oklch(0.985 0 0);
  --popover: oklch(0.2 0.015 260 / 70%);
  --popover-foreground: oklch(0.985 0 0);
  --primary: oklch(0.623 0.214 259.815);
  --primary-foreground: oklch(0.984 0.018 246.232);
  --secondary: oklch(0.25 0.02 260 / 50%);
  --secondary-foreground: oklch(0.985 0 0);
  --muted: oklch(0.25 0.02 260 / 40%);
  --muted-foreground: oklch(0.708 0 0);
  --accent: oklch(0.25 0.02 260 / 50%);
  --accent-foreground: oklch(0.985 0 0);
  --destructive: oklch(0.704 0.191 22.216);
  --destructive-foreground: oklch(0.985 0 0);
  --border: oklch(1 0 0 / 10%);
  --input: oklch(1 0 0 / 15%);
  --ring: oklch(0.623 0.214 259.815);
  --chart-1: oklch(0.488 0.243 264.376);
  --chart-2: oklch(0.696 0.17 162.48);
  --chart-3: oklch(0.769 0.188 70.08);
  --chart-4: oklch(0.627 0.265 303.9);
  --chart-5: oklch(0.645 0.246 16.439);
  --sidebar: oklch(0.12 0.02 260 / 70%);
  --sidebar-foreground: oklch(0.985 0 0);
  --sidebar-primary: oklch(0.623 0.214 259.815);
  --sidebar-primary-foreground: oklch(0.984 0.018 246.232);
  --sidebar-accent: oklch(0.25 0.02 260 / 50%);
  --sidebar-accent-foreground: oklch(0.985 0 0);
  --sidebar-border: oklch(1 0 0 / 10%);
  --sidebar-ring: oklch(0.623 0.214 259.815);
}`

/** The panel's own look, and what a new installation opens with. */
export const REZEIS_THEME_PRESET: ThemePreset = {
  id: 'rezeis',
  name: 'Rezeis',
  description: 'Monochrome — white on near-black, ink on paper',
  descriptionKey: 'appearancePage.presets.rezeisDescription',
  swatch: '#fafafa',
  css: REZEIS_CSS,
  radiusRem: 0.625,
}

export const LEGACY_THEME_PRESETS: ThemePreset[] = [
  {
    id: 'default',
    name: 'Neutral',
    description: 'shadcn 2024 base — neutral grayscale',
    swatch: 'oklch(0.205 0 0)',
    css: DEFAULT_CSS,
  },
  {
    id: 'mono',
    name: 'Mono',
    description: 'Pure black & white from shadcnthemer',
    swatch: 'oklch(0 0 0)',
    css: MONO_CSS,
  },
  {
    id: 'blue',
    name: 'Blue',
    description: 'Cool blue accent',
    swatch: 'oklch(0.546 0.245 262.881)',
    css: BLUE_CSS,
  },
  {
    id: 'violet',
    name: 'Violet',
    description: 'Royal violet accent',
    swatch: 'oklch(0.541 0.281 293.009)',
    css: VIOLET_CSS,
  },
  {
    id: 'green',
    name: 'Green',
    description: 'Mint green accent',
    swatch: 'oklch(0.696 0.17 162.48)',
    css: GREEN_CSS,
  },
  {
    id: 'orange',
    name: 'Orange',
    description: 'Warm sunset orange',
    swatch: 'oklch(0.646 0.222 41.116)',
    css: ORANGE_CSS,
  },
  {
    id: 'rose',
    name: 'Rose',
    description: 'Vibrant pink accent',
    swatch: 'oklch(0.645 0.246 16.439)',
    css: ROSE_CSS,
  },
  {
    id: 'liquid-glass',
    name: 'Liquid Glass',
    description: 'Frosted translucent glass with blur effects',
    swatch: 'oklch(0.546 0.245 262.881)',
    css: LIQUID_GLASS_CSS,
  },
]

export const CONCEPT_THEME_PRESETS: ThemePreset[] = CONCEPT_PRESETS.map(
  (descriptor): ThemePreset => ({
    id: descriptor.id,
    name: descriptor.name,
    description: [
      descriptor.classification.visualFamily,
      ...descriptor.classification.visualTags,
    ]
      .filter((value, index, values) => values.indexOf(value) === index)
      .join(' · '),
    swatch: descriptor.palette[3],
    css: createConceptThemeCss(descriptor),
    kind: 'concept',
    code: descriptor.code,
    palette: descriptor.palette,
    fonts: descriptor.fonts,
    sourcePage: descriptor.sourcePage,
    mobileWidth: descriptor.mobileWidth,
    classification: descriptor.classification,
    sourceMode: getConceptSourceMode(descriptor),
  }),
)

export const THEME_PRESETS: ThemePreset[] = [
  REZEIS_THEME_PRESET,
  ...LEGACY_THEME_PRESETS,
  ...CONCEPT_THEME_PRESETS,
]

export const PRESET_BY_ID: Record<string, ThemePreset> = Object.fromEntries(
  THEME_PRESETS.map((preset) => [preset.id, preset]),
)

export function getPresetCss(id: string): string {
  return PRESET_BY_ID[id]?.css ?? ''
}

export function getPresetRecommendedRadiusRem(
  preset: ThemePreset,
): number | null {
  if (typeof preset.radiusRem === 'number') return preset.radiusRem
  const radiusPx = preset.classification?.canonicalRadius
  if (typeof radiusPx !== 'number' || !Number.isFinite(radiusPx)) {
    return null
  }
  return Math.min(3, Math.max(0, radiusPx / 16))
}

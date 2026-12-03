/**
 * How the panel's overlays move — every window, menu, tip and side panel — in
 * one place, with one rule: each class that animates is `motion-safe:`.
 *
 * WHY `motion-safe:` ON EVERY TOKEN. Tailwind emits a `motion-safe:` class only
 * inside `@media (prefers-reduced-motion: no-preference)`, so a system that asks
 * to reduce motion gets the overlay at once, opening and closing: on the closed
 * state Radix finds no animation and removes the surface immediately instead of
 * waiting for one. Before this, measured in Chromium with the system asking for
 * stillness, the account menu and the bell computed `enter 0.15s` and the mobile
 * menu `enter 0.5s` / `exit 0.3s` — only the tabs and the skeleton were spared.
 * The panel's own animations switch is the other half of the same promise and
 * needs nothing here: `data-animations="off"` already collapses every CSS
 * animation app-wide (`index.css`, held by `tabs.test.tsx`).
 *
 * THE TIMINGS are the motion board's (`design/motion`, «Окна и меню»): menus
 * 150 ms in and 100 ms out from 95 % and 8 px, tips 120 / 80, dialogs 200 / 150
 * with their backdrop, the mobile menu 320 / 220 (it was 500 / 300). In on the
 * arrival curve, out on the departure one — `--ease-rz-enter` / `--ease-rz-exit`
 * in `index.css`. Leaving is shorter than arriving: nobody waits to see a menu go.
 *
 * NO SLIDE ON A DIALOG. shadcn's `slide-in-from-left-1/2 slide-in-from-top-[48%]`
 * was written for Tailwind 3, where centring and the animation shared one
 * `transform`. Tailwind 4 centres through the separate `translate` property, so
 * those classes ADD another −50 % / −48 % on top of it: measured, the quick-search
 * dialog opened 274 px left of and 115 px above its place and flew in from the
 * top-left corner. The board's dialog fades in and grows from 95 %, nothing more.
 */

/** Dropdown menus, sub-menus, popovers and selects. */
export const MENU_MOTION = [
  'motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in-0 motion-safe:data-[state=open]:zoom-in-95',
  'motion-safe:data-[state=open]:duration-150 motion-safe:data-[state=open]:ease-rz-enter',
  'motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=closed]:zoom-out-95',
  'motion-safe:data-[state=closed]:duration-100 motion-safe:data-[state=closed]:ease-rz-exit',
  'motion-safe:data-[side=bottom]:slide-in-from-top-2 motion-safe:data-[side=left]:slide-in-from-right-2',
  'motion-safe:data-[side=right]:slide-in-from-left-2 motion-safe:data-[side=top]:slide-in-from-bottom-2',
].join(' ')

/**
 * Tooltips. Radix opens a tip as `delayed-open` or `instant-open`, never `open`,
 * so the entry is unconditional and only the exit is tied to a state.
 */
export const TOOLTIP_MOTION = [
  'motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95 motion-safe:duration-120 motion-safe:ease-rz-enter',
  'motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=closed]:zoom-out-95',
  'motion-safe:data-[state=closed]:duration-80 motion-safe:data-[state=closed]:ease-rz-exit',
  'motion-safe:data-[side=bottom]:slide-in-from-top-2 motion-safe:data-[side=left]:slide-in-from-right-2',
  'motion-safe:data-[side=right]:slide-in-from-left-2 motion-safe:data-[side=top]:slide-in-from-bottom-2',
].join(' ')

/** A centred dialog: it fades in and grows from 95 %, and only that. */
export const DIALOG_MOTION = [
  'motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in-0 motion-safe:data-[state=open]:zoom-in-95',
  'motion-safe:data-[state=open]:duration-200 motion-safe:data-[state=open]:ease-rz-enter',
  'motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0 motion-safe:data-[state=closed]:zoom-out-95',
  'motion-safe:data-[state=closed]:duration-150 motion-safe:data-[state=closed]:ease-rz-exit',
].join(' ')

/** The darkening behind a dialog, on the dialog's own clock. */
export const DIALOG_BACKDROP_MOTION = [
  'motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in-0',
  'motion-safe:data-[state=open]:duration-200 motion-safe:data-[state=open]:ease-rz-enter',
  'motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0',
  'motion-safe:data-[state=closed]:duration-150 motion-safe:data-[state=closed]:ease-rz-exit',
].join(' ')

/** A side panel — the mobile menu among them. Which edge it slides from is `SHEET_SIDE_MOTION`. */
export const SHEET_MOTION = [
  'motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:duration-320 motion-safe:data-[state=open]:ease-rz-enter',
  'motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:duration-220 motion-safe:data-[state=closed]:ease-rz-exit',
].join(' ')

export const SHEET_SIDE_MOTION = {
  top: 'motion-safe:data-[state=closed]:slide-out-to-top motion-safe:data-[state=open]:slide-in-from-top',
  bottom: 'motion-safe:data-[state=closed]:slide-out-to-bottom motion-safe:data-[state=open]:slide-in-from-bottom',
  left: 'motion-safe:data-[state=closed]:slide-out-to-left motion-safe:data-[state=open]:slide-in-from-left',
  right: 'motion-safe:data-[state=closed]:slide-out-to-right motion-safe:data-[state=open]:slide-in-from-right',
} as const

/** The darkening behind a side panel, on the panel's clock. */
export const SHEET_BACKDROP_MOTION = [
  'motion-safe:data-[state=open]:animate-in motion-safe:data-[state=open]:fade-in-0',
  'motion-safe:data-[state=open]:duration-320 motion-safe:data-[state=open]:ease-rz-enter',
  'motion-safe:data-[state=closed]:animate-out motion-safe:data-[state=closed]:fade-out-0',
  'motion-safe:data-[state=closed]:duration-220 motion-safe:data-[state=closed]:ease-rz-exit',
].join(' ')

/**
 * The motion board's numbers (`design/motion`, «Как панель двигается») for what
 * motion/react animates in the panel. The CSS side carries the same three curves
 * as `--ease-rz-enter/-exit/-move` in `index.css`, and the overlays' timings live
 * in `components/ui/overlay-motion.ts`.
 *
 * Kept apart from `motion.tsx` so the numbers can be read — by a component, by a
 * test — without importing a component module.
 */
import type { Transition } from 'motion/react'

/** Arriving in place: appearances. */
export const EASE_ENTER = [0.16, 1, 0.3, 1] as const
/** Leaving: closings and disappearances. */
export const EASE_EXIT = [0.4, 0, 1, 1] as const
/** Moving from one place to another: the sidebar's indicator, its collapse. */
export const EASE_MOVE = [0.4, 0, 0.2, 1] as const

/** A section change: the new page arrives from 8 px below in 240 ms… */
export const PAGE_ENTER: Transition = { duration: 0.24, ease: EASE_ENTER }
/** …after the old one has left 8 px upwards in 160 ms — leaving is shorter. */
export const PAGE_EXIT: Transition = { duration: 0.16, ease: EASE_EXIT }
export const PAGE_SHIFT_PX = 8

/** The active sidebar row's blade travelling to the section just opened. */
export const NAV_INDICATOR_MOVE: Transition = { type: 'tween', duration: 0.18, ease: EASE_MOVE }

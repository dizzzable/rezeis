/**
 * Reusable motion primitives for the admin panel.
 *
 * - FadeIn:     Fade in from below
 * - StaggerList / StaggerItem:  Stagger children animations
 * - PageTransition: Full page fade/slide
 *
 * All components respect the operator's two stillness switches through
 * `MotionRoot`: the system's reduced-motion preference and the panel's own
 * animations setting. Either one leaves only the change of opacity — the
 * motion board's rule («Меньше движения» — закон).
 */

import type { ReactNode } from 'react'
import type { Variants, Transition, HTMLMotionProps } from 'motion/react'
import { motion, AnimatePresence, MotionConfig, useReducedMotionConfig } from 'motion/react'

import { useAppearanceStore } from '@/lib/theme/appearance-store'

import { EASE_ENTER, PAGE_ENTER, PAGE_EXIT, PAGE_SHIFT_PX } from './motion-timing'

// ── Standard easing & durations ──────────────────────────────────────────────
// The board's arrival curve; the rest of its numbers are in motion-timing.ts.
const EASE_OUT: Transition['ease'] = EASE_ENTER

const DEFAULT_DURATION = 0.35
const STAGGER_STEP = 0.04

// ── FadeIn ───────────────────────────────────────────────────────────────────
interface FadeInProps extends HTMLMotionProps<'div'> {
  children: ReactNode
  delay?: number
  y?: number
  duration?: number
}

export function FadeIn({ children, delay = 0, y = 12, duration = DEFAULT_DURATION, ...rest }: FadeInProps) {
  return (
    <motion.div
      initial={{ opacity: 0, y }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration, ease: EASE_OUT, delay }}
      {...rest}
    >
      {children}
    </motion.div>
  )
}

// ── Stagger ──────────────────────────────────────────────────────────────────
const listVariants: Variants = {
  hidden: { opacity: 0 },
  show: {
    opacity: 1,
    transition: {
      staggerChildren: STAGGER_STEP,
      delayChildren: 0.05,
    },
  },
}

const itemVariants: Variants = {
  hidden: { opacity: 0, y: 8 },
  show: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.28, ease: EASE_OUT },
  },
}

export function StaggerList({ children, className, ...rest }: HTMLMotionProps<'div'> & { children: ReactNode }) {
  return (
    <motion.div variants={listVariants} initial="hidden" animate="show" className={className} {...rest}>
      {children}
    </motion.div>
  )
}

export function StaggerItem({ children, className, ...rest }: HTMLMotionProps<'div'> & { children: ReactNode }) {
  return (
    <motion.div variants={itemVariants} className={className} {...rest}>
      {children}
    </motion.div>
  )
}

// ── PageTransition ────────────────────────────────────────────────────────────
/**
 * One page out, the next one in: 160 ms up and away, then 240 ms in from 8 px
 * below. `mode="wait"`, so the two never share the screen and the new page
 * mounts only once the old one is gone — `onExitComplete` is that moment.
 *
 * Whatever is passed as `children` with a given `keyId` is what that page
 * keeps showing while it leaves: AnimatePresence renders a leaving child from
 * its last element. `AnimatedOutlet` relies on exactly that.
 *
 * STILL MEANS NO SHIFT AT ALL. Under either stillness switch motion/react does
 * not animate `y` — it SETS it: measured in Chromium, the leaving page jumped
 * 8 px up in one frame and then faded. So the shift itself is zero there, and
 * only the fade is left, as the board says.
 */
export function PageTransition({
  children,
  keyId,
  onExitComplete,
}: {
  children: ReactNode
  keyId: string
  onExitComplete?: () => void
}) {
  const shift = useReducedMotionConfig() ? 0 : PAGE_SHIFT_PX
  return (
    <AnimatePresence mode="wait" onExitComplete={onExitComplete}>
      <motion.div
        key={keyId}
        initial={{ opacity: 0, y: shift }}
        animate={{ opacity: 1, y: 0, transition: PAGE_ENTER }}
        exit={{ opacity: 0, y: -shift, transition: PAGE_EXIT }}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  )
}

// ── HoverLift ─────────────────────────────────────────────────────────────────
/** Subtle lift on hover, snap on tap. Useful for cards. */
export function HoverLift({ children, className, ...rest }: HTMLMotionProps<'div'> & { children: ReactNode }) {
  return (
    <motion.div
      whileHover={{ y: -2, transition: { duration: 0.15 } }}
      whileTap={{ scale: 0.98, transition: { duration: 0.1 } }}
      className={className}
      {...rest}
    >
      {children}
    </motion.div>
  )
}

// ── Root motion config ────────────────────────────────────────────────────────
/**
 * Everything motion/react animates in the panel answers to BOTH stillness
 * switches here: the system's reduced-motion preference (`"user"`) and the
 * panel's own «Анимации» setting (`"always"` while it is off).
 *
 * WHY THE SETTING TOO. Its CSS half — `data-animations="off"` in index.css —
 * collapses CSS animations only; motion/react drives its own from JavaScript,
 * where no stylesheet reaches. Measured in Chromium with the setting off, the
 * active sidebar row still glided to the next section. The setting's own copy
 * promises «Анимации и переходы по всей панели».
 *
 * Under either, motion/react drops transforms and layout animation and keeps
 * opacity — exactly the board's rule, so a page still fades in, but nothing
 * moves.
 */
export function MotionRoot({ children }: { children: ReactNode }) {
  const animationsEnabled = useAppearanceStore((s) => s.animationsEnabled)
  return <MotionConfig reducedMotion={animationsEnabled ? 'user' : 'always'}>{children}</MotionConfig>
}

// Re-export for convenience
// eslint-disable-next-line react-refresh/only-export-components
export { motion, AnimatePresence }

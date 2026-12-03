/**
 * The motion primitives answer to both stillness switches, and a page change
 * keeps only its fade under either.
 *
 * WHAT IS MEASURED, AND WHERE. Chromium against the dev server (29.11.2026): with
 * the panel's «Анимации» switch off, the active sidebar row still glided to the
 * next section — motion/react listened to the system's preference only — and a
 * still page change first jumped 8 px in a single frame, because motion/react
 * SETS a transform it may not animate. jsdom has no compositor, so what is held
 * here is the configuration those two facts came from: the reduced-motion mode
 * `MotionRoot` hands down, and the shift `PageTransition` asks motion/react for.
 */
import { act, cleanup, render, screen } from '@testing-library/react'
import type { ComponentType, ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const recorded = vi.hoisted(() => ({ divs: [] as Array<Record<string, unknown>> }))

/** Record what each `motion.div` is asked to do; render the real one. */
vi.mock('motion/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('motion/react')>()
  const { createElement, forwardRef } = await import('react')
  const Real = actual.motion.div as unknown as ComponentType<Record<string, unknown>>
  const div = forwardRef<unknown, Record<string, unknown>>((props, ref) => {
    recorded.divs.push(props)
    return createElement(Real, { ...props, ref })
  })
  const motion = new Proxy(actual.motion, {
    get: (target, key) => (key === 'div' ? div : Reflect.get(target, key)),
  })
  return { ...actual, motion }
})

import { MotionConfig, useReducedMotionConfig } from 'motion/react'

import { useAppearanceStore } from '@/lib/theme/appearance-store'

import { MotionRoot, PageTransition } from './motion'
import { NAV_INDICATOR_MOVE, PAGE_ENTER, PAGE_EXIT, PAGE_SHIFT_PX } from './motion-timing'

afterEach(() => {
  cleanup()
  recorded.divs.length = 0
  useAppearanceStore.getState().reset()
})

function StillnessProbe(): ReactNode {
  return <p data-testid="still">{String(useReducedMotionConfig())}</p>
}

describe('MotionRoot', () => {
  it('lets motion/react move while both switches allow it', () => {
    render(
      <MotionRoot>
        <StillnessProbe />
      </MotionRoot>,
    )
    // The suite's matchMedia answers "no preference"; the switch is on by default.
    expect(screen.getByTestId('still')).toHaveTextContent('false')
  })

  it('holds motion/react still when the panel’s animations are switched off', () => {
    useAppearanceStore.getState().setAnimationsEnabled(false)
    render(
      <MotionRoot>
        <StillnessProbe />
      </MotionRoot>,
    )
    expect(screen.getByTestId('still')).toHaveTextContent('true')

    // And lets go again the moment the operator turns them back on.
    act(() => useAppearanceStore.getState().setAnimationsEnabled(true))
    expect(screen.getByTestId('still')).toHaveTextContent('false')
  })
})

describe('PageTransition', () => {
  const lastPageDiv = (): Record<string, unknown> => {
    const div = [...recorded.divs].reverse().find((props) => 'exit' in props)
    expect(div, 'PageTransition rendered no motion.div').toBeDefined()
    return div as Record<string, unknown>
  }

  it('leaves up and arrives from below on the board’s clock', () => {
    render(
      <MotionConfig reducedMotion="never">
        <PageTransition keyId="/users">page</PageTransition>
      </MotionConfig>,
    )
    const div = lastPageDiv()
    expect(div.initial).toEqual({ opacity: 0, y: PAGE_SHIFT_PX })
    expect(div.animate).toEqual({ opacity: 1, y: 0, transition: PAGE_ENTER })
    expect(div.exit).toEqual({ opacity: 0, y: -PAGE_SHIFT_PX, transition: PAGE_EXIT })
    // 240 ms in after 160 ms out, 8 px each way — leaving is the shorter half.
    expect([PAGE_ENTER.duration, PAGE_EXIT.duration, PAGE_SHIFT_PX]).toEqual([0.24, 0.16, 8])
  })

  it('only fades when motion/react is held still — it would set the shift in one frame', () => {
    render(
      <MotionConfig reducedMotion="always">
        <PageTransition keyId="/users">page</PageTransition>
      </MotionConfig>,
    )
    const div = lastPageDiv() as { initial: { y: number }; exit: { y: number } }
    expect(Math.abs(div.initial.y)).toBe(0)
    expect(Math.abs(div.exit.y)).toBe(0)
  })
})

describe('motion timing', () => {
  it('moves the sidebar’s blade on the board’s move: 180 ms, 0.4/0/0.2/1, no spring', () => {
    expect(NAV_INDICATOR_MOVE).toEqual({ type: 'tween', duration: 0.18, ease: [0.4, 0, 0.2, 1] })
  })
})

/**
 * The active sidebar row is marked by ONE blade that travels between rows, on the
 * motion board's move — and stays put when the sidebar merely changes shape.
 *
 * Measured in Chromium (29.11.2026): clicking «Платежи» from the dashboard, the
 * blade covered the 102 px between the rows on a spring that was still 13 px short
 * after 200 ms; on the board's 180 ms move it is 1 px short at 200 ms. Collapsing
 * the sidebar used to send the blade drifting 30 px after its own row (the group
 * labels vanish and every row jumps up; the blade glided). With either stillness
 * switch on it jumps straight to the new row — that part is `MotionRoot`'s
 * (`lib/motion.test.tsx`): motion/react drops every layout animation there.
 *
 * jsdom has no layout, so what is held here is the structure the travel rides
 * on: one blade, under one `layoutId`, inside the current row's link, asked to
 * animate on the board's move and only when it lands on a new row.
 */
import { cleanup, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentType, ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

const recorded = vi.hoisted(() => ({ spans: [] as Array<Record<string, unknown>> }))

/** Record what each `motion.span` is asked to do; render the real one. */
vi.mock('motion/react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('motion/react')>()
  const { createElement, forwardRef } = await import('react')
  const Real = actual.motion.span as unknown as ComponentType<Record<string, unknown>>
  const span = forwardRef<unknown, Record<string, unknown>>((props, ref) => {
    recorded.spans.push(props)
    return createElement(Real, { ...props, ref })
  })
  const motion = new Proxy(actual.motion, {
    get: (target, key) => (key === 'span' ? span : Reflect.get(target, key)),
  })
  return { ...actual, motion }
})

import { TooltipProvider } from '@/components/ui/tooltip'
import { NAV_INDICATOR_MOVE } from '@/lib/motion-timing'
import { useSidebarStore } from '@/stores/sidebar-store'
import { renderWithProviders } from '@/test/test-utils'

import { AdminSidebar } from './admin-sidebar'
import { NavItems } from './nav-items'

afterEach(() => {
  cleanup()
  recorded.spans.length = 0
  useSidebarStore.getState().resetOrder()
  window.localStorage.clear()
})

function Navigator(): ReactNode {
  const navigate = useNavigate()
  return (
    <>
      <button type="button" onClick={() => navigate('/payments')}>to payments</button>
      <button type="button" onClick={() => navigate('/users/42')}>to a user</button>
    </>
  )
}

const blades = (): HTMLElement[] => [...document.querySelectorAll<HTMLElement>('[data-nav-indicator]')]
const rowOf = (blade: HTMLElement): string | null => blade.closest('a')?.getAttribute('href') ?? null

describe('the active sidebar row', () => {
  it('is one blade that moves to the row just opened', async () => {
    renderWithProviders(
      <TooltipProvider>
        <Navigator />
        <NavItems />
      </TooltipProvider>,
      { route: '/users' },
    )
    expect(blades().map(rowOf)).toEqual(['/users'])

    await userEvent.click(screen.getByRole('button', { name: 'to payments' }))
    expect(blades().map(rowOf)).toEqual(['/payments'])

    // A page below a section keeps its section's row: a user card is «Пользователи».
    await userEvent.click(screen.getByRole('button', { name: 'to a user' }))
    expect(blades().map(rowOf)).toEqual(['/users'])
  })

  it('travels on the board’s move, and only to a new row', () => {
    renderWithProviders(
      <TooltipProvider>
        <NavItems />
      </TooltipProvider>,
      { route: '/payments' },
    )

    const blade = recorded.spans.filter((props) => props.layoutId === 'sidebar-active-indicator').at(-1)
    expect(blade, 'no blade was asked for').toBeDefined()
    // One layoutId for every row: that is what makes it one piece that travels.
    expect(blade?.transition).toEqual(NAV_INDICATOR_MOVE)
    // Its own re-renders — a collapse, a badge — are not a journey.
    expect(blade?.layoutDependency).toBe('payments')
  })

  it('collapses on the move curve, and not at all for whoever asked for stillness', () => {
    renderWithProviders(
      <TooltipProvider>
        <AdminSidebar collapsed={false} onToggleCollapsed={() => {}} />
      </TooltipProvider>,
      { route: '/' },
    )
    const aside = screen.getByRole('complementary')
    expect(aside).toHaveClass('transition-[width]', 'duration-300', 'ease-rz-move', 'motion-reduce:transition-none')
  })
})

/**
 * A section change in the shell: the open page leaves, then the new one mounts —
 * and the leaving page goes on seeing the location it was opened for.
 *
 * WHY THE LOCATION MATTERS. The leaving page stays on screen for the 160 ms of its
 * exit, and React re-renders it on the way: under the router's NEW location its
 * error boundary (keyed by `useLocation().pathname`) remounted the whole page
 * mid-fade, a hub flipped to its default tab, and a list read its filters from a
 * query string that was no longer there. Measured in Chromium (29.11.2026), the
 * payments page faded out under its own title for 160 ms and «Пользователи»
 * mounted after it, at the top of the scroller.
 *
 * Real motion/react runs here: jsdom has animation frames, so the exit plays out
 * in real time and the tests wait for it.
 */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect, type ReactNode } from 'react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { AnimatedOutlet } from './animated-outlet'

const mounts: string[] = []
// Registered BEFORE the cleanup so it runs AFTER it (afterEach hooks run in
// reverse): unmounting flushes the last passive effects, and a mount recorded by
// the previous test must not land in the next one's list.
afterEach(() => {
  mounts.length = 0
})
afterEach(cleanup)

/** A page that says where it believes it is, and counts its own mounts. */
function Page({ name }: { name: string }): ReactNode {
  const { pathname, search, hash } = useLocation()
  useEffect(() => {
    mounts.push(name)
  }, [name])
  return <p data-testid={`page-${name}`}>{`${name} sees ${pathname}${search}${hash}`}</p>
}

function Frame(): ReactNode {
  const navigate = useNavigate()
  return (
    <>
      <button type="button" onClick={() => navigate('/b')}>to b</button>
      <button type="button" onClick={() => navigate('/a?filter=x#list')}>filter a</button>
      <main id="admin-main-content">
        <AnimatedOutlet />
      </main>
    </>
  )
}

function renderShell(): void {
  render(
    <MemoryRouter initialEntries={['/a']}>
      <Routes>
        <Route element={<Frame />}>
          <Route path="a" element={<Page name="a" />} />
          <Route path="b" element={<Page name="b" />} />
        </Route>
      </Routes>
    </MemoryRouter>,
  )
}

describe('AnimatedOutlet', () => {
  it('lets the open page leave under its own location, then mounts the new one', async () => {
    renderShell()
    expect(await screen.findByTestId('page-a')).toHaveTextContent('a sees /a')

    await userEvent.click(screen.getByRole('button', { name: 'to b' }))

    // Leaving: still on screen, still on /a — not re-rendered as if it were on /b.
    expect(screen.getByTestId('page-a')).toHaveTextContent('a sees /a')
    expect(screen.queryByTestId('page-b')).toBeNull()

    // Gone, and only then the new page: the two never share the screen.
    expect(await screen.findByTestId('page-b')).toHaveTextContent('b sees /b')
    expect(screen.queryByTestId('page-a')).toBeNull()
    // Each page mounted once: the leaving one was not remounted on the way out.
    // A mount is recorded by a passive effect, which may run a tick after the
    // page is on screen (slower under coverage instrumentation): wait for it.
    await waitFor(() => expect(mounts).toEqual(['a', 'b']))
  })

  it('keeps the page mounted through a query string or a hash', async () => {
    renderShell()
    await screen.findByTestId('page-a')

    await userEvent.click(screen.getByRole('button', { name: 'filter a' }))

    // The same page, seeing the new query at once — no exit, no second mount.
    expect(screen.getByTestId('page-a')).toHaveTextContent('a sees /a?filter=x#list')
    await act(async () => {})
    expect(mounts).toEqual(['a'])
  })

  it('opens the new page at the top of the scroller', async () => {
    renderShell()
    await screen.findByTestId('page-a')
    const main = document.getElementById('admin-main-content') as HTMLElement
    // jsdom has no scrolling; watch what the transition writes.
    const writes = vi.fn()
    Object.defineProperty(main, 'scrollTop', { configurable: true, get: () => 400, set: writes })

    await userEvent.click(screen.getByRole('button', { name: 'to b' }))
    expect(writes).not.toHaveBeenCalled()

    await screen.findByTestId('page-b')
    await waitFor(() => expect(writes).toHaveBeenCalledWith(0))
    await act(async () => {})
  })
})

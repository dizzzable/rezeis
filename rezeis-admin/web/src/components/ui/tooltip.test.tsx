/**
 * The shared tooltip stops zooming and sliding for anyone whose system asks for
 * less motion, on the way in and on the way out.
 *
 * jsdom evaluates no stylesheet, so what is held here is the classes the
 * behaviour rides on. Measured in Chromium with the panel's compiled CSS: with
 * no preference the tip computes `animation: enter` open and `exit` closed;
 * under `prefers-reduced-motion: reduce` both compute to `none`. It used to get
 * there through `motion-reduce:animate-none` twice — the closed state needed its
 * own, because `data-[state=closed]:animate-out` outranks a plain
 * `motion-reduce:animate-none` on specificity. Now every class that animates it
 * is `motion-safe:` (the rule of `overlay-motion.ts`): nothing is emitted outside
 * `no-preference`, so there is no contest for either state to win.
 */
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip'

afterEach(cleanup)

const MOTION = /(^|:)(animate-|fade-|slide-|zoom-|spin-|duration-|ease-)/

describe('TooltipContent', () => {
  it('zooms and slides only as motion-safe animation, opening and closing', () => {
    render(
      <TooltipProvider>
        <Tooltip open>
          <TooltipTrigger>trigger</TooltipTrigger>
          <TooltipContent>tip</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    )
    const content = document.querySelector('[data-side][data-state]') as HTMLElement
    expect(content, 'the tip was not rendered').not.toBeNull()
    const tokens = content.className.split(/\s+/)

    // It does animate otherwise, in and out, on the board's 120 / 80 ms…
    expect(tokens).toContain('motion-safe:animate-in')
    expect(tokens).toContain('motion-safe:data-[state=closed]:animate-out')
    expect(tokens).toContain('motion-safe:duration-120')
    expect(tokens).toContain('motion-safe:data-[state=closed]:duration-80')
    // …and none of it is a class the system's preference cannot switch off.
    expect(tokens.filter((token) => MOTION.test(token) && !token.startsWith('motion-safe:'))).toEqual([])
  })
})

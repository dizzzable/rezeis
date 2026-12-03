/**
 * Every overlay of the panel — dropdown and sub-menu, popover, select, dialog,
 * alert dialog, side panel, tooltip — moves only for whoever has not asked for
 * stillness, and on the motion board's clock.
 *
 * jsdom evaluates no stylesheet, so what is held here is what the behaviour
 * rides on: the classes on each rendered surface, and the curves in index.css.
 * Measured in Chromium with the panel's compiled CSS (dev server, 29.11.2026):
 *
 *   - with no preference the account menu and the bell computed `enter 0.15s`,
 *     the mobile menu `enter 0.32s` and `exit 0.22s` (it was 0.5s / 0.3s);
 *   - with the system asking to reduce motion all of them computed `none` — before,
 *     the same surfaces ran `enter 0.15s` and `enter 0.5s` there — and the closing
 *     mobile menu was gone at once instead of sliding for 0.3s;
 *   - with the panel's switch off (`data-animations="off"`) every duration
 *     collapsed to 1e-06s, as `tabs.test.tsx` holds for the rule itself;
 *   - the quick-search dialog opened 274 px left of and 115 px above its place
 *     and flew in from the top-left (the Tailwind 3 slide classes added to the
 *     Tailwind 4 centring); it now grows in place from 95 %.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { cleanup, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it } from 'vitest'

import { i18n } from '@/i18n/i18n'

import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from './alert-dialog'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from './dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './dropdown-menu'
import {
  DIALOG_BACKDROP_MOTION,
  DIALOG_MOTION,
  MENU_MOTION,
  SHEET_BACKDROP_MOTION,
  SHEET_MOTION,
  SHEET_SIDE_MOTION,
  TOOLTIP_MOTION,
} from './overlay-motion'
import { Popover, PopoverContent, PopoverTrigger } from './popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './select'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from './sheet'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip'

afterEach(cleanup)

/** A class that animates: tw-animate-css's and Tailwind's own. */
const MOTION = /(^|:)(animate-|fade-|slide-|zoom-|spin-|duration-|ease-)/

const tokensOf = (value: string): string[] => value.split(/\s+/).filter(Boolean)
const motionTokens = (element: Element): string[] => tokensOf(element.className).filter((token) => MOTION.test(token))

function withI18n(ui: ReactElement): ReactElement {
  return <I18nextProvider i18n={i18n}>{ui}</I18nextProvider>
}

/** The surface carries exactly the shared motion — no bare token beside it. */
function expectMotion(element: Element | null, shared: string): void {
  expect(element, 'the surface was not rendered').not.toBeNull()
  const own = motionTokens(element as Element)
  expect(own.filter((token) => !token.startsWith('motion-safe:'))).toEqual([])
  expect([...own].sort()).toEqual(tokensOf(shared).sort())
}

describe('overlay motion — the shared strings', () => {
  const all = { MENU_MOTION, TOOLTIP_MOTION, DIALOG_MOTION, DIALOG_BACKDROP_MOTION, SHEET_MOTION, SHEET_BACKDROP_MOTION, ...SHEET_SIDE_MOTION }

  it.each(Object.entries(all))('%s animates only as motion-safe', (_name, value) => {
    const tokens = tokensOf(value)
    expect(tokens.length).toBeGreaterThan(0)
    expect(tokens.filter((token) => !token.startsWith('motion-safe:'))).toEqual([])
  })

  it('runs on the board’s clock: in, then a shorter out', () => {
    const clock = (value: string, state: string): string | undefined =>
      tokensOf(value)
        .find((token) => token.startsWith(`motion-safe:${state}duration-`))
        ?.replace(`motion-safe:${state}duration-`, '')

    expect([clock(MENU_MOTION, 'data-[state=open]:'), clock(MENU_MOTION, 'data-[state=closed]:')]).toEqual(['150', '100'])
    expect([clock(TOOLTIP_MOTION, ''), clock(TOOLTIP_MOTION, 'data-[state=closed]:')]).toEqual(['120', '80'])
    expect([clock(DIALOG_MOTION, 'data-[state=open]:'), clock(DIALOG_MOTION, 'data-[state=closed]:')]).toEqual(['200', '150'])
    expect([clock(DIALOG_BACKDROP_MOTION, 'data-[state=open]:'), clock(DIALOG_BACKDROP_MOTION, 'data-[state=closed]:')]).toEqual(['200', '150'])
    // The mobile menu: 320 / 220, not the 500 / 300 it opened and closed in.
    expect([clock(SHEET_MOTION, 'data-[state=open]:'), clock(SHEET_MOTION, 'data-[state=closed]:')]).toEqual(['320', '220'])
    expect([clock(SHEET_BACKDROP_MOTION, 'data-[state=open]:'), clock(SHEET_BACKDROP_MOTION, 'data-[state=closed]:')]).toEqual(['320', '220'])

    // Arriving on the arrival curve, leaving on the departure one.
    for (const value of [MENU_MOTION, DIALOG_MOTION, DIALOG_BACKDROP_MOTION, SHEET_MOTION, SHEET_BACKDROP_MOTION]) {
      expect(tokensOf(value)).toEqual(
        expect.arrayContaining(['motion-safe:data-[state=open]:ease-rz-enter', 'motion-safe:data-[state=closed]:ease-rz-exit']),
      )
    }
    expect(tokensOf(TOOLTIP_MOTION)).toEqual(
      expect.arrayContaining(['motion-safe:ease-rz-enter', 'motion-safe:data-[state=closed]:ease-rz-exit']),
    )
  })

  it('lets a dialog grow in place and never slide', () => {
    // The Tailwind 3 slide classes add to Tailwind 4's `translate` centring:
    // the dialog flew in from the top-left corner.
    expect(tokensOf(DIALOG_MOTION).filter((token) => token.includes('slide-'))).toEqual([])
    expect(tokensOf(DIALOG_MOTION)).toEqual(
      expect.arrayContaining(['motion-safe:data-[state=open]:zoom-in-95', 'motion-safe:data-[state=open]:fade-in-0']),
    )
  })

  it('has the three curves in index.css', () => {
    const css = readFileSync(join(__dirname, '..', '..', 'index.css'), 'utf8')
    expect(css).toMatch(/--ease-rz-enter:\s*cubic-bezier\(0\.16, 1, 0\.3, 1\);/)
    expect(css).toMatch(/--ease-rz-exit:\s*cubic-bezier\(0\.4, 0, 1, 1\);/)
    expect(css).toMatch(/--ease-rz-move:\s*cubic-bezier\(0\.4, 0, 0\.2, 1\);/)
  })
})

describe('overlay motion — every overlay uses it', () => {
  it('the dropdown menu', () => {
    render(
      <DropdownMenu open>
        <DropdownMenuTrigger>open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>one</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    )
    expectMotion(screen.getByRole('menu'), MENU_MOTION)
  })

  it('the popover', () => {
    render(
      <Popover open>
        <PopoverTrigger>open</PopoverTrigger>
        <PopoverContent>body</PopoverContent>
      </Popover>,
    )
    expectMotion(screen.getByRole('dialog'), MENU_MOTION)
  })

  it('the select', () => {
    render(
      <Select open defaultValue="a">
        <SelectTrigger>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="a">A</SelectItem>
        </SelectContent>
      </Select>,
    )
    expectMotion(screen.getByRole('listbox'), MENU_MOTION)
  })

  it('the dialog and its backdrop', () => {
    render(
      withI18n(
        <Dialog open>
          <DialogContent>
            <DialogTitle>title</DialogTitle>
            <DialogDescription>body</DialogDescription>
          </DialogContent>
        </Dialog>,
      ),
    )
    const dialog = screen.getByRole('dialog')
    expectMotion(dialog, DIALOG_MOTION)
    expectMotion(dialog.previousElementSibling, DIALOG_BACKDROP_MOTION)
  })

  it('the alert dialog and its backdrop', () => {
    render(
      <AlertDialog open>
        <AlertDialogContent>
          <AlertDialogTitle>title</AlertDialogTitle>
          <AlertDialogDescription>body</AlertDialogDescription>
        </AlertDialogContent>
      </AlertDialog>,
    )
    const dialog = screen.getByRole('alertdialog')
    expectMotion(dialog, DIALOG_MOTION)
    expectMotion(dialog.previousElementSibling, DIALOG_BACKDROP_MOTION)
  })

  it('the side panel — the mobile menu — and its backdrop', () => {
    render(
      withI18n(
        <Sheet open>
          <SheetContent side="left">
            <SheetTitle>menu</SheetTitle>
            <SheetDescription>items</SheetDescription>
          </SheetContent>
        </Sheet>,
      ),
    )
    const panel = screen.getByRole('dialog')
    expectMotion(panel, `${SHEET_MOTION} ${SHEET_SIDE_MOTION.left}`)
    expectMotion(panel.previousElementSibling, SHEET_BACKDROP_MOTION)
  })

  it('the tooltip', () => {
    render(
      <TooltipProvider>
        <Tooltip open>
          <TooltipTrigger>trigger</TooltipTrigger>
          <TooltipContent>tip</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    )
    expectMotion(document.querySelector('[data-side][data-state]'), TOOLTIP_MOTION)
  })
})

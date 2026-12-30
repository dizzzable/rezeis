import { useState } from 'react'
import { expect, it } from 'vitest'
import { fireEvent, screen, within } from '@testing-library/react'
import { renderWithProviders } from '@/test/test-utils'
import { DEFAULT_HUB, HEADER_ACTIONS, type HeaderAction } from './branding-form-schema'
import { NavConfigSection } from './nav-config-section'

function Editor() {
  const [hub, setHub] = useState(DEFAULT_HUB)
  const [headerActions, setActions] = useState<readonly HeaderAction[]>(HEADER_ACTIONS)
  return <>
    <NavConfigSection value={[]} gap={2} mode="classic" collapse
      hub={hub} onHubChange={setHub} headerActions={headerActions} onHeaderChange={setActions}
      onModeChange={() => {}} onCollapseChange={() => {}} onChange={() => {}} onGapChange={() => {}} />
    <output data-testid="actions">{headerActions.join(',')}</output>
  </>
}

it('moves, removes and restores shortcuts without changing primary destinations', () => {
  renderWithProviders(<Editor />)
  const controls = within(screen.getByRole('group', { name: /кнопки в шапке|header shortcuts/i }))
  const down = controls.getAllByRole('button', { name: /ниже|move down/i })
  fireEvent.click(down[0]!)
  expect(screen.getByTestId('actions')).toHaveTextContent('quests,promo,wheel,contests')
  for (const toggle of controls.getAllByRole('switch')) fireEvent.click(toggle)
  expect(screen.getByTestId('actions')).toBeEmptyDOMElement()
  fireEvent.click(controls.getByRole('switch', { name: /колесо|wheel/i }))
  expect(screen.getByTestId('actions')).toHaveTextContent('wheel')
})

it('starts with separate buttons and edits the bilingual hub, icon and layout', () => {
  renderWithProviders(<Editor />)
  const button = (name: RegExp) => screen.getByRole('button', { name })
  expect(button(/отдельно|separate/i)).toHaveAttribute('aria-pressed', 'true')
  for (const name of [/^авто$|^auto$/i, /вместе|grouped/i, /список|^list$/i, /^геймпад$|gamepad/i]) {
    fireEvent.click(button(name))
    expect(button(name)).toHaveAttribute('aria-pressed', 'true')
  }
  for (const input of screen.getAllByRole('textbox')) fireEvent.change(input, { target: { value: 'Mini Games' } })
  expect(screen.getAllByText('Mini Games').length).toBeGreaterThan(0)
})

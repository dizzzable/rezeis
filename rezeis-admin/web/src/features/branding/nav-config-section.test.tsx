import { useState } from 'react'
import { expect, it } from 'vitest'
import { fireEvent, screen, within } from '@testing-library/react'
import { renderWithProviders } from '@/test/test-utils'
import { HEADER_ACTIONS, type HeaderAction } from './branding-form-schema'
import { NavConfigSection } from './nav-config-section'

function Editor() {
  const [headerActions, setActions] = useState<readonly HeaderAction[]>(HEADER_ACTIONS)
  return <>
    <NavConfigSection value={[]} gap={2} mode="classic" collapse
      headerActions={headerActions} onHeaderChange={setActions}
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

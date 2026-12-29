import { expect, it, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { i18nReady, i18n } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'
import Builder from './extension-builder'

it('isolates preview size and palette from the panel and from installation', async () => {
  await i18nReady
  await i18n.changeLanguage('en')
  const inspect = vi.fn()
  const before = document.documentElement.className
  renderWithProviders(<Builder inspect={inspect} />)
  fireEvent.change(screen.getByLabelText('Preview width'), { target: { value: '360' } })
  fireEvent.change(screen.getByLabelText('Preview theme'), { target: { value: 'dark' } })
  const box = document.querySelector('[data-extension-preview]')
  expect(box).toHaveClass('dark')
  expect(box).toHaveStyle({ width: '360px' })
  fireEvent.change(screen.getByLabelText('Preview theme'), { target: { value: 'preview-light' } })
  expect(box).not.toHaveClass('dark')
  expect(document.documentElement.className).toBe(before)
  expect(inspect).not.toHaveBeenCalled()
})

it('previews split entry and independent registration text and hides inapplicable fields', async () => {
  await i18nReady
  await i18n.changeLanguage('en')
  const inspect = vi.fn()
  renderWithProviders(<Builder inspect={inspect} />)
  const select = (name: RegExp, value: string) => fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } })
  select(/Starter project/, 'createEntry')
  select(/Desktop layout/, 'split')
  select(/Form position/, 'right')
  select(/Second pane/, 'globe-mesh')
  select(/Sign-in button shape/, 'soft')
  fireEvent.change(screen.getByLabelText('Registration heading · EN'), { target: { value: 'Join Atlas' } })
  fireEvent.click(screen.getByRole('button', { name: 'Registration' }))
  expect(screen.getByRole('heading', { name: 'Join Atlas' })).toBeVisible()
  expect(screen.getByText('Desktop arrangement')).toBeVisible()
  select(/Desktop layout/, 'classic')
  expect(screen.queryByText('Desktop arrangement')).toBeNull()
  expect(screen.queryByRole('combobox', { name: /Second pane/ })).toBeNull()
  select(/Where to show/, 'cabinet.login')
  expect(screen.queryByLabelText('Registration heading · EN')).toBeNull()
  select(/Sign-in button shape/, 'pill')
  select(/Where to show/, 'cabinet.auth')
  expect(screen.getByLabelText('Registration heading · EN')).toHaveValue('Join Atlas')
  expect(inspect).not.toHaveBeenCalled()
})

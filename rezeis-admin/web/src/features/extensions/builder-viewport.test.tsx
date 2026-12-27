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

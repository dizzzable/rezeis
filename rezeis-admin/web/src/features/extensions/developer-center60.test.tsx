import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { renderWithProviders } from '@/test/test-utils'
import { extensionsApi, type Review } from './extensions-api'
import DeveloperCenter60 from './developer-center60'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})
it('previews a checked candidate without silently installing or executing it', async () => {
  const review = { manifest: { id: 'org.example.draft', version: '1.0.0', permissions: ['fullstack.ui'] },
    ui: { business: { platform: { fullstack: { trust: 'standard' } } } }, sha256: 'a'.repeat(64) }
  vi.spyOn(extensionsApi, 'inspect').mockResolvedValue(review as unknown as Review)
  const save = vi.spyOn(extensionsApi, 'confirm')
  const inspect = vi.fn()
  const { container } = renderWithProviders(<DeveloperCenter60 inspect={inspect} />)
  const file = new File(['mock'], 'preview.rzx')
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [file] } })
  expect(await screen.findByText(/org.example.draft/)).toBeInTheDocument()
  expect(container.querySelector('iframe')).toBeNull()
  expect(inspect).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Review permissions' }))
  expect(inspect).toHaveBeenCalledWith(file)
  expect(save).not.toHaveBeenCalled()
})

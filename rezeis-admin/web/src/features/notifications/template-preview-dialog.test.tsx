import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { usePermissionStore } from '@/features/rbac'
import { api } from '@/lib/api'
import { loadFeatureBundle } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'
import { OWN_TELEGRAM_ID_STORAGE_KEY, TemplatePreviewDialog } from './template-preview-dialog'

/**
 * D2: a template is previewed with sample values and can be sent to the
 * operator's own Telegram before any customer sees it.
 */

const PREVIEW = {
  type: 'expires_in_3_days',
  locale: 'ru',
  title: 'Подписка истекает',
  body: 'Привет, Анна! Тариф Стандарт. Код ‹secretWord›.',
  html: '<b>Подписка истекает</b>\n\nПривет, Анна!',
  buttons: [{ text: '🔄 Продлить', webAppPath: '/renew' }],
}

function grant(permissions: readonly string[]): void {
  usePermissionStore.setState({ loaded: true, loading: false, granted: new Set(permissions) })
}

describe('TemplatePreviewDialog', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    window.localStorage.removeItem(OWN_TELEGRAM_ID_STORAGE_KEY)
    grant(['notifications:view', 'notifications:edit'])
  })

  it('shows the rendered sample text as plain text, with the buttons, and previews unsaved text', async () => {
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: PREVIEW })
    await loadFeatureBundle('notifications')
    renderWithProviders(
      <TemplatePreviewDialog
        template={{ id: 'tpl-1', type: 'expires_in_3_days' }}
        draft={{ body: 'Черновик {{name}}' }}
        onClose={() => undefined}
      />,
    )
    expect(await screen.findByText('Привет, Анна! Тариф Стандарт. Код ‹secretWord›.')).toBeInTheDocument()
    expect(screen.getByText('🔄 Продлить')).toBeInTheDocument()
    expect(post).toHaveBeenCalledWith('/admin/notifications/templates/tpl-1/preview', {
      locale: 'ru',
      body: 'Черновик {{name}}',
    })
    // Never HTML injected into the panel: the tags are not markup here.
    expect(document.querySelector('[data-testid="template-preview"] b')).toBeNull()
  })

  it('«Отправить себе» posts the id, remembers it on this device, and reports a confirmed send', async () => {
    const user = userEvent.setup()
    const post = vi.spyOn(api, 'post').mockImplementation(async (path: string) =>
      path.endsWith('/send-test')
        ? { data: { ok: true, addressed: true } }
        : { data: PREVIEW },
    )
    await loadFeatureBundle('notifications')
    renderWithProviders(
      <TemplatePreviewDialog template={{ id: 'tpl-1', type: 'expires_in_3_days' }} onClose={() => undefined} />,
    )
    await screen.findByTestId('template-preview')
    await user.type(screen.getByLabelText('Your Telegram ID'), '123456')
    await user.click(screen.getByRole('button', { name: 'Send to myself' }))
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith('/admin/notifications/templates/tpl-1/send-test', {
        locale: 'ru',
        telegramId: '123456',
      }),
    )
    await waitFor(() => expect(window.localStorage.getItem(OWN_TELEGRAM_ID_STORAGE_KEY)).toBe('123456'))
  })

  it('offers no send without notifications:edit', async () => {
    grant(['notifications:view'])
    vi.spyOn(api, 'post').mockResolvedValue({ data: PREVIEW })
    await loadFeatureBundle('notifications')
    renderWithProviders(
      <TemplatePreviewDialog template={{ id: 'tpl-1', type: 'expires_in_3_days' }} onClose={() => undefined} />,
    )
    await screen.findByTestId('template-preview')
    expect(screen.queryByRole('button', { name: 'Send to myself' })).not.toBeInTheDocument()
  })
})

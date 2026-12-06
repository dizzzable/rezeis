import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { usePermissionStore } from '@/features/rbac'
import { api } from '@/lib/api'
import { loadFeatureBundle } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'
import { emojiStudioPayload, packsPayload } from '@/features/custom-emoji/emoji-catalog.fixtures'
import BroadcastPage from './broadcast-page'

describe('BroadcastPage create form validation', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    // Recall and Delete are gated on `broadcasts:delete`, which the default
    // operator role does not hold. These tests drive those buttons, so they
    // run as a role that does.
    usePermissionStore.setState({
      loaded: true,
      loading: false,
      granted: new Set([
        'broadcasts:view',
        'broadcasts:create',
        'broadcasts:edit',
        'broadcasts:run',
        'broadcasts:delete',
      ]),
    })
  })

  it('blocks malformed media URLs before creating a broadcast draft', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') return { data: [] }
      return { data: {} }
    })
    const postSpy = vi.spyOn(api, 'post').mockResolvedValue({ data: { id: 'broadcast-1' } })
    await loadFeatureBundle('broadcast')

    renderWithProviders(<BroadcastPage />)

    await user.click(screen.getByRole('button', { name: 'New broadcast' }))
    await user.type(screen.getByPlaceholderText(/Enter your message here/), 'Hello')
    await user.click(screen.getByRole('button', { name: /Photo/ }))
    await user.click(screen.getByRole('button', { name: 'URL' }))
    await user.type(screen.getByPlaceholderText('https://example.com/Photo.jpg'), 'ftp://example.com/image.jpg')
    await user.click(screen.getByRole('button', { name: 'Create and send' }))

    expect(await screen.findByText('Enter a valid HTTP(S) media URL.')).toBeInTheDocument()
    expect(postSpy).not.toHaveBeenCalled()
  })

  it('names the icon-only refresh action', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') return { data: [] }
      return { data: {} }
    })
    await loadFeatureBundle('broadcast')

    renderWithProviders(<BroadcastPage />)

    expect(await screen.findByRole('button', { name: 'Refresh broadcasts' })).toBeInTheDocument()
  })

  it('names broadcast compose audience and message controls', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') return { data: [] }
      return { data: {} }
    })
    await loadFeatureBundle('broadcast')

    renderWithProviders(<BroadcastPage />)

    await user.click(screen.getByRole('button', { name: 'New broadcast' }))

    expect(await screen.findByRole('combobox', { name: 'Audience' })).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'Message text' })).toBeInTheDocument()
  })

  it('makes the upload dropzone keyboard-operable and named', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') return { data: [] }
      return { data: {} }
    })
    await loadFeatureBundle('broadcast')

    renderWithProviders(<BroadcastPage />)

    await user.click(screen.getByRole('button', { name: 'New broadcast' }))
    await user.click(screen.getByRole('button', { name: /Photo/ }))

    expect(screen.getByRole('button', { name: 'Choose media file' })).toBeInTheDocument()
  })

  it('submits normalized payload through the current draft and send endpoints', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') return { data: [] }
      return { data: {} }
    })
    const postSpy = vi.spyOn(api, 'post').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') return { data: { id: 'broadcast-1' } }
      if (path === '/admin/broadcast/broadcast-1/send') return { data: { jobId: 'job-1' } }
      return { data: {} }
    })
    await loadFeatureBundle('broadcast')

    renderWithProviders(<BroadcastPage />)

    await user.click(screen.getByRole('button', { name: 'New broadcast' }))
    await user.type(screen.getByPlaceholderText(/Enter your message here/), ' Hello subscribers ')
    await user.click(screen.getByRole('button', { name: /Photo/ }))
    await user.click(screen.getByRole('button', { name: 'URL' }))
    await user.type(screen.getByPlaceholderText('https://example.com/Photo.jpg'), ' https://cdn.example.com/banner.jpg ')
    await user.click(screen.getByRole('button', { name: 'Create and send' }))

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith('/admin/broadcast/drafts', {
        audience: 'ALL',
        promoCode: '',
        payload: {
          title: '',
          text: 'Hello subscribers',
          mediaType: 'photo',
          mediaFileId: 'https://cdn.example.com/banner.jpg',
          // A link has no panel upload copy: the server reads the link itself.
          mediaUrl: '',
          mediaKind: '',
          // The caption format is always sent now: HTML by default, which is
          // what the compose hint promises. Before it existed the form sent no
          // format at all and Telegram printed `<b>` as literal tags.
          parseMode: 'HTML',
          emailEnabled: false,
          telegramChannelChatId: '',
          // «Кнопка «Меню» под постом» is on for a new broadcast.
          menuButton: true,
        },
      })
    })
    expect(postSpy).toHaveBeenCalledWith('/admin/broadcast/broadcast-1/send', {})
  })

  it('sends «Кнопка «Меню» под постом» off when the operator switches it off', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') return { data: [] }
      return { data: {} }
    })
    const postSpy = vi.spyOn(api, 'post').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') return { data: { id: 'broadcast-1' } }
      if (path === '/admin/broadcast/broadcast-1/send') return { data: { jobId: 'job-1' } }
      return { data: {} }
    })
    await loadFeatureBundle('broadcast')

    renderWithProviders(<BroadcastPage />)

    await user.click(screen.getByRole('button', { name: 'New broadcast' }))
    await user.type(screen.getByPlaceholderText(/Enter your message here/), 'Hello')
    const menuSwitch = screen.getByRole('switch', { name: '«Menu» button under the post' })
    expect(menuSwitch).toBeChecked()
    await user.click(menuSwitch)
    await user.click(screen.getByRole('button', { name: 'Create and send' }))

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/admin/broadcast/drafts',
        expect.objectContaining({ payload: expect.objectContaining({ menuButton: false }) }),
      )
    })
  })

  it('shows the recipients that are neither delivered nor failed yet', async () => {
    // `SENT` now means a delivery the reiwa relay proved, so a broadcast in
    // flight has three populations, not two: delivered, given up on, and still
    // being retried after a transport failure. Showing only the first two
    // renders the third as "not delivered" — an unknown displayed as one of
    // the extremes, which is the same kind of claim the status change removed
    // from the backend.
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') {
        return {
          data: [
            {
              id: 'broadcast-1',
              audience: 'ALL',
              status: 'PROCESSING',
              successCount: 5,
              totalCount: 9,
              failedCount: 1,
              createdAt: '2026-06-04T10:00:00.000Z',
            },
          ],
        }
      }
      return { data: {} }
    })
    await loadFeatureBundle('broadcast')

    renderWithProviders(<BroadcastPage />)

    expect(await screen.findByText('(1 failed)')).toBeInTheDocument()
    expect(screen.getByText('(3 still delivering)')).toBeInTheDocument()
  })

  it('shows no in-flight count once every recipient is accounted for', async () => {
    // The counterpart: a finished broadcast must not grow a permanent
    // "still delivering" that never resolves.
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') {
        return {
          data: [
            {
              id: 'broadcast-1',
              audience: 'ALL',
              status: 'COMPLETED',
              successCount: 6,
              totalCount: 9,
              failedCount: 3,
              createdAt: '2026-06-04T10:00:00.000Z',
            },
          ],
        }
      }
      return { data: {} }
    })
    await loadFeatureBundle('broadcast')

    renderWithProviders(<BroadcastPage />)

    expect(await screen.findByText('(3 failed)')).toBeInTheDocument()
    expect(screen.queryByText(/still delivering/)).not.toBeInTheDocument()
  })

  it('counts recipients skipped for no Telegram apart and keeps them out of the retry (B10)', async () => {
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') {
        return {
          data: [
            {
              id: 'broadcast-1',
              audience: 'ALL',
              status: 'COMPLETED',
              successCount: 4,
              totalCount: 9,
              failedCount: 5,
              blockedCount: 1,
              noTelegramCount: 3,
              createdAt: '2026-06-04T10:00:00.000Z',
            },
          ],
        }
      }
      return { data: {} }
    })
    await loadFeatureBundle('broadcast')

    renderWithProviders(<BroadcastPage />)

    expect(await screen.findByText('(1 failed)')).toBeInTheDocument()
    expect(screen.getByText('(3 without Telegram — skipped)')).toBeInTheDocument()
    // 5 failed − 1 blocked − 3 without Telegram: one recipient a retry can still reach.
    expect(screen.getByRole('button', { name: 'Retry for 1 undelivered' })).toBeInTheDocument()
  })

  it('confirms before deleting a completed broadcast draft', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') {
        return {
          data: [
            {
              id: 'broadcast-1',
              audience: 'ALL',
              status: 'COMPLETED',
              successCount: 8,
              totalCount: 8,
              failedCount: 0,
              createdAt: '2026-06-04T10:00:00.000Z',
            },
          ],
        }
      }
      return { data: {} }
    })
    const deleteSpy = vi.spyOn(api, 'delete').mockResolvedValue({ data: {} })
    await loadFeatureBundle('broadcast')

    renderWithProviders(<BroadcastPage />)

    await user.click(await screen.findByRole('button', { name: 'Delete broadcast' }))

    const dialog = await screen.findByRole('alertdialog', { name: 'Delete broadcast?' })
    // On a broadcast that HAS been sent, this dialog used to ask the same
    // bland "Delete this broadcast?" as on an untouched draft. It is not the
    // same act: the messages stay in all eight chats, and deleting the record
    // destroys the ids that could recall them, so the recall button beside it
    // stops working for ever. The dialog has to say so.
    expect(within(dialog).getByText(/stays in their chat|stay in those chats/)).toBeInTheDocument()
    expect(within(dialog).getByText(/recall will no longer be possible/)).toBeInTheDocument()
    expect(deleteSpy).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Delete' }))

    await waitFor(() => {
      expect(deleteSpy).toHaveBeenCalledWith('/admin/broadcast/broadcast-1')
    })
  })

  it('offers an explicit test recipient, a caption format and a Telegram-shaped preview', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') return { data: [] }
      if (path === '/admin/custom-emoji/packs') return packsPayload([])
      if (path === '/admin/bot-config/emoji-studio') return emojiStudioPayload(true)
      return { data: {} }
    })
    const postSpy = vi.spyOn(api, 'post').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') return { data: { id: 'broadcast-1' } }
      if (path.endsWith('/test')) return { data: { addressed: true, draftRemoved: true } }
      return { data: {} }
    })
    await loadFeatureBundle('broadcast')

    renderWithProviders(<BroadcastPage />)

    await user.click(screen.getByRole('button', { name: 'New broadcast' }))
    await user.type(screen.getByPlaceholderText(/Enter your message here/), 'Hello <b>bold</b>')

    // The preview draws the markup the way Telegram does — the tags must not be
    // readable as characters on the screen checked before a send.
    const previewLabel = await screen.findByText('Preview — as in Telegram')
    const bubble = previewLabel.nextElementSibling as HTMLElement
    await waitFor(() => expect(within(bubble).getByText('bold')).toHaveStyle({ fontWeight: '600' }))
    expect(bubble.textContent).not.toContain('<b>')

    // A media broadcast offers the caption format, HTML selected.
    await user.click(screen.getByRole('button', { name: /Photo/ }))
    expect(screen.getByRole('button', { name: 'HTML' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'No markup' })).toBeInTheDocument()

    // …and the test send can go to the operator's own Telegram account.
    await user.click(screen.getByRole('button', { name: 'URL' }))
    await user.type(screen.getByPlaceholderText('https://example.com/Photo.jpg'), 'https://cdn.example.com/banner.jpg')
    await user.type(screen.getByPlaceholderText('Telegram ID, e.g. 123456789'), '123456789')
    await user.click(screen.getByRole('button', { name: 'Test (dev)' }))

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith('/admin/broadcast/broadcast-1/test', {
        telegramId: '123456789',
      })
    })
  })

  it('shows «писем: отправлено N из M» for a broadcast with mail on', async () => {
    // The email leg had no number of its own anywhere on this screen. «Отправлено»
    // is the Telegram side, so a broadcast whose letters SMTP refused, and one
    // whose SMTP was off entirely, both read as a clean send.
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') {
        return {
          data: [
            {
              id: 'broadcast-1',
              audience: 'ALL',
              status: 'COMPLETED',
              successCount: 40,
              totalCount: 40,
              failedCount: 0,
              emailAttempted: 40,
              emailSent: 37,
              payload: { emailEnabled: true },
              createdAt: '2026-06-04T10:00:00.000Z',
            },
          ],
        }
      }
      return { data: {} }
    })
    await loadFeatureBundle('broadcast')

    renderWithProviders(<BroadcastPage />)

    expect(await screen.findByText('letters: 37 of 40 sent')).toBeInTheDocument()
  })

  it('shows the zero when mail was asked for but nothing was attempted', async () => {
    // SMTP switched off is the state this number exists to make visible: the
    // draft asked for mail, the panel completed, and no letter left.
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') {
        return {
          data: [
            {
              id: 'broadcast-1',
              audience: 'ALL',
              status: 'COMPLETED',
              successCount: 40,
              totalCount: 40,
              failedCount: 0,
              emailAttempted: 0,
              emailSent: 0,
              payload: { emailEnabled: true },
              createdAt: '2026-06-04T10:00:00.000Z',
            },
          ],
        }
      }
      return { data: {} }
    })
    await loadFeatureBundle('broadcast')

    renderWithProviders(<BroadcastPage />)

    expect(await screen.findByText('letters: 0 of 0 sent')).toBeInTheDocument()
  })

  it('shows no email line for a broadcast that never asked for mail', async () => {
    // A Telegram-only broadcast must not grow a «letters: 0 of 0» line that
    // reads like a failed email channel.
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') {
        return {
          data: [
            {
              id: 'broadcast-1',
              audience: 'ALL',
              status: 'COMPLETED',
              successCount: 5,
              totalCount: 5,
              failedCount: 0,
              emailAttempted: 0,
              emailSent: 0,
              payload: { emailEnabled: false },
              createdAt: '2026-06-04T10:00:00.000Z',
            },
          ],
        }
      }
      return { data: {} }
    })
    await loadFeatureBundle('broadcast')

    renderWithProviders(<BroadcastPage />)

    expect(await screen.findByText('broadcast-1')).toBeInTheDocument()
    expect(screen.queryByText(/letters:/)).not.toBeInTheDocument()
  })

  it('shows no email line when the API predates the counters', async () => {
    // An older panel API answers without either field; inventing «0 of 0»
    // would claim letters were not sent by a server that never counted them.
    vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
      if (path === '/admin/broadcast/drafts') {
        return {
          data: [
            {
              id: 'broadcast-1',
              audience: 'ALL',
              status: 'COMPLETED',
              successCount: 5,
              totalCount: 5,
              failedCount: 0,
              payload: { emailEnabled: true },
              createdAt: '2026-06-04T10:00:00.000Z',
            },
          ],
        }
      }
      return { data: {} }
    })
    await loadFeatureBundle('broadcast')

    renderWithProviders(<BroadcastPage />)

    expect(await screen.findByText('broadcast-1')).toBeInTheDocument()
    expect(screen.queryByText(/letters:/)).not.toBeInTheDocument()
  })
})

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/lib/api'
import { i18n, i18nReady } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'
import AiSupportPage from './ai-support-page'
import { nextInstructionOrderIndex, planInstructionMove } from './ai-instruction-order'

vi.mock('@/lib/api', () => ({
  api: { delete: vi.fn(), get: vi.fn(), patch: vi.fn(), post: vi.fn() },
}))

const SETTINGS = {
  baseUrl: '',
  apiKey: '',
  model: '',
  modelsEndpoint: '',
  enabled: false,
  systemPrompt: '',
}

/** Three entries made before the form sent `orderIndex`: all 0. */
const INSTRUCTIONS = [
  { id: 'a', title: 'Happ', slug: 'happ', content: 'A', category: 'app', orderIndex: 0, isActive: true },
  { id: 'b', title: 'Incy', slug: 'incy', content: 'B', category: 'app', orderIndex: 0, isActive: true },
  { id: 'c', title: 'Подключение', slug: 'connection', content: 'C', category: 'vpn', orderIndex: 0, isActive: true },
]

beforeAll(async () => {
  await i18nReady
})

beforeEach(() => {
  vi.mocked(api.get).mockReset()
  vi.mocked(api.patch).mockReset()
  vi.mocked(api.post).mockReset()
  vi.mocked(api.get).mockImplementation(async (url: string) => {
    if (url === '/admin/ai-config') return { data: SETTINGS }
    if (url === '/admin/ai-instructions') return { data: INSTRUCTIONS }
    return { data: [] }
  })
  vi.mocked(api.patch).mockResolvedValue({ data: {} })
  vi.mocked(api.post).mockResolvedValue({ data: {} })
})

describe('AI instruction order arithmetic', () => {
  it('puts a new instruction after the last one', () => {
    expect(nextInstructionOrderIndex([])).toBe(1)
    expect(nextInstructionOrderIndex([{ id: 'a', orderIndex: 4 }, { id: 'b', orderIndex: 2 }])).toBe(5)
  })

  it('renumbers the shown order, so a move among ties at 0 still moves', () => {
    expect(planInstructionMove(INSTRUCTIONS, 'a', 1)).toEqual([
      { id: 'b', orderIndex: 1 },
      { id: 'a', orderIndex: 2 },
      { id: 'c', orderIndex: 3 },
    ])
  })

  it('sends only what changes once the list is numbered', () => {
    const numbered = [
      { id: 'a', orderIndex: 1 },
      { id: 'b', orderIndex: 2 },
      { id: 'c', orderIndex: 3 },
    ]
    expect(planInstructionMove(numbered, 'c', -1)).toEqual([
      { id: 'c', orderIndex: 2 },
      { id: 'b', orderIndex: 3 },
    ])
  })

  it('does nothing at either end or for an unknown id', () => {
    expect(planInstructionMove(INSTRUCTIONS, 'a', -1)).toEqual([])
    expect(planInstructionMove(INSTRUCTIONS, 'c', 1)).toEqual([])
    expect(planInstructionMove(INSTRUCTIONS, 'zzz', 1)).toEqual([])
  })
})

describe('AiSupportPage instruction order', () => {
  it('moves an instruction down and persists the new order', async () => {
    const user = userEvent.setup()
    renderWithProviders(<AiSupportPage />)

    const down = await screen.findByRole('button', {
      name: i18n.t('aiSupport.instrMoveDown', { defaultValue: 'Ниже: «{{title}}»', title: 'Happ' }),
    })
    // The first entry cannot go up, the last cannot go down.
    expect(
      screen.getByRole('button', {
        name: i18n.t('aiSupport.instrMoveUp', { defaultValue: 'Выше: «{{title}}»', title: 'Happ' }),
      }),
    ).toBeDisabled()
    expect(
      screen.getByRole('button', {
        name: i18n.t('aiSupport.instrMoveDown', { defaultValue: 'Ниже: «{{title}}»', title: 'Подключение' }),
      }),
    ).toBeDisabled()

    await user.click(down)

    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(3))
    expect(api.patch).toHaveBeenCalledWith('/admin/ai-instructions/b', { orderIndex: 1 })
    expect(api.patch).toHaveBeenCalledWith('/admin/ai-instructions/a', { orderIndex: 2 })
    expect(api.patch).toHaveBeenCalledWith('/admin/ai-instructions/c', { orderIndex: 3 })
    // And the list is read again, so what is shown is what was stored.
    await waitFor(() =>
      expect(vi.mocked(api.get).mock.calls.filter(([url]) => url === '/admin/ai-instructions').length).toBeGreaterThan(1),
    )
  })

  it('sends orderIndex when creating an instruction, placing it last', async () => {
    const user = userEvent.setup()
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url === '/admin/ai-config') return { data: SETTINGS }
      if (url === '/admin/ai-instructions') {
        return { data: INSTRUCTIONS.map((item, index) => ({ ...item, orderIndex: index + 1 })) }
      }
      return { data: [] }
    })
    renderWithProviders(<AiSupportPage />)

    await screen.findByText('Happ')
    await user.click(screen.getByRole('button', { name: i18n.t('aiSupport.instrAdd') }))
    const dialog = await screen.findByRole('dialog')
    await user.type(within(dialog).getByLabelText(i18n.t('aiSupport.instrNameLabel')), 'Новая')
    await user.type(within(dialog).getByLabelText(i18n.t('aiSupport.instrContentLabel')), 'Текст')
    await user.click(within(dialog).getByRole('button', { name: i18n.t('aiSupport.create') }))

    await waitFor(() => expect(api.post).toHaveBeenCalled())
    expect(api.post).toHaveBeenCalledWith(
      '/admin/ai-instructions',
      expect.objectContaining({ title: 'Новая', content: 'Текст', orderIndex: 4 }),
    )
  })

  it('imports the missing knowledge files on request and rereads the list', async () => {
    const user = userEvent.setup()
    vi.mocked(api.post).mockResolvedValue({ data: { added: 3, skipped: 4, addedSlugs: [], skippedItems: [] } })
    renderWithProviders(<AiSupportPage />)

    await screen.findByText('Happ')
    await user.click(
      screen.getByRole('button', {
        name: i18n.t('aiSupport.importButton', { defaultValue: 'Импортировать недостающие' }),
      }),
    )

    await waitFor(() => expect(api.post).toHaveBeenCalledWith('/admin/ai-instructions/import-missing'))
    await waitFor(() =>
      expect(vi.mocked(api.get).mock.calls.filter(([url]) => url === '/admin/ai-instructions').length).toBeGreaterThan(1),
    )
  })

  it('says where the instructions are really used, and does not promise the cabinet reads the key', async () => {
    renderWithProviders(<AiSupportPage />)

    await screen.findByText('Happ')
    expect(screen.getByText(i18n.t('aiSupport.instrUsageHint'))).toBeInTheDocument()
    for (const lng of ['ru', 'en'] as const) {
      const apiCard = i18n.getFixedT(lng)('aiSupport.apiCardDesc')
      expect(apiCard).not.toMatch(/reiwa (fetches|забирает)/i)
      // The internal `ai-config` channel is deleted: the key has no way out.
      expect(apiCard).toMatch(/never leaves the panel|не покидает панель/)
      expect(i18n.getFixedT(lng)('aiSupport.instrUsageHint')).toMatch(/12[\s,.]?000/)
    }
  })

  it('keeps the orderIndex of an instruction being edited', async () => {
    const user = userEvent.setup()
    vi.mocked(api.get).mockImplementation(async (url: string) => {
      if (url === '/admin/ai-config') return { data: SETTINGS }
      if (url === '/admin/ai-instructions') return { data: [{ ...INSTRUCTIONS[0], orderIndex: 7 }] }
      return { data: [] }
    })
    renderWithProviders(<AiSupportPage />)

    await screen.findByText('Happ')
    await user.click(screen.getByRole('button', { name: i18n.t('aiSupport.instrEditTitle') }))
    const dialog = await screen.findByRole('dialog')
    await user.click(within(dialog).getByRole('button', { name: i18n.t('aiSupport.save') }))

    await waitFor(() => expect(api.patch).toHaveBeenCalled())
    expect(api.patch).toHaveBeenCalledWith('/admin/ai-instructions/a', expect.objectContaining({ orderIndex: 7 }))
  })
})

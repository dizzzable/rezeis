import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { api } from '@/lib/api'
import { usePermissionStore } from '@/features/rbac'
import { i18n, i18nReady } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'
import { AiSandboxCard, type KnowledgeHit } from './ai-sandbox-card'

vi.mock('@/lib/api', () => ({
  api: { delete: vi.fn(), get: vi.fn(), patch: vi.fn(), post: vi.fn() },
}))

const ON = { enabled: true, apiKey: 'sk-…abcd' }

const HIT: KnowledgeHit = {
  source: 'instruction',
  documentId: 'ins-1',
  title: 'Решение проблем',
  heading: 'Медленная скорость',
  text: 'Переключись на ближайший сервер.',
  score: 4.2,
}

function label(key: string, defaultValue: string): string {
  return i18n.t(key, { defaultValue })
}

function grant(permissions: readonly string[]): void {
  usePermissionStore.setState({
    loaded: true,
    loading: false,
    granted: new Set(permissions),
    mustChangePassword: false,
    role: 'ADMIN',
    rbacRoleId: 'role-1',
    error: null,
  })
}

beforeAll(async () => {
  await i18nReady
})

beforeEach(() => {
  vi.mocked(api.post).mockReset()
  usePermissionStore.getState().reset()
  grant(['settings:edit'])
})

async function ask(question: string) {
  const user = userEvent.setup()
  await user.type(screen.getByRole('textbox', { name: label('aiSupport.sandboxQuestion', 'Вопрос ассистенту') }), question)
  await user.click(screen.getByRole('button', { name: label('aiSupport.sandboxAsk', 'Спросить') }))
}

describe('AiSandboxCard', () => {
  it('shows the answer and the knowledge chunks it was given, and keeps the thread', async () => {
    vi.mocked(api.post).mockResolvedValue({
      data: { reply: 'Переключитесь на ближайший сервер.', conversationId: 'conv_1', knowledge: [HIT] },
    })
    renderWithProviders(<AiSandboxCard settings={ON} />)

    await ask('медленная скорость')

    expect(await screen.findByText('Переключитесь на ближайший сервер.')).toBeInTheDocument()
    expect(screen.getByText('Решение проблем › Медленная скорость')).toBeInTheDocument()
    expect(api.post).toHaveBeenCalledWith('/ai-chat/message', { message: 'медленная скорость' })

    await ask('а на Android?')
    await waitFor(() =>
      expect(api.post).toHaveBeenLastCalledWith('/ai-chat/message', { message: 'а на Android?', conversationId: 'conv_1' }),
    )
  })

  it('says honestly when the assistant is off or has no key', () => {
    const { unmount } = renderWithProviders(<AiSandboxCard settings={{ enabled: false, apiKey: 'sk-…abcd' }} />)
    expect(screen.getByRole('status')).toHaveTextContent(
      label('aiSupport.sandboxOff', 'Ассистент выключен — модель не ответит. Видно только, какие фрагменты знаний он бы получил; «Найти в знаниях» работает.'),
    )
    unmount()

    renderWithProviders(<AiSandboxCard settings={{ enabled: true, apiKey: '' }} />)
    expect(screen.getByRole('status')).toHaveTextContent(
      label('aiSupport.sandboxNoKey', 'API-ключ не сохранён — модель не ответит. «Найти в знаниях» работает и без ключа.'),
    )
  })

  it('does not keep the "none" thread the server answers while the assistant is off', async () => {
    vi.mocked(api.post).mockResolvedValue({ data: { reply: 'AI-чат временно недоступен', conversationId: 'none', knowledge: [] } })
    renderWithProviders(<AiSandboxCard settings={{ enabled: false, apiKey: '' }} />)

    await ask('первый')
    await screen.findByText('AI-чат временно недоступен')
    await ask('второй')
    await waitFor(() => expect(api.post).toHaveBeenLastCalledWith('/ai-chat/message', { message: 'второй' }))
  })

  it('searches the knowledge without asking the model', async () => {
    const user = userEvent.setup()
    vi.mocked(api.post).mockResolvedValue({ data: { result: '### …', chunks: [HIT] } })
    renderWithProviders(<AiSandboxCard settings={ON} />)

    await user.type(screen.getByRole('textbox', { name: label('aiSupport.sandboxQuestion', 'Вопрос ассистенту') }), 'скорость')
    await user.click(screen.getByRole('button', { name: label('aiSupport.sandboxSearch', 'Найти в знаниях') }))

    expect(await screen.findByText('Решение проблем › Медленная скорость')).toBeInTheDocument()
    expect(api.post).toHaveBeenCalledWith('/ai-chat/search', { query: 'скорость' })
    expect(api.post).not.toHaveBeenCalledWith('/ai-chat/message', expect.anything())
  })

  it('starts a new thread when the server has forgotten the old one', async () => {
    vi.mocked(api.post)
      .mockResolvedValueOnce({ data: { reply: 'первый ответ', conversationId: 'conv_old', knowledge: [] } })
      .mockRejectedValueOnce({ response: { status: 404 } })
      .mockResolvedValueOnce({ data: { reply: 'второй ответ', conversationId: 'conv_new', knowledge: [] } })
    renderWithProviders(<AiSandboxCard settings={ON} />)

    await ask('первый')
    await screen.findByText('первый ответ')
    await ask('второй')

    expect(await screen.findByText('второй ответ')).toBeInTheDocument()
    expect(vi.mocked(api.post).mock.calls.slice(1)).toEqual([
      ['/ai-chat/message', { message: 'второй', conversationId: 'conv_old' }],
      ['/ai-chat/message', { message: 'второй' }],
    ])
  })

  it('offers nothing to send without the permission the routes require', () => {
    grant([])
    renderWithProviders(<AiSandboxCard settings={ON} />)
    expect(
      screen.getByText(label('aiSupport.sandboxNoPermission', 'Песочница доступна администраторам с правом изменять настройки.')),
    ).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
  })
})

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { screen } from '@testing-library/react'

import { i18n, i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import AuditPage from './audit-page'
import { auditActionLabel } from './audit-action-label'

/**
 * Every broadcast action the panel writes to the audit log has a name in both
 * languages, and the audit list shows it above the code.
 *
 * The codes are the server's `BROADCAST_AUDIT_ACTIONS`
 * (`src/modules/broadcast/utils/broadcast-audit.util.ts`); before this only
 * pause and resume wrote rows, and neither had a name — the list showed
 * `broadcast.paused` as a bare code.
 */
vi.mock('@/lib/api', () => ({
  api: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}))

const BROADCAST_CODES = [
  'broadcast.created',
  'broadcast.draft_updated',
  'broadcast.sent',
  'broadcast.scheduled',
  'broadcast.test_sent',
  'broadcast.canceled',
  'broadcast.paused',
  'broadcast.resumed',
  'broadcast.edited',
  'broadcast.recalled',
  'broadcast.retried',
  'broadcast.deleted',
] as const

beforeAll(async () => {
  await i18nReady
  vi.mocked(api.get).mockImplementation(async (url: string) => {
    if (url === '/admin/audit/facets') {
      return { data: { kinds: ['broadcast.recalled'], actors: [], targetTypes: ['broadcast'] } }
    }
    if (url === '/admin/audit') {
      return {
        data: {
          items: [
            {
              id: 'event-1',
              kind: 'broadcast.recalled',
              actorId: 'admin-1',
              actorLogin: 'root',
              actorIp: null,
              targetType: 'broadcast',
              targetId: 'cmbroadcast00001',
              payload: { feedRowsRemoved: 40 },
              createdAt: '2026-12-06T10:00:00.000Z',
            },
          ],
          nextCursor: null,
        },
      }
    }
    throw new Error(`unexpected GET ${url}`)
  })
})

afterAll(async () => {
  await i18n.changeLanguage('en')
})

describe('broadcast audit action names', () => {
  it.each(['ru', 'en'] as const)('names every broadcast code in %s', async (lng) => {
    await i18n.changeLanguage(lng)
    await loadFeatureBundle('dashboard')
    const t = i18n.getFixedT(lng)
    for (const code of BROADCAST_CODES) {
      const label = auditActionLabel(t, code)
      expect(label, `${code} has no ${lng} name`).not.toBe(code)
      expect(label.length).toBeGreaterThan(3)
    }
    if (lng === 'ru') {
      expect(auditActionLabel(t, 'broadcast.recalled')).toBe('Рассылка отозвана у получателей')
    }
  })

  it('keeps a code nobody has named as the code itself', async () => {
    await loadFeatureBundle('dashboard')
    expect(auditActionLabel(i18n.t, 'broadcast.something_new')).toBe('broadcast.something_new')
  })

  it('the audit list shows the name above the code', async () => {
    await i18n.changeLanguage('en')
    await loadFeatureBundle('dashboard')
    renderWithProviders(<AuditPage />)

    expect(await screen.findByTestId('audit-event-label')).toHaveTextContent(
      'Broadcast recalled from recipients',
    )
    expect(screen.getAllByText('broadcast.recalled').length).toBeGreaterThan(0)
  })
})

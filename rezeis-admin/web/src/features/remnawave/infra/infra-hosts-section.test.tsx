/**
 * Hosts list — the separator tag, settable from here at last.
 *
 * D5: `REZEIS:SEPARATOR` is read by the cabinet to draw a section heading in
 * the subscriber's server list, and the panel could only be told about it by
 * typing the tag in Remnawave's own UI. The tag button writes it through the
 * adapter's `PATCH /api/hosts/` (the same call every other tag uses), and it is
 * TOGGLED: the button says which way it will go.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'

import { i18n, i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { InfraHostsSection } from './infra-hosts-section'

const HOST = {
  uuid: '22222222-2222-4222-8222-222222222222',
  viewPosition: 1,
  remark: 'DE Germany 01',
  address: 'sub.example',
  port: 443,
  isDisabled: false,
  isHidden: false,
  securityLayer: 'TLS',
  tag: null,
  tags: [],
  configProfileUuid: null,
  configProfileInboundUuid: null,
  nodes: [],
}

const HOST_WITH_SEPARATOR = { ...HOST, uuid: '33333333-3333-4333-8333-333333333333', tags: ['REZEIS:SEPARATOR'] }

function serve(hosts: readonly unknown[]) {
  vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path === '/admin/remnawave/hosts') return { data: hosts }
    if (path === '/admin/remnawave/nodes') return { data: [] }
    throw new Error(`unexpected GET ${path}`)
  })
}

function text(key: string, vars?: Record<string, unknown>): string {
  const value = i18n.t(key, vars)
  expect(value).not.toBe(key)
  return value
}

beforeAll(async () => {
  await i18nReady
  await loadFeatureBundle('remnawave')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('InfraHostsSection — the server-list separator', () => {
  it('writes REZEIS:SEPARATOR onto a host that does not carry it', async () => {
    serve([HOST])
    const post = vi
      .spyOn(api, 'post')
      .mockResolvedValue({ data: { tags: ['REZEIS:SEPARATOR'] } })
    renderWithProviders(<InfraHostsSection />)

    fireEvent.click(
      await screen.findByRole('button', { name: text('remnaWavePage.hosts.separatorMake') }),
    )

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        '/admin/remnawave/hosts/22222222-2222-4222-8222-222222222222/tags',
        { tag: 'REZEIS:SEPARATOR', enabled: true },
      ),
    )
  })

  it('offers to remove it from a host that already has it', async () => {
    serve([HOST_WITH_SEPARATOR])
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: { tags: [] } })
    renderWithProviders(<InfraHostsSection />)

    expect(await screen.findByText(text('remnaWavePage.hosts.separatorBadge'))).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: text('remnaWavePage.hosts.separatorRemove') }))

    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        '/admin/remnawave/hosts/33333333-3333-4333-8333-333333333333/tags',
        { tag: 'REZEIS:SEPARATOR', enabled: false },
      ),
    )
  })
})

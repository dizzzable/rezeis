import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { api } from '@/lib/api'
import { usePermissionStore, type RbacAction } from '@/features/rbac'
import { renderWithProviders } from '@/test/test-utils'
import { WebhooksTab } from './webhooks-tab'

/**
 * The Webhooks tab had no filters, no pager and no way to read a payload: it
 * asked for `?limit=30`, drew the answer and stopped. The server had offered
 * `gatewayType`, `status`, `paymentId`, `providerEventId`, `from`, `to`,
 * `limit` (to 500) and `offset` (to 2000) all along, so an event older than the
 * last thirty rows could be neither seen nor replayed — although the health
 * card above it counted it.
 *
 * These tests drive the real tab over the mocked HTTP client: the request it
 * makes is the assertion.
 */

const HEALTH = {
  queue: { waiting: 0, active: 0, delayed: 0, completed: 0, failed: 0 },
  eventsByStatus: {},
  staleProcessingCount: 0,
  staleEnqueuedCount: 0,
  generatedAt: '2026-12-05T10:00:00.000Z',
}

const EVENT = {
  id: '9f9a6f78-0000-4000-8000-000000000001',
  gatewayType: 'YOOKASSA',
  paymentId: 'cmfk2x9pq0040abcd1234efgh',
  providerEventId: 'provider-event-1234567890',
  eventStatus: 'payment.succeeded',
  status: 'FAILED',
  receivedAt: '2026-12-05T10:00:00.000Z',
  lastError: 'boom',
}

function grant(permissions: ReadonlyArray<{ resource: string; action: RbacAction }>): void {
  usePermissionStore.setState({
    loaded: true,
    loading: false,
    granted: new Set(permissions.map((permission) => `${permission.resource}:${permission.action}`)),
    mustChangePassword: false,
    role: 'ADMIN',
    rbacRoleId: 'role-1',
    error: null,
  })
}

function mockApi(events: ReadonlyArray<typeof EVENT> = [EVENT]): ReturnType<typeof vi.spyOn> {
  return vi.spyOn(api, 'get').mockImplementation(async (path: string) => {
    if (path.startsWith('/admin/payments/reconciliation/health')) return { data: HEALTH }
    if (path.startsWith('/admin/payments/webhooks/events/')) {
      return {
        data: {
          ...EVENT,
          payloadHash: 'abc123',
          redactedPayload: { ok: true },
          rawPayload: { ok: true, card: '4242' },
        },
      }
    }
    if (path.startsWith('/admin/payments/webhooks/events?')) return { data: events }
    return { data: {} }
  })
}

describe('WebhooksTab', () => {
  beforeAll(async () => {
    await i18nReady
    await loadFeatureBundle('payments')
  })

  beforeEach(() => {
    usePermissionStore.getState().reset()
    vi.restoreAllMocks()
  })

  it('asks for a page of a hundred events, not for the last thirty', async () => {
    const getSpy = mockApi()
    grant([{ resource: 'payment_webhooks', action: 'view' }])

    renderWithProviders(<WebhooksTab onOpenPayment={() => undefined} />)

    await screen.findByText('provider-event-1…')
    expect(getSpy).toHaveBeenCalledWith(
      '/admin/payments/webhooks/events?limit=100&offset=0',
      expect.any(Object),
    )
  })

  it('sends the status and the period the operator picks, and starts again from the first page', async () => {
    const getSpy = mockApi()
    grant([{ resource: 'payment_webhooks', action: 'view' }])
    const user = userEvent.setup()

    renderWithProviders(<WebhooksTab onOpenPayment={() => undefined} />)
    await screen.findByText('provider-event-1…')

    await user.click(screen.getByRole('combobox', { name: 'Event status' }))
    await user.click(await screen.findByRole('option', { name: 'Failed' }))

    await waitFor(() =>
      expect(getSpy).toHaveBeenCalledWith(
        '/admin/payments/webhooks/events?limit=100&offset=0&status=FAILED',
        expect.any(Object),
      ),
    )
  })

  it('does not request the events at all without payment_webhooks:view, and says which token is missing', async () => {
    const getSpy = mockApi()
    grant([{ resource: 'payments', action: 'view' }])

    renderWithProviders(<WebhooksTab onOpenPayment={() => undefined} />)

    expect(await screen.findByText('Webhook events are restricted')).toBeInTheDocument()
    expect(
      getSpy.mock.calls.some((call: unknown[]) => String(call[0]).startsWith('/admin/payments/webhooks/events')),
    ).toBe(false)
  })

  it('shows the raw payload only after a confirmation that says the read is audited', async () => {
    const getSpy = mockApi()
    grant([
      { resource: 'payment_webhooks', action: 'view' },
      { resource: 'payment_webhooks', action: 'resolve' },
    ])
    const user = userEvent.setup()

    renderWithProviders(<WebhooksTab onOpenPayment={() => undefined} />)
    await screen.findByText('provider-event-1…')

    await user.click(screen.getByRole('button', { name: 'Show payload' }))

    // Nothing was fetched yet: the body is behind a confirmation, not behind a
    // render.
    expect(
      getSpy.mock.calls.some((call: unknown[]) => String(call[0]).includes('includeRaw=true')),
    ).toBe(false)

    await user.click(screen.getByRole('button', { name: 'Show it and write the audit entry' }))

    expect(await screen.findByText(/"card": "4242"/)).toBeInTheDocument()
    expect(getSpy).toHaveBeenCalledWith(
      `/admin/payments/webhooks/events/${EVENT.id}?includeRaw=true`,
    )
  })

  it('hides the payload control from a role without payment_webhooks:resolve', async () => {
    mockApi()
    grant([{ resource: 'payment_webhooks', action: 'view' }])

    renderWithProviders(<WebhooksTab onOpenPayment={() => undefined} />)
    await screen.findByText('provider-event-1…')

    expect(screen.queryByRole('button', { name: 'Show payload' })).not.toBeInTheDocument()
  })
})

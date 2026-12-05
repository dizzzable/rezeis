/**
 * A Live session row — the panel gives a numeric id and nothing else.
 *
 * B6: the tab printed `{s.userId}` and an operator could not tell who was on
 * the node. The row now shows the resolved username and a link to the admin
 * card when the panel knows a Telegram id, and keeps the numeric id visible
 * either way. A profile that could not be read is said so — never rendered as
 * an empty name.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { cleanup, screen } from '@testing-library/react'

import { i18n, i18nReady, loadFeatureBundle } from '@/i18n/i18n'
import { renderWithProviders } from '@/test/test-utils'
import { LiveSessionRow } from './live-tab'

const PROFILE = {
  uuid: '77',
  panelId: 77,
  shortUuid: 'abc12345',
  username: 'alice',
  status: 'ACTIVE',
  trafficLimitBytes: null,
  trafficUsedBytes: null,
  hwidDeviceLimit: null,
  expireAt: null,
  telegramId: '5550001',
  email: null,
  tag: null,
  createdAt: null,
  updatedAt: null,
  subscriptionUrl: null,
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
})

describe('LiveSessionRow', () => {
  it('names the session and links to the admin card by Telegram id', () => {
    renderWithProviders(<LiveSessionRow userId="77" profile={PROFILE} ips={['1.2.3.4']} />)

    expect(screen.getByText('alice')).toBeInTheDocument()
    expect(screen.getByText('#77')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: text('remnaWavePage.live.openProfile') })).toHaveAttribute(
      'href',
      '/users/5550001',
    )
    expect(screen.getByText('1.2.3.4')).toBeInTheDocument()
  })

  it('keeps the numeric id when the profile could not be read, instead of inventing a name', () => {
    renderWithProviders(<LiveSessionRow userId="77" profile={undefined} ips={[]} />)

    expect(screen.getByText(text('remnaWavePage.live.unnamed'))).toBeInTheDocument()
    expect(screen.getByText('#77')).toBeInTheDocument()
    expect(screen.queryByRole('link')).toBeNull()
  })
})

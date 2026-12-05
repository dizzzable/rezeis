/**
 * The restore dialog warns about a foreign archive BEFORE the request.
 *
 * `GET /admin/backup/provenance/:filename` answers whether this deployment can
 * prove it produced the archive. Without it the operator learned that from the
 * 400 the restore returned, i.e. after asking for a destructive operation the
 * server was going to refuse anyway.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { usePermissionStore, type RbacAction } from '@/features/rbac'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import BackupPage from './backup-page'

const STORED_BACKUP = {
  id: 'backup-1',
  filename: 'backup-1.sql.gz',
  scope: 'DB',
  sizeBytes: '4096',
  checksum: null,
  deliveryChannel: 'local',
  deliveryRecipient: null,
  deliveredAt: '2026-06-03T00:00:00.000Z',
  errorMessage: null,
  createdAt: '2026-06-03T00:00:00.000Z',
}

describe('BackupPage — provenance warning before restore', () => {
  beforeEach(() => {
    usePermissionStore.getState().reset()
    vi.restoreAllMocks()
  })

  it('shows the foreign-archive warning in the dialog and sends no request', async () => {
    const user = userEvent.setup()
    const get = vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
      if (url.includes('/admin/backup/provenance/')) {
        return { data: { status: 'foreign', reason: 'unstamped' } }
      }
      return { data: { items: [STORED_BACKUP], total: 1, limit: 50, offset: 0 } }
    })
    const post = vi.spyOn(api, 'post').mockResolvedValue({ data: {} })
    grantPermissions([
      { resource: 'backups', action: 'view' },
      { resource: 'backups', action: 'run' },
    ])

    renderWithProviders(<BackupPage />)

    await user.click(await screen.findByRole('button', { name: 'Restore' }))
    const dialog = await screen.findByRole('alertdialog')

    await waitFor(() =>
      expect(within(dialog).getByText(/cannot prove this archive was produced by this deployment/)).toBeInTheDocument(),
    )
    expect(within(dialog).getByText('unstamped')).toBeInTheDocument()
    expect(post).not.toHaveBeenCalled()
    expect(get).toHaveBeenCalledWith('/admin/backup/provenance/backup-1.sql.gz')
  })

  it('says nothing extra when the archive is provably native', async () => {
    const user = userEvent.setup()
    vi.spyOn(api, 'get').mockImplementation(async (url: string) => {
      if (url.includes('/admin/backup/provenance/')) {
        return { data: { status: 'native', payloadSha256: 'a'.repeat(64) } }
      }
      return { data: { items: [STORED_BACKUP], total: 1, limit: 50, offset: 0 } }
    })
    grantPermissions([
      { resource: 'backups', action: 'view' },
      { resource: 'backups', action: 'run' },
    ])

    renderWithProviders(<BackupPage />)

    await user.click(await screen.findByRole('button', { name: 'Restore' }))
    const dialog = await screen.findByRole('alertdialog')

    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(
      within(dialog).queryByText(/cannot prove this archive was produced by this deployment/),
    ).not.toBeInTheDocument()
  })
})

function grantPermissions(permissions: ReadonlyArray<{ resource: string; action: RbacAction }>): void {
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

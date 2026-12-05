import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen } from '@testing-library/react'
import { toast } from 'sonner'

import { usePermissionStore, type RbacAction } from '@/features/rbac'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import BackupPage from './backup-page'

// sonner renders into a portal the provider tree does not mount, so the call is
// the assertion — and the two messages below are the whole user-visible
// difference this gating adds.
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}))

const UPLOAD_ASSETS_NEEDS_PERMISSION =
  'A .tar.gz assets archive overwrites the server uploads and support-attachment volumes and requires the admins:edit permission.'

describe('BackupPage RBAC gating', () => {
  beforeEach(() => {
    usePermissionStore.getState().reset()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('does not fetch backup records without backups:view', async () => {
    const getSpy = vi.spyOn(api, 'get').mockResolvedValue({ data: { items: [], total: 0, limit: 50, offset: 0 } })
    grantPermissions([])

    renderWithProviders(<BackupPage />)

    expect(await screen.findByText('Backup access is restricted')).toBeInTheDocument()
    expect(getSpy).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Create Backup' })).not.toBeInTheDocument()
  })

  it('shows backup records read-only when write grants are absent', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      data: {
        items: [
          {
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
          },
        ],
        total: 1,
        limit: 50,
        offset: 0,
      },
    })
    grantPermissions([{ resource: 'backups', action: 'view' }])

    renderWithProviders(<BackupPage />)

    expect(await screen.findByText('backup-1.sql.gz')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Create Backup' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Restore' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()
  })

  it('names the backup scope selector when backup creation is allowed', async () => {
    vi.spyOn(api, 'get').mockResolvedValue({
      data: { items: [], total: 0, limit: 50, offset: 0 },
    })
    grantPermissions([
      { resource: 'backups', action: 'view' },
      { resource: 'backups', action: 'create' },
    ])

    renderWithProviders(<BackupPage />)

    expect(await screen.findByRole('combobox', { name: 'Scope' })).toBeInTheDocument()
  })

  it('refuses a .tar.gz before uploading it when admins:edit is absent', async () => {
    // The backend charges `admins:edit` for a `.tar.gz` (see
    // `assertAssetsArchiveUploadAllowed`). Sending it anyway means pushing up to
    // 2 GiB through the panel only to be told 403 — so the file is refused at
    // selection, where the filename already says what it is.
    const postSpy = vi.spyOn(api, 'post')
    vi.spyOn(api, 'get').mockResolvedValue({ data: { items: [], total: 0, limit: 50, offset: 0 } })
    grantPermissions([
      { resource: 'backups', action: 'view' },
      { resource: 'backups', action: 'run' },
    ])

    const { container } = renderWithProviders(<BackupPage />)
    await screen.findByRole('button', { name: 'Restore from file' })

    const input = container.querySelector('input[type="file"]')
    expect(input).not.toBeNull()
    fireEvent.change(input as Element, {
      target: { files: [new File(['payload'], 'assets.tar.gz', { type: 'application/gzip' })] },
    })

    expect(toast.error).toHaveBeenCalledWith(UPLOAD_ASSETS_NEEDS_PERMISSION)
    expect(postSpy).not.toHaveBeenCalled()
  })

  it('still accepts a .sql.gz from the same role, because that is disaster recovery', async () => {
    vi.spyOn(api, 'post')
    vi.spyOn(api, 'get').mockResolvedValue({ data: { items: [], total: 0, limit: 50, offset: 0 } })
    grantPermissions([
      { resource: 'backups', action: 'view' },
      { resource: 'backups', action: 'run' },
    ])

    const { container } = renderWithProviders(<BackupPage />)
    await screen.findByRole('button', { name: 'Restore from file' })

    const input = container.querySelector('input[type="file"]')
    fireEvent.change(input as Element, {
      target: { files: [new File(['payload'], 'rezeis-db-2026-12-05.sql.gz', { type: 'application/gzip' })] },
    })

    expect(toast.error).not.toHaveBeenCalledWith(UPLOAD_ASSETS_NEEDS_PERMISSION)
    expect(await screen.findByText('Restore from uploaded file?')).toBeInTheDocument()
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

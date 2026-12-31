import { afterEach, expect, it, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@/test/test-utils'
import { usePermissionStore } from '@/features/rbac/use-permission-store'
import { api } from '@/lib/api'
import { extensionsApi, type Detail } from './extensions-api'
import { extensionsChanged } from './extension-sync'
import Launches from './launches60'
import { eligible60 } from './launch-policy60'

const item = { id:'47c5c6e8-22c5-458a-aaf5-7087cf22990a', extensionId:'org.sample.guide', currentVersion:'1.0.0', generation:2 }
const grants = ['runtime.admin','fullstack.ui']
const business = { runtime:{ placements:['admin'] }, platform:{ fullstack:{ trust:'standard' } } }
const row = { ...item, enabled:true, removed:false, grants, current:{
  manifest:{ id:item.extensionId, apiVersion:'6.0', version:item.currentVersion, permissions:grants }, ui:{business},
} } as unknown as Detail

vi.mock('./sandbox60', () => ({ Sandbox60: () => <div>Local app</div> }))

afterEach(() => {
  cleanup()
  usePermissionStore.getState().reset()
  vi.restoreAllMocks()
})

it('rejects stale grants, disabled versions, missing admin declarations or a different installation', () => {
  expect(eligible60(row, item)).toBe(business)
  for (const patch of [{enabled:false},{removed:true},{autoDisabled:true},{grants:[]},{grants:['fullstack.ui']},
    {generation:1},{id:'other'},{extensionId:'other'},{currentVersion:'0.0.0'}])
    expect(eligible60({...row,...patch} as Detail,item)).toBeNull()
  expect(eligible60({...row,current:{...row.current,manifest:{...row.current.manifest,apiVersion:'5.0'}}},item)).toBeNull()
  expect(eligible60({...row,current:{...row.current,ui:{...row.current.ui,business:undefined}}},item)).toBeNull()
})

it('checks DEV access, loads the current archive on demand and drops the app after revocation', async () => {
  const client = new QueryClient()
  const hints = vi.spyOn(api,'get').mockResolvedValueOnce({data:[item]}).mockResolvedValue({data:[]})
  const get = vi.spyOn(extensionsApi,'detail').mockResolvedValue(row)
  usePermissionStore.setState({role:'ADMIN',loaded:true,extensionsPreview:true})
  renderWithProviders(<QueryClientProvider client={client}><Launches /></QueryClientProvider>)
  expect(hints).not.toHaveBeenCalled()
  act(() => usePermissionStore.setState({role:'DEV'}))
  const button = await screen.findByRole('button',{name:/org.sample.guide/})
  expect(get).not.toHaveBeenCalled()
  fireEvent.click(button)
  expect(await screen.findByText('Local app')).toBeVisible()
  expect(get).toHaveBeenCalledWith(item.id)
  await act(async () => { await extensionsChanged(client) })
  await waitFor(() => expect(screen.queryByText('Local app')).toBeNull())
  expect(screen.queryByRole('button')).toBeNull()
  client.clear()
})

import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, within, waitFor } from '@testing-library/react'
import { renderWithProviders } from '@/test/test-utils'
import { api } from '@/lib/api'
import HotPanel from './hot-panel'

const row = { enabled:true, removed:false, installationId:'123', generation:2, version:'1.0.0', sha256:'a'.repeat(64),
  extensionId:'org.example.budget', profile:{ ownerId:'owner', hidden:'never copy' },
  title:{ru:'Трафик',en:'Traffic'}, operations:['premium.status','native.summary'] }
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('copies only the public policy and clears statistics after revocation', async () => {
  let enabled = true
  const copy = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator',Object.create(navigator,{ clipboard:{value:{writeText:copy}} }))
  vi.spyOn(api,'get').mockImplementation(async path => ({data:path === '/admin/extensions/hot'
    ? {items:[{...row,enabled,generation:enabled ? 2 : 3, profile:enabled ? row.profile : null}]} : {enabled:false}}))
  const post = vi.spyOn(api,'post').mockImplementation(async path => {
    if (path.endsWith('/command')) enabled=false
    return {data:{active:true,daysLeft:12}}
  })
  renderWithProviders(<HotPanel />)
  fireEvent.click(await screen.findByText('Copy profile'))
  await waitFor(() => expect(copy).toHaveBeenCalled())
  expect(JSON.parse(copy.mock.calls[0][0])).toEqual({
    ownerId:'owner',extensionId:row.extensionId,installationId:'123',generation:2,
    version:row.version,sha256:row.sha256,operations:row.operations,
  })
  fireEvent.click(screen.getByText('Plan status and days left'))
  expect(await screen.findByText(/days left 12/)).toBeInTheDocument()
  expect(post.mock.calls[0][1]).toEqual({generation:2,operation:'premium.status'})
  fireEvent.click(screen.getByText('Disable'))
  const modal = within(await screen.findByRole('dialog'))
  const confirm = modal.getByRole('button',{name:'Disable'})
  expect(confirm).toBeDisabled()
  fireEvent.change(document.getElementById('hot-confirm')!,{target:{value:'synthetic'}})
  fireEvent.click(confirm)
  await waitFor(() => expect(screen.queryByText('Copy profile')).not.toBeInTheDocument())
  expect(screen.queryByText(/days left 12/)).not.toBeInTheDocument()
  expect(post).toHaveBeenLastCalledWith('/admin/extensions/hot/123/command',
    {command:{action:'disable',generation:2},confirmPassword:'synthetic'},{submitsCredential:true})
})

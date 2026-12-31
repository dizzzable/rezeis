import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { Jobs70 } from './jobs70'

const status = {
  generation: 3, revision: null, kinds: [], schedules: [], targets: [], recent: [],
  events: { alias: 'offers', kinds: ['purchaseConfirmed','paymentReversed','planChanged','supportReply'] },
  calendar: { alias:'offers', schedules:[{ id:'daily', days:[1,5], time:'10:00', timeZone:'Europe/Berlin', ttlMinutes:20 }] },
}
function setup(data:unknown) {
  vi.spyOn(api,'get').mockResolvedValue({data})
  const post = vi.spyOn(api,'post').mockResolvedValue({data:{}})
  renderWithProviders(<Jobs70 id="sample" generation={3} enabled />)
  return post
}

afterEach(()=>{ cleanup(); vi.restoreAllMocks() })

it('keeps new permissions off, binds refunds to purchases and clears confirmation after any change', async()=>{
  const post = setup(status)
  const purchase = await screen.findByRole('checkbox',{name:'Purchases and reversals'})
  expect(purchase).not.toBeChecked()
  const plan = screen.getByRole('checkbox',{name:'Plan changes'})
  fireEvent.click(plan)
  expect(purchase).toBeChecked()
  fireEvent.click(purchase)
  expect(plan).not.toBeChecked()
  fireEvent.click(screen.getByRole('checkbox',{name:/daily/}))
  const url = 'https://hooks.example.org/v1/hooks/rezeis'
  const secret = 'a'.repeat(32)
  fireEvent.change(screen.getByLabelText(/HTTPS/), {target:{value:url}})
  fireEvent.change(screen.getByLabelText(/Event key/), {target:{value:secret}})
  const save = screen.getByRole('button',{name:'Confirm'})
  const confirm = screen.getByRole('checkbox',{name:/Approve delivery/})
  expect(save).toBeDisabled()
  fireEvent.click(confirm)
  fireEvent.click(screen.getByRole('checkbox',{name:'Support replies'}))
  expect(save).toBeDisabled()
  fireEvent.click(confirm)
  fireEvent.click(save)
  await waitFor(()=>expect(post).toHaveBeenCalledWith('/admin/extensions/installations/sample/jobs',{
    action:'configure',generation:3,revision:null,confirm:true,kinds:['supportReply'],schedules:['daily'],
    endpoints:[{alias:'offers',url,secret}],
  }))
})

it('requires deliberate stop on the exact revision and does not send keys back',async()=>{
  const revision = '70e8887d-7a17-4cb7-b7e8-17b4847a85ef'
  const post = setup({...status,revision,kinds:['supportReply'],targets:[{alias:'offers',origin:'https://hooks.example.org'}]})
  const stop = await screen.findByRole('button',{name:'Disable'})
  expect(stop).toBeDisabled()
  expect(screen.queryByLabelText(/Event key/)).toBeNull()
  fireEvent.click(screen.getByRole('checkbox',{name:/Disable delivery/}))
  fireEvent.click(stop)
  await waitFor(()=>expect(post).toHaveBeenCalledWith('/admin/extensions/installations/sample/jobs',{
    action:'stop',revision,generation:3,confirm:true,
  }))
})

it('hides controls on stale generation',async()=>{
  setup({...status,generation:4})
  expect(await screen.findByRole('alert')).toBeInTheDocument()
  expect(screen.queryByRole('checkbox')).toBeNull()
})

it('keeps stop available for unreadable credentials, without exposing a broken target',async()=>{
  const revision='70e8887d-7a17-4cb7-b7e8-17b4847a85ef'
  const post=setup({...status,revision,unavailable:true,events:null,calendar:null})
  expect(await screen.findByRole('alert')).toHaveTextContent('Disable delivery')
  expect(screen.queryByRole('button',{name:'Edit'})).toBeNull()
  fireEvent.click(screen.getByRole('checkbox',{name:/Disable delivery/}))
  fireEvent.click(screen.getByRole('button',{name:'Disable'}))
  await waitFor(()=>expect(post).toHaveBeenCalledWith('/admin/extensions/installations/sample/jobs',{
    action:'stop',revision,generation:3,confirm:true,
  }))
})

it('requires the current stop marker to issue fresh consent after revocation',async()=>{
  const stoppedRevision='70e8887d-7a17-4cb7-b7e8-17b4847a85ef'
  const post=setup({...status,stoppedRevision})
  fireEvent.click(await screen.findByRole('checkbox',{name:/daily/}))
  fireEvent.change(screen.getByLabelText(/HTTPS/), {target:{value:'https://hooks.example.org/event'}})
  fireEvent.change(screen.getByLabelText(/Event key/), {target:{value:'a'.repeat(32)}})
  fireEvent.click(screen.getByRole('checkbox',{name:/Approve delivery/}))
  fireEvent.click(screen.getByRole('button',{name:'Confirm'}))
  await waitFor(()=>expect(post).toHaveBeenCalledWith('/admin/extensions/installations/sample/jobs',
    expect.objectContaining({ action:'configure', revision:stoppedRevision })))
})

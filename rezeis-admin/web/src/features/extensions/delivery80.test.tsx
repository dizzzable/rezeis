import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { Jobs70 } from './jobs70'

const metrics = {
  byEvent: [
    {event:'purchaseConfirmed',queued:1,sent:25,canceled:0,failed:1,expired:2,throttled:0,oldest:37},
    {event:'calendar',queued:3,sent:17,canceled:1,failed:0,expired:0,throttled:1,oldest:965},
  ],
  repair:{missing:2,recovered:4,denied:1,expired:0},
  decisions:[{opened:'2026-01-02T00:00:00.000Z',closed:null,kinds:['purchaseConfirmed','paymentReversed'],schedules:1}],
  limits:{concurrent:2,perMinute:30},
}
const status = {
  generation: 3, revision:null, kinds:[], schedules:[], targets:[], recent:[],delivery:metrics,
  events:{alias:'events',kinds:['purchaseConfirmed','paymentReversed']},
  calendar:{alias:'events',schedules:[{id:'one',time:'19:00',timeZone:'UTC',days:[6],ttlMinutes:60}]},
}
const success = {event:'calendar',first:201,replay:200,tampered:401,conflict:409,outbound:false}
function render(reply=success) {
  vi.spyOn(api,'get').mockResolvedValue({data:status})
  const post=vi.spyOn(api,'post').mockResolvedValue({data:reply})
  renderWithProviders(<Jobs70 id="example" generation={3} enabled />)
  return post
}

afterEach(()=>{ cleanup(); vi.restoreAllMocks() })

it('shows per-event counters, the oldest pending age, repairs and operator consent history', async()=>{
  render()
  expect(await screen.findByText('Delivery over 24 hours')).toBeInTheDocument()
  expect(screen.getByText('16 min')).toBeInTheDocument()
  expect(screen.getByText('42')).toBeInTheDocument()
  fireEvent.click(screen.getByText('Events and recovery'))
  const breakdown = within(screen.getByText('Events and recovery').parentElement!)
  expect(breakdown.getAllByText('Rate limited')).toHaveLength(2)
  expect(breakdown.getByText('Requeued')).toBeInTheDocument()
  fireEvent.click(screen.getByText('Approval history'))
  expect(screen.getByText(/— Active$/)).toBeInTheDocument()
})

it('probes only the selected declaration without targets, approvals or operator credentials',async()=>{
  const send=render()
  fireEvent.click(await screen.findByText('Local receiver'))
  fireEvent.change(screen.getByLabelText('Test event'),{target:{value:'calendar'}})
  fireEvent.click(screen.getByRole('button',{name:'Test receiver'}))
  expect(await screen.findByText(/Replay counted once/)).toBeInTheDocument()
  expect(send).toHaveBeenCalledTimes(1)
  expect(send).toHaveBeenCalledWith('/admin/extensions/installations/example/jobs/probe',{generation:3,event:'calendar'})
})

it('rejects a partial or wrong synthetic result instead of claiming success',async()=>{
  render({...success,tampered:201})
  fireEvent.click(await screen.findByText('Local receiver'))
  fireEvent.click(screen.getByRole('button',{name:'Test receiver'}))
  expect(await screen.findByText(/Test failed/)).toBeInTheDocument()
})

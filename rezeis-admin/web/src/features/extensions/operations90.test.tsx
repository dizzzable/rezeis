import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { api } from '@/lib/api'
import { renderWithProviders } from '@/test/test-utils'
import { Tournament90 } from './tournament90'
import { Events90 } from './events90'

const revision='4525d10d-ecab-438b-be03-9dd5012e917a'
const eventId='4525d10d-ecab-438b-be03-9dd5012e917b'
const base={id:'fixture',generation:4,locked:false,refresh:vi.fn()}
const stamp='2026-01-03T00:00:00.000Z'
const tournament={generation:4,seasons:[{season:11,start:'2026-01-01T00:00:00.000Z',end:stamp,
  mode:'managed',stock:1,budget:3,threshold:1,prior:false,claimable:true,claimed:false,revision,
  places:[{place:1,days:3,points:5,state:'held'},{place:2,days:1,points:4,state:'free'}]}],history:[]}
const eventData={decision:{decision:revision,receipts:true,group:'shop',parallel:1,rate:10},hosts:2,usage:{active:1,total:8},
  totals:{oldest:122,late:4,unknown:1,failures:1},health:{primary:true,backup:false,trace:true,missing:1,unverified:0}}
const events={...base,revision,names:{calendar:'Schedule'},recent:[{id:eventId,event:'calendar'}]}
afterEach(()=>{cleanup();vi.restoreAllMocks()})

it('requires explicit issuance, preserves the approved rank and never submits a recipient or score',async()=>{
  vi.spyOn(api,'get').mockResolvedValue({data:tournament})
  const post=vi.spyOn(api,'post').mockResolvedValue({data:{outcome:'issued'}})
  renderWithProviders(<Tournament90 {...base}/>)
  fireEvent.click(screen.getByRole('button',{name:'Tournament awards'}))
  expect(await screen.findByRole('button',{name:'Reserve'})).toBeDisabled()
  fireEvent.click(screen.getByRole('button',{name:'Issue code'}))
  expect(post).not.toHaveBeenCalled()
  expect(screen.getByText(/Redeemed codes require review/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button',{name:'Confirm action'}))
  await waitFor(()=>expect(post).toHaveBeenCalledWith('/admin/extensions/installations/fixture/tournament',{
    action:'issue',requestId:expect.any(String),generation:4,revision,season:11,place:1,confirm:true,
  }))
})

it('requires a new confirmation after modifying a group and surfaces a disabled secondary journal',async()=>{
  vi.spyOn(api,'get').mockResolvedValue({data:eventData})
  const post=vi.spyOn(api,'post').mockResolvedValue({data:{}})
  renderWithProviders(<Events90 {...events}/>)
  fireEvent.click(screen.getByRole('button',{name:'Event Center'}))
  expect(await screen.findByText(/Backup log · Fault/)).toBeInTheDocument()
  expect(screen.getByText('1 / 1')).toBeInTheDocument()
  expect(screen.getByText('8 / 10')).toBeInTheDocument()
  fireEvent.click(screen.getByText('Group and receipts'))
  const check=screen.getByRole('checkbox',{name:/Approve rules/})
  fireEvent.click(check)
  fireEvent.change(screen.getByLabelText(/Group name/),{target:{value:'group'}})
  const submit=screen.getByRole('button',{name:'Save rules'})
  expect(submit).toBeDisabled()
  fireEvent.click(check)
  fireEvent.click(submit)
  await waitFor(()=>expect(post).toHaveBeenCalledWith('/admin/extensions/installations/fixture/events/policy',{
    generation:4,revision,confirm:true,decision:revision,receipts:true,parallel:1,rate:10,group:'group',
  }))
})

it('requires a receipt for the exact event before allowing a single retry',async()=>{
  vi.spyOn(api,'get').mockImplementation(async(_url,params)=>({data:(params?.params as {eventId?:string}|undefined)?.eventId?{
    event:'calendar',source:null,entry:{state:'failed',attempts:1,reason:'unknown',at:stamp,expiresAt:stamp,reverses:null,reversal:null},
    history:[{phase:'failed',attempt:1,reason:'unknown',at:stamp}],
  }:eventData}) as Awaited<ReturnType<typeof api.get>>)
  const post=vi.spyOn(api,'post').mockResolvedValue({data:{state:'queued'}})
  renderWithProviders(<Events90 {...events}/>)
  fireEvent.click(screen.getByRole('button',{name:'Event Center'}))
  fireEvent.click(await screen.findByRole('button',{name:/Schedule/}))
  const field=await screen.findByLabelText('Receipt')
  const token={id:eventId,outcome:'absent',timestamp:1700000000,signature:'a'.repeat(64)}
  fireEvent.change(field,{target:{value:JSON.stringify({...token,id:revision})}})
  expect(screen.getByRole('checkbox',{name:'Approve retry'})).toBeDisabled()
  fireEvent.change(field,{target:{value:JSON.stringify(token)}})
  fireEvent.click(screen.getByRole('checkbox',{name:'Approve retry'}))
  fireEvent.click(screen.getByRole('button',{name:'Verify receipt'}))
  await waitFor(()=>expect(post).toHaveBeenCalledWith('/admin/extensions/installations/fixture/events/receipt',{
    generation:4,revision,confirm:true,eventId,action:'retry',receipt:token,
  }))
})

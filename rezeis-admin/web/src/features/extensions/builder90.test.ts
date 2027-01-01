import { expect,it } from 'vitest'
import { compile90,draftIssue90,fresh90,inspectSlots90,palette } from './builder90-package'
import { describeOperations90 } from './route-description90'
import type { Summary } from './extensions-api'

it('builds a bilingual, isolated UI app and editable Kit sources from the same components',()=>{
  const draft=fresh90()
  draft.blocks=Object.values(palette)
  const app=compile90(draft)
  expect(Object.keys(app.files(false)).sort()).toEqual(['manifest.json','runtime/main.js','runtime/style.css','runtime/view.html','ui.json'])
  expect(Object.keys(app.files(true))).toEqual(['manifest.json','ui.json'])
  const read=(file:Uint8Array)=>new TextDecoder().decode(file)
  const manifest=JSON.parse(read(app.files(false)['manifest.json']))
  expect(manifest).toMatchObject({apiVersion:'9.0',type:'module',kind:'app',permissions:app.permissions})
  expect(app.permissions).toContain('app.audio')
  expect(app.permissions).not.toContain('game.state')
  expect(app.permissions).not.toContain('fullstack.replace')
  expect(app.business.runtime?.js).toBe(read(app.files(false)['runtime/main.js']))
  expect(read(app.files(false)['runtime/style.css'])).toContain('var(--accent)')
  expect(app.archive(true).size).toBeLessThan(32768)
})

it('rejects native slots, too many blocks, replacement of profile and malformed translations',()=>{
  const draft=fresh90()
  expect(draftIssue90({...draft,places:['auth' as never]})).toBe('places')
  expect(draftIssue90({...draft,places:['admin']})).toBe('places')
  expect(draftIssue90({...draft,places:['profile'],replace:true})).toBe('replace')
  expect(draftIssue90({...draft,blocks:Array(11).fill(palette.card)})).toBe('blocks')
  expect(draftIssue90({...draft,blocks:[{...palette.actions,body:{ru:'a',en:'a\nb'}}]})).toBe('lines')
  const literal={...palette.card,title:{ru:'тест',en:'</script><img src=x>'}}
  const result=compile90({...draft,blocks:[literal]})
  expect(result.business.runtime?.js).not.toContain('<img')
  expect(result.business.runtime?.html).not.toContain('script')
})

it('warns of competing replacements without counting a disabled entry or the same installation twice',()=>{
  const draft={...fresh90(),replace:true}
  const installed=Array.from({length:24},(_,i)=>({enabled:true,extensionId:'other-'+i,
    grants:['catalog.launch','runtime.home','fullstack.replace']})) as unknown as Summary[]
  const all=inspectSlots90(draft,installed)
  expect(all.full).toBe(true)
  expect(all.slots.find(s=>s.place==='home')).toMatchObject({count:24,overlap:true})
  const own=inspectSlots90(draft,[{...installed[0],extensionId:draft.id},{...installed[1],enabled:false}])
  expect(own.update).toBe(true)
  expect(own.full).toBe(false)
  expect(own.slots.every(row=>!row.count&&!row.overlap)).toBe(true)
})

it('labels conditional writes, cursor pages, revision reads and aggregates without a missing table',()=>{
  const text=describeOperations90({name:'metrics',scope:'personal',trigger:'api',operations:[
    {op:'expect',revision:{arg:0}},{op:'revision'},{op:'page',table:'scores',limit:12,after:''},
    {op:'aggregate',table:'scores',column:'points',fn:'avg'}]},false)
  expect(text).toContain('Write only if revision matches')
  expect(text).toContain('Read personal data revision')
  expect(text).toContain('Page, up to 12 rows')
  expect(text).toContain('scores.points · average')
  expect(text).not.toContain('undefined')
})

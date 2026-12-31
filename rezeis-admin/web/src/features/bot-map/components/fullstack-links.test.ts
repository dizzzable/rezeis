import { expect, it } from 'vitest'
import { botScreens60 } from './fullstack-links'

it('hosts an app target under Settings and ignores URL overrides from a package', () => {
  const id = '883d2831-7fbe-41f2-bf52-668b0e789b64'
  const item = { id, generation: 7, name: { ru: 'Кубок', en: 'Cup' }, route: 'https://invalid.test' }
  expect(botScreens60([item])).toEqual([{ nameRu: 'Приложение · Кубок', nameEn: 'App · Cup', route: '/settings?app=' + id + '.7' }])
  expect(botScreens60([{ ...item, id: 'bad' }])).toEqual([])
  expect(botScreens60([{ ...item, generation: 0 }])).toEqual([])
})

it('keeps legacy entries and twenty-four approved apps while rejecting extra records', () => {
  const links=Array.from({length:28},(_,i)=>({id:'c8f24378-b517-4a46-801d-'+String(i).padStart(12,'0'),
    generation:1, name:{ru:'Тест',en:'Demo'}, ...(i>=4 && {catalog:true})}))
  const screens=botScreens60(links)
  expect(screens).toHaveLength(28)
  expect(screens[27].catalog).toBe(true)
  expect(botScreens60([...links,links[0]])).toEqual([])
})

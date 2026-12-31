import { expect, it } from 'vitest'
import { botScreens60 } from './fullstack-links'

it('hosts an app target under Settings and ignores URL overrides from a package', () => {
  const id = '883d2831-7fbe-41f2-bf52-668b0e789b64'
  const item = { id, generation: 7, name: { ru: 'Кубок', en: 'Cup' }, route: 'https://invalid.test' }
  expect(botScreens60([item])).toEqual([{ nameRu: 'Приложение · Кубок', nameEn: 'App · Cup', route: '/settings?app=' + id + '.7' }])
  expect(botScreens60([{ ...item, id: 'bad' }])).toEqual([])
  expect(botScreens60([{ ...item, generation: 0 }])).toEqual([])
})

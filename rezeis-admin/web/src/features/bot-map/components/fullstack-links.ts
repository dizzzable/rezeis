import { z } from 'zod'

const apps60 = z.array(z.object({
  id: z.uuid(), generation: z.int().positive(),
  name: z.strictObject({ ru: z.string().max(128), en: z.string().max(128) }),
})).max(4)
export function botScreens60(raw: unknown) {
  return (apps60.safeParse(raw).data ?? []).map(app => ({
    route: '/settings?app=' + app.id + '.' + app.generation,
    nameRu: 'Приложение · ' + app.name.ru, nameEn: 'App · ' + app.name.en,
  }))
}

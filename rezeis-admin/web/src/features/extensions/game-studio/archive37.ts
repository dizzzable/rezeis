import { strToU8, zipSync } from 'fflate'
import { z } from 'zod'
import { business35, businessGrants35 } from '../business35'
import { type Studio37, studio37 } from '../studio37'
import { scoreProgram, victoryProgram } from './programs'

const title = z.string().trim().min(1).max(64).regex(/^[^\p{Cc}\u202a-\u202e\u2066-\u2069]+$/u)
  .refine(text => !/[\uD800-\uDFFF]/u.test(text))
export const metadata37 = z.strictObject({
  id: z.string().max(96).regex(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*){2,5}$/),
  publisher: z.string().max(48).regex(/^[a-z][a-z0-9-]*$/),
  version: z.string().regex(/^(0|[1-9]\d{0,5})(\.(0|[1-9]\d{0,5})){2}$/),
  name: z.strictObject({ ru: title, en: title }),
  points: z.int().min(0).max(1000000),
  codes: z.record(z.string().regex(/^(?:[1-9]|1[0-6])$/), z.int().min(1).max(365)),
})
export type PackageOptions = z.infer<typeof metadata37>

export function archive37(draft: Studio37, raw: PackageOptions) {
  const studio = studio37.parse(draft)
  const { id, publisher, version, name, points, codes } = metadata37.parse(raw)
  const label = (ru: string, en: string) => ({ ru, en })
  const rewards = points ? [{ kind: 'points.credit', amount: points,
    label: label('Победа в серии', 'Round won') }] : []
  const tournament = studio.tournament
  // Map author-entered reward IDs to compact positions. Unused rewards cannot add grants.
  if (tournament) {
    const ids = [...new Set(tournament.prizes)]
    const first = rewards.length + 1
    for (const key of ids) {
      const amount = codes[String(key)]
      if (!amount) throw Error('Missing tournament prize')
      rewards.push({ kind: 'promocode.issue', amount,
        label: label('Промокод на продление, дней · ' + amount, 'Extension code, days · ' + amount) })
    }
    tournament.prizes = tournament.prizes.map(key => first + ids.indexOf(key))
  }
  const business = business35.parse({
    studio, schema: 1, leaderboard: true, events: [], readSubscription: false, readUser: false,
    moves: [label('Серия завершена', 'Round finished'),label('Победа', 'Victory')].map(label => ({ label, cost: 0 })),
    rewards,
  })
  const permissions = ['ui.cabinet.profile','run.module.compute',...businessGrants35(business)]
  const manifest = { manifestVersion: 1, apiVersion: '3.7', type: 'module', kind: 'game',
    id, publisher, version, name, permissions }
  const message = points ? label('Достигните цели серии. Награда в баллах · ' + points,
    'Reach the round goal. Reward in points · ' + points) :
    label('Выберите поле и установите личный рекорд.', 'Pick a scene and set a personal best.')
  const action = label('Сыграть', 'Play')
  const ui = { component:'compute', slots:['cabinet.profile'], defaults:{tone:'info',message},
    compute: { modules:['modules/arcade.wasm'], action, parameters:[],
      inputs:[{label:action,min:1,max:2,initial:1}],
      outputs:[label('Счёт','Score'),label('Серии','Rounds'),label('Рекорд','Best'),label('Приз','Reward')].map(label=>({label})),
    }, business }
  const bytes = zipSync({
    'manifest.json': strToU8(JSON.stringify(manifest)), 'ui.json': strToU8(JSON.stringify(ui)),
    'modules/arcade.wasm': Uint8Array.from(atob(points ? victoryProgram : scoreProgram), char => char.charCodeAt(0)),
  }, { level: 0, mtime: new Date(2000,0,1) })
  return { bytes, filename: id + '-' + version + '.rzx', permissions }
}

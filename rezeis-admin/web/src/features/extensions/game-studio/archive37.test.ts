import { describe, it, expect } from 'vitest'
import { unzipSync, strFromU8 } from 'fflate'
import { archive37, type PackageOptions } from './archive37'
import { starter } from './model'
import { business35 } from '../business35'

const base: PackageOptions = {
  id: 'org.example.draft', publisher: 'local', name: { ru:'Аркада', en:'Arcade' },
  version: '1.0.0', points: 0, codes: {},
}
describe('visual Game Studio package', () => {
  it('creates a score-only package without financial grants by default', () => {
    const config = { ...starter(), tournament: undefined }
    const pack = archive37(config, base)
    expect(pack.bytes).toEqual(archive37(config,base).bytes)
    expect(pack.permissions.sort()).toEqual(['game.canvas','game.leaderboard','game.state','game.studio','run.module.compute','ui.cabinet.profile'])
    const files = unzipSync(pack.bytes)
    expect(Object.keys(files)).toEqual(['manifest.json','ui.json','modules/arcade.wasm'])
    expect(JSON.parse(strFromU8(files['manifest.json'])).apiVersion).toBe('3.7')
    expect(JSON.parse(strFromU8(files['ui.json'])).business.rewards).toEqual([])
  })
  it('never promotes unused rewards and keeps original tournament indexes in the editor', () => {
    const config = starter()
    config.tournament = { days:3, scoring:'sum', prizes:[16,4,4] }
    expect(() => archive37(config,base)).toThrow()
    const pack = archive37(config, { ...base, points: 5, codes: {16:7,4:2,2:15} })
    const files = unzipSync(pack.bytes)
    const game = business35.parse(JSON.parse(strFromU8(files['ui.json'])).business)
    expect(game.rewards.map(r=>r.amount)).toEqual([5,7,2])
    expect(game.studio?.tournament?.prizes).toEqual([2,3,3])
    expect(config.tournament.prizes).toEqual([16,4,4])
    expect(pack.permissions).toContain('points.credit')
    expect(pack.permissions).toContain('promocode.issue')
    expect(pack.permissions).not.toContain('scheduler.run')
    for (const change of [{ publisher: '../test' }, { id: 'a/b' }, { version: 'unstable' }, { points: -1 }, { points: 1000001 }]) {
      expect(() => archive37(config, { ...base, codes:{16:1,4:1}, ...change })).toThrow()
    }
  })
})

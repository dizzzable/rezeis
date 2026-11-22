import { describe, expect, it } from 'vitest'

import { toSecondPartPayload } from './plan-form-schema'

describe('the second part in the plan editor', () => {
  it('sends no second part when it is switched off', () => {
    expect(toSecondPartPayload(null)).toBeNull()
  })

  it('sends the squads, the limit in GB and the labels the operator typed', () => {
    expect(
      toSecondPartPayload({
        internalSquads: ['squad-bypass', 'squad-bypass', ' '],
        trafficLimitGB: ' 100 ',
        primaryLabel: ' Обычные ',
        serverLabel: 'Обход',
        shownInApp: 'secondary',
      }),
    ).toEqual({
      internalSquads: ['squad-bypass'],
      trafficLimit: 100,
      primaryLabel: 'Обычные',
      serverLabel: 'Обход',
      shownInApp: 'secondary',
    })
  })

  it('reads an empty or zero limit as unlimited', () => {
    const draft = { internalSquads: ['s'], primaryLabel: 'A', serverLabel: 'B', shownInApp: 'primary' as const }
    expect(toSecondPartPayload({ ...draft, trafficLimitGB: '' })?.trafficLimit).toBeNull()
    expect(toSecondPartPayload({ ...draft, trafficLimitGB: '0' })?.trafficLimit).toBeNull()
  })
})

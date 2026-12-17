import { describe, it, expect } from 'vitest'
import { makeRound, odds } from './contest-round'
import type { StageData } from './contests-api'

describe('Draw replay', () => {
  const data: StageData = {
    drawn: true,
    total: 100,
    rows: [
      { first: 1, name: 'A', tickets: 94, place: null, winningTicket: null },
      { first: 95, name: 'B', tickets: 5, place: 2, winningTicket: 98 },
      { first: 100, name: 'C', tickets: 1, place: 1, winningTicket: 100 },
    ],
  }
  it('pins the same serial to the wheel and reel and removes every ticket of the previous winner', () => {
    for (const [place, number, total] of [
      [1, 100, 100],
      [2, 98, 99],
    ]) {
      const r = makeRound(data, place, 'Guest', 'Other')
      expect(r.reel[r.distance + 3].number).toBe(number)
      expect(r.total).toBe(total)
      expect(r.degrees).toBeCloseTo(((number - 0.5) / total) * 360)
      expect(r.reel[r.distance + 3].row).toBe(r.winner)
      expect(r.rows).toHaveLength(4 - place)
    }
  })
  it('bounds drawing work with very large ticket counts and does not round a small chance down to zero', () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({
      first: i * 1000000 + 1,
      tickets: 1000000,
      name: null,
      place: null,
      winningTicket: null,
    }))
    const r = makeRound({ drawn: false, total: 2e8, rows }, 1, 'Guest', 'Other')
    expect(r.reel.length).toBeLessThan(40)
    expect(r.sectors.reduce((n, r) => n + r.tickets, 0)).toEqual(r.total)
    expect(r.sectors.length).toBeLessThan(14)
    expect(odds(1, r.total)).toBe('<0.01%')
    expect(makeRound({ ...data, rows: [] }, 1, '', '').reel).toEqual([])
  })
})

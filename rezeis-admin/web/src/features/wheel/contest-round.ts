import type { StageData, StageRow } from './contests-api'

export const colors = [
  '#a7a2ff',
  '#7dc3ff',
  '#7cebd2',
  '#bee88a',
  '#ffad89',
  '#ff98b5',
  '#dc9afb',
  '#ffdc75',
  '#88daff',
  '#d6e5fa',
  '#c8bcff',
]
export function odds(tickets: number, total: number) {
  const ratio = total ? (tickets / total) * 100 : 0
  if (ratio > 0 && ratio < 0.01) return '<0.01%'
  if (tickets < total && ratio > 99.99) return '>99.99%'
  return Number(ratio.toFixed(2)) + '%'
}

export type Runner = StageRow & { color: string; label: string }
export function makeRound(data: StageData, place: number, fallback: string, others: string) {
  const ranked = data.rows.filter((row) => row.tickets > 0).sort((a, b) => b.tickets - a.tickets || a.first - b.first)
  const occurrences = new Map<string, number>()
  for (const row of ranked) if (row.name) occurrences.set(row.name, (occurrences.get(row.name) ?? 0) + 1)
  const rows = ranked
    .map((r, i) => ({
      ...r,
      color: colors[i % colors.length],
      label: !r.name ? fallback + ' ' + (i + 1) : occurrences.get(r.name) === 1 ? r.name : r.name + ' · ' + (i + 1),
    }))
    .filter((r) => r.place === null || r.place >= place)
  const winner = rows.find((row) => row.place === place)
  const total = rows.reduce((n, r) => n + r.tickets, 0)
  let prefix = 0
  const ends = rows.map((r) => (prefix += r.tickets))
  const sectors = rows.slice(0, colors.length)
  if (rows.length > colors.length)
    sectors.push({
      tickets: total - ends[colors.length - 1],
      label: others,
      color: '#a3b3cd',
      name: null,
      first: 0,
      place: null,
      winningTicket: null,
    })
  const hit = rows.findIndex((r) => r === winner)
  const offset =
    winner && winner.winningTicket !== null
      ? winner.winningTicket - winner.first
      : Math.floor((winner?.tickets ?? 0) / 2)
  const landing = (ends[hit - 1] ?? 0) + offset
  const degrees = total ? (360 * (landing + 0.5)) / total : 0
  // A bounded reel samples the remaining serial ranges. It never allocates one item per ticket.
  const ticketAt = (position: number) => {
    let lo = 0,
      hi = ends.length - 1
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (position < ends[mid]) hi = mid
      else lo = mid + 1
    }
    const row = rows[lo]
    return { row, number: row.first + position - (ends[lo - 1] ?? 0) }
  }
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))
  let step = Math.max(1, Math.floor(total * 0.381966))
  while (gcd(step, total) !== 1) step++
  const distance = 23
  const reel = total
    ? Array.from({ length: distance + 7 }, (_, i) => {
        const delta = i - 3 - distance
        return ticketAt((((landing + delta * step) % total) + total) % total)
      })
    : []
  return { rows, winner, sectors, total, degrees, reel, distance }
}
export type Round = ReturnType<typeof makeRound>

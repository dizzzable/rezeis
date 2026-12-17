import { BadRequestException } from '@nestjs/common';

export type ReplayOptions = {
  autoplay: boolean;
  repeat: boolean;
  audience: 'ENTRANTS' | 'ALL';
  showTickets: boolean;
  showChances: boolean;
};

// Null means no replay. Defaults for older contests must never broaden their audience.
export function readReplay(value: unknown): ReplayOptions | null {
  if (value == null) return null;
  const { autoplay, repeat, audience, showTickets, showChances } = value as ReplayOptions;
  if (typeof autoplay !== 'boolean' || typeof repeat !== 'boolean' ||
      (audience !== 'ALL' && audience !== 'ENTRANTS') ||
      typeof showTickets !== 'boolean' || typeof showChances !== 'boolean') {
    throw new BadRequestException('INVALID_CONTEST_REPLAY');
  }
  return { autoplay, repeat, audience, showTickets, showChances };
}

export type ReplayFrame = {
  color: number;
  serial?: number;
  reel?: number[];
  chance?: number;
  sectors?: { fraction: number; color: number }[];
  landing?: number;
};

// Project the already drawn serials onto the same sorted ranges as the admin stage.
// Only anonymous geometry is persisted. Cost scales with people and places, never tickets.
export function replayFrames(
  options: ReplayOptions,
  balances: ReadonlyMap<string, number>,
  winners: readonly { userId: string }[],
  serials: readonly number[],
): ReplayFrame[] {
  let total = 0;
  const rows = [...balances.keys()].sort().flatMap(userId => {
    const tickets = balances.get(userId) ?? 0;
    if (tickets < 1) return [];
    const first = total + 1;
    total += tickets;
    return [{ userId, first, tickets, color: 0 }];
  }).sort((a,b) => b.tickets - a.tickets || a.first - b.first);
  rows.forEach((row,i) => { row.color = i % 11; });
  const gcd = (a: number,b: number): number => b === 0 ? a : gcd(b,a % b);
  return winners.map(({ userId }, index) => {
    const hit = rows.findIndex(row => row.userId === userId);
    const winner = rows[hit]!;
    const serial = serials[index]!;
    if (!winner || !(serial >= winner.first && serial < winner.first + winner.tickets)) {
      throw new Error('CONTEST_REPLAY_SERIAL_MISMATCH');
    }
    const frame: ReplayFrame = { color: winner.color };
    let end = 0;
    const ends = rows.map(row => (end += row.tickets));
    const at = (ends[hit-1] ?? 0) + serial - winner.first;
    if (options.showChances) {
      frame.chance = winner.tickets / total;
      frame.landing = (at + .5) / total;
      frame.sectors = rows.slice(0,11).map(row => ({ fraction: row.tickets / total, color: row.color }));
      if (rows.length > 11) frame.sectors.push({ fraction: (total - ends[10]!) / total, color: 11 });
    }
    if (options.showTickets) {
      frame.serial = serial;
      let step = Math.max(1, Math.floor(total * .381966));
      while (gcd(step,total) !== 1) step++;
      frame.reel = Array.from({length:30},(_,i) => {
        const pos = ((at + (i-26)*step) % total + total) % total;
        let lo=0, hi=rows.length-1;
        while(lo<hi){
          const mid=(lo+hi)>>1;
          if(pos<ends[mid]!)hi=mid;
          else lo=mid+1;
        }
        return rows[lo]!.first + pos - (ends[lo-1] ?? 0);
      });
    }
    total -= winner.tickets;
    rows.splice(hit,1);
    return frame;
  });
}

import { BadRequestException } from '@nestjs/common';

/**
 * An adjacent page is anchored to values, so deleting the anchor or inserting
 * newer rows between reads does not shift the boundary. Direct links still
 * use offset. Always count against the original filters, never this boundary.
 */
export function listWindow(cursor: string | undefined, offset: number) {
  if (!cursor) return { boundary: undefined, skip: offset, direction: 'desc' as const };
  const invalid = () => new BadRequestException('Invalid page cursor');
  const match = /^(next|prev)\|([^|]{24})\|([^\p{Cc}]{1,128})$/u.exec(cursor);
  if (!match || offset !== 0) throw invalid();

  const [, direction, iso, id] = match;
  const anchor = new Date(iso);
  if (!Number.isFinite(anchor.valueOf()) || anchor.toISOString() !== iso) throw invalid();
  const next = direction === 'next';
  // The inclusive time bound lets PostgreSQL seek on the existing created_at
  // index. Strict comparison on the pair handles identical millisecond stamps.
  const boundary = next
    ? { createdAt: { lte: anchor }, OR: [{ createdAt: { lt: anchor } }, { id: { lt: id } }] }
    : { createdAt: { gte: anchor }, OR: [{ createdAt: { gt: anchor } }, { id: { gt: id } }] };
  return { boundary, skip: 0, direction: next ? 'desc' as const : 'asc' as const };
}

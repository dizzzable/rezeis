import { ConflictException, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';

import type { BrandingSettingsInterface } from '../interfaces/branding-settings.interface';
import { readStoredBranding } from './branding-settings.util';

const LIMIT = 12;
const BYTE_LIMIT = 24 * 1024 * 1024;

type Store = Pick<Prisma.TransactionClient, 'brandingRevision'>;

// Store only the resolved cabinet settings, never raw Settings, admin identity,
// profile naming policy or the internal update input.
function editable(value: BrandingSettingsInterface) {
  const {
    adminPanelName: _panel,
    adminLogoUrl: _logo,
    adminPwaIconUrl: _icon,
    profileNaming: _naming,
    ...cabinet
  } = value;
  return cabinet;
}

// jsonb roundtrips can reorder object keys, but never arrays of slots/rules.
export function brandingRevision(value: BrandingSettingsInterface): string {
  const json = JSON.stringify(editable(value), (_key: string, v: unknown): unknown => {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
    return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  });
  return createHash('sha256').update(json).digest('hex');
}

// Called under the singleton SELECT FOR UPDATE, in the same transaction
// as the write and audit record. Older clients may omit the condition.
export async function archiveBranding(
  tx: Store,
  prior: unknown,
  fields: readonly string[],
  expected?: string,
): Promise<void> {
  const previous = readStoredBranding(prior);
  if (expected !== undefined && expected !== brandingRevision(previous)) {
    throw new ConflictException('branding_revision_changed');
  }
  const snapshot = editable(previous);
  const changed = fields.filter((field) => Object.prototype.hasOwnProperty.call(snapshot, field));
  if (!changed.length) return;
  const json = JSON.stringify(snapshot);
  const byteSize = Buffer.byteLength(json);
  await tx.brandingRevision.create({
    data: { snapshot: JSON.parse(json) as Prisma.InputJsonValue, byteSize, fields: changed },
    select: { id: true },
  });
  const retained = await tx.brandingRevision.findMany({
    orderBy: { id: 'desc' },
    select: { id: true, byteSize: true },
    take: LIMIT + 1,
  });
  let bytes = 0;
  for (const [i, row] of retained.entries()) {
    bytes += row.byteSize;
    if (i >= LIMIT || (i > 0 && bytes > BYTE_LIMIT)) {
      await tx.brandingRevision.deleteMany({ where: { id: { lte: row.id } } });
      break;
    }
  }
}

export function listBrandingRevisions(db: Store) {
  return db.brandingRevision.findMany({
    orderBy: { id: 'desc' },
    select: { id: true, createdAt: true, fields: true },
    take: LIMIT,
  });
}

export async function loadBrandingRevision(db: Store, id: number) {
  if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) throw new NotFoundException();
  const entry = await db.brandingRevision.findUnique({
    where: { id },
    select: { snapshot: true },
  });
  if (!entry) throw new NotFoundException();
  return editable(readStoredBranding(entry.snapshot));
}

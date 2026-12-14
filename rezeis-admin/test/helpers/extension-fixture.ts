import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { zipSync } from 'fflate';

const example = join(__dirname, '../../../extension-kit/examples/service-status');

export function noticeArchive(
  id = 'org.example.service-status',
  version = '1.0.0',
  slots = ['admin.dashboard'],
  permissions = slots.map(place => `ui.${place}`),
  blocks?: unknown,
  page?: unknown,
  pointsGoal?: unknown,
  actions?: unknown,
): Buffer {
  const source = (name: string) => JSON.parse(readFileSync(join(example, name), 'utf8'));
  const manifest = { ...source('manifest.json'), id, version, permissions };
  const ui = { ...source('ui.json'), slots, blocks, page, pointsGoal, actions };
  return Buffer.from(zipSync({
    'manifest.json': Buffer.from(JSON.stringify(manifest)),
    'ui.json': Buffer.from(JSON.stringify(ui)),
  }, { level: 0, mtime: new Date(2000, 0, 1) }));
}

export function runtimeArchive(
  exampleName: 'search-fix' | 'csv-header' | 'station-modes' | 'club-settings' | 'signal-station',
  id: string,
  change: { manifest?: object; ui?: object } = {},
): Buffer {
  const file = (name: string) => JSON.parse(readFileSync(join(example, '../', exampleName, name), 'utf8'));
  return Buffer.from(zipSync({
    'manifest.json': Buffer.from(JSON.stringify({ ...file('manifest.json'), id, ...change.manifest })),
    'ui.json': Buffer.from(JSON.stringify({ ...file('ui.json'), ...change.ui })),
  }, { level: 0, mtime: new Date(2000, 0, 1) }));
}

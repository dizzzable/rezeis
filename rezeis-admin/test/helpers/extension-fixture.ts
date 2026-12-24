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
  exampleName: 'studio-entry' | 'studio-calculator' | 'studio-club' | 'studio-home' | 'home-layout' | 'transaction-links' | 'club-tab' | 'adaptive-entry' | 'entry-layout' | 'renewal-guide' | 'partner-links' | 'withdrawal-links' | 'data-planner' | 'capacity-planner' | 'search-fix' | 'csv-header' | 'station-modes' | 'club-settings' | 'signal-station',
  id: string,
  change: { manifest?: object; ui?: object } = {},
): Buffer {
  const file = (name: string) => JSON.parse(readFileSync(join(example, '../', exampleName, name), 'utf8'));
  // The backend test job has no SDK dependencies. Compiled from the two bundled logic.wat files.
  const ui = file('ui.json');
  if (exampleName === 'data-planner') {
    ui.compute.wasm = 'AGFzbQEAAAABDgFgCX9/f39/f39/fwF/AwIBAAcLAQdjb21wdXRlAAAKKwEpAQF/IAEgAmwgA2wgBWxB39QDakHg1ANuIQkgAEUEfyAJBSAJIAZLCws=';
  }
  if (exampleName === 'capacity-planner') {
    ui.compute.wasm = 'AGFzbQEAAAABDgFgCX9/f39/f39/fwF/AwIBAAcLAQdjb21wdXRlAAAKLAEqAQF/IAEgAmxB4wBqQeQAbiEJIABFBH8gCQUgCSAFakEBayAFbiAGagsL';
  }
  return Buffer.from(zipSync({
    'manifest.json': Buffer.from(JSON.stringify({ ...file('manifest.json'), id, ...change.manifest })),
    'ui.json': Buffer.from(JSON.stringify({ ...ui, ...change.ui })),
  }, { level: 0, mtime: new Date(2000, 0, 1) }));
}

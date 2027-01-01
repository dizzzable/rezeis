import { z } from 'zod'
import type { Detail } from './extensions-api'

const hint = z.strictObject({
  id: z.uuid(), extensionId: z.string().min(1).max(128), currentVersion: z.string().min(1).max(80),
  generation: z.int().positive(),
})
export type Hint = z.infer<typeof hint>
export const hints = z.array(hint).max(28).refine(rows => new Set(rows.map(row => row.id)).size === rows.length)

// A hint can be stale. Require fresh verified code and grants from this exact
// installation before making the launch action available to the operator.
export function eligible60(row: Detail, selected: Hint) {
  const { manifest, ui } = row.current
  const bundle = ui.business
  return row.id === selected.id && row.extensionId === selected.extensionId && row.generation === selected.generation &&
    row.enabled && !row.autoDisabled && !row.removed && manifest.id === row.extensionId &&
    (manifest.apiVersion === '6.0' || ((manifest.apiVersion === '7.0' || manifest.apiVersion === '8.0' || manifest.apiVersion === '9.0') && row.grants.includes('catalog.launch'))) && row.currentVersion === selected.currentVersion &&
    manifest.version === row.currentVersion && row.grants.length === manifest.permissions.length &&
    manifest.permissions.every(p => row.grants.includes(p)) && row.grants.includes('runtime.admin') &&
    row.grants.includes('fullstack.ui') && !!bundle?.platform?.fullstack && bundle.runtime?.placements.includes('admin')
    ? bundle : null
}

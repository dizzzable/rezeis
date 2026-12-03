import { describe, expect, it } from 'vitest'

import { getCleanupSettingsFormKey } from './cleanup-settings-form-key'

const SETTINGS = {
  deleteEnabled: true,
  graceDays: 3,
  autopayGrace: true,
  autopayGraceMinutes: 120,
}

describe('getCleanupSettingsFormKey', () => {
  it('preserves edits across an unchanged background refetch', () => {
    expect(getCleanupSettingsFormKey(SETTINGS)).toBe(getCleanupSettingsFormKey({ ...SETTINGS }))
  })

  it('changes only for a changed cleanup policy', () => {
    expect(getCleanupSettingsFormKey(SETTINGS))
      .not.toBe(getCleanupSettingsFormKey({ ...SETTINGS, deleteEnabled: false }))
    expect(getCleanupSettingsFormKey(SETTINGS))
      .not.toBe(getCleanupSettingsFormKey({ ...SETTINGS, autopayGrace: false }))
  })
})

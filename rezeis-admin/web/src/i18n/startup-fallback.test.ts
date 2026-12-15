import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.doUnmock('@/i18n/ru')
  vi.doUnmock('@/i18n/en')
  vi.doUnmock('@/lib/locale-storage')
  vi.restoreAllMocks()
  vi.resetModules()
})

it.each(['ru', 'en'])('can show real strings if the initial %s dictionary fails', async locale => {
  vi.resetModules()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.doMock('@/lib/locale-storage', () => ({ getStoredLocale: () => locale }))
  const unavailable = () => { throw new Error('simulated chunk outage') }
  if (locale === 'ru') vi.doMock('@/i18n/ru', unavailable)
  else vi.doMock('@/i18n/en', unavailable)
  const { i18n, i18nReady } = await import('./i18n')
  await i18nReady
  expect(i18n.language).toBe(locale)
  expect(i18n.t('exportDropdown.trigger')).toBe(locale === 'ru' ? 'Export' : 'Экспорт')
})

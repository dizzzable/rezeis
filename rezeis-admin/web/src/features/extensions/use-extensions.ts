import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { isAxiosError } from 'axios'
import { toast } from 'sonner'
import { en } from '@/i18n/features/extensions.en'
import { ru } from '@/i18n/features/extensions.ru'
import { extensionsChanged } from './extension-sync'

export type Label = keyof typeof en.extensions

export function useLabels() {
  const { t, i18n } = useTranslation()
  const locale = i18n.language.startsWith('ru') ? 'ru' : 'en'
  // Dashboard links can open directly, before the extensions route loads its dictionary.
  function translated(key: Label, language: 'ru' | 'en') {
    const defaults = language === 'ru' ? ru.extensions : en.extensions
    return t(`extensions.${key}`, { lng: language, defaultValue: defaults[key] })
  }
  return { locale, text: (key: Label) => translated(key, locale), translated } as const
}

export function errorLabel(error: unknown): Label {
  if (!isAxiosError(error)) return 'failed'
  const response = error.response
  const code = response?.data?.code
  if (code === 'EXTENSION_INVALID') {
    const issue = response?.data?.issues?.[0]
    if (issue?.path === 'ui.json/compute/modules' && issue.message === 'LIMIT') return 'wasmPolicyError'
    switch (response?.data?.issues?.[0]?.message) {
      case 'ABI': return 'wasmAbiError'
      case 'PATH': return 'invalidPath'
      case 'ASSET': return 'assetRules'
      case 'REFERENCE': return 'invalidRef'
      case 'KIND': return 'invalidKind'
      case 'SIZE': return 'invalidPackageSize'
    }
  }
  if (code === 'EXTENSION_UPLOAD_BUSY' || response?.data?.message === 'EXTENSION_UPLOAD_BUSY') return 'uploadBusy'
  if (code === 'EXTENSION_RECOVERY') return 'recoveryActive'
  if (code === 'EXTENSION_LAYOUT_OCCUPIED') return 'homeOccupied'
  if (code === 'EXTENSION_ENTRY_OCCUPIED') return 'entryOccupied'
  if (code === 'EXTENSION_PANEL_VERSION') return 'incompatible'
  if (code === 'EXTENSION_FIX_OCCUPIED') return 'occupied'
  if (code === 'EXTENSION_DISABLE_FIRST') return 'fixUpdate'
  if (code === 'EXTENSION_SETTINGS') return 'settingsMismatch'
  if (code === 'EXTENSION_KIND') return 'kindError'
  if (code === 'EXTENSION_UNSUPPORTED') return 'unsupported'
  if (code === 'EXTENSION_REVIEW_EXPIRED') return 'expired'
  if (code === 'EXTENSION_LIMIT') return 'limited'
  if (code === 'EXTENSION_GRANTS_REQUIRED' || response?.data?.issues?.[0]?.message === 'GRANTS') return 'grantError'
  switch (response?.status) {
    case 403: case 404: return 'denied'
    case 413: return 'policyExceeded'
    case 409: return 'conflict'
    case 400: case 422: return 'invalid'
    default: return 'failed'
  }
}

export function useWrite(onSaved: (id: string) => void, onError: (error: unknown) => void) {
  const client = useQueryClient()
  const { text } = useLabels()
  return useMutation({
    mutationFn: (send: () => Promise<{ id: string; generation: number }>) => send(),
    // Repeat the same request ID only if the response was lost.
    retry: (count, error) => count === 0 && isAxiosError(error) && !error.response,
    gcTime: 0,
    onError: error => {
      onError(error)
      // The write may have committed even if the receipt was lost.
      if (isAxiosError(error) && (!error.response || error.response.status === 409)) {
        void extensionsChanged(client)
      }
    },
    onSuccess: async ({ id }) => {
      await extensionsChanged(client)
      toast.success(text('saved'))
      onSaved(id)
    },
  })
}

export function useOperationsWords() {
  const { t, i18n } = useTranslation()
  const ru = i18n.language.startsWith('ru')
  return (key:string, russian:string, english:string) =>
    t('extensions.operations.' + key, { defaultValue: ru ? russian : english })
}

import { useTranslation } from 'react-i18next'

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

import { BrandingAssetField } from './branding-asset-field'
import { authBackgroundFromUrl, type BrandingAuthBackgroundDraft } from './branding-form-schema'

export function AuthBackgroundSection({
  value,
  onChange,
  upload,
}: {
  readonly value: BrandingAuthBackgroundDraft
  readonly onChange: (next: BrandingAuthBackgroundDraft) => void
  readonly upload: (file: File) => Promise<string>
}) {
  const { t } = useTranslation()
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {t('brandingPage.sections.authBackground.title', { defaultValue: 'Фон экранов входа' })}
        </CardTitle>
        <CardDescription>
          {t('brandingPage.sections.authBackground.description', {
            defaultValue:
              'Фото или клип за формами входа, регистрации и восстановления пароля в кабинете. Поверх ложится вуаль цвета фона, чтобы текст читался. Пусто — экраны остаются как были.',
          })}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <BrandingAssetField
          id="branding-auth-background"
          label={t('brandingPage.sections.authBackground.label', { defaultValue: 'Фото или клип' })}
          hint={t('brandingPage.sections.authBackground.hint', {
            defaultValue:
              'PNG, JPEG, WebP до 8 МБ или MP4, WebM до 100 МБ. Клип играет без звука по кругу; что загружено, панель определяет по самому файлу.',
          })}
          accept="image/png,image/jpeg,image/webp,video/mp4,video/webm"
          value={value.url}
          onChange={(url) => onChange(authBackgroundFromUrl(url))}
          upload={upload}
          urlPlaceholder="https://…"
        >
          {value.url !== null ? (
            <div className="relative h-40 overflow-hidden rounded-lg border bg-muted" data-auth-background-preview={value.kind}>
              {value.kind === 'video' ? (
                <video src={value.url} muted loop autoPlay playsInline className="h-full w-full object-cover" />
              ) : (
                <img src={value.url} alt="" className="h-full w-full object-cover" />
              )}
            </div>
          ) : null}
        </BrandingAssetField>
      </CardContent>
    </Card>
  )
}

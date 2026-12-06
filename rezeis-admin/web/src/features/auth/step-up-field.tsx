import type { JSX } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'

import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { getTwoFactorStatus } from '@/features/two-factor/two-factor-api'

/**
 * Which credential the CURRENT admin must present to confirm a sensitive
 * action.
 *
 * Mirrors `AdminStepUpService` on the server: the factor is chosen from the
 * account, never by the client — a TOTP/recovery code when the admin has 2FA
 * on, the current password when they do not. The status query is the same
 * `['admin-2fa-status']` entry the security page uses, so it is usually already
 * cached.
 */
export type StepUpFactor = 'totp' | 'password'

export function useStepUpFactor(): StepUpFactor {
  const { data } = useQuery({
    queryKey: ['admin-2fa-status'],
    queryFn: getTwoFactorStatus,
    staleTime: 60_000,
  })
  return data?.enabled === true ? 'totp' : 'password'
}

/**
 * The specific refusal for a step-up credential that was supplied and was wrong
 * (`StepUpGuard` answers 401 `reauth_failed` with the factor it checked), or
 * `null` for any other error so the caller keeps its own wording. Shared by
 * every step-up-gated action: «Неверный пароль» / «Неверный код 2FA».
 */
export function stepUpRefusalMessage(error: unknown, t: TFunction): string | null {
  const body = (error as { response?: { data?: unknown } } | null)?.response?.data
  if (typeof body !== 'object' || body === null) return null
  const { code, factor } = body as { code?: unknown; factor?: unknown }
  if (code !== 'reauth_failed') return null
  return factor === 'totp'
    ? t('auth.stepUp.wrongCode', { defaultValue: 'Неверный код 2FA' })
    : t('auth.stepUp.wrongPassword', { defaultValue: 'Неверный пароль' })
}

/**
 * The confirmation input shared by every step-up-gated dialog.
 *
 * Drawn from `factor` rather than from a guess, because the wrong field is a
 * guaranteed 401 on submit. `autoComplete="one-time-code"` when a TOTP code is
 * expected is what lets password managers and iOS fill it; the password branch
 * deliberately does not claim `current-password` — it is not a sign-in field,
 * and an autofill here would offer the wrong entry.
 */
export function StepUpField({
  factor,
  value,
  onChange,
  id = 'step-up-confirm',
}: {
  readonly factor: StepUpFactor
  readonly value: string
  readonly onChange: (value: string) => void
  readonly id?: string
}): JSX.Element {
  const { t } = useTranslation()
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>
        {factor === 'totp' ? t('auth.stepUp.totpLabel') : t('auth.stepUp.passwordLabel')}
      </Label>
      <Input
        id={id}
        type={factor === 'totp' ? 'text' : 'password'}
        inputMode={factor === 'totp' ? 'numeric' : undefined}
        autoComplete={factor === 'totp' ? 'one-time-code' : 'off'}
        maxLength={factor === 'totp' ? 20 : 200}
        value={value}
        onChange={(event): void => onChange(event.target.value)}
      />
      <p className="text-xs text-muted-foreground">
        {factor === 'totp' ? t('auth.stepUp.totpHint') : t('auth.stepUp.passwordHint')}
      </p>
    </div>
  )
}

import { useQuery } from '@tanstack/react-query'
import type { TFunction } from 'i18next'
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

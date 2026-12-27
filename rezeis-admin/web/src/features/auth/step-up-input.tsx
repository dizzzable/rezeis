import type { JSX } from 'react'
import { useTranslation } from 'react-i18next'

import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { type StepUpFactor } from './step-up'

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

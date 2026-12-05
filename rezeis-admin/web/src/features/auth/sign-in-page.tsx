import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { consumeReturnTo } from '@/lib/return-to'
import { useTranslation } from 'react-i18next'
import { useQuery, useMutation } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Loader2 } from 'lucide-react'

import { getErrorMessage } from '@/lib/http-errors'
import { translateServerMessage, translateTransportFailure } from '@/lib/translate-error'
import { RezeisLogo } from '@/components/branding/rezeis-logo'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { SplitText } from '@/components/effects/SplitText'
import { useWarmAdminShellOnIntent, warmAdminShellAfterSubmit } from '@/app/admin-shell-loader'

import { useAuth } from './auth-provider'
import { getAuthStatus, loginApi, registerApi } from './auth-api'
import { OAuthButtons } from './oauth-buttons'

// ── Schemas (returned from a hook so error messages can be localized) ──────

function useLoginSchema() {
  const { t } = useTranslation()
  return z.object({
    username: z.string().min(1, t('signInPage.login.usernameRequired')),
    password: z.string().min(1, t('signInPage.login.passwordRequired')),
  })
}

function useRegisterSchema() {
  const { t } = useTranslation()
  return z
    .object({
      username: z.string().min(3, t('signInPage.register.usernameMin')).max(64),
      password: z.string().min(10, t('signInPage.register.passwordMin')).max(128),
      confirmPassword: z.string(),
    })
    .refine((data) => data.password === data.confirmPassword, {
      message: t('signInPage.register.confirmMismatch'),
      path: ['confirmPassword'],
    })
}

type LoginFormData = { username: string; password: string }
type RegisterFormData = { username: string; password: string; confirmPassword: string }

/**
 * autoFocus is a desktop nicety: on touch devices (iOS in particular) it
 * raises the software keyboard over the just-rendered card and scroll-jumps
 * the page before the operator has even seen it. Gate it on a fine pointer
 * so desktop keeps the type-immediately behavior and phones stay calm.
 */
function useAutoFocusOnFinePointer(): boolean {
  return useMemo(
    () =>
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: fine)').matches,
    [],
  )
}

// ── Page ─────────────────────────────────────────────────────────────────────

export default function SignInPage() {
  const { data: status, isLoading: statusLoading } = useQuery({
    queryKey: ['auth-status'],
    queryFn: getAuthStatus,
    retry: 2,
    staleTime: 30_000,
  })

  if (statusLoading) {
    return (
      <PageShell>
        <Skeleton className="h-80 w-full max-w-md" />
      </PageShell>
    )
  }

  const needsRegister = status?.hasAdmins === false

  return (
    <PageShell>
      {needsRegister ? <RegisterForm /> : <LoginForm />}
    </PageShell>
  )
}

// ── Layout Shell ─────────────────────────────────────────────────────────────

function PageShell({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation()
  return (
    // min-h-dvh (not -screen): 100vh on iOS is the LARGE viewport, so with
    // the address bar expanded the shell overflowed and centered content
    // sat low. dvh tracks the visible viewport. The safe-area paddings keep
    // the card off the notch/home-indicator (index.html ships
    // viewport-fit=cover + black-translucent, so content extends under
    // them by default).
    //
    // `data-auth-surface` scopes the `@media (pointer: coarse)` 16px form
    // floor in index.css to this shell. It is deliberately NOT panel-wide:
    // coarse pointer includes iPads, where forcing 16px with !important
    // clips the text out of the panel's h-7 inputs. Auth is where iOS's
    // zoom-on-focus actually costs something — it fires on the first field
    // an operator touches and never unwinds.
    <div className="relative min-h-dvh overflow-hidden bg-background" data-auth-surface>
      {/* Backdrop: the mark itself, oversized and barely there, under a soft
          light from the top edge. Static — nothing here animates or blurs. */}
      <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
        <div className="absolute inset-0 bg-[radial-gradient(70%_55%_at_50%_0%,color-mix(in_oklch,var(--foreground)_7%,transparent),transparent_70%)]" />
        <RezeisLogo className="absolute left-1/2 top-1/2 h-[150vmin] w-[150vmin] -translate-x-[18%] -translate-y-1/2 text-foreground/[0.03]" />
        <div className="rz-grain absolute inset-0 opacity-[0.25] dark:opacity-[0.16]" />
      </div>
      <div className="relative z-10 flex min-h-dvh items-center justify-center pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))]">
        <div className="w-full max-w-sm space-y-6">
          <div className="flex flex-col items-center gap-3">
            <div className="rz-blade flex h-14 w-14 items-center justify-center bg-primary text-primary-foreground [--rz-cut:12px]">
              <RezeisLogo className="h-9 w-9" alt={t('signInPage.appName')} />
            </div>
            <h1 className="text-xl font-semibold tracking-tight">
              <SplitText text={t('signInPage.appName')} />
            </h1>
          </div>
          {children}
        </div>
      </div>
    </div>
  )
}

// ── Login Form ───────────────────────────────────────────────────────────────

function LoginForm() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { login } = useAuth()
  const autoFocusField = useAutoFocusOnFinePointer()
  // The admin frame starts downloading on the operator's first sign of intent
  // here (a field, a button, an autofill), so it is ready when «Войти» lands.
  const warmShellOnIntent = useWarmAdminShellOnIntent()
  const [error, setError] = useState<string | null>(null)
  const [totpRequired, setTotpRequired] = useState(false)
  const [totpCode, setTotpCode] = useState('')
  const [pendingCredentials, setPendingCredentials] = useState<LoginFormData | null>(null)

  const loginSchema = useLoginSchema()
  const form = useForm<LoginFormData>({
    resolver: zodResolver(loginSchema),
    defaultValues: { username: '', password: '' },
  })

  const mutation = useMutation({
    mutationFn: loginApi,
    onSuccess: (data) => {
      login(data.accessToken)
      navigate(consumeReturnTo() ?? '/', { replace: true })
    },
    onError: (err: unknown) => {
      const responseData = (err as { response?: { data?: { code?: string; message?: unknown } } })
        .response?.data
      if (responseData?.code === 'totp_required') {
        setTotpRequired(true)
        setError(null)
        return
      }
      if (totpRequired) {
        // A backend that never answered is not a rejected code, and saying
        // "invalid code" here is the worse half of the misdirection the
        // password branch had: the operator's natural next move is to wait for
        // the authenticator to roll and type a fresh code, which fails exactly
        // as often, for as long as the backend stays down.
        //
        // A refusal that CARRIED a response is untouched by this rung -
        // `translateTransportFailure` answers null for anything holding a
        // `response` - so a genuinely rejected code still reads as one.
        setError(translateTransportFailure(t, err) ?? t('signInPage.totp.invalidCode'))
      } else {
        // The server's own sentence, localized through the one shared lookup
        // (`lib/translate-error.ts`), which both dictionaries have carried copy
        // for since they were written. A sentence with no entry keeps the
        // server's words rather than collapsing into the generic below: the
        // rate-limit refusal is the case that matters, and reporting it as
        // "wrong password" sends the operator off to retype credentials that
        // were never the problem. The generic is only for a response that said
        // nothing at all.
        //
        // Three rungs, and the ORDER is the whole safety property. The body
        // comes first, so a refusal that named a reason keeps saying it. The
        // transport copy comes second and only fires when there was no
        // response at all: "cannot reach the server" sends the operator to the
        // backend and its proxy, and showing it for a 502 that DID answer with
        // an empty body would send them to the wrong layer entirely. The
        // generic stays last, for a server that answered and said nothing.
        //
        // Without the middle rung a dead backend read as "sign-in failed",
        // which an operator can only act on by retyping a password that was
        // never wrong - at the one moment they are least calm, because the
        // panel will not let them in.
        setError(
          translateServerMessage(t, responseData?.message) ??
            translateTransportFailure(t, err) ??
            t('signInPage.login.genericError'),
        )
      }
    },
  })

  const onSubmit = (data: LoginFormData) => {
    setError(null)
    setPendingCredentials(data)
    mutation.mutate(data)
    // After `mutate`, so the login request leaves before the shell's.
    warmAdminShellAfterSubmit()
  }

  const onSubmitTotp = (event: React.FormEvent) => {
    event.preventDefault()
    if (!pendingCredentials) return
    setError(null)
    mutation.mutate({ ...pendingCredentials, totpCode: totpCode.trim() })
  }

  const cancelTotpStep = () => {
    setTotpRequired(false)
    setTotpCode('')
    setPendingCredentials(null)
    setError(null)
  }

  if (totpRequired) {
    return (
      <Card data-glass-card>
        <CardHeader className="text-center">
          <CardTitle>{t('signInPage.totp.title')}</CardTitle>
          <CardDescription>{t('signInPage.totp.subtitle')}</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={onSubmitTotp} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="totp">{t('signInPage.totp.codeLabel')}</Label>
              <Input
                id="totp"
                inputMode="numeric"
                autoComplete="one-time-code"
                // eslint-disable-next-line jsx-a11y/no-autofocus
                autoFocus={autoFocusField}
                maxLength={20}
                placeholder="123456"
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
              />
            </div>
            {error && <p className="text-sm text-destructive text-center">{error}</p>}
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                className="flex-1"
                onClick={cancelTotpStep}
                disabled={mutation.isPending}
              >
                {t('signInPage.totp.back')}
              </Button>
              <Button
                type="submit"
                className="flex-1"
                disabled={mutation.isPending || totpCode.trim().length === 0}
                data-glass-press
              >
                {mutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                {t('signInPage.totp.verify')}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card data-glass-card {...warmShellOnIntent}>
      <CardHeader className="text-center">
        <CardTitle>{t('signInPage.login.title')}</CardTitle>
        <CardDescription>{t('signInPage.login.subtitle')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="username">{t('signInPage.login.usernameLabel')}</Label>
            <Input
              id="username"
              autoComplete="username"
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus={autoFocusField}
              {...form.register('username')}
            />
            {form.formState.errors.username && (
              <p className="text-xs text-destructive">{form.formState.errors.username.message}</p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="password">{t('signInPage.login.passwordLabel')}</Label>
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              {...form.register('password')}
            />
            {form.formState.errors.password && (
              <p className="text-xs text-destructive">{form.formState.errors.password.message}</p>
            )}
          </div>

          {error && (
            <p className="text-sm text-destructive text-center">{error}</p>
          )}

          <Button type="submit" className="w-full" disabled={mutation.isPending} data-glass-press>
            {mutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t('signInPage.login.submit')}
          </Button>
        </form>

        <OAuthButtons />
      </CardContent>
    </Card>
  )
}

// ── Register Form ────────────────────────────────────────────────────────────

function RegisterForm() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { login } = useAuth()
  const autoFocusField = useAutoFocusOnFinePointer()
  const warmShellOnIntent = useWarmAdminShellOnIntent()
  const [error, setError] = useState<string | null>(null)

  const registerSchema = useRegisterSchema()
  const form = useForm<RegisterFormData>({
    resolver: zodResolver(registerSchema),
    defaultValues: { username: '', password: '', confirmPassword: '' },
  })

  const mutation = useMutation({
    mutationFn: registerApi,
    onSuccess: (data) => {
      login(data.accessToken)
      navigate(consumeReturnTo() ?? '/', { replace: true })
    },
    onError: (err) => {
      setError(getErrorMessage(err, t('signInPage.register.genericError')))
    },
  })

  const onSubmit = (data: RegisterFormData) => {
    setError(null)
    mutation.mutate({ username: data.username, password: data.password })
    warmAdminShellAfterSubmit()
  }

  return (
    <Card data-glass-card {...warmShellOnIntent}>
      <CardHeader className="text-center">
        <CardTitle>{t('signInPage.register.title')}</CardTitle>
        <CardDescription>{t('signInPage.register.subtitle')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="reg-username">{t('signInPage.register.usernameLabel')}</Label>
            <Input
              id="reg-username"
              autoComplete="username"
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus={autoFocusField}
              placeholder={t('signInPage.register.usernamePlaceholder')}
              {...form.register('username')}
            />
            {form.formState.errors.username && (
              <p className="text-xs text-destructive">{form.formState.errors.username.message}</p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="reg-password">{t('signInPage.register.passwordLabel')}</Label>
            <Input
              id="reg-password"
              type="password"
              autoComplete="new-password"
              placeholder={t('signInPage.register.passwordPlaceholder')}
              {...form.register('password')}
            />
            {form.formState.errors.password && (
              <p className="text-xs text-destructive">{form.formState.errors.password.message}</p>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="reg-confirm">{t('signInPage.register.confirmLabel')}</Label>
            <Input
              id="reg-confirm"
              type="password"
              autoComplete="new-password"
              {...form.register('confirmPassword')}
            />
            {form.formState.errors.confirmPassword && (
              <p className="text-xs text-destructive">{form.formState.errors.confirmPassword.message}</p>
            )}
          </div>

          {error && (
            <p className="text-sm text-destructive text-center">{error}</p>
          )}

          <Button type="submit" className="w-full" disabled={mutation.isPending} data-glass-press>
            {mutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {t('signInPage.register.submit')}
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}

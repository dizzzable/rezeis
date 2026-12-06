import { Suspense, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { zodResolver } from '@hookform/resolvers/zod'
import type { TFunction } from 'i18next'
import { AlertCircle, Network, Pencil, Plus, Shield, ShieldBan, ShieldCheck, Trash2, Webhook } from 'lucide-react'
import { useForm } from 'react-hook-form'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { z } from 'zod'

import { api } from '@/lib/api'
import { expectArray } from '@/lib/api-utils'
import { formatDateTime } from '@/lib/utils'
import { useTabSync } from '@/lib/use-tab-sync'
import { HUB_TABS } from '@/components/layout/admin-nav-config'
import { listRoles, roleDisplayName, type RbacRoleListItem } from '@/features/rbac'
import { StepUpField, stepUpRefusalMessage, useStepUpFactor } from '@/features/auth/step-up-field'
import { useAuth } from '@/features/auth/auth-provider'
import { getAdminSecurityPolicy } from '@/features/two-factor/two-factor-api'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { lazyWithChunkRecovery as lazy } from '@/lib/lazy-chunk'

const RolesTab = lazy(() => import('@/features/rbac/roles-page'))
const IpAllowlistTab = lazy(() => import('@/features/two-factor/admin-ip-allowlist-page'))
const WebhooksTab = lazy(() => import('@/features/webhooks/webhooks-page'))
const BlockedIpsTab = lazy(() => import('@/features/blocked-ips/blocked-ips-page'))
// Заблокированные личности переехали в «Пользователи»: они закрывают вход
// КЛИЕНТУ (регистрация через Telegram, веб и бота) и к доступу в панель
// отношения не имеют. На этой странице остаются списки, которые закрывают
// доступ в саму панель, — в том числе бывшему администратору.

const ALLOWED_TABS = HUB_TABS['/admins']
type AdminsTab = (typeof ALLOWED_TABS)[number]

// ─── Types ───────────────────────────────────────────────────────────────────

type AdminRole = 'DEV' | 'ADMIN'
const ROLES: readonly AdminRole[] = ['DEV', 'ADMIN'] as const

/** Select sentinel for "no custom RBAC role" (Radix Select needs a value). */
const NO_RBAC_ROLE = '__legacy__'

interface Admin {
  readonly id: string
  readonly username: string
  /** Optional address, used for OAuth auto-linking and the audit search. */
  readonly email: string | null
  readonly name: string | null
  readonly role: AdminRole
  readonly isActive: boolean
  readonly rbacRoleId: string | null
  readonly rbacRoleName: string | null
  readonly mustChangePassword: boolean
  readonly twoFactorEnabled: boolean
  readonly lastLoginAt: string | null
  readonly createdAt: string
  readonly updatedAt: string
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function roleBadgeVariant(role: AdminRole): 'default' | 'secondary' {
  return role === 'DEV' ? 'default' : 'secondary'
}

const ROLES_QUERY_KEY = ['admin', 'rbac', 'roles'] as const

/** Shared roles fetch for the RBAC-role selector in the create/edit dialogs. */
function useRolesList() {
  return useQuery({ queryKey: ROLES_QUERY_KEY, queryFn: listRoles })
}

/**
 * The access role in the list, named the way the role picker names it: a system
 * role in the page's language (`roleDisplayName`), anything else as stored.
 *
 * The list row carries only the stored `displayName` — English for the four
 * system roles, so a Russian owner read "Operator" here and «Оператор» in the
 * picker and on the Roles tab. The role itself comes from the roles list the
 * picker already loads; until it arrives, or for an operator who may not read
 * roles, the stored name is all there is and is shown as before.
 */
function accessRoleName(
  t: TFunction,
  admin: Pick<Admin, 'rbacRoleId' | 'rbacRoleName'>,
  roles: readonly RbacRoleListItem[] | undefined,
): string {
  const role = admin.rbacRoleId === null ? undefined : roles?.find((candidate) => candidate.id === admin.rbacRoleId)
  return role === undefined ? (admin.rbacRoleName ?? '') : roleDisplayName(t, role)
}

// ─── Schemas ─────────────────────────────────────────────────────────────────

const adminSchema = z.object({
  username: z
    .string()
    .min(3)
    .max(64)
    .regex(/^[A-Za-z0-9._-]+$/),
  password: z.string().min(10).max(128),
  role: z.enum(['DEV', 'ADMIN']),
  email: z.string().max(320).email().or(z.literal('')).optional(),
  name: z.string().max(120).optional(),
  rbacRoleId: z.string().optional(),
  mustChangePassword: z.boolean().optional(),
})
type AdminFormValues = z.infer<typeof adminSchema>

const editAdminSchema = z.object({
  password: z.string().min(10).max(128).optional().or(z.literal('')),
  role: z.enum(['DEV', 'ADMIN']).optional(),
  isActive: z.boolean().optional(),
  email: z.string().max(320).email().or(z.literal('')).optional(),
  name: z.string().max(120).optional(),
  rbacRoleId: z.string().optional(),
  mustChangePassword: z.boolean().optional(),
})
type EditAdminFormValues = z.infer<typeof editAdminSchema>

// ─── API helpers ─────────────────────────────────────────────────────────────

async function fetchAdmins(): Promise<readonly Admin[]> {
  return expectArray<Admin>((await api.get('/admin/admins')).data)
}

interface CreateAdminPayload {
  username: string
  password: string
  role: AdminRole
  email?: string | null
  name?: string
  rbacRoleId?: string | null
  mustChangePassword?: boolean
  confirmPassword?: string
  confirmCode?: string
}

interface UpdateAdminPayload {
  password?: string
  role?: AdminRole
  isActive?: boolean
  email?: string | null
  name?: string
  rbacRoleId?: string | null
  mustChangePassword?: boolean
  confirmPassword?: string
  confirmCode?: string
}

/**
 * The step-up credential of the ACTOR, spelled for the wire.
 *
 * One of the two fields is sent, never both: which one is the server's choice
 * (it picks from the account), and `useStepUpFactor` exists only so the dialog
 * renders the matching input.
 */
function stepUpCredential(
  factor: 'totp' | 'password',
  value: string,
): Pick<CreateAdminPayload, 'confirmCode' | 'confirmPassword'> {
  return factor === 'totp' ? { confirmCode: value } : { confirmPassword: value }
}

async function createAdmin(data: CreateAdminPayload): Promise<Admin> {
  return (await api.post<Admin>('/admin/admins', data, { submitsCredential: true })).data
}

async function updateAdmin({
  id,
  data,
}: {
  id: string
  data: UpdateAdminPayload
}): Promise<Admin> {
  return (await api.patch<Admin>(`/admin/admins/${id}`, data, { submitsCredential: true })).data
}

async function deleteAdmin({
  id,
  data,
}: {
  id: string
  data: Pick<CreateAdminPayload, 'confirmCode' | 'confirmPassword'>
}): Promise<void> {
  await api.delete(`/admin/admins/${id}`, { data, submitsCredential: true })
}

// ─── Create Admin Dialog ──────────────────────────────────────────────────────

function CreateAdminDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean
  readonly onOpenChange: (o: boolean) => void
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const rolesQuery = useRolesList()
  const stepUpFactor = useStepUpFactor()
  const [confirmValue, setConfirmValue] = useState('')
  // Read-only here: the hint exists so the operator is not surprised when the
  // new account is asked to enrol a second factor on its first sign-in.
  const { data: securityPolicy } = useQuery({
    queryKey: ['admin-security-policy'],
    queryFn: getAdminSecurityPolicy,
    staleTime: 60_000,
  })
  const form = useForm<AdminFormValues>({
    resolver: zodResolver(adminSchema),
    defaultValues: { username: '', password: '', role: 'ADMIN', email: '', name: '', rbacRoleId: NO_RBAC_ROLE, mustChangePassword: false },
  })

  const mutation = useMutation({
    mutationFn: createAdmin,
    onSuccess: () => {
      toast.success(t('adminsPage.toast.created'))
      void queryClient.invalidateQueries({ queryKey: ['admins'] })
      setConfirmValue('')
      onOpenChange(false)
      form.reset({ username: '', password: '', role: 'ADMIN', email: '', name: '', rbacRoleId: NO_RBAC_ROLE, mustChangePassword: false })
    },
    onError: (err: unknown) => {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response?.data?.message
      toast.error(stepUpRefusalMessage(err, t) ?? message ?? t('adminsPage.toast.createFailed'))
    },
  })

  function submit(values: AdminFormValues): void {
    if (confirmValue.trim().length === 0) {
      toast.error(t('auth.stepUp.required'))
      return
    }
    const email = values.email?.trim() ?? ''
    mutation.mutate({
      username: values.username,
      password: values.password,
      role: values.role,
      email: email.length > 0 ? email : null,
      name: values.name,
      rbacRoleId: values.rbacRoleId && values.rbacRoleId !== NO_RBAC_ROLE ? values.rbacRoleId : null,
      mustChangePassword: values.mustChangePassword ?? false,
      ...stepUpCredential(stepUpFactor, confirmValue),
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('adminsPage.create.title')}</DialogTitle>
          <DialogDescription>{t('adminsPage.create.description')}</DialogDescription>
        </DialogHeader>
        {securityPolicy?.requireTwoFactor ? (
          <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/40 dark:bg-amber-950/30 dark:text-amber-200">
            {t('adminsPage.fields.twoFactorPolicyHint')}
          </p>
        ) : null}
        <Form {...form}>
          <form onSubmit={form.handleSubmit(submit)} className="space-y-4">
            <FormField
              control={form.control}
              name="username"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('adminsPage.fields.username')}</FormLabel>
                  <FormControl>
                    <Input placeholder="admin_user" autoComplete="off" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('adminsPage.fields.email')}</FormLabel>
                  <FormControl>
                    <Input
                      type="email"
                      placeholder={t('adminsPage.fields.emailPlaceholder')}
                      autoComplete="off"
                      {...field}
                    />
                  </FormControl>
                  <p className="text-xs text-muted-foreground">{t('adminsPage.fields.emailHint')}</p>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('adminsPage.fields.displayName')}</FormLabel>
                  <FormControl>
                    <Input
                      placeholder={t('adminsPage.fields.displayNamePlaceholder')}
                      autoComplete="off"
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('adminsPage.fields.password')}</FormLabel>
                  <FormControl>
                    <Input
                      type="password"
                      placeholder={t('adminsPage.fields.passwordPlaceholder')}
                      autoComplete="new-password"
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="role"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('adminsPage.fields.role')}</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {ROLES.map((r) => (
                        <SelectItem key={r} value={r}>
                          {t(`adminsPage.roles.${r}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="rbacRoleId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('adminsPage.fields.rbacRole')}</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value ?? NO_RBAC_ROLE}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value={NO_RBAC_ROLE}>{t('adminsPage.fields.rbacRoleNone')}</SelectItem>
                      {(rolesQuery.data ?? []).map((r: RbacRoleListItem) => (
                        <SelectItem key={r.id} value={r.id}>
                          {roleDisplayName(t, r)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">{t('adminsPage.fields.rbacRoleHint')}</p>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="mustChangePassword"
              render={({ field }) => (
                <FormItem>
                  <div className="flex items-center justify-between rounded-lg border px-4 py-3">
                    <div className="space-y-0.5">
                      <Label htmlFor="create-mcp-switch" className="cursor-pointer font-medium">
                        {t('adminsPage.fields.mustChangePassword')}
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        {t('adminsPage.fields.mustChangePasswordHint')}
                      </p>
                    </div>
                    <Switch
                      id="create-mcp-switch"
                      checked={field.value ?? false}
                      onCheckedChange={field.onChange}
                    />
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />
            <StepUpField
              factor={stepUpFactor}
              value={confirmValue}
              onChange={setConfirmValue}
              id="create-admin-step-up"
            />
            <DialogFooter className="pt-2">
              <Button variant="outline" type="button" onClick={() => onOpenChange(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={mutation.isPending}>
                {mutation.isPending ? t('adminsPage.create.submitting') : t('adminsPage.create.submit')}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

// ─── Edit Admin Dialog ────────────────────────────────────────────────────────

function EditAdminDialog({
  open,
  onOpenChange,
  admin,
}: {
  readonly open: boolean
  readonly onOpenChange: (o: boolean) => void
  readonly admin: Admin
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { admin: currentAdmin } = useAuth()
  const rolesQuery = useRolesList()
  const stepUpFactor = useStepUpFactor()
  const [confirmValue, setConfirmValue] = useState('')

  /**
   * The two operator actions B7 was missing: disarming somebody's second factor
   * and cutting their sessions off. Both are DEV-only server-side; the UI shows
   * them only to a DEV and never on your own row (your own factor is the
   * self-service page's job and asks for a live code).
   */
  const securityMutation = useMutation({
    mutationFn: async (kind: 'reset2fa' | 'revokeSessions'): Promise<void> => {
      await api.post(`/admin/admins/${admin.id}/${kind === 'reset2fa' ? '2fa/reset' : 'sessions/revoke'}`)
    },
    onSuccess: (_result, kind) => {
      toast.success(
        kind === 'reset2fa'
          ? t('adminsPage.security.reset2faDone', { username: admin.username })
          : t('adminsPage.security.revokeSessionsDone', { username: admin.username }),
      )
      void queryClient.invalidateQueries({ queryKey: ['admins'] })
    },
    onError: (err: unknown) => {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response?.data?.message
      toast.error(stepUpRefusalMessage(err, t) ?? message ?? t('adminsPage.security.failed'))
    },
  })
  const canManageSecurity = currentAdmin?.role === 'DEV' && currentAdmin.id !== admin.id

  const form = useForm<EditAdminFormValues>({
    resolver: zodResolver(editAdminSchema),
    defaultValues: {
      password: '',
      role: admin.role,
      isActive: admin.isActive,
      email: admin.email ?? '',
      name: admin.name ?? '',
      rbacRoleId: admin.rbacRoleId ?? NO_RBAC_ROLE,
      mustChangePassword: admin.mustChangePassword,
    },
  })

  const handleOpenChange = (o: boolean) => {
    setConfirmValue('')
    if (o) {
      form.reset({
        password: '',
        role: admin.role,
        isActive: admin.isActive,
        email: admin.email ?? '',
        name: admin.name ?? '',
        rbacRoleId: admin.rbacRoleId ?? NO_RBAC_ROLE,
        mustChangePassword: admin.mustChangePassword,
      })
    }
    onOpenChange(o)
  }

  const mutation = useMutation({
    mutationFn: (data: UpdateAdminPayload) => updateAdmin({ id: admin.id, data }),
    onSuccess: () => {
      toast.success(t('adminsPage.toast.updated', { username: admin.username }))
      void queryClient.invalidateQueries({ queryKey: ['admins'] })
      setConfirmValue('')
      onOpenChange(false)
    },
    onError: (err: unknown) => {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response?.data?.message
      toast.error(stepUpRefusalMessage(err, t) ?? message ?? t('adminsPage.toast.updateFailed'))
    },
  })

  function onSubmit(values: EditAdminFormValues): void {
    const payload: UpdateAdminPayload = {}
    if (values.password && values.password.length > 0) {
      payload.password = values.password
    }
    if (values.role && values.role !== admin.role) {
      payload.role = values.role
    }
    if (typeof values.isActive === 'boolean' && values.isActive !== admin.isActive) {
      payload.isActive = values.isActive
    }
    if (typeof values.name === 'string' && values.name !== (admin.name ?? '')) {
      payload.name = values.name
    }
    if (typeof values.email === 'string' && values.email.trim() !== (admin.email ?? '')) {
      // An empty string clears the address server-side; a value sets it.
      payload.email = values.email.trim()
    }
    const nextRbacRoleId =
      values.rbacRoleId && values.rbacRoleId !== NO_RBAC_ROLE ? values.rbacRoleId : null
    if (nextRbacRoleId !== (admin.rbacRoleId ?? null)) {
      payload.rbacRoleId = nextRbacRoleId
    }
    if (typeof values.mustChangePassword === 'boolean' && values.mustChangePassword !== admin.mustChangePassword) {
      payload.mustChangePassword = values.mustChangePassword
    }
    if (Object.keys(payload).length === 0) {
      toast.info(t('adminsPage.toast.noChanges'))
      return
    }
    if (confirmValue.trim().length === 0) {
      toast.error(t('auth.stepUp.required'))
      return
    }
    mutation.mutate({ ...payload, ...stepUpCredential(stepUpFactor, confirmValue) })
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('adminsPage.edit.title')}</DialogTitle>
          <DialogDescription>
            {t('adminsPage.edit.description', { username: admin.username })}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-3 rounded-lg border bg-muted/40 px-4 py-3">
          <Avatar className="h-9 w-9">
            <AvatarFallback className="bg-primary text-primary-foreground text-sm font-semibold">
              {admin.username.slice(0, 2).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <p className="truncate font-medium leading-tight">{admin.username}</p>
            <p className="text-xs text-muted-foreground">ID: {admin.id}</p>
          </div>
          <Badge variant={roleBadgeVariant(admin.role)} className="ml-auto shrink-0">
            {t(`adminsPage.roles.${admin.role}`)}
          </Badge>
        </div>

        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-5">
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('adminsPage.fields.email')}</FormLabel>
                  <FormControl>
                    <Input type="email" placeholder={t('adminsPage.fields.emailPlaceholder')} {...field} />
                  </FormControl>
                  <p className="text-xs text-muted-foreground">{t('adminsPage.fields.emailHint')}</p>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('adminsPage.fields.displayName')}</FormLabel>
                  <FormControl>
                    <Input
                      placeholder={t('adminsPage.fields.displayNamePlaceholder')}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="password"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('adminsPage.edit.passwordLabel')}</FormLabel>
                  <FormControl>
                    <Input
                      type="password"
                      placeholder={t('adminsPage.edit.passwordPlaceholder')}
                      autoComplete="new-password"
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="role"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('adminsPage.fields.role')}</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      {ROLES.map((r) => (
                        <SelectItem key={r} value={r}>
                          {t(`adminsPage.roles.${r}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="rbacRoleId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('adminsPage.fields.rbacRole')}</FormLabel>
                  <Select onValueChange={field.onChange} value={field.value ?? NO_RBAC_ROLE}>
                    <FormControl>
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItem value={NO_RBAC_ROLE}>{t('adminsPage.fields.rbacRoleNone')}</SelectItem>
                      {(rolesQuery.data ?? []).map((r: RbacRoleListItem) => (
                        <SelectItem key={r.id} value={r.id}>
                          {roleDisplayName(t, r)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">{t('adminsPage.fields.rbacRoleHint')}</p>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="mustChangePassword"
              render={({ field }) => (
                <FormItem>
                  <div className="flex items-center justify-between rounded-lg border px-4 py-3">
                    <div className="space-y-0.5">
                      <Label htmlFor="edit-mcp-switch" className="cursor-pointer font-medium">
                        {t('adminsPage.fields.mustChangePassword')}
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        {t('adminsPage.fields.mustChangePasswordHint')}
                      </p>
                    </div>
                    <Switch
                      id="edit-mcp-switch"
                      checked={field.value ?? false}
                      onCheckedChange={field.onChange}
                    />
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="isActive"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('adminsPage.fields.status')}</FormLabel>
                  <div className="flex items-center justify-between rounded-lg border px-4 py-3">
                    <div className="space-y-0.5">
                      <Label htmlFor="isActive-switch" className="cursor-pointer font-medium">
                        {field.value
                          ? t('adminsPage.status.active')
                          : t('adminsPage.status.inactive')}
                      </Label>
                      <p className="text-xs text-muted-foreground">
                        {field.value
                          ? t('adminsPage.status.activeDescription')
                          : t('adminsPage.status.inactiveDescription')}
                      </p>
                    </div>
                    <Switch
                      id="isActive-switch"
                      checked={field.value}
                      onCheckedChange={field.onChange}
                    />
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />
            {canManageSecurity ? (
              <div className="space-y-2 rounded-lg border border-dashed px-4 py-3">
                <p className="text-sm font-medium">{t('adminsPage.security.title')}</p>
                <p className="text-xs text-muted-foreground">
                  {t('adminsPage.security.description', { username: admin.username })}
                </p>
                <div className="flex flex-wrap gap-2">
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={!admin.twoFactorEnabled || securityMutation.isPending}
                      >
                        {t('adminsPage.security.reset2fa')}
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>{t('adminsPage.security.reset2faTitle')}</AlertDialogTitle>
                        <AlertDialogDescription>
                          {t('adminsPage.security.reset2faDescription', {
                            username: admin.username,
                          })}
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
                        <AlertDialogAction
                          onClick={() => securityMutation.mutate('reset2fa')}
                          className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                        >
                          {t('adminsPage.security.reset2faConfirm')}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                  <AlertDialog>
                    <AlertDialogTrigger asChild>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={securityMutation.isPending}
                      >
                        {t('adminsPage.security.revokeSessions')}
                      </Button>
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogHeader>
                        <AlertDialogTitle>
                          {t('adminsPage.security.revokeSessionsTitle')}
                        </AlertDialogTitle>
                        <AlertDialogDescription>
                          {t('adminsPage.security.revokeSessionsDescription', {
                            username: admin.username,
                          })}
                        </AlertDialogDescription>
                      </AlertDialogHeader>
                      <AlertDialogFooter>
                        <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
                        <AlertDialogAction onClick={() => securityMutation.mutate('revokeSessions')}>
                          {t('adminsPage.security.revokeSessionsConfirm')}
                        </AlertDialogAction>
                      </AlertDialogFooter>
                    </AlertDialogContent>
                  </AlertDialog>
                </div>
              </div>
            ) : null}
            <StepUpField
              factor={stepUpFactor}
              value={confirmValue}
              onChange={setConfirmValue}
              id="edit-admin-step-up"
            />

            <DialogFooter className="pt-1">
              <Button
                variant="outline"
                type="button"
                onClick={() => onOpenChange(false)}
                disabled={mutation.isPending}
              >
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={mutation.isPending}>
                {mutation.isPending ? t('adminsPage.edit.submitting') : t('adminsPage.edit.submit')}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

// ─── Main Page ────────────────────────────────────────────────────────────────

export default function AdminsPage() {
  const { t } = useTranslation()
  const { activeTab, setTab: handleTabChange } = useTabSync<AdminsTab>(ALLOWED_TABS, 'admins')

  return (
    <div className="space-y-6">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <Shield className="h-6 w-6" /> {t('adminsPage.title')}
        </h1>
        <p className="text-muted-foreground">{t('adminsPage.subtitle')}</p>
      </div>

      <Tabs value={activeTab} onValueChange={handleTabChange}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="admins" className="gap-1.5">
            <Shield className="h-3.5 w-3.5" />
            {t('adminsPage.tabs.admins')}
          </TabsTrigger>
          <TabsTrigger value="roles" className="gap-1.5">
            <ShieldCheck className="h-3.5 w-3.5" />
            {t('adminsPage.tabs.roles')}
          </TabsTrigger>
          <TabsTrigger value="ip-allowlist" className="gap-1.5">
            <Network className="h-3.5 w-3.5" />
            {t('adminsPage.tabs.ipAllowlist')}
          </TabsTrigger>
          <TabsTrigger value="webhooks" className="gap-1.5">
            <Webhook className="h-3.5 w-3.5" />
            {t('adminsPage.tabs.webhooks')}
          </TabsTrigger>
          <TabsTrigger value="blocked-ips" className="gap-1.5">
            <ShieldBan className="h-3.5 w-3.5" />
            {t('adminsPage.tabs.blockedIps')}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="admins" className="pt-2">
          <AdminsListTab />
        </TabsContent>

        <TabsContent value="roles" className="pt-2">
          <Suspense
            fallback={
              <div className="space-y-3">
                <Skeleton className="h-8 w-48" />
                <Skeleton className="h-64 w-full" />
              </div>
            }
          >
            <RolesTab embedded />
          </Suspense>
        </TabsContent>

        <TabsContent value="ip-allowlist" className="pt-2">
          <Suspense
            fallback={
              <div className="space-y-3">
                <Skeleton className="h-8 w-48" />
                <Skeleton className="h-64 w-full" />
              </div>
            }
          >
            <IpAllowlistTab embedded />
          </Suspense>
        </TabsContent>

        <TabsContent value="webhooks" className="pt-2">
          <Suspense
            fallback={
              <div className="space-y-3">
                <Skeleton className="h-8 w-48" />
                <Skeleton className="h-64 w-full" />
              </div>
            }
          >
            <WebhooksTab embedded />
          </Suspense>
        </TabsContent>

        <TabsContent value="blocked-ips" className="pt-2">
          <Suspense
            fallback={
              <div className="space-y-3">
                <Skeleton className="h-8 w-48" />
                <Skeleton className="h-64 w-full" />
              </div>
            }
          >
            <BlockedIpsTab embedded />
          </Suspense>
        </TabsContent>

      </Tabs>
    </div>
  )
}

function AdminsListTab() {
  const { t } = useTranslation()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingAdmin, setEditingAdmin] = useState<Admin | null>(null)
  const [adminToDelete, setAdminToDelete] = useState<Admin | null>(null)
  const [deleteConfirm, setDeleteConfirm] = useState('')
  const queryClient = useQueryClient()
  const deleteStepUpFactor = useStepUpFactor()

  const { data, isLoading, error } = useQuery({ queryKey: ['admins'], queryFn: fetchAdmins })
  // The same query the create dialog below already runs — one request, shared.
  const rolesQuery = useRolesList()

  const deleteMutation = useMutation({
    mutationFn: deleteAdmin,
    onSuccess: () => {
      toast.success(t('adminsPage.toast.deleted'))
      void queryClient.invalidateQueries({ queryKey: ['admins'] })
      setAdminToDelete(null)
      setDeleteConfirm('')
    },
    onError: (err: unknown) => {
      const message =
        (err as { response?: { data?: { message?: string } } })?.response?.data?.message
      toast.error(message ?? t('adminsPage.toast.deleteFailed'))
    },
  })

  if (error) {
    return (
      <Alert variant="destructive">
        <AlertCircle className="h-4 w-4" />
        <AlertTitle>{t('common.error')}</AlertTitle>
        <AlertDescription>{t('adminsPage.error.body')}</AlertDescription>
      </Alert>
    )
  }

  const admins = data ?? []

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-end">
        <Button onClick={() => setDialogOpen(true)}>
          <Plus className="mr-2 h-4 w-4" />
          {t('adminsPage.add')}
        </Button>
      </div>

      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Shield className="h-5 w-5 text-muted-foreground" />
            <CardTitle>{t('adminsPage.tableTitle')}</CardTitle>
          </div>
          <CardDescription>
            {!isLoading && t('adminsPage.count', { count: admins.length })}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading ? (
            <div className="space-y-2">
              {Array.from({ length: 3 }).map((_, i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : admins.length === 0 ? (
            <p className="py-8 text-center text-muted-foreground">{t('adminsPage.empty')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('adminsPage.columns.admin')}</TableHead>
                  <TableHead>{t('adminsPage.columns.role')}</TableHead>
                  <TableHead>{t('adminsPage.columns.access')}</TableHead>
                  <TableHead>{t('adminsPage.columns.status')}</TableHead>
                  <TableHead>{t('adminsPage.columns.lastLogin')}</TableHead>
                  <TableHead>{t('adminsPage.columns.created')}</TableHead>
                  <TableHead className="w-[100px]">{t('adminsPage.columns.actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {admins.map((admin) => (
                  <TableRow key={admin.id}>
                    <TableCell>
                      <div className="flex items-center gap-2.5">
                        <Avatar className="h-7 w-7">
                          <AvatarFallback className="bg-primary text-primary-foreground text-xs font-semibold">
                            {admin.username.slice(0, 2).toUpperCase()}
                          </AvatarFallback>
                        </Avatar>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{admin.username}</p>
                          {admin.email ? (
                            <p className="truncate text-xs text-muted-foreground">{admin.email}</p>
                          ) : admin.name ? (
                            <p className="truncate text-xs text-muted-foreground">{admin.name}</p>
                          ) : null}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={roleBadgeVariant(admin.role)}>
                        {t(`adminsPage.roles.${admin.role}`)}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        {admin.rbacRoleName ? (
                          <Badge variant="outline" className="gap-1">
                            <ShieldCheck className="h-3 w-3" />
                            {accessRoleName(t, admin, rolesQuery.data)}
                          </Badge>
                        ) : (
                          <span className="text-xs text-muted-foreground">
                            {t('adminsPage.access.legacy')}
                          </span>
                        )}
                        {admin.twoFactorEnabled && (
                          <Badge variant="secondary" className="text-[10px]">
                            {t('adminsPage.access.twoFactor')}
                          </Badge>
                        )}
                        {admin.mustChangePassword && (
                          <Badge variant="outline" className="text-[10px] text-amber-600 dark:text-amber-400 border-amber-500/40">
                            {t('adminsPage.access.mustChange')}
                          </Badge>
                        )}
                      </div>
                    </TableCell>
                    <TableCell>
                      {admin.isActive ? (
                        <Badge variant="success">{t('adminsPage.status.active')}</Badge>
                      ) : (
                        <Badge variant="secondary" className="text-muted-foreground">
                          {t('adminsPage.status.inactive')}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {admin.lastLoginAt ? formatDateTime(admin.lastLoginAt) : '—'}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">
                      {formatDateTime(admin.createdAt)}
                    </TableCell>
                    <TableCell>
                      <div className="flex gap-1">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          onClick={() => setEditingAdmin(admin)}
                          aria-label={t('adminsPage.actions.edit', { username: admin.username })}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-destructive hover:text-destructive"
                          onClick={() => setAdminToDelete(admin)}
                          aria-label={t('adminsPage.actions.delete', {
                            username: admin.username,
                          })}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <CreateAdminDialog open={dialogOpen} onOpenChange={setDialogOpen} />

      {editingAdmin ? (
        <EditAdminDialog
          open={Boolean(editingAdmin)}
          onOpenChange={(o) => {
            if (!o) setEditingAdmin(null)
          }}
          admin={editingAdmin}
        />
      ) : null}

      {/*
        Deleting an admin is now step-up gated, so the one-click AlertDialog had
        to become a dialog with a credential input: the server refuses the
        mutation before the handler runs, and a confirmation box with no field
        would leave the operator with a button that always fails.
      */}
      <Dialog
        open={adminToDelete !== null}
        onOpenChange={(open) => {
          if (!open) {
            setAdminToDelete(null)
            setDeleteConfirm('')
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('adminsPage.delete.title')}</DialogTitle>
            <DialogDescription>
              {adminToDelete
                ? t('adminsPage.delete.description', { username: adminToDelete.username })
                : ''}
            </DialogDescription>
          </DialogHeader>
          <StepUpField
            factor={deleteStepUpFactor}
            value={deleteConfirm}
            onChange={setDeleteConfirm}
            id="delete-admin-step-up"
          />
          <DialogFooter>
            <Button variant="outline" type="button" onClick={() => setAdminToDelete(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={deleteMutation.isPending}
              onClick={() => {
                if (adminToDelete === null) return
                if (deleteConfirm.trim().length === 0) {
                  toast.error(t('auth.stepUp.required'))
                  return
                }
                deleteMutation.mutate({
                  id: adminToDelete.id,
                  data: stepUpCredential(deleteStepUpFactor, deleteConfirm),
                })
              }}
            >
              {t('adminsPage.delete.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

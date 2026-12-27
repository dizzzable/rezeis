import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2, Tag, UserPlus, Loader2, BarChart3, List, Pencil, History } from 'lucide-react';
import { toast } from 'sonner';

import { api } from '@/lib/api';
import { getErrorMessage } from '@/lib/http-errors';
import { activeLocale } from '@/lib/utils';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { FadeIn } from '@/lib/motion';
import { PageTitle } from '@/components/layout/page-title';
import { PromocodeForm, type PromocodeFormData } from './promocode-form';
import { PromocodesStatsTab } from './promocodes-stats-tab';

interface Promocode {
  id: string;
  code: string;
  rewardType: string;
  reward: string | null;
  availability: string;
  isActive: boolean;
  maxActivations: number | null;
  lifetime: number | null;
  activationsCount?: number | null;
  plan?: { id: string; name: string; duration?: number } | null;
  /** Everything the code does, main action first — what the edit form seeds. */
  actions?: {
    type: string;
    value: number | null;
    discountAllowedPlanIds?: string[];
    discountValidForDays?: number | null;
  }[];
  /** Eligibility filter of a DURATION / TRAFFIC / DEVICES code. */
  allowedPlanIds?: string[];
  /** Read only under `availability === 'ALLOWED'`; decimal strings. */
  allowedTelegramIds?: string[];
  expiresAt?: string | null;
}

export default function PromocodesPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const [editingPromo, setEditingPromo] = useState<Promocode | null>(null);
  const [activationsOf, setActivationsOf] = useState<Promocode | null>(null);
  const [applyTarget, setApplyTarget] = useState<{ id: string; code: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Promocode | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['admin', 'promocodes'],
    queryFn: async () => {
      const raw = (await api.get('/admin/promocodes?limit=100')).data as
        | unknown[]
        | { items?: unknown[] };
      const items = Array.isArray(raw) ? raw : (raw?.items ?? []);
      return { items: items as Promocode[] };
    },
  });

  const createMutation = useMutation({
    mutationFn: (input: PromocodeFormData) => api.post('/admin/promocodes', input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'promocodes'] });
      setShowCreate(false);
      toast.success(t('promocodesIndex.created'));
    },
    onError: (err) => toast.error(getErrorMessage(err, t('promocodesIndex.createFailed'))),
  });

  // ── THE FORM KNEW HOW TO EDIT; THE PAGE NEVER OPENED IT ──────────────────
  //
  // `PromocodeForm` has taken a `promo` prop and rendered «Сохранить» for it
  // since it was written, and the page mounted it exactly once — in the create
  // dialog, without `promo`. So a code's term, activation limit, rewards and
  // plan binding were fixed at creation: the only way to change any of them was
  // to archive the code and make a new one, which changes the code the customers
  // already hold.
  const updateMutation = useMutation({
    mutationFn: ({ id, input }: { id: string; input: PromocodeFormData }) =>
      api.patch(`/admin/promocodes/${id}`, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'promocodes'] });
      setEditingPromo(null);
      toast.success(t('promocodesIndex.updated'));
    },
    onError: (err) => toast.error(getErrorMessage(err, t('promocodesIndex.updateFailed'))),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/admin/promocodes/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'promocodes'] });
      setDeleteTarget(null);
      toast.success(t('promocodesIndex.deleted'));
    },
    onError: (err) => toast.error(getErrorMessage(err, t('promocodesIndex.deleteFailed'))),
  });

  const toggleMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      api.patch(`/admin/promocodes/${id}`, { isActive }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'promocodes'] }),
  });

  /**
   * «Сгенерировать» asks the SERVER for the code — `POST /admin/promocodes/
   * generate-code` checks the database for a collision. The form's own local
   * generator only produced eight random characters, so a duplicate surfaced
   * at SAVE time, on a field the operator never typed.
   */
  const generateCodeMutation = useMutation({
    mutationFn: async () =>
      (await api.post<{ code: string }>('/admin/promocodes/generate-code')).data.code,
    onError: (err) =>
      toast.error(getErrorMessage(err, t('promocodeForm.generateFailed'))),
  });

  const generatePromocodeCode = async (): Promise<string> =>
    (await generateCodeMutation.mutateAsync()) ?? '';

  const promos = data?.items ?? [];

  return (
    <div className="space-y-6">
      <FadeIn>
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="min-w-0 sm:flex-1 sm:basis-60">
            <PageTitle icon={Tag} title={t('promocodesIndex.title')} />
            <p className="text-muted-foreground">{t('promocodesIndex.subtitle')}</p>
          </div>
          <Button onClick={() => setShowCreate(true)}>
            <Plus className="h-4 w-4 mr-2" /> {t('promocodesIndex.createCode')}
          </Button>
        </div>
      </FadeIn>

      <Tabs defaultValue="list" className="space-y-4">
        <TabsList>
          <TabsTrigger value="list" className="gap-2">
            <List className="h-4 w-4" /> {t('promocodesIndex.tabs.list')}
          </TabsTrigger>
          <TabsTrigger value="stats" className="gap-2">
            <BarChart3 className="h-4 w-4" /> {t('promocodesIndex.tabs.stats')}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="list" className="space-y-4">
          {isLoading ? (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {Array.from({ length: 6 }).map((_, i) => (
                <Skeleton key={i} className="h-28 w-full rounded-lg" />
              ))}
            </div>
          ) : !promos.length ? (
            <Card>
              <CardContent className="py-16 text-center">
                <Tag className="h-10 w-10 mx-auto mb-3 opacity-30" />
                <p className="text-muted-foreground mb-4">{t('promocodesIndex.empty')}</p>
                <Button variant="outline" onClick={() => setShowCreate(true)}>
                  <Plus className="h-4 w-4 mr-2" /> {t('promocodesIndex.createFirst')}
                </Button>
              </CardContent>
            </Card>
          ) : (
            <>
              {/* Summary cards */}
              <div className="grid gap-3 grid-cols-2 sm:grid-cols-4">
                <div className="rounded-lg border bg-card p-3 text-center">
                  <p className="text-2xl font-bold">{promos.length}</p>
                  <p className="text-xs text-muted-foreground">
                    {t('promocodesIndex.summary.total')}
                  </p>
                </div>
                <div className="rounded-lg border bg-card p-3 text-center">
                  <p className="text-2xl font-bold text-emerald-500">
                    {promos.filter((p) => p.isActive).length}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t('promocodesIndex.summary.active')}
                  </p>
                </div>
                <div className="rounded-lg border bg-card p-3 text-center">
                  <p className="text-2xl font-bold text-blue-500">
                    {promos.filter((p) => p.rewardType === 'SUBSCRIPTION').length}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t('promocodesIndex.summary.subscription')}
                  </p>
                </div>
                <div className="rounded-lg border bg-card p-3 text-center">
                  <p className="text-2xl font-bold text-amber-500">
                    {promos.reduce((sum, p) => sum + (p.activationsCount ?? 0), 0)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t('promocodesIndex.summary.activations')}
                  </p>
                </div>
              </div>

              {/* Promocode grid */}
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 items-start">
                {promos.map((promo) => (
                  <div
                    key={promo.id}
                    className={`rounded-lg border bg-card transition-all hover:shadow-md ${
                      !promo.isActive ? 'opacity-60' : ''
                    }`}
                  >
                    <div className="px-3 py-2.5 space-y-2">
                      {/* Title row */}
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-bold text-sm truncate" title={promo.code}>
                          {promo.code}
                        </span>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <Switch
                            checked={promo.isActive}
                            onCheckedChange={(v) =>
                              toggleMutation.mutate({ id: promo.id, isActive: v })
                            }
                            className="scale-75"
                            aria-label={t('promocodesIndex.aria.toggleActive')}
                          />
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7"
                            onClick={() => setEditingPromo(promo)}
                            aria-label={t('promocodesIndex.aria.edit')}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-muted-foreground"
                            onClick={() => setActivationsOf(promo)}
                            aria-label={t('promocodesIndex.aria.activations')}
                          >
                            <History className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-blue-500"
                            onClick={() => setApplyTarget({ id: promo.id, code: promo.code })}
                            aria-label={t('promocodesIndex.aria.apply')}
                          >
                            <UserPlus className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            size="icon"
                            variant="ghost"
                            className="h-7 w-7 text-destructive"
                            onClick={() => setDeleteTarget(promo)}
                            aria-label={t('promocodesIndex.aria.delete')}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </div>

                      {/* Badges row */}
                      <div className="flex items-center gap-1 flex-wrap">
                        <Badge
                          variant={promo.isActive ? 'default' : 'secondary'}
                          className="text-[10px] px-1.5 py-0"
                        >
                          {promo.isActive
                            ? t('promocodesIndex.status.active')
                            : t('promocodesIndex.status.inactive')}
                        </Badge>
                        <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                          {t(`promocodeForm.rewardTypes.${promo.rewardType}`, {
                            defaultValue: promo.rewardType.replace(/_/g, ' '),
                          })}
                        </Badge>
                        <Badge variant="outline" className="text-[10px] px-1.5 py-0">
                          {t(`promocodeForm.availabilities.${promo.availability}`, {
                            defaultValue: promo.availability,
                          })}
                        </Badge>
                      </div>

                      {/* Stats row */}
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground pt-1 border-t">
                        <span>
                          {t('promocodesIndex.labels.value')}:{' '}
                          <span className="text-foreground font-medium font-mono">
                            {promo.rewardType === 'SUBSCRIPTION'
                              ? (promo.plan?.name ?? '—')
                              : (promo.reward ?? '—')}
                          </span>
                        </span>
                        <span>
                          {t('promocodesIndex.labels.uses')}:{' '}
                          <span className="text-foreground font-medium">
                            {promo.maxActivations === -1 || promo.maxActivations == null
                              ? '∞'
                              : promo.maxActivations}
                          </span>
                        </span>
                        <span>
                          {t('promocodesIndex.labels.lifetime')}:{' '}
                          <span className="text-foreground font-medium">
                            {promo.lifetime === -1 || promo.lifetime == null
                              ? '∞'
                              : t('promocodesIndex.labels.daysShort', { count: promo.lifetime })}
                          </span>
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </TabsContent>

        <TabsContent value="stats">
          <PromocodesStatsTab />
        </TabsContent>
      </Tabs>

      {/* Create Dialog */}
      <Dialog open={showCreate} onOpenChange={setShowCreate}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('promocodesIndex.createTitle')}</DialogTitle>
          </DialogHeader>
          <PromocodeForm
            onSubmit={(input) => createMutation.mutate(input)}
            isLoading={createMutation.isPending}
            onGenerateCode={generatePromocodeCode}
          />
        </DialogContent>
      </Dialog>

      {/* Edit Dialog — the same form, seeded from the code */}
      <Dialog open={!!editingPromo} onOpenChange={() => setEditingPromo(null)}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{t('promocodesIndex.editTitle')}</DialogTitle>
            <DialogDescription>
              {t('promocodesIndex.editHint', { code: editingPromo?.code })}
            </DialogDescription>
          </DialogHeader>
          {/* Keyed on the id so the form's `useState` seeds re-run per code:
              without it, opening a second code in the same dialog would show
              the first one's values. */}
          <PromocodeForm
            key={editingPromo?.id}
            promo={editingPromo ?? undefined}
            onSubmit={(input) =>
              editingPromo && updateMutation.mutate({ id: editingPromo.id, input })
            }
            isLoading={updateMutation.isPending}
          />
        </DialogContent>
      </Dialog>

      {/* Activations drawer */}
      <Dialog open={!!activationsOf} onOpenChange={() => setActivationsOf(null)}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {t('promocodesIndex.activationsTitle')} {activationsOf?.code}
            </DialogTitle>
            <DialogDescription>{t('promocodesIndex.activationsHint')}</DialogDescription>
          </DialogHeader>
          {activationsOf && <PromocodeActivationsList promocodeId={activationsOf.id} />}
        </DialogContent>
      </Dialog>

      {/* Apply to user Dialog */}
      <Dialog open={!!applyTarget} onOpenChange={() => setApplyTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>
              {t('promocodesIndex.applyTitle')} {applyTarget?.code}
            </DialogTitle>
          </DialogHeader>
          {applyTarget && (
            <ApplyToUserForm code={applyTarget.code} onClose={() => setApplyTarget(null)} />
          )}
        </DialogContent>
      </Dialog>

      {/* Delete confirm */}
      <Dialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('promocodesIndex.deleteTitle')}</DialogTitle>
          </DialogHeader>
          <DialogDescription>
            {t('promocodesIndex.deleteText', { code: deleteTarget?.code })}
          </DialogDescription>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {t('promocodesIndex.deleteConfirm')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ── Activations of one code ───────────────────────────────────────────────────

interface PromocodeActivationRow {
  id: string
  userId: string
  promocodeCode: string
  rewardType: string
  rewardValue: number
  targetSubscriptionId: string | null
  activatedAt: string
  user?: {
    telegramId: string | null
    username: string | null
    name: string | null
  } | null
}

/**
 * «Кто и когда активировал» — the redemption history of one code.
 *
 * `GET /admin/promocodes/activations/by-user` has answered this since it was
 * written (it was the only activations route the controller declared) and the
 * page had no way to ask. The card's counters said HOW MANY; an operator
 * chasing a complaint about a code that "does not work" needs WHO.
 *
 * The endpoint takes `promocodeId` now — the same query the customer history
 * uses with `userId`, so one mapper answers both.
 */
function PromocodeActivationsList({ promocodeId }: { promocodeId: string }) {
  const { t } = useTranslation()
  const { data, isLoading, isError } = useQuery({
    queryKey: ['admin', 'promocodes', 'activations', promocodeId],
    queryFn: async () => {
      const raw = (
        await api.get('/admin/promocodes/activations/by-user', {
          params: { promocodeId, limit: 100 },
        })
      ).data as { entries?: PromocodeActivationRow[]; total?: number }
      return { entries: raw?.entries ?? [], total: raw?.total ?? 0 }
    },
  })

  if (isLoading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    )
  }
  if (isError) {
    // Not "no activations": a refused read is a different statement, and saying
    // the code was never redeemed would be a lie about the operator's own data.
    return <p className="py-6 text-center text-sm text-destructive">{t('promocodesIndex.activationsFailed')}</p>
  }
  if (!data?.entries.length) {
    return <p className="py-6 text-center text-sm text-muted-foreground">{t('promocodesIndex.activationsEmpty')}</p>
  }
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">
        {t('promocodesIndex.activationsCount', { count: data.total })}
      </p>
      <div className="divide-y rounded-md border">
        {data.entries.map((entry) => (
          <div key={entry.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
            <div className="min-w-0">
              <p className="truncate font-medium">
                {entry.user?.name ??
                  entry.user?.username ??
                  (entry.user?.telegramId ? `ID ${entry.user.telegramId}` : entry.userId)}
              </p>
              <p className="truncate text-xs text-muted-foreground">
                {entry.user?.telegramId ? `${t('promocodesIndex.activationsTelegram')} ${entry.user.telegramId}` : entry.userId}
              </p>
            </div>
            <div className="shrink-0 text-right">
              <p className="text-xs">
                {t(`promocodeForm.rewardTypes.${entry.rewardType}`, {
                  defaultValue: entry.rewardType,
                })}
                {entry.rewardValue ? ` · ${entry.rewardValue}` : ''}
              </p>
              <p className="text-xs text-muted-foreground">
                {new Date(entry.activatedAt).toLocaleString(activeLocale())}
              </p>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

// ── Apply to user form ────────────────────────────────────────────────────────

/**
 * The activation pipeline's answer, as `POST /admin/promocodes/apply-by-code`
 * returns it — `PromocodeActivationResultInterface` plus a flattened
 * `rewardType` for the toast.
 *
 * The card always posted `{ code, telegramId }` here and read `rewardType`, so
 * the shape it was written against was this one; only the route was missing.
 */
interface PromocodeApplicationResult {
  step: 'ACTIVATED' | 'SELECT_SUBSCRIPTION' | 'CREATE_NEW' | 'REJECTED'
  messageKey?: string
  errorCode?: string | null
  rewardType?: string | null
}

function ApplyToUserForm({ code, onClose }: { code: string; onClose: () => void }) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [telegramId, setTelegramId] = useState('')

  const mutation = useMutation({
    mutationFn: () =>
      api.post<PromocodeApplicationResult>('/admin/promocodes/apply-by-code', { code, telegramId }),
    onSuccess: (res) => {
      const result = res.data
      if (result?.step === 'ACTIVATED') {
        toast.success(t('promocodesIndex.applied', { reward: result.rewardType ?? '' }))
        queryClient.invalidateQueries({ queryKey: ['admin', 'promocodes'] })
        onClose()
        return
      }
      // The pipeline can stop half-way and ask a question the operator has to
      // answer (which subscription, or whether to create one). Reporting that as
      // a plain failure would leave them retrying the same call forever, so each
      // step gets its own sentence.
      if (result?.step === 'SELECT_SUBSCRIPTION') {
        toast.error(t('promocodesIndex.applyNeedsSubscription'))
        return
      }
      if (result?.step === 'CREATE_NEW') {
        toast.error(t('promocodesIndex.applyNeedsNewSubscription'))
        return
      }
      toast.error(
        t(`promocodesIndex.applyErrors.${result?.errorCode ?? 'INTERNAL_ERROR'}`, {
          defaultValue: result?.messageKey ?? t('promocodesIndex.applyFailed'),
        }),
      )
    },
    onError: (err) => toast.error(getErrorMessage(err, t('promocodesIndex.applyFailed'))),
  })

  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label>{t('promocodesIndex.apply.telegramId')}</Label>
        <Input
          type="text"
          placeholder="123456789"
          value={telegramId}
          onChange={(e) => setTelegramId(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">{t('promocodesIndex.apply.hint')}</p>
      </div>
      <div className="flex gap-3 justify-end">
        <Button variant="outline" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button
          onClick={() => mutation.mutate()}
          disabled={!telegramId.trim() || mutation.isPending}
        >
          {mutation.isPending ? (
            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
          ) : (
            <UserPlus className="h-4 w-4 mr-2" />
          )}
          {t('promocodesIndex.apply.submit')}
        </Button>
      </div>
    </div>
  );
}

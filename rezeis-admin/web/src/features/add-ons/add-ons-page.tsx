import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus, Pencil, Trash2, Puzzle, Loader2, BarChart3, List, Activity, Info, SlidersHorizontal, Archive, GripVertical } from 'lucide-react'
import { toast } from 'sonner'
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core'
import {
  arrayMove,
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'

import { api } from '@/lib/api'
import { expectArray } from '@/lib/api-utils'
import { getErrorMessage } from '@/lib/http-errors'
import { cn } from '@/lib/utils'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge, badgeVariants } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { FadeIn } from '@/lib/motion'
import { usePlans } from '@/features/plans/plans-api'
import { PLAN_CURRENCIES } from '@/features/plans/plan-form-schema'
import { IconPicker } from '@/features/settings/icon-picker'
import { EmojiTextInput } from '@/features/broadcast/emoji-text-input'
import { PageTitle } from '@/components/layout/page-title'
import { AddOnsStatsTab } from './add-ons-stats-tab'
import { AddOnEntitlementsTab } from './add-on-entitlements-tab'
import { AddOnSwitchesCard } from './add-on-switches-card'

/**
 * The currencies an add-on may be priced in.
 *
 * This was its own list of six, with `EUR` in it — a value `enum Currency` has
 * never had, so saving a EUR price was a guaranteed 400 from
 * `@IsEnum(Currency)` — and without the nine currencies plans already price in
 * (BTC, ETH, LTC, BNB, DASH, SOL, XMR, USDC, TRX), so an add-on could not be
 * sold in the currency its own plan is sold in. One list, the plans' own.
 */
const CURRENCIES = PLAN_CURRENCIES
const ADD_ON_TYPES = ['EXTRA_TRAFFIC', 'EXTRA_DEVICES', 'RESET_TRAFFIC'] as const
/**
 * Points cashback for a purchase of the add-on, in the order the operator
 * reads them: follow the global rule, opt out, own percent, own points.
 */
const ADD_ON_CASHBACK_MODES = ['INHERIT', 'NONE', 'PERCENT', 'FIXED'] as const
type AddOnCashbackMode = (typeof ADD_ON_CASHBACK_MODES)[number]

interface AddOnPrice {
  id?: string
  currency: string
  /**
   * MAJOR units as a decimal STRING, same as plan prices: the column is a
   * Prisma `Decimal` and `add-ons.service.ts` sends `p.price.toString()`.
   *
   * This said `number` and both readers survived it by accident — the badge
   * interpolates the value into JSX (a string renders as itself) and the
   * edit dialog calls `.toString()` (a no-op on a string). Nothing rendered
   * wrong, unlike the plan-price twin of this lie, which reached a `<` and
   * compared lexicographically. Corrected before someone reaches for
   * `.toFixed()` or arithmetic and gets the runtime, not the compiler.
   */
  price: string
}

type AddOnLifetime = 'UNTIL_SUBSCRIPTION_END' | 'UNTIL_NEXT_RESET'

interface AddOn {
  id: string
  name: string
  description: string | null
  type: 'EXTRA_TRAFFIC' | 'EXTRA_DEVICES' | 'RESET_TRAFFIC'
  lifetime: AddOnLifetime
  icon: string | null
  value: number
  isActive: boolean
  orderIndex: number
  /**
   * When the add-on was archived (ISO). An archived add-on is out of the
   * catalog for good — `archivedAt` is never cleared — so the card states it
   * instead of offering an edit that leads nowhere. `null`/absent = live.
   */
  archivedAt?: string | null
  applicablePlanIds: string[]
  prices: AddOnPrice[]
  /** `RESET_TRAFFIC` only: free uses per subscription term. 0 = always paid. */
  freeUsesPerTerm?: number
  /** Points cashback rule; `INHERIT` follows Settings → Points. */
  cashbackMode?: AddOnCashbackMode
  /** Whole percent of the paid amount; set only under `PERCENT`. */
  cashbackPercent?: number | null
  /** Points per purchase; set only under `FIXED`. */
  cashbackPoints?: number | null
  /**
   * The catalogue version this row is sold at. Bumped by every COMMERCIAL edit
   * (name, type, value, lifetime, prices, plans) — never by position or
   * cashback — and pinned by a checkout, so a sale at a stale revision is
   * refused rather than mis-priced. Shown on the card for diagnosis: "the
   * customer's receipt says revision 3 and the catalogue says 5" is the first
   * question an entitlement mismatch raises.
   */
  revision?: number
}

/**
 * No `lifetime`: the panel decides it (the owner's decision of 24.09.2026) —
 * devices until the end of the subscription, traffic until the plan's next
 * reset once «Докупка трафика до сброса» is on. Sending the stored value back
 * would have the API refuse a row moved from traffic to devices while it
 * still said «до следующего сброса»; left out, the API normalises it itself.
 */
interface AddOnFormData {
  name: string
  description?: string
  type: 'EXTRA_TRAFFIC' | 'EXTRA_DEVICES' | 'RESET_TRAFFIC'
  icon?: string | null
  value: number
  isActive: boolean
  applicablePlanIds: string[]
  prices: { currency: string; price: string }[]
  freeUsesPerTerm?: number
  cashbackMode: AddOnCashbackMode
  /** Sent only under `PERCENT`; the API nulls it under every other mode. */
  cashbackPercent?: number
  /** Sent only under `FIXED`; the API nulls it under every other mode. */
  cashbackPoints?: number
}

export default function AddOnsPage() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [showDialog, setShowDialog] = useState(false)
  const [editingAddOn, setEditingAddOn] = useState<AddOn | null>(null)
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null)
  const [archiveConfirmId, setArchiveConfirmId] = useState<string | null>(null)

  const { data: addOns, isLoading } = useQuery({
    queryKey: ['admin', 'add-ons'],
    queryFn: async () => expectArray<AddOn>((await api.get('/admin/add-ons')).data),
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.delete(`/admin/add-ons/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'add-ons'] })
      toast.success(t('addOnsPage.deleted'))
      setDeleteConfirmId(null)
    },
    onError: (err) =>
      toast.error(getErrorMessage(err, t('addOnsPage.deleteFailed'))),
  })

  const toggleActiveMutation = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) =>
      api.patch(`/admin/add-ons/${id}`, { isActive }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['admin', 'add-ons'] }),
  })

  /**
   * ── THE ARCHIVE THE DELETE ALWAYS POINTED AT ─────────────────────────────
   *
   * `POST /admin/add-ons/:id/archive` exists and `delete` refuses a sold add-on
   * with "archive it instead" — a sold add-on must never vanish from the
   * entitlements that name it. The panel had no archive button, so the only way
   * to get a retired add-on out of the catalog was the `isActive` switch: which
   * does NOT archive (the row stays sellable again the moment somebody flips it
   * back) and is a different statement in every report that reads `archivedAt`.
   */
  const archiveMutation = useMutation({
    mutationFn: (id: string) => api.post(`/admin/add-ons/${id}/archive`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'add-ons'] })
      toast.success(t('addOnsPage.archived'))
      setArchiveConfirmId(null)
    },
    onError: (err) => toast.error(getErrorMessage(err, t('addOnsPage.archiveFailed'))),
  })

  function handleEdit(addOn: AddOn) {
    setEditingAddOn(addOn)
    setShowDialog(true)
  }

  function handleCloseDialog() {
    setShowDialog(false)
    setEditingAddOn(null)
  }

  const items = useMemo(() => addOns ?? [], [addOns])

  /**
   * ── THE ORDER THE CABINET SELLS IN, WHICH THE OPERATOR COULD NOT SET ─────
   *
   * `AddOn.orderIndex` decides the catalogue's order for every customer
   * (`add-ons.service.ts` sorts by it, `listForPlan` too), and the panel showed
   * the order without offering any way to change it — the only way was
   * recreating the rows. `PATCH /admin/add-ons/reorder` is its direct twin on
   * the Plans page, where dragging has always worked.
   */
  const [localOrder, setLocalOrder] = useState<AddOn[] | null>(null)
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )
  const displayedAddOns = useMemo<readonly AddOn[]>(
    () => localOrder ?? items,
    [localOrder, items],
  )

  const reorderMutation = useMutation({
    mutationFn: (orderedIds: readonly string[]) =>
      api
        .patch('/admin/add-ons/reorder', { orderedIds })
        .then((response) => expectArray<AddOn>(response.data)),
    onSuccess: (rows) => {
      queryClient.setQueryData(['admin', 'add-ons'], rows)
      setLocalOrder(null)
    },
    onError: (err) => {
      // The server refused and the old order still holds: drop the optimistic
      // one rather than leaving the screen showing a move that did not save.
      setLocalOrder(null)
      toast.error(getErrorMessage(err, t('addOnsPage.reorderFailed')))
    },
  })

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const current = [...displayedAddOns]
    const from = current.findIndex((addOn) => addOn.id === active.id)
    const to = current.findIndex((addOn) => addOn.id === over.id)
    if (from === -1 || to === -1) return
    const next = arrayMove(current, from, to)
    setLocalOrder(next)
    reorderMutation.mutate(next.map((addOn) => addOn.id))
  }

  const activeCount = items.filter((a) => a.isActive).length
  const trafficCount = items.filter((a) => a.type === 'EXTRA_TRAFFIC').length
  const devicesCount = items.filter((a) => a.type === 'EXTRA_DEVICES').length

  return (
    <div className="space-y-6">
      <FadeIn>
        <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
          <div className="min-w-0 sm:flex-1 sm:basis-60">
            <PageTitle icon={Puzzle} title={t('addOnsPage.title')} />
            <p className="text-muted-foreground">{t('addOnsPage.subtitle')}</p>
          </div>
          <Button
            onClick={() => {
              setEditingAddOn(null)
              setShowDialog(true)
            }}
          >
            <Plus className="h-4 w-4 mr-2" /> {t('addOnsPage.create')}
          </Button>
        </div>
      </FadeIn>

      <Tabs defaultValue="list" className="space-y-4">
        <TabsList className="flex-wrap">
          <TabsTrigger value="list" className="gap-2">
            <List className="h-4 w-4" /> {t('addOnsPage.tabs.list')}
          </TabsTrigger>
          <TabsTrigger value="stats" className="gap-2">
            <BarChart3 className="h-4 w-4" /> {t('addOnsPage.tabs.stats')}
          </TabsTrigger>
          <TabsTrigger value="entitlements" className="gap-2">
            <Activity className="h-4 w-4" /> {t('addOnsPage.tabs.entitlements')}
          </TabsTrigger>
          {/* The words of this tab live in the lazy `addOns` bundle the route
              loads (`withFeatureBundle`), not in the core dictionary. */}
          <TabsTrigger value="settings" className="gap-2">
            <SlidersHorizontal className="h-4 w-4" /> {t('addOnSwitches.tab')}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="list" className="space-y-4">
          {isLoading ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-28 w-full rounded-lg" />
          ))}
        </div>
      ) : !items.length ? (
        <Card>
          <CardContent className="py-16 text-center">
            <p className="text-muted-foreground mb-4">{t('addOnsPage.empty')}</p>
            <Button
              onClick={() => {
                setEditingAddOn(null)
                setShowDialog(true)
              }}
            >
              <Plus className="h-4 w-4 mr-2" /> {t('addOnsPage.createFirst')}
            </Button>
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Summary cards */}
          <div className="grid gap-3 grid-cols-2 sm:grid-cols-4">
            <div className="rounded-lg border bg-card p-3 text-center">
              <p className="text-2xl font-bold">{items.length}</p>
              <p className="text-xs text-muted-foreground">{t('addOnsPage.summary.total')}</p>
            </div>
            <div className="rounded-lg border bg-card p-3 text-center">
              <p className="text-2xl font-bold text-emerald-500">{activeCount}</p>
              <p className="text-xs text-muted-foreground">{t('addOnsPage.summary.active')}</p>
            </div>
            <div className="rounded-lg border bg-card p-3 text-center">
              <p className="text-2xl font-bold text-blue-500">{trafficCount}</p>
              <p className="text-xs text-muted-foreground">{t('addOnsPage.summary.traffic')}</p>
            </div>
            <div className="rounded-lg border bg-card p-3 text-center">
              <p className="text-2xl font-bold text-purple-500">{devicesCount}</p>
              <p className="text-xs text-muted-foreground">{t('addOnsPage.summary.devices')}</p>
            </div>
          </div>

          {/* Add-on grid — free drag-and-drop reorder (sets the cabinet order) */}
          <p className="text-xs text-muted-foreground">{t('addOnsPage.orderHint')}</p>
          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={displayedAddOns.map((a) => a.id)} strategy={rectSortingStrategy}>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 items-start">
                {displayedAddOns.map((addOn) => (
                  <SortableAddOnCard
                    key={addOn.id}
                    addOn={addOn}
                    onEdit={handleEdit}
                    onToggleActive={(isActive) =>
                      toggleActiveMutation.mutate({ id: addOn.id, isActive })
                    }
                    onArchive={() => setArchiveConfirmId(addOn.id)}
                    onDelete={() => setDeleteConfirmId(addOn.id)}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>
        </>
      )}

        </TabsContent>

        <TabsContent value="stats">
          <AddOnsStatsTab />
        </TabsContent>

        <TabsContent value="entitlements">
          <AddOnEntitlementsTab />
        </TabsContent>

        <TabsContent value="settings">
          <AddOnSwitchesCard />
        </TabsContent>
      </Tabs>

      {/* Create/Edit Dialog */}
      <AddOnDialog
        open={showDialog}
        onOpenChange={handleCloseDialog}
        addOn={editingAddOn}
      />

      {/* Archive Confirmation */}
      <Dialog open={!!archiveConfirmId} onOpenChange={() => setArchiveConfirmId(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('addOnsPage.archiveConfirmTitle')}</DialogTitle>
            <DialogDescription>{t('addOnsPage.archiveConfirmText')}</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setArchiveConfirmId(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              onClick={() => archiveConfirmId && archiveMutation.mutate(archiveConfirmId)}
              disabled={archiveMutation.isPending}
            >
              {archiveMutation.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {t('addOnsPage.archiveConfirm')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation */}
      <Dialog
        open={!!deleteConfirmId}
        onOpenChange={() => setDeleteConfirmId(null)}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{t('addOnsPage.deleteConfirmTitle')}</DialogTitle>
            <DialogDescription>{t('addOnsPage.deleteConfirmText')}</DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setDeleteConfirmId(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="destructive"
              onClick={() =>
                deleteConfirmId && deleteMutation.mutate(deleteConfirmId)
              }
              disabled={deleteMutation.isPending}
            >
              {deleteMutation.isPending && (
                <Loader2 className="h-4 w-4 mr-2 animate-spin" />
              )}
              {t('addOnsPage.deleteConfirm')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}

// ── Add-On Create/Edit Dialog ─────────────────────────────────────────────────

/**
 * One sortable add-on card.
 *
 * Extracted from the page so the grid can be a `SortableContext`:
 * `useSortable` is a hook, so it cannot live inside `.map`.
 *
 * The handle is a real `<button>` with dnd-kit's keyboard listeners, exactly
 * as `SortablePlanCard` does it — dragging is not the only way to reorder, and
 * a screen that only answers a mouse is not reorderable for every operator.
 */
function SortableAddOnCard({
  addOn,
  onEdit,
  onToggleActive,
  onArchive,
  onDelete,
}: {
  addOn: AddOn
  onEdit: (addOn: AddOn) => void
  onToggleActive: (isActive: boolean) => void
  onArchive: () => void
  onDelete: () => void
}) {
  const { t } = useTranslation()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: addOn.id,
  })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    zIndex: isDragging ? 10 : undefined,
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        'min-w-0 rounded-lg border bg-card transition-all hover:shadow-md',
        !addOn.isActive && 'opacity-60',
        isDragging && 'opacity-80 shadow-lg',
      )}
    >
      <div className="px-3 py-2.5 space-y-2">
        {/* Title row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 basis-32 items-center gap-1.5">
            <button
              type="button"
              className="shrink-0 cursor-grab touch-none text-muted-foreground hover:text-foreground active:cursor-grabbing focus:outline-none"
              aria-label={t('addOnsPage.aria.drag')}
              {...attributes}
              {...listeners}
            >
              <GripVertical className="h-3.5 w-3.5" />
            </button>
            <span className="font-semibold text-sm truncate" title={addOn.name}>
              {addOn.name}
            </span>
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-0.5">
            <Switch
              checked={addOn.isActive}
              onCheckedChange={onToggleActive}
              className="scale-75"
              aria-label={t('addOnsPage.aria.toggleActive')}
            />
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7"
              onClick={() => onEdit(addOn)}
              aria-label={t('addOnsPage.aria.edit')}
            >
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            {addOn.archivedAt ? null : (
              <Button
                size="icon"
                variant="ghost"
                className="h-7 w-7 text-amber-600"
                onClick={onArchive}
                aria-label={t('addOnsPage.aria.archive')}
              >
                <Archive className="h-3.5 w-3.5" />
              </Button>
            )}
            <Button
              size="icon"
              variant="ghost"
              className="h-7 w-7 text-destructive"
              onClick={onDelete}
              aria-label={t('addOnsPage.aria.delete')}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {/* Badges row */}
        <div className="flex items-center gap-1 flex-wrap">
          <Badge
            variant={addOn.isActive ? 'default' : 'secondary'}
            className="text-[10px] px-1.5 py-0"
          >
            {addOn.isActive ? t('addOnsPage.active') : t('addOnsPage.inactive')}
          </Badge>
          <Badge variant="outline" className="text-[10px] px-1.5 py-0">
            {t(`addOnsPage.types.${addOn.type}`)}
          </Badge>
          {/* An archived add-on is out of the catalog for good; the card says so
              rather than looking like a live one that someone switched off. */}
          {addOn.archivedAt ? (
            <Badge variant="destructive" className="text-[10px] px-1.5 py-0">
              {t('addOnsPage.archivedBadge')}
            </Badge>
          ) : null}
          <Badge variant="secondary" className="text-[10px] px-1.5 py-0 font-mono">
            {addOn.value}{' '}
            {addOn.type === 'EXTRA_TRAFFIC' ? 'GB' : t('addOnsPage.devices')}
          </Badge>
          {addOn.applicablePlanIds.length > 0 && (
            <Badge variant="outline" className="text-[10px] px-1.5 py-0">
              {t('addOnsPage.plansCount', {
                count: addOn.applicablePlanIds.length,
              })}
            </Badge>
          )}
          {/* The catalogue version a purchase pins: the first number to compare
              when a receipt and the catalogue disagree about an entitlement. */}
          {typeof addOn.revision === 'number' ? (
            <Badge variant="outline" className="text-[10px] px-1.5 py-0 font-mono">
              {t('addOnsPage.revision', { revision: addOn.revision })}
            </Badge>
          ) : null}
        </div>

        {/* Prices row */}
        <div className="flex flex-wrap gap-1 pt-1 border-t">
          {addOn.prices.length === 0 ? (
            <span className="text-xs text-muted-foreground">{t('addOnsPage.noPrices')}</span>
          ) : (
            addOn.prices.map((p, i) => (
              <Badge key={i} variant="secondary" className="text-[10px] px-1.5 py-0 font-mono">
                {p.price} {p.currency}
              </Badge>
            ))
          )}
        </div>
      </div>
    </div>
  )
}

function AddOnDialog({
  open,
  onOpenChange,
  addOn,
}: {
  open: boolean
  onOpenChange: () => void
  addOn: AddOn | null
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [type, setType] = useState<'EXTRA_TRAFFIC' | 'EXTRA_DEVICES' | 'RESET_TRAFFIC'>(
    'EXTRA_TRAFFIC',
  )
  const [freeUsesPerTerm, setFreeUsesPerTerm] = useState('0')
  const [icon, setIcon] = useState<string | null>(null)
  const [value, setValue] = useState('1')
  const [isActive, setIsActive] = useState(true)
  const [selectedPlanIds, setSelectedPlanIds] = useState<string[]>([])
  const [prices, setPrices] = useState<{ currency: string; price: string }[]>([
    { currency: 'RUB', price: '' },
  ])
  const [cashbackMode, setCashbackMode] = useState<AddOnCashbackMode>('INHERIT')
  const [cashbackPercent, setCashbackPercent] = useState('')
  const [cashbackPoints, setCashbackPoints] = useState('')

  // Reset/populate form when dialog opens
  // TODO: refactor — initialize state from `addOn` via key prop instead of mirroring in an effect.
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!open) return
    if (addOn) {
      setName(addOn.name)
      setDescription(addOn.description ?? '')
      setType(addOn.type)
      setIcon(addOn.icon ?? null)
      setValue(addOn.value.toString())
      setIsActive(addOn.isActive)
      setSelectedPlanIds(addOn.applicablePlanIds)
      setPrices(
        addOn.prices.length > 0
          ? addOn.prices.map((p) => ({
              currency: p.currency,
              price: p.price.toString(),
            }))
          : [{ currency: 'RUB', price: '' }],
      )
      setCashbackMode(addOn.cashbackMode ?? 'INHERIT')
      setCashbackPercent(addOn.cashbackPercent?.toString() ?? '')
      setCashbackPoints(addOn.cashbackPoints?.toString() ?? '')
    } else {
      setName('')
      setDescription('')
      setType('EXTRA_TRAFFIC')
      setIcon(null)
      setValue('1')
      setIsActive(true)
      setSelectedPlanIds([])
      setPrices([{ currency: 'RUB', price: '' }])
      setCashbackMode('INHERIT')
      setCashbackPercent('')
      setCashbackPoints('')
    }
  }, [open, addOn])
  /* eslint-enable react-hooks/set-state-in-effect */

  const { data: plans } = usePlans()

  const createMutation = useMutation({
    mutationFn: (input: AddOnFormData) => api.post('/admin/add-ons', input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'add-ons'] })
      toast.success(t('addOnsPage.created'))
      onOpenChange()
    },
    onError: (err) =>
      toast.error(getErrorMessage(err, t('addOnsPage.createFailed'))),
  })

  const updateMutation = useMutation({
    mutationFn: (input: AddOnFormData) =>
      api.patch(`/admin/add-ons/${addOn!.id}`, input),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'add-ons'] })
      toast.success(t('addOnsPage.updated'))
      onOpenChange()
    },
    onError: (err) =>
      toast.error(getErrorMessage(err, t('addOnsPage.updateFailed'))),
  })

  const isPending = createMutation.isPending || updateMutation.isPending

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    const formData: AddOnFormData = {
      name,
      description: description || undefined,
      type,
      icon: icon ?? null,
      // A reset grants nothing, so `value` is meaningless for it. Sent as `1`
      // rather than left to whatever the form last held: the column is NOT NULL
      // and a stale "50" would read as "+50 GB" to anybody inspecting the row.
      value: type === 'RESET_TRAFFIC' ? 1 : parseInt(value, 10),
      // Only the reset reads this, and only the reset should be able to set it:
      // a free allowance on a grant would be a second, undocumented way to give
      // away traffic.
      ...(type === 'RESET_TRAFFIC'
        ? { freeUsesPerTerm: Math.max(0, parseInt(freeUsesPerTerm, 10) || 0) }
        : {}),
      isActive,
      applicablePlanIds: selectedPlanIds,
      prices: prices
        .filter((p) => p.price.trim() !== '' && parseFloat(p.price) >= 0)
        .map((p) => ({ currency: p.currency, price: p.price.trim() })),
      cashbackMode,
      // Only the number the mode reads is sent. The API nulls the other one,
      // so a percent typed and then abandoned for FIXED cannot come back to
      // life on the next switch — the same discipline as `freeUsesPerTerm`.
      ...(cashbackMode === 'PERCENT'
        ? { cashbackPercent: Math.min(100, Math.max(0, parseInt(cashbackPercent, 10) || 0)) }
        : {}),
      ...(cashbackMode === 'FIXED'
        ? { cashbackPoints: Math.max(0, parseInt(cashbackPoints, 10) || 0) }
        : {}),
    }
    if (addOn) {
      updateMutation.mutate(formData)
    } else {
      createMutation.mutate(formData)
    }
  }

  function addPriceRow() {
    setPrices((prev) => [...prev, { currency: 'USD', price: '' }])
  }

  function removePriceRow(idx: number) {
    setPrices((prev) => prev.filter((_, i) => i !== idx))
  }

  function togglePlan(planId: string) {
    setSelectedPlanIds((prev) =>
      prev.includes(planId) ? prev.filter((id) => id !== planId) : [...prev, planId],
    )
  }

  return (
    <Dialog open={open} onOpenChange={() => onOpenChange()}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {addOn ? t('addOnsPage.editTitle') : t('addOnsPage.createTitle')}
          </DialogTitle>
          <DialogDescription>
            {addOn ? t('addOnsPage.editDescription') : t('addOnsPage.createDescription')}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label>{t('addOnsPage.form.name')} *</Label>
            <EmojiTextInput
              value={name}
              onChange={setName}
              placeholder={t('addOnsPage.form.namePlaceholder')}
              required
              emojiAriaLabel={t('emojiPicker.trigger')}
            />
          </div>

          <div className="space-y-2">
            <Label>{t('addOnsPage.form.description')}</Label>
            <EmojiTextInput
              value={description}
              onChange={setDescription}
              placeholder={t('addOnsPage.form.descriptionPlaceholder')}
              emojiAriaLabel={t('emojiPicker.trigger')}
            />
          </div>

          <div className="grid gap-4 grid-cols-2">
            <div className="space-y-2">
              <div className="flex items-center gap-1.5">
                <Label>{t('addOnsPage.form.type')}</Label>
                {/* The consequence is stated WHERE THE CHOICE IS MADE. A reset
                    behaves unlike every other add-on — it grants nothing, it
                    cannot be refunded, and it leaves bought gigabytes alone —
                    and none of that is inferable from a name in a dropdown. */}
                {type === 'RESET_TRAFFIC' ? (
                  <TooltipProvider delayDuration={150}>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          aria-label={t('addOnsPage.form.resetInfoAria')}
                          className="inline-flex text-amber-500 transition-colors hover:text-amber-400"
                        >
                          <Info className="h-4 w-4" />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent className="max-w-sm text-xs leading-snug">
                        {t('addOnsPage.form.resetInfo')}
                      </TooltipContent>
                    </Tooltip>
                  </TooltipProvider>
                ) : null}
              </div>
              <Select value={type} onValueChange={(v) => setType(v as typeof type)}>
                <SelectTrigger aria-label={t('addOnsPage.form.type')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ADD_ON_TYPES.map((t2) => (
                    <SelectItem key={t2} value={t2}>
                      {t(`addOnsPage.types.${t2}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-2">
              <Label>
                {type === 'RESET_TRAFFIC'
                  ? t('addOnsPage.form.freeUses')
                  : t('addOnsPage.form.value')}
              </Label>
              <Input
                type="number"
                min={type === 'RESET_TRAFFIC' ? '0' : '1'}
                value={type === 'RESET_TRAFFIC' ? freeUsesPerTerm : value}
                onChange={(e) =>
                  type === 'RESET_TRAFFIC'
                    ? setFreeUsesPerTerm(e.target.value)
                    : setValue(e.target.value)
                }
              />
              <p className="text-[11px] text-muted-foreground">
                {type === 'RESET_TRAFFIC'
                  ? t('addOnsPage.form.freeUsesHint')
                  : type === 'EXTRA_TRAFFIC'
                    ? t('addOnsPage.form.valueHintTraffic')
                    : t('addOnsPage.form.valueHintDevices')}
              </p>
            </div>
          </div>

          <LifetimeRule type={type} />

          <div className="flex items-center justify-between">
            <Label>{t('addOnsPage.form.active')}</Label>
            <Switch checked={isActive} onCheckedChange={setIsActive} />
          </div>

          <div className="space-y-2">
            <Label>{t('addOnsPage.form.icon')}</Label>
            <IconPicker value={icon} onChange={setIcon} autoLabel={t('addOnsPage.form.iconAuto')} />
            <p className="text-[11px] text-muted-foreground">{t('addOnsPage.form.iconHint')}</p>
          </div>

          <Separator />

          <div className="space-y-2">
            <Label>{t('addOnsPage.form.plans')}</Label>
            <p className="text-[11px] text-muted-foreground">
              {t('addOnsPage.form.plansHint')}
            </p>
            <div className="flex flex-wrap gap-2 max-h-32 overflow-y-auto">
              {plans?.map((plan) => {
                const planId = String(plan.id)
                const isSelected = selectedPlanIds.includes(planId)
                return (
                  <button
                    key={plan.id}
                    type="button"
                    className={badgeVariants({
                      variant: isSelected ? 'default' : 'outline',
                      className: 'cursor-pointer',
                    })}
                    aria-pressed={isSelected}
                    onClick={() => togglePlan(planId)}
                  >
                    {plan.name}
                  </button>
                )
              })}
              {!plans?.length && (
                <p className="text-xs text-muted-foreground">
                  {t('addOnsPage.form.noPlans')}
                </p>
              )}
            </div>
          </div>

          <Separator />

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>{t('addOnsPage.form.prices')}</Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-7 text-xs"
                onClick={addPriceRow}
              >
                <Plus className="h-3 w-3 mr-1" /> {t('addOnsPage.form.addPrice')}
              </Button>
            </div>
            <div className="space-y-2">
              {prices.map((p, i) => (
                <div key={i} className="flex gap-2">
                  <Select
                    value={p.currency}
                    onValueChange={(v) =>
                      setPrices((prev) =>
                        prev.map((x, j) => (j === i ? { ...x, currency: v } : x)),
                      )
                    }
                  >
                    <SelectTrigger
                      className="w-24"
                      aria-label={t('addOnsPage.form.priceCurrencyAria', { index: i + 1 })}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CURRENCIES.map((c) => (
                        <SelectItem key={c} value={c}>
                          {c}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={p.price}
                    onChange={(e) =>
                      setPrices((prev) =>
                        prev.map((x, j) =>
                          j === i ? { ...x, price: e.target.value } : x,
                        ),
                      )
                    }
                    className="flex-1"
                    aria-label={t('addOnsPage.form.priceAmountAria', { index: i + 1 })}
                  />
                  {prices.length > 1 && (
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      className="h-9 w-9 text-destructive"
                      onClick={() => removePriceRow(i)}
                      aria-label={t('addOnsPage.form.removePriceAria', { index: i + 1 })}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </div>

          <Separator />

          <div className="space-y-2">
            <Label>{t('addOnsPage.form.cashback')}</Label>
            <Select
              value={cashbackMode}
              onValueChange={(v) => setCashbackMode(v as AddOnCashbackMode)}
            >
              <SelectTrigger aria-label={t('addOnsPage.form.cashback')}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ADD_ON_CASHBACK_MODES.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {t(`addOnsPage.form.cashbackModes.${mode}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {cashbackMode === 'PERCENT' && (
              <Input
                type="number"
                min="0"
                max="100"
                step="1"
                required
                value={cashbackPercent}
                onChange={(e) => setCashbackPercent(e.target.value)}
                aria-label={t('addOnsPage.form.cashbackPercentAria')}
              />
            )}
            {cashbackMode === 'FIXED' && (
              <Input
                type="number"
                min="0"
                step="1"
                required
                value={cashbackPoints}
                onChange={(e) => setCashbackPoints(e.target.value)}
                aria-label={t('addOnsPage.form.cashbackPointsAria')}
              />
            )}
            <p className="text-[11px] text-muted-foreground">
              {t(`addOnsPage.form.cashbackHints.${cashbackMode}`)}
            </p>
          </div>

          <Separator />

          <Button type="submit" className="w-full" disabled={isPending || !name.trim()}>
            {isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            {addOn ? t('addOnsPage.form.update') : t('addOnsPage.form.submit')}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}

// ── «Срок действия»: stated, not chosen ────────────────────────────────────

interface LifetimeRuleSettings {
  /** «Докупка трафика до сброса» is on (every stage-4 variable it carries). */
  readonly resetExpiryOn: boolean
  /** «Часовой пояс Remnawave»; 'UTC' when unset. */
  readonly zone: string
}

/** What the rule needs out of `GET /admin/add-on-settings`, read tolerantly: anything unreadable is "off", UTC. */
function readLifetimeRuleSettings(raw: unknown): LifetimeRuleSettings {
  const record = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  const switches = Array.isArray(record.switches) ? (record.switches as unknown[]) : []
  const reset = switches.find(
    (entry) =>
      typeof entry === 'object' && entry !== null && (entry as { name?: unknown }).name === 'trafficResetExpiry',
  ) as { enabled?: unknown } | undefined
  const zoneState = record.remnawaveTimeZone
  const zone =
    typeof zoneState === 'object' && zoneState !== null ? (zoneState as { value?: unknown }).value : undefined
  return {
    resetExpiryOn: reset?.enabled === true,
    zone: typeof zone === 'string' && zone.trim() !== '' ? zone : 'UTC',
  }
}

/**
 * The lifetime the panel gives an add-on of this type — the owner's rule of
 * 24.09.2026, which replaced the operator's choice: devices until the end of
 * the subscription; traffic until the plan's next reset (in Remnawave's zone)
 * while «Докупка трафика до сброса» is on, else until the end of the
 * subscription. A traffic reset has no lifetime and shows none. Read under the
 * switches card's query key, so saving a switch or the zone there refreshes it.
 */
function LifetimeRule({ type }: { readonly type: 'EXTRA_TRAFFIC' | 'EXTRA_DEVICES' | 'RESET_TRAFFIC' }) {
  const { t } = useTranslation()
  const settings = useQuery({
    queryKey: ['admin', 'add-on-settings', 'lifetime-rule'],
    queryFn: async () => readLifetimeRuleSettings((await api.get<unknown>('/admin/add-on-settings')).data),
  })
  if (type === 'RESET_TRAFFIC') return null
  let rule: string | null
  if (type === 'EXTRA_DEVICES') rule = t('addOnLifetimeRule.devices')
  else if (settings.data !== undefined)
    rule = settings.data.resetExpiryOn
      ? t('addOnLifetimeRule.traffic', { zone: settings.data.zone })
      : t('addOnLifetimeRule.trafficOff')
  else rule = settings.isError ? t('addOnLifetimeRule.trafficOff') : null
  return (
    <div className="space-y-1">
      <Label>{t('addOnsPage.form.lifetime')}</Label>
      {rule === null ? null : <p className="text-[11px] text-muted-foreground">{rule}</p>}
    </div>
  )
}

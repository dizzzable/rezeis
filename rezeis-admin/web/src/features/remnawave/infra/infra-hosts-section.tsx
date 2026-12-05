/**
 * Hosts section — drag-and-drop reorder lives here. Order changes are
 * persisted via `POST /api/hosts/actions/reorder` (proxied through our
 * backend). We optimistically update the local list so the row jumps to
 * its new position immediately, then call invalidate on success/failure.
 *
 * Hosts have no native `countryCode` field — the flag column is derived
 * from the first node UUID in `host.nodes[]`, looked up against the
 * already-cached nodes query.
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { Eye, EyeOff, GripVertical, Loader2, MoreVertical, Pencil, Plus, Tag, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { cn, truncate } from '@/lib/utils'

import { remnawaveApi, type RemnawaveHost, type RemnawaveNode } from '../remnawave-api'
import { NodeFlag } from '../remnawave-flags'
import { KEYS } from '../remnawave-query-keys'
import { REZEIS_SEPARATOR_TAG, stripCountryPrefix } from '../remnawave-utils'
import { StatusDot } from '../shared/status-dot'
import { HostEditor } from './host-editor'

export function InfraHostsSection() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { data: hosts, isLoading } = useQuery({ queryKey: KEYS.hosts, queryFn: remnawaveApi.getAllHosts })
  const { data: nodes } = useQuery({ queryKey: KEYS.nodes, queryFn: remnawaveApi.getAllNodes })
  // The inbound a NEW host is created on comes from the config profiles the
  // Catalog tab already reads; no second source of truth.
  const { data: profiles } = useQuery({
    queryKey: KEYS.configProfiles,
    queryFn: remnawaveApi.getConfigProfiles,
  })

  // D4: one host editor and one delete confirmation for the whole list.
  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<RemnawaveHost | null>(null)
  const [deleting, setDeleting] = useState<RemnawaveHost | null>(null)

  const deleteMutation = useMutation({
    mutationFn: (uuid: string) => remnawaveApi.deleteHost(uuid),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: KEYS.hosts })
      toast.success(t('remnaWavePage.hosts.editor.deleted'))
      setDeleting(null)
    },
    onError: () => toast.error(t('remnaWavePage.hosts.editor.deleteFailed')),
  })

  // Resolve a country code per host by walking host.nodes[] and pulling the
  // first reachable countryCode. Memoised across renders so each row's flag
  // lookup is O(1).
  const nodeCountryByUuid = useMemo(() => {
    const map = new Map<string, string>()
    if (!nodes) return map
    for (const node of nodes as RemnawaveNode[]) {
      if (node.countryCode) map.set(node.uuid, node.countryCode)
    }
    return map
  }, [nodes])

  function resolveHostCountry(host: RemnawaveHost): string {
    for (const uuid of host.nodes ?? []) {
      const code = nodeCountryByUuid.get(uuid)
      if (code) return code
    }
    // Fallback: try to grab a 2-letter prefix from the remark itself
    // (operators often prefix host names with the ISO code).
    const prefixMatch = /^\s*([A-Z]{2})\b/i.exec(host.remark ?? '')
    return prefixMatch ? prefixMatch[1].toUpperCase() : ''
  }

  // Local copy for optimistic ordering. Resyncs when the upstream list changes.
  const [order, setOrder] = useState<RemnawaveHost[]>([])
  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (hosts) {
      setOrder([...hosts].sort((a, b) => a.viewPosition - b.viewPosition))
          }
  }, [hosts])
  /* eslint-enable react-hooks/set-state-in-effect */

  const reorderMutation = useMutation({
    mutationFn: (uuids: string[]) => remnawaveApi.reorderHosts(uuids),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: KEYS.hosts })
      toast.success(t('remnaWavePage.hosts.toasts.reordered'))
    },
    onError: () => {
      toast.error(t('remnaWavePage.hosts.toasts.reorderFailed'))
      void queryClient.invalidateQueries({ queryKey: KEYS.hosts })
    },
  })

  // `REZEIS:SEPARATOR` is what the cabinet reads to draw a section heading in
  // the subscriber's server list. Until now it could only be typed in
  // Remnawave's own UI; the panel writes it through the same host PATCH used
  // for any other tag.
  const separatorMutation = useMutation({
    mutationFn: ({ uuid, enabled }: { readonly uuid: string; readonly enabled: boolean }) =>
      remnawaveApi.setHostTag(uuid, REZEIS_SEPARATOR_TAG, enabled),
    onSuccess: (_result, variables) => {
      void queryClient.invalidateQueries({ queryKey: KEYS.hosts })
      toast.success(
        variables.enabled
          ? t('remnaWavePage.hosts.toasts.separatorAdded')
          : t('remnaWavePage.hosts.toasts.separatorRemoved'),
      )
    },
    onError: () => toast.error(t('remnaWavePage.hosts.toasts.separatorFailed')),
  })

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  )

  function handleDragEnd(event: DragEndEvent): void {
    const { active, over } = event
    if (!over || active.id === over.id) return
    setOrder((prev) => {
      const oldIndex = prev.findIndex((h) => h.uuid === active.id)
      const newIndex = prev.findIndex((h) => h.uuid === over.id)
      if (oldIndex === -1 || newIndex === -1) return prev
      const next = arrayMove(prev, oldIndex, newIndex)
      reorderMutation.mutate(next.map((h) => h.uuid))
      return next
    })
  }

  if (isLoading) {
    return (
      <Card>
        <CardContent className="flex h-32 items-center justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden />
        </CardContent>
      </Card>
    )
  }

  if (order.length === 0) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-3 py-8 text-center text-sm text-muted-foreground">
          <p>{t('remnaWavePage.hosts.empty')}</p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setEditing(null)
              setEditorOpen(true)
            }}
          >
            <Plus className="mr-1 h-3.5 w-3.5" aria-hidden />
            {t('remnaWavePage.hosts.add')}
          </Button>
        </CardContent>
        <HostEditor
          open={editorOpen}
          target={editing}
          profiles={profiles ?? []}
          onOpenChange={setEditorOpen}
        />
      </Card>
    )
  }

  return (
    <Card>
      <CardContent className="p-2">
        <div className="flex justify-end pb-1">
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              setEditing(null)
              setEditorOpen(true)
            }}
          >
            <Plus className="mr-1 h-3.5 w-3.5" aria-hidden />
            {t('remnaWavePage.hosts.add')}
          </Button>
        </div>
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={order.map((h) => h.uuid)} strategy={verticalListSortingStrategy}>
            <ul className="divide-y divide-border/60">
              {order.map((host) => (
                <SortableHostRow
                  key={host.uuid}
                  host={host}
                  countryCode={resolveHostCountry(host)}
                  separatorPending={
                    separatorMutation.isPending && separatorMutation.variables?.uuid === host.uuid
                  }
                  onToggleSeparator={(enabled) =>
                    separatorMutation.mutate({ uuid: host.uuid, enabled })
                  }
                  onEdit={() => {
                    setEditing(host)
                    setEditorOpen(true)
                  }}
                  onDelete={() => setDeleting(host)}
                />
              ))}
            </ul>
          </SortableContext>
        </DndContext>
      </CardContent>

      <HostEditor
        open={editorOpen}
        target={editing}
        profiles={profiles ?? []}
        onOpenChange={setEditorOpen}
      />

      <AlertDialog open={deleting !== null} onOpenChange={(open) => (!open ? setDeleting(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('remnaWavePage.hosts.editor.deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('remnaWavePage.hosts.editor.deleteDescription', { name: deleting?.remark ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('remnaWavePage.hosts.editor.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleteMutation.isPending}
              onClick={(event) => {
                event.preventDefault()
                if (deleting !== null) deleteMutation.mutate(deleting.uuid)
              }}
            >
              {deleteMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              {t('remnaWavePage.hosts.editor.deleteConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}

interface SortableHostRowProps {
  readonly host: RemnawaveHost
  readonly countryCode: string
  readonly separatorPending: boolean
  readonly onToggleSeparator: (enabled: boolean) => void
  readonly onEdit: () => void
  readonly onDelete: () => void
}

function SortableHostRow({
  host,
  countryCode,
  separatorPending,
  onToggleSeparator,
  onEdit,
  onDelete,
}: SortableHostRowProps) {
  const { t } = useTranslation()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: host.uuid })
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  }

  const status: 'online' | 'disabled' = host.isDisabled ? 'disabled' : 'online'
  const statusLabel = host.isDisabled
    ? t('remnaWavePage.hosts.statusDisabled')
    : host.isHidden
      ? t('remnaWavePage.hosts.statusHidden')
      : t('remnaWavePage.hosts.statusActive')
  const isSeparator = (host.tags ?? []).includes(REZEIS_SEPARATOR_TAG)

  return (
    <li
      ref={setNodeRef}
      style={style}
      className={cn(
        'group flex items-center gap-3 px-3 py-2.5',
        isDragging && 'z-10 rounded-md bg-accent/40 shadow-sm',
      )}
    >
      <button
        {...attributes}
        {...listeners}
        type="button"
        className="cursor-grab text-muted-foreground/50 transition hover:text-muted-foreground active:cursor-grabbing"
        aria-label={t('remnaWavePage.hosts.dragHandle')}
      >
        <GripVertical className="h-4 w-4" />
      </button>

      <NodeFlag code={countryCode} title={countryCode || undefined} />

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="truncate text-sm font-medium">{stripCountryPrefix(host.remark, countryCode)}</p>
          {host.isHidden ? (
            <Badge variant="outline" className="px-1.5 text-[10px] font-normal">
              <EyeOff className="mr-1 h-3 w-3" />{t('remnaWavePage.hosts.statusHidden')}
            </Badge>
          ) : (
            <Eye className="h-3 w-3 text-muted-foreground/40" aria-hidden />
          )}
        </div>
        <p className="truncate font-mono text-xs text-muted-foreground">
          {host.address}:{host.port}
          {host.securityLayer && host.securityLayer !== 'DEFAULT' ? ` · ${host.securityLayer}` : null}
        </p>
        {host.tags && host.tags.length > 0 ? (
          <div className="mt-1 flex flex-wrap gap-1">
            {host.tags.map((tag) => (
              <Badge key={tag} variant="secondary" className="px-1.5 text-[10px] font-normal">
                {tag}
              </Badge>
            ))}
          </div>
        ) : null}
      </div>

      {isSeparator ? (
        <Badge variant="outline" className="shrink-0 px-1.5 text-[10px] font-normal">
          {t('remnaWavePage.hosts.separatorBadge')}
        </Badge>
      ) : null}

      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-7 w-7 shrink-0"
        disabled={separatorPending}
        aria-label={
          isSeparator
            ? t('remnaWavePage.hosts.separatorRemove')
            : t('remnaWavePage.hosts.separatorMake')
        }
        title={
          isSeparator
            ? t('remnaWavePage.hosts.separatorRemove')
            : t('remnaWavePage.hosts.separatorMake')
        }
        onClick={() => onToggleSeparator(!isSeparator)}
      >
        {separatorPending ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
        ) : (
          <Tag className={cn('h-3.5 w-3.5', isSeparator ? 'text-primary' : 'text-muted-foreground/60')} aria-hidden />
        )}
      </Button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0"
            aria-label={t('remnaWavePage.hosts.rowActionsLabel')}
          >
            <MoreVertical className="h-3.5 w-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={onEdit}>
            <Pencil className="mr-2 h-3.5 w-3.5" />
            {t('remnaWavePage.hosts.actions.edit')}
          </DropdownMenuItem>
          <DropdownMenuItem onClick={onDelete}>
            <Trash2 className="mr-2 h-3.5 w-3.5" />
            {t('remnaWavePage.hosts.actions.delete')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <StatusDot status={status} label={statusLabel} className="shrink-0" />

      <span className="ml-2 hidden font-mono text-[10px] text-muted-foreground/70 md:inline">
        {truncate(host.uuid, 8)}
      </span>
    </li>
  )
}

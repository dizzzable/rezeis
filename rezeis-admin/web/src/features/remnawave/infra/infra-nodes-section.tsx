/**
 * Nodes table — drop-in replacement for the legacy NodesTab.
 *
 * Visual upgrades vs. legacy:
 *   - First column shows a country flag SVG with a tooltip + ISO code.
 *   - Status column uses <StatusDot /> with the live pulse on online nodes.
 *   - Traffic column renders a coloured <MetricBar /> instead of a bare
 *     `usedBytes / limitBytes` string.
 *   - Per-row "Restart" / "Disable" / "Reset traffic" actions kept intact.
 */
import { Fragment, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, MoreVertical, Pencil, Plus, Power, RotateCcw, Trash2 } from 'lucide-react'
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
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

import { remnawaveApi, type RemnawaveNode } from '../remnawave-api'
import { NodeFlag } from '../remnawave-flags'
import { KEYS } from '../remnawave-query-keys'
import { formatBytes, formatUptime, stripCountryPrefix } from '../remnawave-utils'
import { activeLocale } from '@/lib/utils'
import { MetricBar } from '../shared/metric-bar'
import { StatusDot } from '../shared/status-dot'
import { NodeEditor } from './node-editor'

export function InfraNodesSection() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const { data: nodes, isLoading } = useQuery({ queryKey: KEYS.nodes, queryFn: remnawaveApi.getAllNodes })
  // A NEW node is bound to one config profile and its inbounds; the profiles
  // are the same read the Catalog tab makes.
  const { data: profiles } = useQuery({
    queryKey: KEYS.configProfiles,
    queryFn: remnawaveApi.getConfigProfiles,
  })

  // D4: one node editor and one delete confirmation for the whole table.
  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<RemnawaveNode | null>(null)
  const [deleting, setDeleting] = useState<RemnawaveNode | null>(null)

  const deleteMutation = useMutation({
    mutationFn: (uuid: string) => remnawaveApi.deleteNode(uuid),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: KEYS.nodes })
      toast.success(t('remnaWavePage.nodes.editor.deleted'))
      setDeleting(null)
    },
    onError: () => toast.error(t('remnaWavePage.nodes.editor.deleteFailed')),
  })

  const enableMutation = useMutation({
    mutationFn: remnawaveApi.enableNode,
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: KEYS.nodes }); toast.success(t('remnaWavePage.nodes.toasts.enabled')) },
    onError: () => toast.error(t('remnaWavePage.nodes.toasts.enableFailed')),
  })
  const disableMutation = useMutation({
    mutationFn: remnawaveApi.disableNode,
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: KEYS.nodes }); toast.success(t('remnaWavePage.nodes.toasts.disabled')) },
    onError: () => toast.error(t('remnaWavePage.nodes.toasts.disableFailed')),
  })
  const restartMutation = useMutation({
    mutationFn: remnawaveApi.restartNode,
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: KEYS.nodes }); toast.success(t('remnaWavePage.nodes.toasts.restarted')) },
    onError: () => toast.error(t('remnaWavePage.nodes.toasts.restartFailed')),
  })
  const resetTrafficMutation = useMutation({
    mutationFn: remnawaveApi.resetNodeTraffic,
    onSuccess: () => { void queryClient.invalidateQueries({ queryKey: KEYS.nodes }); toast.success(t('remnaWavePage.nodes.toasts.trafficReset')) },
    onError: () => toast.error(t('remnaWavePage.nodes.toasts.trafficResetFailed')),
  })

  if (isLoading) {
    return (
      <Card>
        <CardContent className="flex h-32 items-center justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden />
        </CardContent>
      </Card>
    )
  }

  if (!nodes || nodes.length === 0) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center gap-3 py-8 text-center text-sm text-muted-foreground">
          <p>{t('remnaWavePage.nodes.empty')}</p>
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
            {t('remnaWavePage.nodes.add')}
          </Button>
        </CardContent>
        <NodeEditor
          open={editorOpen}
          target={editing}
          profiles={profiles ?? []}
          onOpenChange={setEditorOpen}
        />
      </Card>
    )
  }

  const sorted = [...nodes].sort((a, b) => a.viewPosition - b.viewPosition)

  return (
    <Card>
      <CardContent className="px-0 pb-0 pt-0">
        <div className="flex justify-end px-4 pt-2">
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
            {t('remnaWavePage.nodes.add')}
          </Button>
        </div>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('remnaWavePage.nodes.columns.node')}</TableHead>
              <TableHead>{t('remnaWavePage.nodes.columns.status')}</TableHead>
              <TableHead>{t('remnaWavePage.nodes.columns.address')}</TableHead>
              <TableHead className="min-w-[180px]">{t('remnaWavePage.nodes.columns.traffic')}</TableHead>
              <TableHead className="text-right">{t('remnaWavePage.nodes.columns.users')}</TableHead>
              <TableHead className="text-right">{t('remnaWavePage.nodes.columns.uptime')}</TableHead>
              <TableHead className="w-10" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((node) => (
              <NodeRow
                key={node.uuid}
                node={node}
                onEnable={() => enableMutation.mutate(node.uuid)}
                onDisable={() => disableMutation.mutate(node.uuid)}
                onRestart={() => restartMutation.mutate(node.uuid)}
                onResetTraffic={() => resetTrafficMutation.mutate(node.uuid)}
                onEdit={() => {
                  setEditing(node)
                  setEditorOpen(true)
                }}
                onDelete={() => setDeleting(node)}
                pending={
                  (enableMutation.isPending || disableMutation.isPending || restartMutation.isPending || resetTrafficMutation.isPending) &&
                  // Pending state from any mutation that targeted this row — undici-style heuristic.
                  [enableMutation.variables, disableMutation.variables, restartMutation.variables, resetTrafficMutation.variables].includes(node.uuid)
                }
              />
            ))}
          </TableBody>
        </Table>
      </CardContent>

      <NodeEditor
        open={editorOpen}
        target={editing}
        profiles={profiles ?? []}
        onOpenChange={setEditorOpen}
      />

      <AlertDialog open={deleting !== null} onOpenChange={(open) => (!open ? setDeleting(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('remnaWavePage.nodes.editor.deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('remnaWavePage.nodes.editor.deleteDescription', { name: deleting?.name ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('remnaWavePage.nodes.editor.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleteMutation.isPending}
              onClick={(event) => {
                event.preventDefault()
                if (deleting !== null) deleteMutation.mutate(deleting.uuid)
              }}
            >
              {deleteMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              {t('remnaWavePage.nodes.editor.deleteConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  )
}

interface NodeRowProps {
  readonly node: RemnawaveNode
  readonly pending: boolean
  readonly onEnable: () => void
  readonly onDisable: () => void
  readonly onRestart: () => void
  readonly onResetTraffic: () => void
  readonly onEdit: () => void
  readonly onDelete: () => void
}

function NodeRow({
  node,
  pending,
  onEnable,
  onDisable,
  onRestart,
  onResetTraffic,
  onEdit,
  onDelete,
}: NodeRowProps) {
  const { t } = useTranslation()
  const [menuOpen, setMenuOpen] = useState(false)

  // `isConnecting` is part of the panel's own state and was ignored here: a
  // node the panel cannot reach YET was drawn as plain offline, and one that is
  // re-establishing a lost connection looked dead.
  const status: 'online' | 'offline' | 'disabled' | 'connecting' = node.isDisabled
    ? 'disabled'
    : node.isConnecting
      ? 'connecting'
      : node.isConnected
        ? 'online'
        : 'offline'
  const statusLabel =
    status === 'online'
      ? t('remnaWavePage.nodes.statusOnline')
      : status === 'connecting'
        ? t('remnaWavePage.nodes.statusConnecting')
        : status === 'offline'
          ? t('remnaWavePage.nodes.statusOffline')
          : t('remnaWavePage.nodes.statusDisabled')

  // The panel's own explanation of the last status change, when it gave one —
  // "Node is not reachable", a TLS error, a version mismatch. It is the only
  // place the REASON a node fell over is ever written down.
  const statusMessage = node.lastStatusMessage
  const statusChange =
    node.lastStatusChange !== null && !Number.isNaN(Date.parse(node.lastStatusChange))
      ? new Date(node.lastStatusChange).toLocaleString(activeLocale())
      : null

  const usedBytes = node.trafficUsedBytes ?? 0
  const limitBytes = node.trafficLimitBytes ?? 0
  const trafficNotTracked = node.isTrafficTrackingActive === false

  return (
    <TableRow className="text-sm">
      <TableCell>
        <div className="flex items-center gap-3">
          <NodeFlag code={node.countryCode} title={node.countryCode} />
          <div className="min-w-0">
            <p className="truncate font-medium">{stripCountryPrefix(node.name, node.countryCode)}</p>
            <div className="mt-0.5 flex flex-wrap items-center gap-1">
              {node.consumptionMultiplier !== 1 ? (
                <Badge
                  variant="outline"
                  className="px-1.5 text-[10px] font-normal tabular-nums"
                  title={t('remnaWavePage.nodes.multiplierHint')}
                >
                  ×{node.consumptionMultiplier}
                </Badge>
              ) : null}
              {trafficNotTracked ? (
                <Badge variant="outline" className="px-1.5 text-[10px] font-normal text-muted-foreground">
                  {t('remnaWavePage.nodes.trafficNotTracked')}
                </Badge>
              ) : null}
              {node.tags.map((tag) => (
                <Badge key={tag} variant="secondary" className="px-1.5 text-[10px] font-normal">
                  {tag}
                </Badge>
              ))}
            </div>
          </div>
        </div>
      </TableCell>
      <TableCell>
        <div className="min-w-0 space-y-0.5">
          {/* A connecting node is amber, not a dead grey: the panel is still
              working on it, and its own word for this state is "connecting". */}
          <StatusDot status={status === 'connecting' ? 'warning' : status} label={statusLabel} />
          {statusMessage ? (
            <p
              className="max-w-[220px] truncate text-[10px] text-muted-foreground"
              title={statusChange !== null ? `${statusMessage} · ${statusChange}` : statusMessage}
            >
              {statusMessage}
            </p>
          ) : null}
          {statusChange !== null ? (
            <p className="text-[10px] text-muted-foreground/70">{statusChange}</p>
          ) : null}
        </div>
      </TableCell>
      <TableCell className="font-mono text-xs text-muted-foreground">
        {node.address}{node.port ? `:${node.port}` : ''}
      </TableCell>
      <TableCell>
        {limitBytes > 0 ? (
          <MetricBar value={usedBytes} max={limitBytes} format={formatBytes} />
        ) : (
          <span className="text-xs tabular-nums text-muted-foreground">{formatBytes(usedBytes)}</span>
        )}
        {node.notifyPercent !== null ? (
          <p className="mt-0.5 text-[10px] text-muted-foreground/70">
            {t('remnaWavePage.nodes.notifyAt', { percent: node.notifyPercent })}
          </p>
        ) : null}
      </TableCell>
      <TableCell className="text-right tabular-nums">{node.usersOnline}</TableCell>
      <TableCell className="text-right text-xs text-muted-foreground">{formatUptime(node.xrayUptime)}</TableCell>
      <TableCell className="text-right">
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={t('remnaWavePage.nodes.rowActionsLabel')}>
              {pending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <MoreVertical className="h-3.5 w-3.5" />}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {node.isDisabled ? (
              <DropdownMenuItem onClick={onEnable}>
                <Power className="mr-2 h-3.5 w-3.5" />{t('remnaActions.enable')}
              </DropdownMenuItem>
            ) : (
              <Fragment>
                <DropdownMenuItem onClick={onDisable}>
                  <Power className="mr-2 h-3.5 w-3.5" />{t('remnaActions.disable')}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={onRestart}>
                  <RotateCcw className="mr-2 h-3.5 w-3.5" />{t('remnaActions.restart')}
                </DropdownMenuItem>
              </Fragment>
            )}
            <DropdownMenuItem onClick={onResetTraffic}>
              <Trash2 className="mr-2 h-3.5 w-3.5" />{t('remnaActions.resetTraffic')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onEdit}>
              <Pencil className="mr-2 h-3.5 w-3.5" />{t('remnaWavePage.nodes.actions.edit')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={onDelete}>
              <Trash2 className="mr-2 h-3.5 w-3.5" />{t('remnaWavePage.nodes.actions.delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  )
}

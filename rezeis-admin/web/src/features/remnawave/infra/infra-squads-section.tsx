/**
 * Squads — internal + external in two compact cards side-by-side. Counts
 * come from the detail-shape backend endpoints we wired earlier.
 *
 * D4 added the write half: create (internal with its inbounds, external with a
 * name), rename, delete. See `squad-editor.tsx` for what an edit deliberately
 * does NOT offer — the current inbound list of an existing squad.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, MoreVertical, Pencil, Plus, Trash2, Users2 } from 'lucide-react'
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
import { Button } from '@/components/ui/button'
import { DataUnavailable } from '@/components/data-unavailable'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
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

import { remnawaveApi } from '../remnawave-api'
import { KEYS } from '../remnawave-query-keys'
import { truncate } from '@/lib/utils'
import { type SquadKind, SquadEditor } from './squad-editor'

interface SquadTarget {
  readonly kind: SquadKind
  readonly uuid: string
  readonly name: string
}

export function InfraSquadsSection() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const {
    data: internal,
    isLoading: iLoading,
    isError: iError,
    refetch: iRefetch,
  } = useQuery({
    queryKey: KEYS.internalSquads,
    queryFn: remnawaveApi.getInternalSquads,
  })
  const {
    data: external,
    isLoading: eLoading,
    isError: eError,
    refetch: eRefetch,
  } = useQuery({
    queryKey: KEYS.externalSquads,
    queryFn: remnawaveApi.getExternalSquads,
  })
  // The inbounds a new internal squad is made of.
  const { data: profiles } = useQuery({
    queryKey: KEYS.configProfiles,
    queryFn: remnawaveApi.getConfigProfiles,
  })
  const isLoading = iLoading || eLoading

  const [editor, setEditor] = useState<{ kind: SquadKind; target: SquadTarget | null } | null>(null)
  const [deleting, setDeleting] = useState<SquadTarget | null>(null)

  const deleteMutation = useMutation({
    mutationFn: async (target: SquadTarget) => {
      if (target.kind === 'internal') {
        await remnawaveApi.deleteInternalSquad(target.uuid)
        return KEYS.internalSquads
      }
      await remnawaveApi.deleteExternalSquad(target.uuid)
      return KEYS.externalSquads
    },
    onSuccess: (key) => {
      void queryClient.invalidateQueries({ queryKey: key })
      toast.success(t('remnaWavePage.squads.editor.deleted'))
      setDeleting(null)
    },
    onError: () => toast.error(t('remnaWavePage.squads.editor.deleteFailed')),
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

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <CardTitle className="flex items-center gap-2 text-sm font-medium">
                <Users2 className="h-4 w-4 text-muted-foreground" aria-hidden />
                {t('remnaWavePage.squads.internal')}
              </CardTitle>
              <CardDescription className="text-xs">
                {t('remnaWavePage.squads.internalDescription', { count: internal?.length ?? 0 })}
              </CardDescription>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setEditor({ kind: 'internal', target: null })}
            >
              <Plus className="mr-1 h-3.5 w-3.5" aria-hidden />
              {t('remnaWavePage.squads.add')}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="px-0 pb-0">
          {iError || !internal ? (
            <DataUnavailable
              className="mx-6 mb-4"
              message={t('remnaWavePage.squads.internalUnavailable')}
              onRetry={() => void iRefetch()}
            />
          ) : internal.length === 0 ? (
            <p className="px-6 pb-4 text-sm text-muted-foreground">{t('remnaWavePage.squads.noInternal')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('remnaWavePage.squads.columns.name')}</TableHead>
                  <TableHead className="text-right">{t('remnaWavePage.squads.columns.members')}</TableHead>
                  <TableHead className="text-right">{t('remnaWavePage.squads.columns.inbounds')}</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {internal.map((squad) => (
                  <TableRow key={squad.uuid}>
                    <TableCell>
                      <p className="font-medium">{squad.name}</p>
                      <p className="font-mono text-[10px] text-muted-foreground/70">{truncate(squad.uuid, 8)}</p>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{squad.membersCount}</TableCell>
                    <TableCell className="text-right tabular-nums">{squad.inboundsCount}</TableCell>
                    <TableCell className="text-right">
                      <SquadRowActions
                        onEdit={() =>
                          setEditor({
                            kind: 'internal',
                            target: { kind: 'internal', uuid: squad.uuid, name: squad.name },
                          })
                        }
                        onDelete={() =>
                          setDeleting({ kind: 'internal', uuid: squad.uuid, name: squad.name })
                        }
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <CardTitle className="flex items-center gap-2 text-sm font-medium">
                <Users2 className="h-4 w-4 text-muted-foreground" aria-hidden />
                {t('remnaWavePage.squads.external')}
              </CardTitle>
              <CardDescription className="text-xs">
                {t('remnaWavePage.squads.externalDescription', { count: external?.length ?? 0 })}
              </CardDescription>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setEditor({ kind: 'external', target: null })}
            >
              <Plus className="mr-1 h-3.5 w-3.5" aria-hidden />
              {t('remnaWavePage.squads.add')}
            </Button>
          </div>
        </CardHeader>
        <CardContent className="px-0 pb-0">
          {eError || !external ? (
            <DataUnavailable
              className="mx-6 mb-4"
              message={t('remnaWavePage.squads.externalUnavailable')}
              onRetry={() => void eRefetch()}
            />
          ) : external.length === 0 ? (
            <p className="px-6 pb-4 text-sm text-muted-foreground">{t('remnaWavePage.squads.noExternal')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('remnaWavePage.squads.columns.name')}</TableHead>
                  <TableHead className="text-right">{t('remnaWavePage.squads.columns.members')}</TableHead>
                  <TableHead className="w-10" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {external.map((squad) => (
                  <TableRow key={squad.uuid}>
                    <TableCell>
                      <p className="font-medium">{squad.name}</p>
                      <p className="font-mono text-[10px] text-muted-foreground/70">{truncate(squad.uuid, 8)}</p>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{squad.membersCount}</TableCell>
                    <TableCell className="text-right">
                      <SquadRowActions
                        onEdit={() =>
                          setEditor({
                            kind: 'external',
                            target: { kind: 'external', uuid: squad.uuid, name: squad.name },
                          })
                        }
                        onDelete={() =>
                          setDeleting({ kind: 'external', uuid: squad.uuid, name: squad.name })
                        }
                      />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <SquadEditor
        kind={editor?.kind ?? 'internal'}
        open={editor !== null}
        target={editor?.target ?? null}
        profiles={profiles ?? []}
        onOpenChange={(open) => {
          if (!open) setEditor(null)
        }}
      />

      <AlertDialog open={deleting !== null} onOpenChange={(open) => (!open ? setDeleting(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('remnaWavePage.squads.editor.deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('remnaWavePage.squads.editor.deleteDescription', { name: deleting?.name ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('remnaWavePage.squads.editor.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleteMutation.isPending}
              onClick={(event) => {
                event.preventDefault()
                if (deleting !== null) deleteMutation.mutate(deleting)
              }}
            >
              {deleteMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              {t('remnaWavePage.squads.editor.deleteConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

function SquadRowActions({
  onEdit,
  onDelete,
}: {
  readonly onEdit: () => void
  readonly onDelete: () => void
}) {
  const { t } = useTranslation()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          aria-label={t('remnaWavePage.squads.rowActionsLabel')}
        >
          <MoreVertical className="h-3.5 w-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onEdit}>
          <Pencil className="mr-2 h-3.5 w-3.5" />
          {t('remnaWavePage.squads.actions.edit')}
        </DropdownMenuItem>
        <DropdownMenuItem onClick={onDelete}>
          <Trash2 className="mr-2 h-3.5 w-3.5" />
          {t('remnaWavePage.squads.actions.delete')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

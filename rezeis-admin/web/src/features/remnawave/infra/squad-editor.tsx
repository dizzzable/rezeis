/**
 * Create / rename one squad from the panel (D4).
 *
 * An INTERNAL squad is a named set of inbounds a plan is sold with; its create
 * body carries the inbound uuids, so the dialog offers every inbound the
 * config profiles publish. An EXTERNAL squad is a set of subscription
 * overrides and its create body carries only a name.
 *
 * An EDIT renames. The inbound list of an existing internal squad is not part
 * of the detail shape this screen reads (`inboundsCount`, not the uuids), so a
 * dialog that offered to "edit" it would have to invent the current selection.
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { remnawaveApi, type RemnawaveConfigProfile } from '../remnawave-api'
import { KEYS } from '../remnawave-query-keys'

export type SquadKind = 'internal' | 'external'

interface SquadEditorProps {
  readonly kind: SquadKind
  readonly open: boolean
  /** `null` = create. */
  readonly target: { readonly uuid: string; readonly name: string } | null
  readonly profiles: readonly RemnawaveConfigProfile[]
  readonly onOpenChange: (open: boolean) => void
}

export function SquadEditor({ kind, open, target, profiles, onOpenChange }: SquadEditorProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const isEdit = target !== null

  const [name, setName] = useState('')
  const [inbounds, setInbounds] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!open) return
    setName(target?.name ?? '')
    setInbounds([])
    setError(null)
  }, [open, target])
  /* eslint-enable react-hooks/set-state-in-effect */

  // Every inbound any profile publishes, deduplicated by uuid — the panel's
  // internal-squad body takes inbound uuids, not tags.
  const allInbounds = Array.from(
    new Map(
      profiles.flatMap((profile) => profile.inbounds.map((inbound) => [inbound.uuid, inbound] as const)),
    ).values(),
  )

  const saveMutation = useMutation({
    mutationFn: async () => {
      const cleanName = name.trim()
      if (cleanName.length < 2) {
        throw new Error(t('remnaWavePage.squads.editor.nameRequired'))
      }
      if (kind === 'external') {
        if (isEdit && target !== null) await remnawaveApi.renameExternalSquad(target.uuid, cleanName)
        else await remnawaveApi.createExternalSquad(cleanName)
        return
      }
      if (isEdit && target !== null) {
        await remnawaveApi.updateInternalSquad(target.uuid, { name: cleanName })
        return
      }
      if (inbounds.length === 0) {
        throw new Error(t('remnaWavePage.squads.editor.inboundsRequired'))
      }
      await remnawaveApi.createInternalSquad(cleanName, inbounds)
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: kind === 'internal' ? KEYS.internalSquads : KEYS.externalSquads,
      })
      toast.success(
        isEdit ? t('remnaWavePage.squads.editor.updated') : t('remnaWavePage.squads.editor.created'),
      )
      onOpenChange(false)
    },
    onError: (cause: unknown) => {
      setError(cause instanceof Error ? cause.message : t('remnaWavePage.squads.editor.failed'))
    },
  })

  function toggleInbound(uuid: string): void {
    setInbounds((prev) =>
      prev.includes(uuid) ? prev.filter((entry) => entry !== uuid) : [...prev, uuid],
    )
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {isEdit
              ? t('remnaWavePage.squads.editor.editTitle', {
                  kind: t(
                    kind === 'internal'
                      ? 'remnaWavePage.squads.internal'
                      : 'remnaWavePage.squads.external',
                  ),
                })
              : t('remnaWavePage.squads.editor.createTitle', {
                  kind: t(
                    kind === 'internal'
                      ? 'remnaWavePage.squads.internal'
                      : 'remnaWavePage.squads.external',
                  ),
                })}
          </DialogTitle>
          <DialogDescription>{t('remnaWavePage.squads.editor.description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="squad-editor-name">{t('remnaWavePage.squads.editor.name')}</Label>
            <Input
              id="squad-editor-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoFocus
            />
          </div>

          {kind === 'internal' && !isEdit ? (
            <div className="space-y-1.5">
              <Label>{t('remnaWavePage.squads.editor.inbounds')}</Label>
              <div className="max-h-48 space-y-1 overflow-y-auto rounded-md border p-2">
                {allInbounds.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {t('remnaWavePage.squads.editor.inboundsEmpty')}
                  </p>
                ) : (
                  allInbounds.map((inbound) => (
                    <label key={inbound.uuid} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={inbounds.includes(inbound.uuid)}
                        onCheckedChange={() => toggleInbound(inbound.uuid)}
                      />
                      <span className="font-mono text-xs">{inbound.tag}</span>
                    </label>
                  ))
                )}
              </div>
            </div>
          ) : null}

          {error !== null ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t('remnaWavePage.squads.editor.cancel')}
          </Button>
          <Button type="button" onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
            {saveMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {t('remnaWavePage.squads.editor.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Create / edit one Remnawave node from the panel (D4).
 *
 * The node is the machine the inbounds run on. A CREATE binds it to one config
 * profile and to the inbounds of that profile that this node serves — the
 * panel's `configProfile: { activeConfigProfileUuid, activeInbounds }` — and
 * those inbounds come from the very profiles the Catalog tab reads.
 *
 * An EDIT deliberately leaves the profile binding alone: moving a live node to
 * another profile is a traffic-affecting change that belongs in Remnawave's own
 * editor, where the computed config is visible. Name, address, port, country,
 * tags and note are the fields an operator corrects here.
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

import {
  remnawaveApi,
  type RemnawaveConfigProfile,
  type RemnawaveNode,
} from '../remnawave-api'
import { KEYS } from '../remnawave-query-keys'

interface NodeEditorProps {
  readonly open: boolean
  readonly target: RemnawaveNode | null
  readonly profiles: readonly RemnawaveConfigProfile[]
  readonly onOpenChange: (open: boolean) => void
}

function parseTags(value: string): string[] {
  return value
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0)
}

export function NodeEditor({ open, target, profiles, onOpenChange }: NodeEditorProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const isEdit = target !== null

  const [name, setName] = useState('')
  const [address, setAddress] = useState('')
  const [port, setPort] = useState('')
  const [countryCode, setCountryCode] = useState('')
  const [tags, setTags] = useState('')
  const [note, setNote] = useState('')
  const [profileUuid, setProfileUuid] = useState('')
  const [inbounds, setInbounds] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)

  const profile = profiles.find((row) => row.uuid === profileUuid)

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!open) return
    setName(target?.name ?? '')
    setAddress(target?.address ?? '')
    setPort(target?.port === null || target?.port === undefined ? '' : String(target.port))
    setCountryCode(target?.countryCode ?? '')
    setTags((target?.tags ?? []).join(', '))
    setNote('')
    setProfileUuid(target?.activeConfigProfileUuid ?? profiles[0]?.uuid ?? '')
    setInbounds([])
    setError(null)
  }, [open, target, profiles])
  /* eslint-enable react-hooks/set-state-in-effect */

  const saveMutation = useMutation({
    mutationFn: async () => {
      const cleanName = name.trim()
      if (cleanName.length < 3 || cleanName.length > 30) {
        throw new Error(t('remnaWavePage.nodes.editor.nameInvalid'))
      }
      const cleanAddress = address.trim()
      if (cleanAddress.length < 2) {
        throw new Error(t('remnaWavePage.nodes.editor.addressRequired'))
      }
      const parsedPort = port.trim().length === 0 ? undefined : Number.parseInt(port, 10)
      if (parsedPort !== undefined && (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535)) {
        throw new Error(t('remnaWavePage.nodes.editor.portInvalid'))
      }
      const parsedTags = parseTags(tags)

      if (isEdit && target !== null) {
        await remnawaveApi.updateNode({
          uuid: target.uuid,
          name: cleanName,
          address: cleanAddress,
          ...(parsedPort === undefined ? {} : { port: parsedPort }),
          ...(countryCode.trim().length === 0 ? {} : { countryCode: countryCode.trim().toUpperCase() }),
          tags: parsedTags,
          ...(note.trim().length === 0 ? {} : { note: note.trim() }),
        })
        return
      }

      if (profileUuid.length === 0 || inbounds.length === 0) {
        throw new Error(t('remnaWavePage.nodes.editor.profileRequired'))
      }
      await remnawaveApi.createNode({
        name: cleanName,
        address: cleanAddress,
        ...(parsedPort === undefined ? {} : { port: parsedPort }),
        ...(countryCode.trim().length === 0 ? {} : { countryCode: countryCode.trim().toUpperCase() }),
        configProfileUuid: profileUuid,
        activeInbounds: inbounds,
        tags: parsedTags,
        ...(note.trim().length === 0 ? {} : { note: note.trim() }),
      })
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: KEYS.nodes })
      toast.success(
        isEdit
          ? t('remnaWavePage.nodes.editor.updated')
          : t('remnaWavePage.nodes.editor.created'),
      )
      onOpenChange(false)
    },
    onError: (cause: unknown) => {
      setError(cause instanceof Error ? cause.message : t('remnaWavePage.nodes.editor.failed'))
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
              ? t('remnaWavePage.nodes.editor.editTitle')
              : t('remnaWavePage.nodes.editor.createTitle')}
          </DialogTitle>
          <DialogDescription>{t('remnaWavePage.nodes.editor.description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="node-editor-name">{t('remnaWavePage.nodes.editor.name')}</Label>
            <Input
              id="node-editor-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoFocus
            />
          </div>

          <div className="grid grid-cols-[1fr_100px_90px] gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="node-editor-address">{t('remnaWavePage.nodes.editor.address')}</Label>
              <Input
                id="node-editor-address"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="node.example.com"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="node-editor-port">{t('remnaWavePage.nodes.editor.port')}</Label>
              <Input
                id="node-editor-port"
                value={port}
                onChange={(event) => setPort(event.target.value)}
                inputMode="numeric"
                placeholder="2222"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="node-editor-country">{t('remnaWavePage.nodes.editor.country')}</Label>
              <Input
                id="node-editor-country"
                value={countryCode}
                onChange={(event) => setCountryCode(event.target.value.toUpperCase())}
                maxLength={2}
                placeholder="DE"
              />
            </div>
          </div>

          {!isEdit ? (
            <>
              <div className="space-y-1.5">
                <Label>{t('remnaWavePage.nodes.editor.profile')}</Label>
                <Select
                  value={profileUuid}
                  onValueChange={(value) => {
                    setProfileUuid(value)
                    setInbounds([])
                  }}
                >
                  <SelectTrigger aria-label={t('remnaWavePage.nodes.editor.profile')}>
                    <SelectValue placeholder={t('remnaWavePage.nodes.editor.profilePlaceholder')} />
                  </SelectTrigger>
                  <SelectContent>
                    {profiles.map((row) => (
                      <SelectItem key={row.uuid} value={row.uuid}>
                        {row.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label>{t('remnaWavePage.nodes.editor.inbounds')}</Label>
                <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2">
                  {(profile?.inbounds ?? []).length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {t('remnaWavePage.nodes.editor.inboundsEmpty')}
                    </p>
                  ) : (
                    (profile?.inbounds ?? []).map((inbound) => (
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
            </>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="node-editor-tags">{t('remnaWavePage.nodes.editor.tags')}</Label>
            <Input
              id="node-editor-tags"
              value={tags}
              onChange={(event) => setTags(event.target.value)}
              placeholder="PREMIUM"
            />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="node-editor-note">{t('remnaWavePage.nodes.editor.note')}</Label>
            <Input
              id="node-editor-note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>

          {error !== null ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t('remnaWavePage.nodes.editor.cancel')}
          </Button>
          <Button type="button" onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
            {saveMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {t('remnaWavePage.nodes.editor.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

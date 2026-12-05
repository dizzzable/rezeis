/**
 * Create / edit one host from the panel (D4).
 *
 * The host is the customer-facing half of an inbound — its remark, address,
 * port and tags — and until now the whole configuration of the cabinet's
 * server list lived in Remnawave's own UI.
 *
 * A CREATE needs the inbound the host carries (profile + inbound uuid), so the
 * dialog reads the config profiles the Catalog tab already fetched. An EDIT
 * leaves the inbound alone: moving a host between inbounds also moves every
 * client's config, and that is a decision the operator makes in Remnawave with
 * the profile in front of them.
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@/components/ui/button'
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
  type RemnawaveHost,
} from '../remnawave-api'
import { KEYS } from '../remnawave-query-keys'

interface HostEditorProps {
  readonly open: boolean
  readonly target: RemnawaveHost | null
  readonly profiles: readonly RemnawaveConfigProfile[]
  readonly onOpenChange: (open: boolean) => void
}

function parseTags(value: string): string[] {
  return value
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0)
}

export function HostEditor({ open, target, profiles, onOpenChange }: HostEditorProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const isEdit = target !== null

  const [remark, setRemark] = useState('')
  const [address, setAddress] = useState('')
  const [port, setPort] = useState('443')
  const [tags, setTags] = useState('')
  const [profileUuid, setProfileUuid] = useState('')
  const [inboundUuid, setInboundUuid] = useState('')
  const [error, setError] = useState<string | null>(null)

  const profile = profiles.find((row) => row.uuid === profileUuid)

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!open) return
    setRemark(target?.remark ?? '')
    setAddress(target?.address ?? '')
    setPort(String(target?.port ?? 443))
    setTags((target?.tags ?? []).join(', '))
    setProfileUuid(target?.configProfileUuid ?? profiles[0]?.uuid ?? '')
    setInboundUuid(target?.configProfileInboundUuid ?? '')
    setError(null)
  }, [open, target, profiles])
  /* eslint-enable react-hooks/set-state-in-effect */

  const saveMutation = useMutation({
    mutationFn: async () => {
      const cleanRemark = remark.trim()
      if (cleanRemark.length === 0) {
        throw new Error(t('remnaWavePage.hosts.editor.remarkRequired'))
      }
      const parsedPort = Number.parseInt(port, 10)
      if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
        throw new Error(t('remnaWavePage.hosts.editor.portInvalid'))
      }
      const parsedTags = parseTags(tags)

      if (isEdit && target !== null) {
        await remnawaveApi.updateHost({
          uuid: target.uuid,
          remark: cleanRemark,
          address: address.trim(),
          port: parsedPort,
          tags: parsedTags,
        })
        return
      }

      if (profileUuid.length === 0 || inboundUuid.length === 0) {
        throw new Error(t('remnaWavePage.hosts.editor.inboundRequired'))
      }
      await remnawaveApi.createHost({
        remark: cleanRemark,
        address: address.trim(),
        port: parsedPort,
        configProfileUuid: profileUuid,
        configProfileInboundUuid: inboundUuid,
        tags: parsedTags,
      })
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: KEYS.hosts })
      toast.success(
        isEdit
          ? t('remnaWavePage.hosts.editor.updated')
          : t('remnaWavePage.hosts.editor.created'),
      )
      onOpenChange(false)
    },
    onError: (cause: unknown) => {
      setError(cause instanceof Error ? cause.message : t('remnaWavePage.hosts.editor.failed'))
    },
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {isEdit
              ? t('remnaWavePage.hosts.editor.editTitle')
              : t('remnaWavePage.hosts.editor.createTitle')}
          </DialogTitle>
          <DialogDescription>{t('remnaWavePage.hosts.editor.description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="host-editor-remark">{t('remnaWavePage.hosts.editor.remark')}</Label>
            <Input
              id="host-editor-remark"
              value={remark}
              onChange={(event) => setRemark(event.target.value)}
              autoFocus
            />
          </div>

          <div className="grid grid-cols-[1fr_120px] gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="host-editor-address">{t('remnaWavePage.hosts.editor.address')}</Label>
              <Input
                id="host-editor-address"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="sub.example.com"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="host-editor-port">{t('remnaWavePage.hosts.editor.port')}</Label>
              <Input
                id="host-editor-port"
                value={port}
                onChange={(event) => setPort(event.target.value)}
                inputMode="numeric"
              />
            </div>
          </div>

          {!isEdit ? (
            <>
              <div className="space-y-1.5">
                <Label>{t('remnaWavePage.hosts.editor.profile')}</Label>
                <Select
                  value={profileUuid}
                  onValueChange={(value) => {
                    setProfileUuid(value)
                    setInboundUuid('')
                  }}
                >
                  <SelectTrigger aria-label={t('remnaWavePage.hosts.editor.profile')}>
                    <SelectValue placeholder={t('remnaWavePage.hosts.editor.profilePlaceholder')} />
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
                <Label>{t('remnaWavePage.hosts.editor.inbound')}</Label>
                <Select value={inboundUuid} onValueChange={setInboundUuid}>
                  <SelectTrigger aria-label={t('remnaWavePage.hosts.editor.inbound')}>
                    <SelectValue placeholder={t('remnaWavePage.hosts.editor.inboundPlaceholder')} />
                  </SelectTrigger>
                  <SelectContent>
                    {(profile?.inbounds ?? []).map((inbound) => (
                      <SelectItem key={inbound.uuid} value={inbound.uuid}>
                        {inbound.tag}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="host-editor-tags">{t('remnaWavePage.hosts.editor.tags')}</Label>
            <Input
              id="host-editor-tags"
              value={tags}
              onChange={(event) => setTags(event.target.value)}
              placeholder="PREMIUM, REZEIS:SEPARATOR"
            />
            <p className="text-xs text-muted-foreground">{t('remnaWavePage.hosts.editor.tagsHint')}</p>
          </div>

          {error !== null ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t('remnaWavePage.hosts.editor.cancel')}
          </Button>
          <Button type="button" onClick={() => saveMutation.mutate()} disabled={saveMutation.isPending}>
            {saveMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {t('remnaWavePage.hosts.editor.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

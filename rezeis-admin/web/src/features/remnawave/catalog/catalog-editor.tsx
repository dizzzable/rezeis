/**
 * The write half of the Catalog tab (A1).
 *
 * Every dialog below is one operator action on one catalog record, and the
 * panel's update verbs are REPLACE verbs: a snippet's entries are the whole
 * array, a page's `config` is the whole blob. So the editor always sends the
 * complete value, prefilled from what the panel returned — never a delta.
 *
 * Nothing is guessed about an opaque blob: `config` and the snippet entries are
 * edited as JSON text and parsed here, with a refusal that names the problem
 * instead of sending a body the panel will reject.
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
import { Textarea } from '@/components/ui/textarea'

import { remnawaveApi } from '../remnawave-api'
import { KEYS } from '../remnawave-query-keys'

export type CatalogKind = 'profile' | 'snippet' | 'page' | 'template'

/** What the dialog edits. `uuid`/`entries`/`config` are present only when the panel gave them. */
export interface CatalogEditorTarget {
  readonly uuid?: string
  readonly name: string
  readonly entries?: readonly unknown[] | null
  readonly config?: unknown
}

interface CatalogEditorProps {
  readonly kind: CatalogKind
  readonly target: CatalogEditorTarget | null
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}

/** The query key a save on this kind must invalidate. */
function keyFor(kind: CatalogKind) {
  switch (kind) {
    case 'profile':
      return KEYS.configProfiles
    case 'snippet':
      return KEYS.snippets
    case 'page':
      return KEYS.subscriptionPageConfigs
    case 'template':
      return KEYS.subscriptionTemplates
  }
}

/** Whether this kind has a JSON field, and which one. */
function editorFields(kind: CatalogKind): { name: boolean; json: 'config' | 'entries' | null } {
  switch (kind) {
    case 'profile':
      return { name: true, json: 'config' }
    case 'snippet':
      return { name: true, json: 'entries' }
    case 'page':
      return { name: true, json: 'config' }
    case 'template':
      return { name: true, json: null }
  }
}

function pretty(value: unknown): string {
  return JSON.stringify(value ?? null, null, 2)
}

export function CatalogEditor({ kind, target, open, onOpenChange }: CatalogEditorProps) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const fields = editorFields(kind)
  const isEdit = target !== null

  const [name, setName] = useState('')
  const [json, setJson] = useState('')
  const [error, setError] = useState<string | null>(null)

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    if (!open) return
    setName(target?.name ?? '')
    if (fields.json === 'entries') setJson(target?.entries ? pretty(target.entries) : '[]')
    else if (fields.json === 'config') setJson(target?.config !== undefined ? pretty(target.config) : '{}')
    else setJson('')
    setError(null)
  }, [open, target, fields.json])
  /* eslint-enable react-hooks/set-state-in-effect */

  const saveMutation = useMutation({
    mutationFn: async () => {
      const cleanName = name.trim()
      if (cleanName.length === 0) {
        throw new Error(t('remnaWavePage.catalog.editor.nameRequired'))
      }

      let parsed: unknown = undefined
      if (fields.json !== null) {
        try {
          parsed = JSON.parse(json) as unknown
        } catch {
          throw new Error(t('remnaWavePage.catalog.editor.invalidJson'))
        }
      }

      switch (kind) {
        case 'profile':
          if (isEdit && target?.uuid) {
            await remnawaveApi.updateConfigProfile(target.uuid, {
              name: cleanName,
              config: parsed as Record<string, unknown> | undefined,
            })
          } else {
            if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
              throw new Error(t('remnaWavePage.catalog.editor.invalidJson'))
            }
            await remnawaveApi.createConfigProfile(cleanName, parsed as Record<string, unknown>)
          }
          return
        case 'snippet':
          if (!Array.isArray(parsed)) {
            throw new Error(t('remnaWavePage.catalog.editor.invalidJson'))
          }
          if (isEdit) await remnawaveApi.updateSnippet(cleanName, parsed)
          else await remnawaveApi.createSnippet(cleanName, parsed)
          return
        case 'page':
          if (isEdit && target?.uuid) {
            await remnawaveApi.updateSubscriptionPageConfig(target.uuid, { name: cleanName, config: parsed })
          } else {
            await remnawaveApi.createSubscriptionPageConfig(cleanName)
          }
          return
        case 'template':
          if (!target?.uuid) throw new Error(t('remnaWavePage.catalog.editor.nameRequired'))
          await remnawaveApi.renameSubscriptionTemplate(target.uuid, cleanName)
          return
      }
    },
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keyFor(kind) })
      toast.success(
        isEdit
          ? t('remnaWavePage.catalog.editor.updated')
          : t('remnaWavePage.catalog.editor.created'),
      )
      onOpenChange(false)
    },
    onError: (error: unknown) => {
      setError(error instanceof Error ? error.message : t('remnaWavePage.catalog.editor.failed'))
    },
  })

  const titles: Record<CatalogKind, string> = {
    profile: t('remnaWavePage.catalog.profiles.title'),
    snippet: t('remnaWavePage.catalog.snippets.title'),
    page: t('remnaWavePage.catalog.pages.title'),
    template: t('remnaWavePage.catalog.templates.title'),
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {isEdit
              ? t('remnaWavePage.catalog.editor.editTitle', { section: titles[kind] })
              : t('remnaWavePage.catalog.editor.createTitle', { section: titles[kind] })}
          </DialogTitle>
          <DialogDescription>{t('remnaWavePage.catalog.editor.description')}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="catalog-editor-name">{t('remnaWavePage.catalog.editor.name')}</Label>
            <Input
              id="catalog-editor-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoFocus
            />
          </div>

          {fields.json !== null ? (
            <div className="space-y-1.5">
              <Label htmlFor="catalog-editor-json">
                {fields.json === 'entries'
                  ? t('remnaWavePage.catalog.editor.entries')
                  : t('remnaWavePage.catalog.editor.config')}
              </Label>
              <Textarea
                id="catalog-editor-json"
                value={json}
                onChange={(event) => setJson(event.target.value)}
                rows={10}
                spellCheck={false}
                className="font-mono text-xs"
              />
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
            {t('remnaWavePage.catalog.editor.cancel')}
          </Button>
          <Button
            type="button"
            onClick={() => saveMutation.mutate()}
            disabled={saveMutation.isPending}
          >
            {saveMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {t('remnaWavePage.catalog.editor.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

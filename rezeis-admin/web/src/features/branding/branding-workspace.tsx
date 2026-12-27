import { Suspense, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { UseFormReturn } from 'react-hook-form'
import { Undo2, Redo2, PanelsTopLeft } from 'lucide-react'
import { lazyWithChunkRecovery } from '@/lib/lazy-chunk'
import { Button } from '@/components/ui/button'
import { Dialog, DialogTrigger } from '@/components/ui/dialog'
import { createTimeline } from './branding-workspace-model'
import type { BrandingFormDraft, BrandingFormData, BrandingFormSchema } from './branding-form-schema'

const WorkspaceDialog = lazyWithChunkRecovery(() => import('./branding-workspace-dialog'))

interface Props {
  form: UseFormReturn<BrandingFormDraft, unknown, BrandingFormData>
  saved: BrandingFormDraft
  schema: BrandingFormSchema
  disabled: boolean
  focus: string
  beforeRestore: () => void
  labelOf: (field: string) => string
}

export function BrandingWorkspace({ form, saved, schema, disabled, focus, beforeRestore, labelOf }: Props) {
  const { t, i18n } = useTranslation()
  const ru = !i18n?.language?.startsWith('en')
  const [timeline] = useState(() => createTimeline(saved))
  const [status, setStatus] = useState(timeline.status)
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(saved)

  useEffect(() => {
    let mounted = true,
      queued = false
    const unsub = form.subscribe({
      formState: { values: true },
      callback: () => {
        if (queued) return
        queued = true
        // A preset writes several fields synchronously. Capture a single
        // complete state outside the RHF subscription callback.
        queueMicrotask(() => {
          queued = false
          if (!mounted || !timeline.record(form.getValues(), Date.now())) return
          setStatus(timeline.status())
        })
      },
    })
    return () => {
      mounted = false
      unsub()
    }
  }, [form, timeline])

  function restore(value: BrandingFormDraft) {
    timeline.record(value, Date.now(), true)
    beforeRestore()
    form.reset({ ...form.getValues(), ...value }, { keepDefaultValues: true })
    setStatus(timeline.status())
    setOpen(false)
  }
  function travel(delta: -1 | 1) {
    const next = timeline.go(delta)
    if (next) restore(next)
  }
  const undo = t('brandingPage.workspace.undo', { defaultValue: ru ? 'Отменить изменение' : 'Undo change' })
  const redo = t('brandingPage.workspace.redo', { defaultValue: ru ? 'Повторить изменение' : 'Redo change' })
  return (
    <div className="flex items-center gap-1">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        title={undo}
        aria-label={undo}
        disabled={disabled || !status.undo}
        onClick={() => travel(-1)}
      >
        <Undo2 />
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        title={redo}
        aria-label={redo}
        disabled={disabled || !status.redo}
        onClick={() => travel(1)}
      >
        <Redo2 />
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (next) setDraft(form.getValues())
          setOpen(next)
        }}
      >
        <DialogTrigger asChild>
          <Button type="button" size="sm" variant="outline" disabled={disabled}>
            <PanelsTopLeft />
            {t('brandingPage.workspace.open', {
              defaultValue: ru ? 'Версии и сравнение' : 'Versions & compare',
            })}
          </Button>
        </DialogTrigger>
        {open && (
          <Suspense fallback={null}>
            <WorkspaceDialog
              current={draft}
              saved={saved}
              schema={schema}
              focus={focus}
              restore={restore}
              labelOf={labelOf}
            />
          </Suspense>
        )}
      </Dialog>
    </div>
  )
}

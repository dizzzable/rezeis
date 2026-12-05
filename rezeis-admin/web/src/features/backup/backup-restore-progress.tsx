import type { JSX } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery } from '@tanstack/react-query'
import { CheckCircle2, Loader2, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Progress } from '@/components/ui/progress'

import { getBackupJob } from './backup-api'

/**
 * The restore's progress, which nothing could read.
 *
 * `POST /admin/backup/restore/:filename` and `restore-upload` answer
 * `202 { jobId }` and the job writes `{ stage, percent }` as it runs — but no
 * endpoint read that back, so the page could not tell a running restore from a
 * finished one and the outcome arrived only via Telegram or a system event.
 *
 * Polling stops on a terminal state. A missing job (retention cleaned it up) is
 * shown as "no longer available" rather than as an error: the restore may well
 * have completed, and a red box would be a false alarm.
 */
const TERMINAL_STATES: ReadonlySet<string> = new Set(['completed', 'failed'])

export function isTerminalJobState(state: string | undefined): boolean {
  return state !== undefined && TERMINAL_STATES.has(state)
}

export function BackupRestoreProgress({
  jobId,
  onDismiss,
}: {
  readonly jobId: string
  readonly onDismiss: () => void
}): JSX.Element {
  const { t } = useTranslation()
  const job = useQuery({
    queryKey: ['admin', 'backup', 'job', jobId],
    queryFn: () => getBackupJob(jobId),
    // 3 s: the restore writes `stage` at every step, and this endpoint is a
    // single Redis lookup, not a database query.
    refetchInterval: (query) =>
      isTerminalJobState(query.state.data?.state) ? false : 3_000,
    refetchOnWindowFocus: false,
    retry: 1,
  })

  const state = job.data?.state
  const failed = state === 'failed'
  const completed = state === 'completed'
  const stage = job.data?.progress?.stage
  const percent = Math.min(100, Math.max(0, job.data?.progress?.percent ?? 0))

  return (
    <Card data-restore-progress={state ?? 'unknown'}>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            {completed ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-500" />
            ) : failed ? (
              <X className="h-4 w-4 text-destructive" />
            ) : (
              <Loader2 className="h-4 w-4 animate-spin" />
            )}
            {t('backupPage.progress.title', { defaultValue: 'Job progress' })}
          </CardTitle>
          <Button
            variant="ghost"
            size="icon"
            onClick={onDismiss}
            aria-label={t('backupPage.progress.dismiss', { defaultValue: 'Hide' })}
            title={t('backupPage.progress.dismiss', { defaultValue: 'Hide' })}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span className="font-mono">{jobId}</span>
          {job.data?.filename ? <span className="font-mono">{job.data.filename}</span> : null}
        </div>
        {job.isError ? (
          <p className="text-muted-foreground">
            {t('backupPage.progress.unavailable', {
              defaultValue: 'This job is no longer available — it may have been cleaned up after finishing.',
            })}
          </p>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <span>
                {stage
                  ? t(`backupPage.progress.stages.${stage}`, { defaultValue: stage })
                  : t(`backupPage.progress.states.${state ?? 'waiting'}`, {
                      defaultValue: state ?? 'waiting',
                    })}
              </span>
              <span className="font-mono text-xs">
                {t('backupPage.progress.percent', { percent, defaultValue: '{{percent}} %' })}
              </span>
            </div>
            <Progress value={percent} />
            {completed ? (
              <p className="text-xs text-emerald-600 dark:text-emerald-400">
                {t('backupPage.progress.completed', { defaultValue: 'Completed' })}
              </p>
            ) : null}
            {failed ? (
              <p className="text-xs text-destructive">
                {t('backupPage.progress.failedReason', { defaultValue: 'Failure reason' })}:{' '}
                <span className="font-mono">{job.data?.failedReason ?? '—'}</span>
              </p>
            ) : null}
          </>
        )}
      </CardContent>
    </Card>
  )
}

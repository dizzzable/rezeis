/**
 * «Доставка конфигурации» — what the cabinet holds of each settings group.
 *
 * The delivery check tells the operator when a save did NOT arrive (a card two
 * minutes later). There was no positive side anywhere: a save that arrived and
 * a cabinet that had simply not polled looked the same. This dialog reads the
 * same state (`GET /admin/bot-config/delivery`): the version the panel has now
 * and the last report of each process (`api` — the site, `bot` — the bot).
 */
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { RefreshCw, Send } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

import {
  BOT_CONFIG_KEYS,
  botConfigApi,
  type ConfigDeliveryGroup,
} from '@/features/bot-config/bot-config-api'

/**
 * The wire keys carry dots (`legalDocuments.ru`), which i18next reads as a key
 * path — the dictionary entries use these safe ids instead.
 */
const GROUP_IDS: Readonly<Record<string, string>> = {
  publicConfig: 'publicConfig',
  botConfig: 'botConfig',
  landing: 'landing',
  connectPage: 'connectPage',
  platformPolicy: 'platformPolicy',
  'legalDocuments.ru': 'legalDocumentsRu',
  'legalDocuments.en': 'legalDocumentsEn',
  customEmojiPacks: 'customEmojiPacks',
  guestSupport: 'guestSupport',
}

/** A group is delivered when every process that reports it is fresh and current. */
function groupDelivered(group: ConfigDeliveryGroup): boolean {
  return group.consumers.every((consumer) => consumer.delivered)
}

function issuesOf(groups: readonly ConfigDeliveryGroup[]): number {
  return groups.filter((group) => !groupDelivered(group)).length
}

export function ConfigDeliveryButton() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const query = useQuery({
    queryKey: BOT_CONFIG_KEYS.delivery,
    queryFn: botConfigApi.getDelivery,
    enabled: open,
    refetchInterval: open ? 15_000 : false,
  })
  const groups = query.data?.groups ?? []
  const issues = issuesOf(groups)

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setOpen(true)
          void query.refetch()
        }}
      >
        <Send className="mr-1.5 h-3.5 w-3.5" aria-hidden />
        {t('botMapPage.delivery.open', { defaultValue: 'Доставка конфигурации' })}
        {issues > 0 ? (
          <Badge variant="destructive" className="ml-1.5 text-[10px]">
            {issues}
          </Badge>
        ) : null}
      </Button>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {t('botMapPage.delivery.title', { defaultValue: 'Доставка конфигурации кабинету' })}
            </DialogTitle>
            <DialogDescription>
              {t('botMapPage.delivery.subtitle', {
                defaultValue:
                  'Что панель отдаёт сейчас и что каждый процесс кабинета подтвердил на последнем опросе. Проверка доставки предупреждает только о неудаче; здесь видно и успех.',
              })}
            </DialogDescription>
          </DialogHeader>

          {query.isLoading ? (
            <p className="text-sm text-muted-foreground">{t('botMapPage.refresh')}…</p>
          ) : query.isError ? (
            <p className="text-sm text-destructive">
              {t('botMapPage.delivery.loadFailed', {
                defaultValue: 'Не удалось прочитать состояние доставки',
              })}
            </p>
          ) : (
            <>
              <p
                className={
                  issues === 0
                    ? 'text-sm font-medium text-emerald-700 dark:text-emerald-400'
                    : 'text-sm font-medium text-destructive'
                }
              >
                {issues === 0
                  ? t('botMapPage.delivery.allDelivered', {
                      defaultValue: 'Кабинет подтвердил все настройки текущей версии.',
                    })
                  : t('botMapPage.delivery.somePending', {
                      defaultValue: 'Групп без подтверждения: {{count}}.',
                      count: issues,
                    })}
              </p>

              <ul className="divide-y rounded-md border">
                {groups.map((group) => {
                  const id = GROUP_IDS[group.key] ?? group.key
                  return (
                    <li key={group.key} className="space-y-1.5 p-2.5">
                      <p className="text-sm font-medium">
                        {t(`botMapPage.delivery.groups.${id}`, { defaultValue: group.key })}
                      </p>
                      <ul className="space-y-1">
                        {group.consumers.map((consumer) => (
                          <li
                            key={consumer.consumer}
                            className="flex flex-wrap items-center justify-between gap-1 text-xs"
                          >
                            <span className="text-muted-foreground">
                              {t(`botMapPage.delivery.consumers.${consumer.consumer}`, {
                                defaultValue: consumer.consumer,
                              })}
                            </span>
                            <span
                              className={
                                consumer.delivered
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-destructive'
                              }
                            >
                              {consumer.reportedAt === null
                                ? t('botMapPage.delivery.neverReported', {
                                    defaultValue: 'ещё не сверялся',
                                  })
                                : !consumer.fresh
                                  ? t('botMapPage.delivery.silent', {
                                      defaultValue: 'молчит',
                                    })
                                  : consumer.held === null
                                    ? t('botMapPage.delivery.holdsNothing', {
                                        defaultValue: 'ничего не держит — прочитает при следующем запросе',
                                      })
                                    : consumer.delivered
                                      ? t('botMapPage.delivery.holdsCurrent', {
                                          defaultValue: 'текущая версия',
                                        })
                                      : t('botMapPage.delivery.holdsOlder', {
                                          defaultValue: 'держит старую версию',
                                        })}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </li>
                  )
                })}
              </ul>

              {query.data !== undefined ? (
                <p className="text-[10px] text-muted-foreground">
                  {t('botMapPage.delivery.checkedAt', {
                    defaultValue: 'Проверено: {{time}}',
                    time: new Date(query.data.checkedAt).toLocaleTimeString(),
                  })}
                </p>
              ) : null}
            </>
          )}

          <div className="flex justify-end">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void query.refetch()}
              disabled={query.isFetching}
            >
              <RefreshCw
                className={query.isFetching ? 'mr-1.5 h-3.5 w-3.5 animate-spin' : 'mr-1.5 h-3.5 w-3.5'}
                aria-hidden
              />
              {t('botMapPage.refresh')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

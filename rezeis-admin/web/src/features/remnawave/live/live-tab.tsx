/**
 * Live tab — active sessions / source IPs per node.
 *
 * The operator picks a node; we ask the panel for the online users + their
 * source IPs (an async job the backend starts and polls on Remnawave's
 * `connections/*` routes) and render them. Nothing here names a route, and the
 * tab is shown or hidden by the `liveIpControl` capability rather than by a
 * version comparison.
 *
 * A session carries the panel's NUMERIC user id and nothing else. One extra
 * call names the visible list (`GET /users/by-panel-ids`, bounded server-side),
 * so a row shows the customer's username and, when the panel knows one, a link
 * to their card. An id the lookup could not resolve keeps showing the id — the
 * name is never invented.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ExternalLink, Loader2, RadioTower, RefreshCw, Wifi } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

import { remnawaveApi, type RemnawaveUserSummary } from '../remnawave-api'
import { KEYS } from '../remnawave-query-keys'
import { stripCountryPrefix } from '../remnawave-utils'
import { TabHeader } from '../shared/tab-header'

export function LiveTab() {
  const { t } = useTranslation()
  const [nodeUuid, setNodeUuid] = useState<string | null>(null)

  const { data: nodes, isLoading: nodesLoading } = useQuery({
    queryKey: KEYS.nodes,
    queryFn: remnawaveApi.getAllNodes,
  })

  const {
    data: sessions,
    isFetching,
    refetch,
  } = useQuery({
    queryKey: nodeUuid ? KEYS.liveNode(nodeUuid) : ['remnawave', 'live-node', 'none'],
    queryFn: () => remnawaveApi.getNodeLiveSessions(nodeUuid as string),
    enabled: nodeUuid !== null,
    staleTime: 10_000,
  })

  const sessionIds = [...new Set((sessions ?? []).map((s) => s.userId))]
  const idsKey = sessionIds.join(',')

  // One call for the whole visible list. `enabled` on a non-empty list keeps an
  // empty node from spending a request; the server bounds how many ids it reads.
  const { data: namedProfiles } = useQuery({
    queryKey: KEYS.liveUserNames(idsKey),
    queryFn: () => remnawaveApi.resolveUsersByPanelIds(sessionIds),
    enabled: idsKey.length > 0,
    staleTime: 60_000,
  })

  const profileById = new Map<string, RemnawaveUserSummary>(
    (namedProfiles ?? []).map((profile) => [String(profile.uuid), profile]),
  )

  const totalIps = (sessions ?? []).reduce((acc, s) => acc + s.ips.length, 0)

  return (
    <div className="space-y-4">
      <TabHeader title={t('remnaWavePage.tabs.live')} subtitle={t('remnaWavePage.live.subtitle')} />

      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="flex items-center gap-2 text-sm font-medium">
            <RadioTower className="h-4 w-4 text-muted-foreground" aria-hidden />
            {t('remnaWavePage.live.pickNode')}
          </CardTitle>
          <CardDescription className="text-xs">{t('remnaWavePage.live.pickNodeHint')}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          <Select value={nodeUuid ?? undefined} onValueChange={(v) => setNodeUuid(v)}>
            <SelectTrigger className="w-72" aria-label={t('remnaWavePage.live.pickNode')}>
              <SelectValue placeholder={nodesLoading ? t('remnaWavePage.live.loadingNodes') : t('remnaWavePage.live.pickNodePlaceholder')} />
            </SelectTrigger>
            <SelectContent>
              {(nodes ?? []).map((n) => (
                <SelectItem key={n.uuid} value={n.uuid}>
                  {stripCountryPrefix(n.name, n.countryCode)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            size="sm"
            disabled={nodeUuid === null || isFetching}
            onClick={() => refetch()}
          >
            {isFetching ? (
              <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <RefreshCw className="mr-2 h-3.5 w-3.5" aria-hidden />
            )}
            {t('remnaWavePage.live.refresh')}
          </Button>
        </CardContent>
      </Card>

      {nodeUuid === null ? null : isFetching && !sessions ? (
        <Card>
          <CardContent className="flex h-32 items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden />
          </CardContent>
        </Card>
      ) : !sessions || sessions.length === 0 ? (
        <Card>
          <CardContent className="py-10 text-center text-sm text-muted-foreground">
            {t('remnaWavePage.live.empty')}
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm font-medium">
              <Wifi className="h-4 w-4 text-emerald-500" aria-hidden />
              {t('remnaWavePage.live.online', { users: sessions.length, ips: totalIps })}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {sessions.map((s) => (
              <LiveSessionRow
                key={s.userId}
                userId={s.userId}
                profile={profileById.get(s.userId)}
                ips={s.ips.map((sample) => sample.ip)}
              />
            ))}
          </CardContent>
        </Card>
      )}
    </div>
  )
}

interface LiveSessionRowProps {
  readonly userId: string
  readonly profile: RemnawaveUserSummary | undefined
  readonly ips: readonly string[]
}

/**
 * One session: the customer's name when it could be resolved, the panel id
 * always, and a link to the admin card when the panel knows a Telegram id
 * (the `/users/:telegramId` route). A profile the lookup did not return is not
 * rendered as an empty name — the numeric id is the honest label.
 *
 * Exported for its own test: the tab needs a Radix Select interaction to reach
 * a session, while the row's whole contract is what it renders.
 */
export function LiveSessionRow({ userId, profile, ips }: LiveSessionRowProps) {
  const { t } = useTranslation()
  const telegramId = profile?.telegramId ?? null

  return (
    <div className="rounded-md border border-border/60 p-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        {profile !== undefined ? (
          <p className="text-sm font-medium">{profile.username}</p>
        ) : (
          <p className="text-sm text-muted-foreground">{t('remnaWavePage.live.unnamed')}</p>
        )}
        <p className="font-mono text-[11px] text-muted-foreground">#{userId}</p>
        {telegramId !== null ? (
          <Link
            to={`/users/${telegramId}`}
            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            <ExternalLink className="h-3 w-3" aria-hidden />
            {t('remnaWavePage.live.openProfile')}
          </Link>
        ) : null}
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {ips.map((ip) => (
          <Badge key={ip} variant="secondary" className="font-mono text-[11px]">
            {ip}
          </Badge>
        ))}
      </div>
    </div>
  )
}

/**
 * BotMapShell — three-column layout for the bot-map page:
 *
 *   ┌──────────┬─────────────────┬──────────────┐
 *   │ NodeRail │  List / Diagram │  Inspector   │
 *   └──────────┴─────────────────┴──────────────┘
 *
 * Tab state ("Список" / "Схема") and the last-selected node id are
 * persisted in localStorage so reloads don't yank the operator's
 * context. Diagram tab is a placeholder until Wave 3.
 */
import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LayoutList, Network, RefreshCw } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'

import type { BotMapNode, BotMapPayload } from '../types'
import { withBuiltInNodes } from '../utils/built-in-nodes'
import { filterNodesByQuery } from '../utils/filter-nodes-by-query'
import BotFlowPage from '@/features/bot-flow/bot-flow-page'
import { ConfigDeliveryButton } from './ConfigDeliveryDialog'
import { InspectorRouter } from './inspector/InspectorRouter'
import { ListView } from './ListView'
import { NodeRail } from './NodeRail'

const SELECTED_KEY = 'bot-map.selected-id'
const TAB_KEY = 'bot-map.active-tab'

interface BotMapShellProps {
  readonly payload: BotMapPayload
  readonly isFetching: boolean
  readonly onRefresh: () => void
}

export function BotMapShell({ payload, isFetching, onRefresh }: BotMapShellProps) {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(() => readSelectedId())
  const [tab, setTab] = useState<string>(() => readTab())
  // The payload's nodes plus what the bot builds by itself — the main menu
  // named as «Схема» names it and the screens with no flow block — so the
  // rail, the list, the search and the selection see what the canvas shows.
  const nodes = useMemo(() => withBuiltInNodes(payload.nodes, t), [payload.nodes, t])

  /* eslint-disable react-hooks/set-state-in-effect */
  useEffect(() => {
    try {
      if (selectedId === null) localStorage.removeItem(SELECTED_KEY)
      else localStorage.setItem(SELECTED_KEY, selectedId)
    } catch {
      /* localStorage unavailable — silently ignore */
    }
  }, [selectedId])

  useEffect(() => {
    try {
      localStorage.setItem(TAB_KEY, tab)
    } catch {
      /* ignore */
    }
  }, [tab])

  // If the saved selection no longer matches a real node (e.g. the
  // payload changed and the screen was deleted), drop it.
  useEffect(() => {
    if (selectedId === null) return
    if (!nodes.some((n) => n.id === selectedId)) {
      setSelectedId(null)
    }
  }, [nodes, selectedId])
  /* eslint-enable react-hooks/set-state-in-effect */

  const selected: BotMapNode | null = useMemo(() => {
    if (selectedId === null) return null
    return nodes.find((n) => n.id === selectedId) ?? null
  }, [nodes, selectedId])

  const visibleNodes = useMemo(
    () => filterNodesByQuery(nodes, query),
    [nodes, query],
  )

  return (
    <div className="flex h-[calc(100dvh-7rem)] flex-col md:min-h-[600px]">
      <header className="flex flex-wrap items-center justify-between gap-3 pb-3">
        <div className="min-w-0 space-y-0.5">
          <h1 className="text-2xl font-semibold tracking-tight">{t('botMapPage.title')}</h1>
          <p className="max-w-3xl text-sm text-muted-foreground">{t('botMapPage.subtitle')}</p>
          <FlowStateBadge meta={payload.meta} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ConfigDeliveryButton />
          <Button variant="outline" size="sm" onClick={onRefresh} disabled={isFetching}>
            <RefreshCw
              className={cn('mr-1.5 h-3.5 w-3.5', isFetching && 'animate-spin')}
              aria-hidden
            />
            {t('botMapPage.refresh')}
          </Button>
        </div>
      </header>

      <Tabs
        value={tab}
        onValueChange={setTab}
        className="flex flex-1 min-h-0 flex-col"
      >
        <TabsList className="self-start">
          <TabsTrigger value="list" className="gap-1.5">
            <LayoutList className="h-3.5 w-3.5" aria-hidden />
            {t('botMapPage.tabs.list')}
          </TabsTrigger>
          <TabsTrigger value="diagram" className="gap-1.5">
            <Network className="h-3.5 w-3.5" aria-hidden />
            {t('botMapPage.tabs.diagram')}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="list" className="mt-3 flex flex-1 min-h-0 gap-3">
          <div className="hidden w-64 shrink-0 overflow-hidden rounded-lg border bg-card md:flex md:flex-col">
            <NodeRail
              nodes={nodes}
              selectedId={selectedId}
              onSelect={setSelectedId}
              query={query}
              onQueryChange={setQuery}
            />
          </div>
          <div className="flex-1 min-w-0 overflow-hidden rounded-lg border bg-card">
            <ListView
              payload={payload}
              visibleNodes={visibleNodes}
              selectedId={selectedId}
              onSelect={setSelectedId}
            />
          </div>
          <div className="hidden w-96 shrink-0 overflow-hidden rounded-lg border bg-card lg:flex lg:flex-col">
            <div className="flex-1 overflow-y-auto p-4">
              <InspectorRouter node={selected} />
            </div>
          </div>
        </TabsContent>

        <TabsContent
          value="diagram"
          className="mt-3 flex-1 min-h-0 overflow-hidden rounded-lg border bg-card"
        >
          {/*
            The "Схема" tab now hosts the full bot constructor (graph + reply
            keyboard editing, colored NAVIGATE arrows, emoji/texts/banner
            drawers, publish) reused from the legacy builder — contained inside
            the bot-map shell rather than a full-screen page. The read-only
            overview canvas it replaces is superseded by the editable graph;
            notification / Mini App routes stay visible via the list's
            destination badges.
          */}
          <BotFlowPage />
        </TabsContent>
      </Tabs>
    </div>
  )
}

/**
 * Which version the operator is looking at, and which one the bot serves.
 *
 * The list draws the draft (the editable one). After the first publish the bot
 * keeps serving the published version — reiwa's `getActive` is PUBLISHED →
 * DRAFT — so the two diverged silently: the map showed edits the customer
 * never saw, and every badge said «DRAFT» while the bot was on «PUBLISHED».
 * `meta` now carries both (`bot-map-composer.service.ts`).
 */
function FlowStateBadge({ meta }: { readonly meta: BotMapPayload['meta'] }) {
  const { t } = useTranslation()
  const delivered = meta.deliveredFlowStatus ?? meta.flowStatus
  if (meta.flowStatus === 'NONE' && delivered === 'NONE') {
    return (
      <Badge variant="outline" className="max-w-full whitespace-normal text-[10px]">
        {t('botMapPage.flowState.none', {
          defaultValue: 'Схема ещё не создана — бот показывает встроенные экраны',
        })}
      </Badge>
    )
  }
  if (meta.flowStatus === 'DRAFT' && delivered === 'PUBLISHED') {
    return (
      <Badge
        variant="outline"
        className="max-w-full whitespace-normal border-amber-500/40 text-[10px] text-amber-700 dark:text-amber-500"
      >
        {t('botMapPage.flowState.draftBehindPublished', {
          defaultValue:
            'Показан черновик v{{draft}}: бот отдаёт опубликованную v{{delivered}} — правки увидят после публикации',
          draft: meta.draftVersion ?? '?',
          delivered: meta.deliveredVersion ?? '?',
        })}
      </Badge>
    )
  }
  if (meta.flowStatus === 'PUBLISHED') {
    return (
      <Badge variant="secondary" className="max-w-full whitespace-normal text-[10px]">
        {t('botMapPage.flowState.publishedServing', {
          defaultValue: 'Опубликовано — бот отдаёт эту версию',
        })}
      </Badge>
    )
  }
  return (
    <Badge variant="outline" className="max-w-full whitespace-normal text-[10px]">
      {t('botMapPage.flowState.draftServing', {
        defaultValue: 'Черновик v{{draft}} — публикации ещё не было, бот отдаёт его',
        draft: meta.draftVersion ?? '?',
      })}
    </Badge>
  )
}

function readSelectedId(): string | null {
  try {
    return localStorage.getItem(SELECTED_KEY)
  } catch {
    return null
  }
}

function readTab(): string {
  try {
    const value = localStorage.getItem(TAB_KEY)
    return value === 'diagram' ? 'diagram' : 'list'
  } catch {
    return 'list'
  }
}

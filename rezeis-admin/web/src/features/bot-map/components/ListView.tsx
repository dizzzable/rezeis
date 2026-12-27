/**
 * ListView — default representation of the "Карта бота".
 *
 * Renders every node from the rail as a clickable card showing its
 * title, status, and outgoing edges (text + destination badge). The
 * canvas tab in Wave 3 uses the same data; this is a strict superset
 * of "what the operator needs to know", just laid out vertically.
 */
import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'

import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'

import { MediaKindBadge } from '@/features/bot-flow/components/MediaKindBadge'
import { systemScreenById } from '@/features/bot-flow/system-screens'

import type { BotMapEdge, BotMapNode, BotMapPayload } from '../types'
import { systemButtonsOfNode } from '../utils/built-in-nodes'
import { groupNodes } from '../utils/group-nodes'
import { DestinationBadge } from './DestinationBadge'
import { SystemButtonsList } from './SystemButtonsList'

interface ListViewProps {
  readonly payload: BotMapPayload
  readonly visibleNodes: ReadonlyArray<BotMapNode>
  readonly selectedId: string | null
  readonly onSelect: (nodeId: string) => void
}

export function ListView({ payload, visibleNodes, selectedId, onSelect }: ListViewProps) {
  const { t } = useTranslation()
  const groups = useMemo(() => groupNodes(visibleNodes), [visibleNodes])
  const edgesBySource = useMemo(() => indexEdgesBySource(payload.edges), [payload.edges])
  const incomingCounts = useMemo(() => indexIncomingCounts(payload.edges), [payload.edges])
  const nodesById = useMemo(() => indexNodesById(payload.nodes), [payload.nodes])

  return (
    <ScrollArea className="h-full [&_[data-radix-scroll-area-viewport]>div]:block!">
      <div className="space-y-6 p-3">
        {groups.length === 0 ? (
          <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
            {t('botMapPage.rail.empty')}
          </p>
        ) : (
          groups.map((group) => (
            <section key={group.key} className="space-y-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {/* `nsSeparator: false` — see NodeRail: a ':' in the group
                    key is not a namespace. */}
                {t(`botMapPage.rail.groups.${group.key}` as never, {
                  defaultValue: group.key,
                  nsSeparator: false,
                })}
              </h3>
              <ul className="space-y-2">
                {group.nodes.map((node) => (
                  <li key={node.id}>
                    <NodeCard
                      node={node}
                      edges={edgesBySource.get(node.id) ?? []}
                      orphan={
                        node.kind === 'graph-screen' &&
                        !node.isRoot &&
                        (incomingCounts.get(node.id) ?? 0) === 0
                      }
                      nodesById={nodesById}
                      selected={node.id === selectedId}
                      onSelect={onSelect}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
    </ScrollArea>
  )
}

interface NodeCardProps {
  readonly node: BotMapNode
  readonly edges: ReadonlyArray<BotMapEdge>
  /** A graph screen no button reaches (and not the start screen). */
  readonly orphan: boolean
  readonly nodesById: ReadonlyMap<string, BotMapNode>
  readonly selected: boolean
  readonly onSelect: (nodeId: string) => void
}

function NodeCard({ node, edges, orphan, nodesById, selected, onSelect }: NodeCardProps) {
  const { t } = useTranslation()
  // What the bot adds by itself — the list «Схема» draws, not a copy of it.
  const systemButtons = systemButtonsOfNode(node)

  return (
    <Card
      role="button"
      tabIndex={0}
      onClick={() => onSelect(node.id)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onSelect(node.id)
        }
      }}
      className={cn(
        'min-w-0 cursor-pointer transition-shadow hover:shadow-md [overflow-wrap:anywhere] [&_span]:max-w-full [&_span]:whitespace-normal',
        selected && 'ring-2 ring-primary',
      )}
    >
      <CardHeader className="pb-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <CardTitle className="text-sm font-medium">{node.title}</CardTitle>
          <div className="flex flex-wrap items-center justify-end gap-1">
            {orphan ? (
              <Badge
                variant="outline"
                className="border-amber-500/40 text-[10px] text-amber-700 dark:text-amber-500"
              >
                {t('botMapPage.badges.orphan', { defaultValue: 'Никто не ведёт' })}
              </Badge>
            ) : null}
            <NodeStatusPill node={node} />
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-2 pb-3 text-xs">
        <NodeSubtitle node={node} />
        {edges.length === 0 && systemButtons.length === 0 ? (
          <p className="text-[11px] text-muted-foreground">{t('botMapPage.badges.noButtons')}</p>
        ) : null}
        {edges.length > 0 ? (
          <ul className="space-y-1">
            {edges.map((edge) => (
              <li key={edge.id} className="flex flex-wrap items-center gap-1.5">
                {edge.sourceLabel.length > 0 && (
                  <span className="font-medium">{edge.sourceLabel}</span>
                )}
                <DestinationBadge edge={edge} nodesById={nodesById} />
              </li>
            ))}
          </ul>
        ) : null}
        <SystemButtonsList buttons={systemButtons} />
      </CardContent>
    </Card>
  )
}

function NodeSubtitle({ node }: { node: BotMapNode }) {
  const { t } = useTranslation()
  switch (node.kind) {
    case 'graph-screen':
      return (
        <p className="flex items-center gap-1.5 font-mono text-[10px] text-muted-foreground">
          {node.shortId}
          {node.mediaKind ? <MediaKindBadge kind={node.mediaKind} className="font-sans" /> : null}
        </p>
      )
    case 'notification':
      return (
        <p className="font-mono text-[10px] text-muted-foreground">
          {node.type}
        </p>
      )
    case 'mini-app-terminal':
      return (
        <p className="font-mono text-[10px] text-muted-foreground">
          {node.route}
        </p>
      )
    case 'reply-keyboard':
      return (
        <p className="text-[11px] text-muted-foreground">
          {t('botMapPage.badges.buttons', { count: node.buttons.length })}
        </p>
      )
    case 'system-screen': {
      const screen = systemScreenById(node.screenId)
      return screen === null ? null : (
        <p className="text-[11px] leading-snug text-muted-foreground">{t(screen.triggerKey)}</p>
      )
    }
  }
}

function NodeStatusPill({ node }: { node: BotMapNode }) {
  const { t } = useTranslation()
  if (node.kind === 'graph-screen' && node.isRoot) {
    return (
      <Badge variant="default" className="text-[10px]">
        {t('botMapPage.badges.root')}
      </Badge>
    )
  }
  switch (node.status) {
    case 'PUBLISHED':
      return (
        <Badge variant="secondary" className="text-[10px]">
          {t('botMapPage.badges.published')}
        </Badge>
      )
    case 'DRAFT':
      return (
        <Badge variant="outline" className="text-[10px]">
          {t('botMapPage.badges.draft')}
        </Badge>
      )
    case 'ACTIVE':
      return (
        <Badge variant="default" className="text-[10px]">
          {t('botMapPage.badges.active')}
        </Badge>
      )
    case 'DISABLED':
      return (
        <Badge variant="outline" className="text-[10px]">
          {t('botMapPage.badges.disabled')}
        </Badge>
      )
    default:
      return null
  }
}

function indexEdgesBySource(
  edges: ReadonlyArray<BotMapEdge>,
): ReadonlyMap<string, ReadonlyArray<BotMapEdge>> {
  const map = new Map<string, BotMapEdge[]>()
  for (const edge of edges) {
    const list = map.get(edge.source) ?? []
    list.push(edge)
    map.set(edge.source, list)
  }
  return map
}

function indexNodesById(
  nodes: ReadonlyArray<BotMapNode>,
): ReadonlyMap<string, BotMapNode> {
  const map = new Map<string, BotMapNode>()
  for (const node of nodes) map.set(node.id, node)
  return map
}

/** How many edges land on each node — a graph screen with none is unreachable. */
function indexIncomingCounts(edges: ReadonlyArray<BotMapEdge>): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()
  for (const edge of edges) {
    if (!edge.valid) continue
    counts.set(edge.target, (counts.get(edge.target) ?? 0) + 1)
  }
  return counts
}

/**
 * Catalog tab — the Remnawave catalog surface:
 *   • Config profiles (xray-style profiles with inbounds & nodes)
 *   • Subscription templates (XRAY_JSON / CLASH / SINGBOX / STASH / MIHOMO)
 *   • Public landing pages (`/sub/<short>` browser experience configs)
 *   • Reusable snippets that templates can include
 *
 * Each section is a compact card. Until this wave the whole tab was read-only
 * by construction — see the note that used to live here. It now carries the
 * panel's own write verbs: create/edit/delete for profiles, snippets and page
 * configs, a template rename, and the snippet sync (A3) which needs panel
 * 3.2.3+ and is refused by the server on anything older.
 *
 * THE PANEL'S UPDATE VERBS REPLACE: a snippet's entries and a page's `config`
 * are the whole value, so the editor sends what it shows — never a delta.
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ChevronRight,
  FileCode2,
  FileJson,
  Globe,
  Layers,
  Loader2,
  MoreVertical,
  Pencil,
  Plus,
  RefreshCw,
  ScrollText,
  Trash2,
} from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DataUnavailable } from '@/components/data-unavailable'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'

import { remnawaveApi } from '../remnawave-api'
import { NodeFlag } from '../remnawave-flags'
import { KEYS } from '../remnawave-query-keys'
import { TabHeader } from '../shared/tab-header'
import { truncate } from '@/lib/utils'
import {
  CatalogEditor,
  type CatalogEditorTarget,
  type CatalogKind,
} from './catalog-editor'

/** What the delete dialog is about to remove. */
interface DeleteTarget {
  readonly kind: CatalogKind
  readonly name: string
  readonly uuid?: string
}

export function CatalogTab() {
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  const profilesQuery = useQuery({
    queryKey: KEYS.configProfiles,
    queryFn: remnawaveApi.getConfigProfiles,
  })
  const templatesQuery = useQuery({
    queryKey: KEYS.subscriptionTemplates,
    queryFn: remnawaveApi.getSubscriptionTemplates,
  })
  const pagesQuery = useQuery({
    queryKey: KEYS.subscriptionPageConfigs,
    queryFn: remnawaveApi.getSubscriptionPageConfigs,
  })
  const snippetsQuery = useQuery({
    queryKey: KEYS.snippets,
    queryFn: remnawaveApi.getSnippets,
  })
  const { data: profiles, isLoading: loadingProfiles } = profilesQuery
  const { data: templates, isLoading: loadingTemplates } = templatesQuery
  const { data: pages, isLoading: loadingPages } = pagesQuery
  const { data: snippets, isLoading: loadingSnippets } = snippetsQuery
  const { data: settings } = useQuery({
    queryKey: KEYS.subscriptionSettings,
    queryFn: remnawaveApi.getSubscriptionSettings,
  })

  // One editor for all four catalog kinds: `kind` says what to save and
  // `target === null` means create.
  const [editor, setEditor] = useState<{ kind: CatalogKind; target: CatalogEditorTarget | null } | null>(null)
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null)

  const deleteMutation = useMutation({
    mutationFn: async (target: DeleteTarget) => {
      switch (target.kind) {
        case 'profile':
          if (!target.uuid) throw new Error('profile uuid is missing')
          await remnawaveApi.deleteConfigProfile(target.uuid)
          return KEYS.configProfiles
        case 'page':
          if (!target.uuid) throw new Error('page uuid is missing')
          await remnawaveApi.deleteSubscriptionPageConfig(target.uuid)
          return KEYS.subscriptionPageConfigs
        case 'snippet':
          await remnawaveApi.deleteSnippet(target.name)
          return KEYS.snippets
        case 'template':
          // Templates are renamed, never deleted here — see the report.
          throw new Error('templates are not deleted from this screen')
      }
    },
    onSuccess: (key) => {
      void queryClient.invalidateQueries({ queryKey: key })
      toast.success(t('remnaWavePage.catalog.delete.deleted'))
      setDeleting(null)
    },
    onError: () => toast.error(t('remnaWavePage.catalog.delete.failed')),
  })

  const syncMutation = useMutation({
    mutationFn: remnawaveApi.syncSnippets,
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: KEYS.configProfiles })
      toast.success(t('remnaWavePage.catalog.snippets.synced'))
    },
    onError: () => toast.error(t('remnaWavePage.catalog.snippets.syncFailed')),
  })

  return (
    <div className="space-y-4">
      <TabHeader
        title={t('remnaWavePage.tabs.catalog')}
        subtitle={t('remnaWavePage.catalog.subtitle')}
      />

      {/* Top: subscription settings strip — one wide card with toggles */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2 text-sm font-medium">
            <FileJson className="h-4 w-4 text-muted-foreground" aria-hidden />
            {t('remnaWavePage.catalog.settings.title')}
          </CardTitle>
          <CardDescription className="text-xs">
            {settings?.profileTitle ? settings.profileTitle : t('remnaWavePage.catalog.settings.untitled')}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {settings ? (
            <div className="flex flex-wrap gap-2">
              <FlagBadge label={t('remnaWavePage.catalog.settings.profileUpdate', { hours: settings.profileUpdateInterval })} active />
              <FlagBadge label={t('remnaWavePage.catalog.settings.serveJson')} active={settings.serveJsonAtBaseSubscription} />
              <FlagBadge label={t('remnaWavePage.catalog.settings.profileWebpage')} active={settings.isProfileWebpageUrlEnabled} />
              <FlagBadge label={t('remnaWavePage.catalog.settings.showRemarks')} active={settings.isShowCustomRemarks} />
              <FlagBadge label={t('remnaWavePage.catalog.settings.randomizeHosts')} active={settings.randomizeHosts} />
              <FlagBadge label={t('remnaWavePage.catalog.settings.responseRules')} active={settings.hasResponseRules} />
              <FlagBadge label={t('remnaWavePage.catalog.settings.happAnnounce')} active={settings.hasHappAnnounce} />
              <FlagBadge label={t('remnaWavePage.catalog.settings.happRouting')} active={settings.hasHappRouting} />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t('remnaWavePage.catalog.settings.empty')}</p>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* Config profiles */}
        <SectionCard
          icon={Layers}
          title={t('remnaWavePage.catalog.profiles.title')}
          description={t('remnaWavePage.catalog.profiles.description', { count: profiles?.length ?? 0 })}
          loading={loadingProfiles}
          unavailable={profilesQuery.isError || !profiles}
          onRetry={() => void profilesQuery.refetch()}
          empty={!profiles || profiles.length === 0}
          emptyText={t('remnaWavePage.catalog.profiles.empty')}
          action={
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setEditor({ kind: 'profile', target: null })}
            >
              <Plus className="mr-1 h-3.5 w-3.5" aria-hidden />
              {t('remnaWavePage.catalog.profiles.add')}
            </Button>
          }
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('remnaWavePage.catalog.columns.name')}</TableHead>
                <TableHead className="text-right">{t('remnaWavePage.catalog.profiles.inbounds')}</TableHead>
                <TableHead className="text-right">{t('remnaWavePage.catalog.profiles.nodes')}</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {profiles?.map((profile) => (
                <TableRow key={profile.uuid}>
                  <TableCell>
                    <p className="truncate font-medium">{profile.name}</p>
                    <p className="font-mono text-[10px] text-muted-foreground/70">{truncate(profile.uuid, 8)}</p>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{profile.inbounds.length}</TableCell>
                  <TableCell className="text-right">
                    <div className="ml-auto flex max-w-fit items-center gap-1">
                      <span className="tabular-nums">{profile.nodes.length}</span>
                      {profile.nodes.length > 0 ? (
                        <div className="flex items-center -space-x-1">
                          {profile.nodes.slice(0, 4).map((n) => (
                            <NodeFlag key={n.uuid} code={n.countryCode} title={n.name} className="h-3 w-4" />
                          ))}
                        </div>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="text-right">
                    <RowActions
                      onEdit={() => setEditor({ kind: 'profile', target: { uuid: profile.uuid, name: profile.name } })}
                      onDelete={() => setDeleting({ kind: 'profile', name: profile.name, uuid: profile.uuid })}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </SectionCard>

        {/* Subscription templates */}
        <SectionCard
          icon={FileCode2}
          title={t('remnaWavePage.catalog.templates.title')}
          description={t('remnaWavePage.catalog.templates.description', { count: templates?.length ?? 0 })}
          loading={loadingTemplates}
          unavailable={templatesQuery.isError || !templates}
          onRetry={() => void templatesQuery.refetch()}
          empty={!templates || templates.length === 0}
          emptyText={t('remnaWavePage.catalog.templates.empty')}
        >
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('remnaWavePage.catalog.columns.name')}</TableHead>
                <TableHead>{t('remnaWavePage.catalog.templates.type')}</TableHead>
                <TableHead className="text-right">{t('remnaWavePage.catalog.templates.payload')}</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {templates?.map((template) => (
                <TableRow key={template.uuid}>
                  <TableCell className="font-medium">{template.name}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className="px-1.5 text-[10px] font-normal">
                      {template.templateType}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    {template.hasYaml ? (
                      <Badge variant="success" className="px-1.5 text-[10px] font-normal">
                        {t('remnaWavePage.catalog.templates.populated')}
                      </Badge>
                    ) : (
                      <Badge variant="outline" className="px-1.5 text-[10px] font-normal">
                        {t('remnaWavePage.catalog.templates.default')}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <RowActions
                      canDelete={false}
                      onEdit={() => setEditor({ kind: 'template', target: { uuid: template.uuid, name: template.name } })}
                      onDelete={() => undefined}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </SectionCard>

        {/* Subscription pages */}
        <SectionCard
          icon={Globe}
          title={t('remnaWavePage.catalog.pages.title')}
          description={t('remnaWavePage.catalog.pages.description', { count: pages?.length ?? 0 })}
          loading={loadingPages}
          unavailable={pagesQuery.isError || !pages}
          onRetry={() => void pagesQuery.refetch()}
          empty={!pages || pages.length === 0}
          emptyText={t('remnaWavePage.catalog.pages.empty')}
          action={
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => setEditor({ kind: 'page', target: null })}
            >
              <Plus className="mr-1 h-3.5 w-3.5" aria-hidden />
              {t('remnaWavePage.catalog.pages.add')}
            </Button>
          }
        >
          {/* The per-page subtitle used to render `page.title`, a field neither
              2.7.4 nor 2.8.0 sends — so it never appeared on any panel. The
              row's real content is its name, its view position and whether it
              carries a (panel-opaque) config blob. */}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10 text-right">{t('remnaWavePage.catalog.columns.position')}</TableHead>
                <TableHead>{t('remnaWavePage.catalog.columns.name')}</TableHead>
                <TableHead className="text-right">{t('remnaWavePage.catalog.columns.config')}</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {pages?.map((page) => (
                <TableRow key={page.uuid}>
                  <TableCell className="text-right tabular-nums text-xs text-muted-foreground">
                    {page.viewPosition}
                  </TableCell>
                  <TableCell>
                    <p className="font-medium">{page.name}</p>
                    <p className="font-mono text-[10px] text-muted-foreground/70">{truncate(page.uuid, 8)}</p>
                  </TableCell>
                  <TableCell className="text-right">
                    <ConfigBadge configured={page.hasConfig} />
                  </TableCell>
                  <TableCell className="text-right">
                    <RowActions
                      onEdit={() =>
                        setEditor({
                          kind: 'page',
                          target: { uuid: page.uuid, name: page.name, config: page.config },
                        })
                      }
                      onDelete={() => setDeleting({ kind: 'page', name: page.name, uuid: page.uuid })}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </SectionCard>

        {/* Snippets */}
        <SectionCard
          icon={ScrollText}
          title={t('remnaWavePage.catalog.snippets.title')}
          description={t('remnaWavePage.catalog.snippets.description', { count: snippets?.length ?? 0 })}
          loading={loadingSnippets}
          unavailable={snippetsQuery.isError || !snippets}
          onRetry={() => void snippetsQuery.refetch()}
          empty={!snippets || snippets.length === 0}
          emptyText={t('remnaWavePage.catalog.snippets.empty')}
          action={
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={syncMutation.isPending}
                title={t('remnaWavePage.catalog.snippets.syncHint')}
                onClick={() => syncMutation.mutate()}
              >
                {syncMutation.isPending ? (
                  <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin" aria-hidden />
                ) : (
                  <RefreshCw className="mr-1 h-3.5 w-3.5" aria-hidden />
                )}
                {t('remnaWavePage.catalog.snippets.sync')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setEditor({ kind: 'snippet', target: null })}
              >
                <Plus className="mr-1 h-3.5 w-3.5" aria-hidden />
                {t('remnaWavePage.catalog.snippets.add')}
              </Button>
            </div>
          }
        >
          {/* A snippet is `{ name, snippet }` upstream — no uuid, no type, no
              description. `key` was `snippet.uuid`, which mapped to `''` for
              every row: two snippets were enough for React to see duplicate
              keys. `name` is the record's only identity and is now the key. */}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('remnaWavePage.catalog.columns.name')}</TableHead>
                <TableHead className="text-right">{t('remnaWavePage.catalog.snippets.entries')}</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {snippets?.map((snippet) => (
                <TableRow key={snippet.name}>
                  <TableCell>
                    <p className="font-medium">{snippet.name}</p>
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-xs text-muted-foreground">
                    {snippet.entriesCount ?? '—'}
                  </TableCell>
                  <TableCell className="text-right">
                    <RowActions
                      onEdit={() =>
                        setEditor({
                          kind: 'snippet',
                          target: { name: snippet.name, entries: snippet.entries },
                        })
                      }
                      onDelete={() => setDeleting({ kind: 'snippet', name: snippet.name })}
                    />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </SectionCard>
      </div>

      <CatalogEditor
        kind={editor?.kind ?? 'profile'}
        target={editor?.target ?? null}
        open={editor !== null}
        onOpenChange={(open) => {
          if (!open) setEditor(null)
        }}
      />

      <AlertDialog open={deleting !== null} onOpenChange={(open) => (!open ? setDeleting(null) : undefined)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('remnaWavePage.catalog.delete.title')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('remnaWavePage.catalog.delete.description', { name: deleting?.name ?? '' })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('remnaWavePage.catalog.delete.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleteMutation.isPending}
              onClick={(event) => {
                event.preventDefault()
                if (deleting !== null) deleteMutation.mutate(deleting)
              }}
            >
              {deleteMutation.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              {t('remnaWavePage.catalog.delete.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}

interface SectionCardProps {
  readonly icon: React.ComponentType<React.SVGProps<SVGSVGElement>>
  readonly title: string
  readonly description: string
  readonly loading: boolean
  /**
   * The section never got an answer. Takes priority over `empty`: the four
   * counts in the card headers all read `data?.length ?? 0`, so without this
   * a failed request renders "0 profiles / No config profiles" — a confident
   * claim about the operator's panel that nobody actually verified.
   */
  readonly unavailable?: boolean
  readonly onRetry?: () => void
  readonly empty: boolean
  readonly emptyText: string
  /** Write action rendered at the card header's right edge. */
  readonly action?: React.ReactNode
  readonly children: React.ReactNode
}

function SectionCard({
  icon: Icon,
  title,
  description,
  loading,
  unavailable = false,
  onRetry,
  empty,
  emptyText,
  action,
  children,
}: SectionCardProps) {
  const { t } = useTranslation()
  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <CardTitle className="flex items-center gap-2 text-sm font-medium">
              <Icon className="h-4 w-4 text-muted-foreground" aria-hidden />
              {title}
            </CardTitle>
            <CardDescription className="text-xs">{description}</CardDescription>
          </div>
          {action}
        </div>
      </CardHeader>
      <CardContent className="px-0 pb-0">
        {loading ? (
          <div className="flex h-24 items-center justify-center">
            <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />
          </div>
        ) : unavailable ? (
          <DataUnavailable
            className="mx-6 mb-4"
            message={t('remnaWavePage.catalog.sectionUnavailable')}
            onRetry={onRetry}
          />
        ) : empty ? (
          <p className="px-6 pb-4 text-sm text-muted-foreground">{emptyText}</p>
        ) : (
          children
        )}
      </CardContent>
    </Card>
  )
}

/**
 * "Does this row carry a config blob" — the only thing either spec says about
 * `config` / `pluginConfig`, both of which are declared `{"nullable": true}`
 * with no type at all.
 */
function ConfigBadge({ configured }: { configured: boolean }) {
  const { t } = useTranslation()
  return (
    <Badge variant={configured ? 'success' : 'outline'} className="px-1.5 text-[10px] font-normal">
      {configured
        ? t('remnaWavePage.catalog.columns.configured')
        : t('remnaWavePage.catalog.columns.configEmpty')}
    </Badge>
  )
}

function FlagBadge({ label, active }: { label: string; active: boolean }) {
  return (
    <Badge
      variant={active ? 'success' : 'outline'}
      className="gap-1 px-2 text-[11px] font-normal"
    >
      {active ? <ChevronRight className="h-3 w-3" aria-hidden /> : null}
      {label}
    </Badge>
  )
}

interface RowActionsProps {
  readonly onEdit: () => void
  readonly onDelete: () => void
  /** Templates are renamed, never deleted from this screen. */
  readonly canDelete?: boolean
}

function RowActions({ onEdit, onDelete, canDelete = true }: RowActionsProps) {
  const { t } = useTranslation()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          aria-label={t('remnaWavePage.catalog.actions.label')}
        >
          <MoreVertical className="h-3.5 w-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onEdit}>
          <Pencil className="mr-2 h-3.5 w-3.5" />
          {t('remnaWavePage.catalog.actions.edit')}
        </DropdownMenuItem>
        {canDelete ? (
          <DropdownMenuItem onClick={onDelete}>
            <Trash2 className="mr-2 h-3.5 w-3.5" />
            {t('remnaWavePage.catalog.actions.delete')}
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/**
 * Users page — two-panel layout (altshop-style):
 *
 *   ┌─────────────────┬──────────────────────────────────────────┐
 *   │  Left panel     │  Right panel                             │
 *   │  (user list +   │  (selected user detail + actions)        │
 *   │   search)       │                                          │
 *   │                 │                                          │
 *   └─────────────────┴──────────────────────────────────────────┘
 *
 * Left panel: search input + scrollable user list (fetched from
 * the admin search endpoint). Clicking a user selects them.
 *
 * Right panel: full user detail with all available actions,
 * rendered inline (no separate route needed).
 */

import { memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { Search, Users as UsersIcon, Plus, Loader2, ListChecks, ArrowLeft, Download, Flag, UserX } from 'lucide-react'

import { api } from '@/lib/api'
import { toast } from 'sonner'
import { PermissionGate } from '@/features/rbac'
import { usePermissionStore } from '@/features/rbac/use-permission-store'
import { createUserPageReader, UserListShift } from './user-page-reader'
import { downloadCsv } from '@/features/partners/csv-download'
import { UserExportDialog } from './user-export-dialog'
import { UsersFilterPanel } from './users-filter-panel'
import { lazyWithChunkRecovery as lazy } from '@/lib/lazy-chunk'

// Ленивый, как и на прежнем месте: вкладка со списком заблокированных
// личностей тянет свой диалог и таблицу, а открывают её редко.
const BlockedIdentitiesTab = lazy(
  () => import('@/features/blocked-identities/blocked-identities-page'),
)
import {
  countActiveFilters,
  filtersFromParams,
  filtersToParams,
  type UserFilters,
} from './users-filters'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Skeleton } from '@/components/ui/skeleton'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form'
import { cn } from '@/lib/utils'
import { getErrorMessage } from '@/lib/http-errors'
import { FadeIn } from '@/lib/motion'
import { useTabSync } from '@/lib/use-tab-sync'
import { HUB_TABS } from '@/components/layout/admin-nav-config'
import { useIsMobile } from '@/lib/use-is-mobile'
import { withFeatureBundle } from '@/i18n/i18n'
import { PageTitle } from '@/components/layout/page-title'
import { presenceDotClass, type UserPresence } from './user-presence-dot'

const UserDetailPanel = lazy(
  withFeatureBundle('userDetail', () => import('./user-detail-panel')),
)

const BulkUsersTab = lazy(() => import('@/features/users/bulk-users-page'))

const ALLOWED_TABS = HUB_TABS['/users']

/**
 * How long typing has to stop before the list follows it.
 *
 * Short enough that it feels like the list is filtering as you type, long
 * enough that a nine-character login is one request rather than nine. The
 * search hits Postgres with an `OR` across five columns, so the difference
 * matters on a busy panel.
 */
const SEARCH_DEBOUNCE_MS = 300
type UsersTab = (typeof ALLOWED_TABS)[number]

/**
 * The dot, from the shared rule — and from the API's own answer when the row
 * carries one, which it now does. This used to recompute presence here with a
 * second copy of the thresholds and the operator's workstation clock.
 */
function getUserStatusClass(user: {
  isBlocked: boolean
  lastSeenAt?: string | null
  presence?: UserPresence
}): string {
  return presenceDotClass(user)
}

interface UserListItem {
  id: string
  telegramId: string | null
  username: string | null
  email: string | null
  name: string
  login: string | null
  role: string
  isBlocked: boolean
  /**
   * Open review flags — a device this account uses also belongs to a blocked
   * one. A COUNT, because two independent signals matching is a different
   * thing from one, and the operator picking which row to open first should
   * see that without clicking into every marked account.
   */
  openReviewFlags?: number
  lastSeenAt: string | null
  presence?: UserPresence
}

interface UserListResponse {
  items: readonly UserListItem[]
  total: number
}

const readUserPage = createUserPageReader<UserListItem>()

function listErrorStatus(error: unknown): number | undefined {
  const err = error as { response?: { status?: number }; status?: number } | null
  return err?.response?.status ?? err?.status
}

export default function UsersPage() {
  const { t } = useTranslation()
  const { activeTab, setTab: handleTabChange } = useTabSync<UsersTab>(ALLOWED_TABS, 'list')
  const [exporting, setExporting] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)

  const exportRegistration = async () => {
    setExporting(true)
    try {
      await downloadCsv({
        path: '/admin/users/export/registration.csv',
        filename: 'registration-export.csv',
        params: { limit: 1000 },
      })
      toast.success(t('usersPage.export.registrationSuccess'))
    } catch (err) {
      toast.error(getErrorMessage(err, t('usersPage.export.registrationError')))
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <PageTitle icon={UsersIcon} title={t('usersPage.title')} />
          <p className="text-muted-foreground">
            {t('usersPage.subtitle')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {/* Two exports, and they are not the same thing. This one is the
              whole customer base with whatever columns the operator picks; the
              registration one beside it is the raw IP/UA/Referer/UTM snapshot,
              behind its own permission. Folding them into one button would
              have meant either handing the snapshot to everyone who can pull a
              mailing list, or hiding the mailing list behind a PII right. */}
          <PermissionGate resource="users" action="export">
            <Button
              variant="default"
              size="sm"
              className="gap-1.5"
              onClick={() => setExportOpen(true)}
              data-testid="export-users"
            >
              <Download className="h-4 w-4" />
              {t('usersPage.export.users')}
            </Button>
          </PermissionGate>
          <PermissionGate resource="users" action="export_registration">
            <Button
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => void exportRegistration()}
              disabled={exporting}
              data-testid="export-registration-csv"
            >
              {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              {t('usersPage.export.registration')}
            </Button>
          </PermissionGate>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={handleTabChange}>
        <TabsList className="flex-wrap">
          <TabsTrigger value="list" className="gap-1.5">
            <UsersIcon className="h-3.5 w-3.5" />
            {t('usersPage.tabs.list')}
          </TabsTrigger>
          <TabsTrigger value="bulk" className="gap-1.5">
            <ListChecks className="h-3.5 w-3.5" />
            {t('usersPage.tabs.bulk')}
          </TabsTrigger>
          {/* Здесь, а не в «Администраторах», где он лежал раньше. Этот список
              закрывает вход КЛИЕНТУ — он проверяется на регистрации через
              Telegram, через веб и через бота, и ни на что в самой панели не
              влияет. Рядом с администраторами его искали те, кому он не нужен,
              и не находили те, кому нужен. */}
          <PermissionGate resource="blocked_identities" action="view">
            <TabsTrigger value="blocked-identities" className="gap-1.5">
              <UserX className="h-3.5 w-3.5" />
              {t('usersPage.tabs.blockedIdentities')}
            </TabsTrigger>
          </PermissionGate>
        </TabsList>

        <TabsContent value="list" className="pt-2">
          <UsersListTab />
        </TabsContent>

        <TabsContent value="blocked-identities" className="pt-2">
          <Suspense
            fallback={
              <div className="space-y-3">
                <Skeleton className="h-8 w-48" />
                <Skeleton className="h-64 w-full" />
              </div>
            }
          >
            <BlockedIdentitiesTab embedded />
          </Suspense>
        </TabsContent>

        <TabsContent value="bulk" className="pt-2">
          <Suspense
            fallback={
              <div className="space-y-3">
                <Skeleton className="h-8 w-48" />
                <Skeleton className="h-64 w-full" />
              </div>
            }
          >
            <BulkUsersTab />
          </Suspense>
        </TabsContent>
      </Tabs>

      <UserExportDialog open={exportOpen} onOpenChange={setExportOpen} />
    </div>
  )
}

interface UserListRowProps {
  readonly user: UserListItem
  readonly isSelected: boolean
  readonly onSelect: (id: string) => void
}

const UserListRow = memo(function UserListRow({ user, isSelected, onSelect }: UserListRowProps) {
  const { t } = useTranslation()
  const flags = user.openReviewFlags ?? 0
  return (
    <button
      type="button"
      onClick={() => onSelect(user.id)}
      className={cn(
        'flex w-full items-center gap-3 rounded-md px-3 py-2.5 text-left transition-colors',
        '[content-visibility:auto] [contain-intrinsic-block-size:auto_2.25rem]',
        isSelected ? 'bg-primary/10 text-primary' : 'hover:bg-muted',
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 truncate text-sm font-medium">{user.name || user.username || user.login || '—'}</p>
          {user.role !== 'USER' && (
            <span className="shrink-0 text-[10px] text-muted-foreground">{user.role}</span>
          )}
          {flags > 0 && (
            // Amber and an outline icon, deliberately unlike the solid red dot
            // that means BLOCKED. This mark is a question for an operator, not
            // a verdict on the account, and two markers that look alike would
            // turn "somebody should look at this" into "this person is banned".
            <span
              className="shrink-0 inline-flex items-center gap-0.5 text-amber-500"
              title={t('usersPage.reviewFlagged', { count: flags })}
              aria-label={t('usersPage.reviewFlagged', { count: flags })}
            >
              <Flag className="h-3 w-3" aria-hidden="true" />
              {flags > 1 && (
                <span className="text-[10px] tabular-nums">{flags}</span>
              )}
            </span>
          )}
          <span className={`shrink-0 inline-block h-2.5 w-2.5 rounded-full ${getUserStatusClass(user)}`} />
        </div>
        <p className="truncate text-xs text-muted-foreground">
          {user.username ? `@${user.username} · ` : ''}
          {user.telegramId ?? user.email ?? user.id}
        </p>
      </div>
    </button>
  )
})

// Keep previous pages out of React's reconciliation work as the operator types
// or scrolls. A page's item references come straight from the query cache.
const UserListRows = memo(function UserListRows({
  items,
  selectedId,
  onSelect,
}: {
  items: readonly UserListItem[]
  selectedId: string | null
  onSelect: (id: string) => void
}) {
  return items.map((user) => (
    <UserListRow key={user.id} user={user} isSelected={user.id === selectedId} onSelect={onSelect} />
  ))
})

function UsersListTab() {
  const { t } = useTranslation()
  const isMobile = useIsMobile()
  const [searchParams, setSearchParams] = useSearchParams()
  const initialSearch = searchParams.get('search') ?? ''
  const [searchInput, setSearchInput] = useState(initialSearch)
  const [searchQuery, setSearchQuery] = useState(initialSearch)
  // Seeded from the URL so a filtered view survives a reload and can be
  // pasted to somebody else. Read once: after mount this state is the
  // source of truth and the URL follows it.
  const [filters, setFilters] = useState<UserFilters>(() =>
    filtersFromParams(new URLSearchParams(window.location.search)),
  )
  const [refused, setAccessDenied] = useState(false)
  const permissionLost = usePermissionStore((s) => s.loaded && !s.hasPermission('users', 'view'))
  const accessDenied = refused || permissionLost
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null)
  const [showCreateUser, setShowCreateUser] = useState(false)

  const queryClient = useQueryClient()

  // Memoised so the query key is stable across renders that did not change a
  // filter — otherwise every keystroke in the search box would look like a
  // new filter set and refetch twice.
  const filterParams = useMemo(() => filtersToParams(filters), [filters])
  const activeFilterCount = countActiveFilters(filters)

  const {
    data: listData,
    isLoading,
    isFetching,
    isError,
    error,
    refetch,
    isFetchNextPageError,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
  } = useInfiniteQuery({
    // The filter object is part of the key, so changing a filter refetches
    // exactly as changing the search term does.
    queryKey: ['admin', 'users', 'list', searchQuery, filterParams],
    enabled: !accessDenied,
    queryFn: async ({ pageParam, signal, queryKey }): Promise<UserListResponse> => {
      const previous = queryClient.getQueryData<{ pages: UserListResponse[] }>(queryKey)
      return readUserPage(pageParam, signal, previous?.pages ?? [], async limit => {
        const params: Record<string, string | number> = { limit, offset: pageParam, ...filterParams }
        const trimmed = searchQuery.trim()
        if (trimmed) params.search = trimmed
        try {
          const { data } = await api.get<UserListResponse>('/admin/users', { params, signal })
          return data
        } catch (failure) {
          const code = listErrorStatus(failure)
          if (!signal.aborted && (code === 401 || code === 403)) setAccessDenied(true)
          throw failure
        }
      })
    },
    // ── THE LIST SCROLLS TO EVERYBODY ────────────────────────────────────
    //
    // It used to ask for ONE page of 100 and stop there: the footer read
    // «показано 100 из 10 000» on an install of ten thousand users, with no
    // control to see the rest. `total` was fetched and never used to ask for
    // more, so the operator could not reach a customer past the first
    // hundred — the very people who wrote in about a broken subscription.
    //
    // Offset paging, one page at a time, as the endpoint was built for: the
    // next page starts where the loaded rows end. A refresh re-reads every
    // loaded page, so a user registered mid-scroll never duplicates a row
    // from two different page starts.
    initialPageParam: 0,
    getNextPageParam: (lastPage, pages) => {
      const loaded = pages.reduce((sum, page) => sum + page.items.length, 0)
      return loaded < lastPage.total ? loaded : undefined
    },
  })

  const status = listErrorStatus(error)
  useEffect(() => {
    if (accessDenied) queryClient.removeQueries({ queryKey: ['admin', 'users', 'list'] })
  }, [accessDenied, queryClient])

  const shown = listData?.pages.reduce((n, page) => n + page.items.length, 0) ?? 0
  const total = listData?.pages.at(-1)?.total ?? 0
  const hasMore = hasNextPage === true
  const temporary = !accessDenied && (status === undefined || status === 408 || status === 429 || status >= 500)
  const listFailed = accessDenied || (isError && (shown === 0 || !temporary))
  const canLoadMore = hasMore && !isFetching && !isError && !accessDenied

  // ── SCROLLING TO THE END LOADS THE NEXT PAGE ─────────────────────────────
  //
  // The operator scrolls a customer list; a list that silently ends at row 100
  // reads as "this install has 100 users". The sentinel sits after the last
  // row, so reaching it is the same gesture as reaching the end of the data,
  // and the footer's button stays for keyboards and for a scroll area the
  // observer never fires in.
  const loadMoreRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const node = loadMoreRef.current
    if (!canLoadMore || node === null || typeof IntersectionObserver === 'undefined') return
    let active = true
    const observer = new IntersectionObserver(
      (entries) => {
        if (active && entries.some((entry) => entry.isIntersecting)) {
          void fetchNextPage({ cancelRefetch: false })
        }
      },
      { rootMargin: '240px' },
    )
    observer.observe(node)
    return () => {
      active = false
      observer.disconnect()
    }
  }, [canLoadMore, fetchNextPage, shown])

  /**
   * The list follows the box.
   *
   * ── What this replaces ─────────────────────────────────────────────────
   *
   * The query only moved on SUBMIT, which made two ordinary things awkward.
   * Typing a login showed the previous result until you reached for Enter;
   * and CLEARING the box did nothing at all — the full list came back only
   * after submitting an empty field, which is not an action anybody thinks
   * to perform. Deleting what you searched for now returns to where you
   * started, because the empty box is just another query.
   *
   * Enter still works and still bypasses the wait: the submit handler sets
   * the same state this timer would, so the pending timer becomes a no-op.
   */
  useEffect(() => {
    const handle = window.setTimeout(() => setSearchQuery(searchInput), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(handle)
  }, [searchInput])

  /**
   * Mirror the live query into the address bar.
   *
   * GUARDED, and that is not a micro-optimisation: `setSearchParams` writes a
   * new location, which react-router uses to rebuild the setter itself. An
   * unguarded write in an effect that depends on the setter is a render loop.
   * Comparing against what the URL already says makes the write happen once
   * per actual change and never on a re-render.
   */
  useEffect(() => {
    const trimmed = searchQuery.trim()
    const next: Record<string, string> = { ...filterParams }
    if (trimmed) next.search = trimmed
    // Compared as a whole rather than key by key: the write has to happen
    // when a filter is REMOVED too, and a per-key check would never notice a
    // key that is no longer there.
    const current = Object.fromEntries(searchParams.entries())
    if (JSON.stringify(current) === JSON.stringify(next)) return
    setSearchParams(next, { replace: true })
  }, [searchQuery, filterParams, searchParams, setSearchParams])

  const handleSearch = (e: React.FormEvent): void => {
    e.preventDefault()
    setSearchQuery(searchInput)
    const trimmed = searchInput.trim()
    if (trimmed) {
      setSearchParams({ search: trimmed }, { replace: true })
    } else {
      setSearchParams({}, { replace: true })
    }
  }

  const handleSelectUser = useCallback((userId: string): void => {
    setSelectedUserId(userId)
  }, [])

  // On phones the two panes can't sit side-by-side, so we drill in: the list
  // is full-width until a user is picked, then the detail takes over with a
  // back affordance. On md+ both panes stay visible exactly as before.
  const showList = !isMobile || !selectedUserId || accessDenied
  const showDetail = !isMobile || (Boolean(selectedUserId) && !accessDenied)

  return (
    <div
      data-glass-card
      className="flex h-[calc(100vh-13rem)] min-h-[24rem] gap-0 overflow-hidden rounded-lg border"
    >
      {/* ── Left panel: search + user list ─────────────────────────── */}
      <div
        className={cn(
          'flex flex-col border-r bg-card',
          isMobile ? 'w-full' : 'w-80 shrink-0',
          showList ? '' : 'hidden',
        )}
      >
        {/* Search header */}
        <div className="space-y-2 p-3">
          <form onSubmit={handleSearch} className="flex gap-2">
            <UsersFilterPanel filters={filters} onChange={setFilters} />
            <Input
              placeholder={t('usersPage.searchPlaceholder')}
              aria-label={t('usersPage.searchHint')}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              className="h-9 text-sm"
            />
            <Button
              type="submit"
              variant="outline"
              size="icon"
              className="h-9 w-9 shrink-0"
              aria-label={`${t('usersPage.title')}: ${t('adminShell.search')}`}
            >
              <Search className="h-4 w-4" aria-hidden="true" />
            </Button>
          </form>
          <Button
            variant="outline"
            size="sm"
            className="w-full"
            onClick={() => setShowCreateUser(true)}
          >
            <Plus className="mr-1 h-3.5 w-3.5" /> {t('usersPage.createUser')}
          </Button>
        </div>

        {/* User list */}
        <ScrollArea className="flex-1">
          {isLoading ? (
            <div className="space-y-2 p-3">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-14 w-full" />
              ))}
            </div>
          ) : listFailed ? (
            <div className="flex flex-col items-center gap-2 py-16 text-muted-foreground">
              <UsersIcon className="h-8 w-8 opacity-30" />
              <p role="alert" className="px-6 text-center text-xs">{t('usersPage.listError')}</p>
              {temporary && (
                <Button type="button" variant="outline" size="sm" disabled={isFetching} onClick={() => void refetch()}>
                  {t('usersPage.listRetry', { defaultValue: 'Повторить' })}
                </Button>
              )}
            </div>
          ) : shown === 0 ? (
            <div className="flex flex-col items-center gap-2 py-16 text-muted-foreground">
              <UsersIcon className="h-8 w-8 opacity-30" />
              <p className="px-6 text-center text-xs">
                {/* An empty list with filters on is not the same message as an
                    empty install. Saying "no users yet" to somebody who ticked
                    four filters sends them looking for a bug. */}
                {searchQuery.trim() || activeFilterCount > 0
                  ? t('usersPage.noResults')
                  : t('usersPage.listEmpty')}
              </p>
            </div>
          ) : (
            <div className="space-y-0.5 p-2">
              {listData?.pages.map((page, index) => (
                <UserListRows
                  key={String(listData.pageParams[index])}
                  items={page.items}
                  selectedId={selectedUserId && page.items.some((user) => user.id === selectedUserId) ? selectedUserId : null}
                  onSelect={handleSelectUser}
                />
              ))}
              {hasMore && <div key={`more-${shown}`} ref={loadMoreRef} className="h-px [overflow-anchor:none]" aria-hidden="true" />}
            </div>
          )}
        </ScrollArea>

        {/* Footer counter */}
        {!listFailed && shown > 0 && (
          <div className="flex items-center justify-between gap-2 border-t bg-card px-3 py-2 text-[11px] text-muted-foreground">
            <span>
              {isError ? (
                <span role="alert">
                  {isFetchNextPageError
                    ? t('usersPage.listMoreError', { defaultValue: 'Не удалось загрузить следующую страницу' })
                    : t('usersPage.listRefreshError', { defaultValue: 'Не удалось обновить список. Показаны прежние данные' })}
                </span>
              ) : hasMore
                ? t('usersPage.listFooter', { shown, total })
                : t('usersPage.listFooterAll', { total })}
            </span>
            {hasMore || isError ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-6 px-2 text-[11px]"
                onClick={() => {
                  if (isError && (!isFetchNextPageError || error instanceof UserListShift)) void refetch()
                  else void fetchNextPage({ cancelRefetch: false })
                }}
                disabled={isFetching}
              >
                {isFetchingNextPage ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : isError ? (
                  t('usersPage.listRetry', { defaultValue: 'Повторить' })
                ) : (
                  t('usersPage.listLoadMore', { defaultValue: 'Показать ещё' })
                )}
              </Button>
            ) : isFetching ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : null}
          </div>
        )}
      </div>

      {/* ── Right panel: user detail + actions ─────────────────────── */}
      <div
        className={cn(
          'flex-1 overflow-auto bg-background scrollbar-none',
          showDetail ? '' : 'hidden',
        )}
      >
        {selectedUserId && !accessDenied ? (
          <FadeIn key={selectedUserId}>
            {isMobile && (
              <div className="sticky top-0 z-10 flex items-center gap-2 border-b bg-background/80 px-3 py-2 backdrop-blur">
                <Button
                  variant="ghost"
                  size="sm"
                  className="gap-1.5"
                  onClick={() => setSelectedUserId(null)}
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  {t('usersPage.backToList')}
                </Button>
              </div>
            )}
            <Suspense fallback={<div className="p-6 space-y-3"><Skeleton className="h-8 w-48" /><Skeleton className="h-64 w-full" /></div>}>
              <UserDetailPanel telegramId={selectedUserId} />
            </Suspense>
          </FadeIn>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-muted-foreground">
            <UsersIcon className="h-12 w-12 opacity-20" />
            <p className="text-sm">{t('usersPage.selectUser')}</p>
          </div>
        )}
      </div>

      {/* Create User Dialog */}
      <CreateUserDialog
        open={showCreateUser}
        onOpenChange={setShowCreateUser}
        onCreated={(createdId) => {
          setSelectedUserId(createdId)
        }}
      />
    </div>
  )
}

// ── Create User Dialog ────────────────────────────────────────────────────────

function CreateUserDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  onOpenChange: (v: boolean) => void
  onCreated: (telegramId: string) => void
}) {
  const { t } = useTranslation()
  const queryClient = useQueryClient()

  const schema = z
    .object({
      telegramId: z
        .string()
        .trim()
        .refine((v) => v === '' || /^\d+$/.test(v), {
          message: t('usersPage.create.validation.telegramIdInvalid'),
        }),
      username: z.string().trim(),
      name: z.string().trim(),
      email: z
        .string()
        .trim()
        .refine((v) => v === '' || z.string().email().safeParse(v).success, {
          message: t('usersPage.create.validation.emailInvalid'),
        }),
    })
    .refine(
      (data) => Boolean(data.telegramId) || Boolean(data.username) || Boolean(data.name),
      {
        message: t('usersPage.create.validation.atLeastOne'),
        path: ['telegramId'],
      },
    )

  type FormValues = z.infer<typeof schema>

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { telegramId: '', username: '', name: '', email: '' },
  })

  const mutation = useMutation({
    mutationFn: (values: FormValues) =>
      api.post<{ id?: string; telegramId?: string }>('/admin/users', {
        telegramId: values.telegramId || undefined,
        username: values.username || undefined,
        name: values.name || undefined,
        email: values.email || undefined,
      }),
    onSuccess: (res, values) => {
      queryClient.invalidateQueries({ queryKey: ['admin', 'users'] })
      toast.success(t('usersPage.create.success'))
      const createdId = res.data?.id ?? res.data?.telegramId ?? values.telegramId
      onCreated(createdId)
      onOpenChange(false)
      form.reset()
    },
    onError: (err) =>
      toast.error(getErrorMessage(err, t('usersPage.create.error'))),
  })

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('usersPage.createUser')}</DialogTitle>
        </DialogHeader>
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit((values) => mutation.mutate(values))}
            className="space-y-3"
          >
            <FormField
              control={form.control}
              name="telegramId"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>
                    {t('usersPage.create.telegramId')}{' '}
                    <span className="text-xs text-muted-foreground">
                      ({t('usersPage.create.optional')})
                    </span>
                  </FormLabel>
                  <FormControl>
                    <Input placeholder="123456789" inputMode="numeric" {...field} />
                  </FormControl>
                  <FormDescription className="text-[11px]">
                    {t('usersPage.create.telegramHint')}
                  </FormDescription>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="username"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('usersPage.create.username')}</FormLabel>
                  <FormControl>
                    <Input placeholder={t('usersPage.create.usernamePlaceholder')} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="name"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('usersPage.create.name')}</FormLabel>
                  <FormControl>
                    <Input placeholder={t('usersPage.create.namePlaceholder')} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="email"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>{t('usersPage.create.email')}</FormLabel>
                  <FormControl>
                    <Input
                      type="email"
                      placeholder={t('usersPage.create.emailPlaceholder')}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={mutation.isPending}>
                {mutation.isPending ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Plus className="mr-2 h-4 w-4" />
                )}
                {t('usersPage.create.submit')}
              </Button>
            </div>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  )
}

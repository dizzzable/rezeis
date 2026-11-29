import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router'

import { useSidebarStore } from '@/stores/sidebar-store'

import { resolveNavOrder } from '../admin-nav-config'

/**
 * "Group / Page" for the section on screen — the same names the sidebar shows,
 * read from the same resolved order, so a section an operator moved to another
 * group is announced under the group they moved it to.
 *
 * It is the one part of the top bar that follows the route, which is why it is
 * a component of its own: the bar around it still does not re-render on
 * navigation.
 */
export function TopbarBreadcrumb() {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const groupsOrder = useSidebarStore((s) => s.groupsOrder)
  const groupKeyOrder = useSidebarStore((s) => s.groupKeyOrder)
  const customGroupLabels = useSidebarStore((s) => s.customGroupLabels)

  const current = useMemo(() => {
    let best: { groupKey: string; itemKey: string; path: string } | null = null
    for (const group of resolveNavOrder(groupsOrder, groupKeyOrder)) {
      for (const item of group.items) {
        const matches =
          item.path === '/'
            ? pathname === '/'
            : pathname === item.path || pathname.startsWith(`${item.path}/`)
        if (matches && (best === null || item.path.length > best.path.length)) {
          best = { groupKey: group.key, itemKey: item.key, path: item.path }
        }
      }
    }
    return best
  }, [groupKeyOrder, groupsOrder, pathname])

  if (current === null) return null

  return (
    <nav
      aria-label={t('adminShell.breadcrumb', { defaultValue: 'Breadcrumb' })}
      className="hidden min-w-0 items-center gap-2 text-sm md:flex"
    >
      <span className="truncate text-muted-foreground">
        {customGroupLabels[current.groupKey] ?? t(`adminNav.groups.${current.groupKey}`)}
      </span>
      <span aria-hidden className="text-muted-foreground/40">/</span>
      <span aria-current="page" className="truncate font-medium text-foreground">
        {t(`adminNav.items.${current.itemKey}`)}
      </span>
    </nav>
  )
}

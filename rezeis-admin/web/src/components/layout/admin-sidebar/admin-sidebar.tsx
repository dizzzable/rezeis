import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { RezeisLogo } from '@/components/branding/rezeis-logo'
import { Button } from '@/components/ui/button'
import { ScrollArea } from '@/components/ui/scroll-area'
import { cn } from '@/lib/utils'
import { useGlassStore } from '@/lib/theme/glass-store'
import { useAdminBranding } from '@/features/settings/use-admin-branding'

import { NavItems } from './nav-items'

interface AdminSidebarProps {
  readonly collapsed: boolean
  readonly onToggleCollapsed: () => void
}

/**
 * Desktop sidebar — logo + navigation + collapse toggle.
 * Hidden below md breakpoint; mobile uses the Sheet variant.
 */
export function AdminSidebar({ collapsed, onToggleCollapsed }: AdminSidebarProps) {
  const { t } = useTranslation()
  const glassEnabled = useGlassStore((s) => s.glassEnabled)
  const sidebarGlassEnabled = useGlassStore((s) => s.sidebar.enabled)
  const sidebarGlassActive = glassEnabled && sidebarGlassEnabled
  const branding = useAdminBranding()
  const toggleLabel = t(
    collapsed ? 'adminShell.expandSidebar' : 'adminShell.collapseSidebar',
    { defaultValue: collapsed ? 'Expand sidebar' : 'Collapse sidebar' },
  )

  return (
    <aside
      aria-label={t('adminShell.sidebarLandmark', { defaultValue: 'Admin sidebar' })}
      className={cn(
        // Collapsing is a move, not an arrival: the board's 300 ms on its move
        // curve, and none of it for whoever asked for stillness (the panel's own
        // switch collapses it through `data-animations="off"`).
        'relative hidden md:flex flex-col text-sidebar-foreground transition-[width] duration-300 ease-rz-move motion-reduce:transition-none',
        collapsed ? 'w-16' : 'w-64',
        sidebarGlassActive
          ? 'bg-sidebar/50 border-r border-sidebar-border/30'
          : 'bg-sidebar',
      )}
    >
      {/* Logo */}
      <div
        className={cn(
          'flex h-14 shrink-0 items-center gap-2.5 px-4',
          collapsed && 'justify-center px-0',
        )}
      >
        <RezeisLogo micro className="h-7 w-7 shrink-0" src={branding.logoUrl} />
        {!collapsed && (
          <span className="truncate text-[15px] font-semibold tracking-tight text-sidebar-foreground">{branding.brandName}</span>
        )}
      </div>

      {/* Nav */}
      <ScrollArea className="min-h-0 flex-1">
        <NavItems collapsed={collapsed} />
      </ScrollArea>

      {/* Collapse toggle */}
      <div className="shrink-0 px-2.5 pb-2.5 pt-1.5">
        <Button
          variant="ghost"
          className={cn(
            'h-8 w-full gap-2.5 px-2.5 text-[13px] font-medium text-sidebar-foreground/50 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground',
            collapsed ? 'justify-center px-0' : 'justify-start',
          )}
          onClick={onToggleCollapsed}
          aria-label={toggleLabel}
        >
          {collapsed ? <PanelLeftOpen aria-hidden /> : <PanelLeftClose aria-hidden />}
          {!collapsed && <span className="truncate">{toggleLabel}</span>}
        </Button>
      </div>
    </aside>
  )
}

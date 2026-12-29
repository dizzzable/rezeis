/**
 * AdminShell — routed layout used by every authenticated admin page.
 *
 * This file used to be 965 LOC with five embedded sub-components,
 * three SVG inlined icons, and the entire DnD logic for the sidebar
 * inside one file. The shell is now a thin orchestrator that wires up:
 *
 *  - <QuickSearchOverlay/> (Cmd+K palette) — toggled here so the
 *    keyboard handler is co-located with the state.
 *  - <Sheet/> sidebar for mobile + <AdminSidebar/> for desktop,
 *    sharing the same <NavItems/> implementation.
 *  - <AdminTopbar/> — search trigger, brand links, theme/locale
 *    pickers, profile dropdown.
 *  - <AnimatedOutlet/> — changes the routed page the way the motion board
 *    changes a section: the old page leaves up, the new one arrives from below.
 *
 * Each child subscribes to the slice of state it actually needs (theme,
 * locale, glass), so a route change only re-mounts the outlet. The
 * topbar and sidebar do not re-render on route navigation.
 */
import { useEffect, useState, type MouseEvent } from 'react'
import { useTranslation } from 'react-i18next'

import { RezeisLogo } from '@/components/branding/rezeis-logo'
import { OfflineIndicator } from '@/components/layout/offline-indicator'
import { QuickSearchOverlay } from '@/components/quick-search/quick-search-overlay'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { TooltipProvider } from '@/components/ui/tooltip'
import { UpdateBanner } from '@/features/update-checker/update-banner'
import { useAppearanceSync } from '@/lib/theme/appearance-sync'
import { useGlassStore } from '@/lib/theme/glass-store'
import { cn } from '@/lib/utils'
import { useRealtimeUpdates } from '@/lib/realtime/use-realtime-updates'
import { useExtensionSync } from '@/features/extensions/extension-sync'
import { useSwNavigation } from '@/lib/use-sw-navigation'
import { applyAdminPwaIcon } from '@/lib/admin-pwa-icon'
import { ensurePushSubscription, hasPushOptOut } from '@/lib/push'
import { useAdminBranding } from '@/features/settings/use-admin-branding'

import { AdminSidebar } from './admin-sidebar/admin-sidebar'
import { NavItems } from './admin-sidebar/nav-items'
import { AdminTopbar } from './admin-topbar/admin-topbar'
import { AnimatedOutlet } from './animated-outlet'

const MAIN_CONTENT_ID = 'admin-main-content'

/** Session-scoped so the push heal below runs once per sign-in, not per mount. */
const PUSH_HEAL_KEY = 'rezeis_admin_push_resync'

export default function AdminShell() {
  const { t } = useTranslation()
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)

  const glassEnabled = useGlassStore((s) => s.glassEnabled)
  const branding = useAdminBranding()

  // Persist the admin's active look (theme/presets/glass/effects/density) to
  // the server per-admin so it follows them across devices and browsers.
  useAppearanceSync(true)

  // Subscribe to admin realtime updates as soon as the shell is rendered
  // (i.e. the admin is authenticated). Toasts are limited to WARNING/ERROR
  // events inside the hook itself.
  useRealtimeUpdates()
  useExtensionSync()

  // Route push-notification taps (relayed by the service worker) via the router.
  useSwNavigation()

  useEffect(() => {
    document.title = branding.brandName
    applyAdminPwaIcon(branding.adminPwaIconUrl)
  }, [branding.adminPwaIconUrl, branding.brandName])

  // Re-register this browser's push subscription once per session. Until this
  // existed, `ensurePushSubscription` had exactly one caller — the notification
  // settings tab — so an admin whose row the fanout pruned after a 410, or
  // whose endpoint another admin had claimed before that was refused
  // server-side, simply stopped receiving push and stayed that way until they
  // happened to open that tab. The cabinet has healed itself on sign-in all
  // along (`reiwa/web/src/components/layout/stealth-layout.tsx`); the panel
  // never did.
  //
  // Rendering this shell IS the authenticated signal, and the three guards are
  // load-bearing: the session key keeps it to one attempt per sign-in, the
  // opt-out keeps it from re-enabling push someone deliberately turned off,
  // and `ensurePushSubscription` itself returns early unless notification
  // permission is already granted, so nothing here can raise a prompt.
  useEffect(() => {
    if (hasPushOptOut()) return
    try {
      if (sessionStorage.getItem(PUSH_HEAL_KEY) === '1') return
      sessionStorage.setItem(PUSH_HEAL_KEY, '1')
    } catch {
      // sessionStorage unavailable — fall through; the call is idempotent.
    }
    void ensurePushSubscription().then((outcome) => {
      if (outcome === 'endpoint-taken') {
        // Silent on purpose: a toast on every sign-in for a state the operator
        // clears with one toggle would be noise. The settings tab shows the
        // toggle off and says why when they press it.
        console.warn('[push] this browser is registered to another admin account')
      }
    })
  }, [])

  // Cmd+K / Ctrl+K shortcut to toggle the quick-search palette.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        setSearchOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  function handleSkipToMain(event: MouseEvent<HTMLAnchorElement>): void {
    const main = document.getElementById(MAIN_CONTENT_ID)
    if (!main) return

    event.preventDefault()
    main.focus()
    main.scrollIntoView?.({ block: 'start' })
  }

  return (
    <TooltipProvider delayDuration={0}>
      <a
        href={`#${MAIN_CONTENT_ID}`}
        onClick={handleSkipToMain}
        className="fixed left-4 top-4 z-50 -translate-y-24 rounded-md bg-background px-3 py-2 text-sm font-medium text-foreground shadow-lg ring-offset-background transition-transform focus:translate-y-0 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
      >
        {t('adminShell.skipToMain', { defaultValue: 'Skip to main content' })}
      </a>
      <div className="flex h-screen overflow-hidden relative z-10">
        {/* Quick Search Overlay */}
        <QuickSearchOverlay open={searchOpen} onClose={() => setSearchOpen(false)} />

        {/* Mobile Sheet sidebar */}
        <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
          <SheetContent side="left" className="flex w-64 flex-col overflow-hidden bg-sidebar p-0 text-sidebar-foreground">
            <SheetHeader className="flex h-14 flex-row items-center px-4">
              <SheetTitle className="flex items-center gap-2.5 text-[15px] font-semibold tracking-tight text-sidebar-foreground">
                <RezeisLogo micro className="h-7 w-7" src={branding.logoUrl} />
                {branding.brandName}
              </SheetTitle>
            </SheetHeader>
            <ScrollArea className="min-h-0 flex-1">
              <NavItems onNavigate={() => setMobileOpen(false)} />
            </ScrollArea>
          </SheetContent>
        </Sheet>

        {/* Desktop sidebar */}
        <AdminSidebar
          collapsed={collapsed}
          onToggleCollapsed={() => setCollapsed((v) => !v)}
        />

        {/* Main content */}
        <div className="flex flex-1 flex-col overflow-hidden">
          <AdminTopbar
            onOpenMobileSidebar={() => setMobileOpen(true)}
            onOpenSearch={() => setSearchOpen(true)}
          />

          {/* Page content */}
          <main
            id={MAIN_CONTENT_ID}
            tabIndex={-1}
            aria-label={t('adminShell.mainLandmark', { defaultValue: 'Admin workspace' })}
            className={cn(
              'flex-1 overflow-auto relative focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
              // The workspace is a sheet laid into the frame: the sidebar and the
              // top bar stay on the page colour, and the sheet's own edge is the
              // only line between them.
              'border-t border-border md:rounded-tl-2xl md:border-l',
              glassEnabled ? 'bg-transparent' : 'bg-muted/20',
            )}
          >
            <OfflineIndicator />
            <UpdateBanner />
            <div className="p-4 md:p-6">
              <AnimatedOutlet />
            </div>
          </main>
        </div>
      </div>
    </TooltipProvider>
  )
}

import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router'
import { LogOut, Menu, Palette, Search, ShieldOff } from 'lucide-react'
import { toast } from 'sonner'

import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { logoutApi, revokeOtherSessionsApi } from '@/features/auth/auth-api'
import { useAuth } from '@/features/auth/auth-provider'
import { cn } from '@/lib/utils'
import { useGlassStore } from '@/lib/theme/glass-store'

import { TelegramIcon } from './brand-icons'
import { LanguageToggle } from './language-toggle'
import { NotificationBell } from './notification-bell'
import { SupportDropdown } from './support-dropdown'
import { ThemeToggle } from './theme-toggle'
import { TopbarBreadcrumb } from './topbar-breadcrumb'
import { UpdateIndicator } from './update-indicator'

interface AdminTopbarProps {
  readonly onOpenMobileSidebar: () => void
  readonly onOpenSearch: () => void
}

/**
 * Top bar — search, the notification bell, version indicator, brand link,
 * theme/language pickers, and the admin avatar dropdown. Renders inside the
 * main column of `<AdminShell>` and never re-renders on route changes (no
 * router state).
 */
export function AdminTopbar({ onOpenMobileSidebar, onOpenSearch }: AdminTopbarProps) {
  const { t } = useTranslation()
  const { logout, login, admin } = useAuth()
  const navigate = useNavigate()

  const glassEnabled = useGlassStore((s) => s.glassEnabled)
  const headerGlassEnabled = useGlassStore((s) => s.header.enabled)
  const headerGlassActive = glassEnabled && headerGlassEnabled

  const adminInitials = admin?.login ? admin.login.slice(0, 2).toUpperCase() : 'AD'

  function handleLogout(): void {
    // Best-effort and deliberately not awaited: clearing the client is the part
    // the operator asked for, and a failed revocation must not leave them on a
    // screen they believe they left. The server-side bump is what closes the
    // 24-hour window a copied token would otherwise keep.
    void logoutApi().catch(() => undefined)
    logout()
    navigate('/sign-in')
  }

  async function handleRevokeOtherSessions(): Promise<void> {
    try {
      const response = await revokeOtherSessionsApi()
      // This tab got a token bound to the new `tokenVersion`; adopt it so the
      // operator is not signed out of the device they used to revoke.
      login(response.accessToken)
      toast.success(t('adminShell.signOutAllSuccess'))
    } catch {
      toast.error(t('adminShell.signOutAllFailed'))
    }
  }

  return (
    <header
      aria-label={t('adminShell.topbarLandmark', { defaultValue: 'Admin toolbar' })}
      className={cn(
        'flex h-14 shrink-0 items-center justify-between gap-3 px-4 md:px-5',
        headerGlassActive ? 'bg-background/50 border-b border-border/30' : 'bg-transparent',
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        {/* Mobile hamburger — `shrink-0` so it keeps its 36 px, not a 16 px sliver */}
        <Button
          variant="ghost"
          size="icon"
          className="shrink-0 md:hidden"
          onClick={onOpenMobileSidebar}
        >
          <Menu className="h-5 w-5" />
          <span className="sr-only">{t('adminShell.openMenu')}</span>
        </Button>
        <TopbarBreadcrumb />
      </div>

      {/* WHAT FITS, AND WHY THE BREAKPOINTS MOVED.
        * The bar carries nine controls: menu, search, bell, updates, Telegram,
        * support, language, theme, account. At 768 px they need 484 px of the
        * 512 px the main column has beside the sidebar, so the cluster — fixed
        * at its natural size — ran past the right edge and the account menu, the
        * only way to settings and sign-out, was cut off the screen. On a phone
        * the same cluster was squeezed instead: the menu button measured 16 px
        * wide and every icon sat in a 28 px box.
        *
        * So the wide search field appears at `lg` (from 1024 px it has room for
        * its 224 px), and the two links to things outside the panel — the
        * Telegram channel and the support dropdown — start at `sm`, where they
        * first fit. Every remaining control keeps its 36 px box at every width:
        * six icon buttons and the avatar need 248 px of a phone's 328 px. */}
      <div className="flex shrink-0 items-center gap-1">
        {/* Quick search button */}
        <Button
          variant="outline"
          size="sm"
          className="mr-1 hidden h-8 w-56 items-center justify-start gap-2 border-border bg-muted/40 px-2.5 text-muted-foreground hover:bg-muted hover:text-foreground lg:flex"
          onClick={onOpenSearch}
        >
          <Search className="h-3.5 w-3.5" />
          <span className="text-xs">{t('adminShell.search')}</span>
          <kbd className="ml-auto rounded border border-border bg-background px-1.5 font-mono text-[10px] leading-4">⌘K</kbd>
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="lg:hidden"
          onClick={onOpenSearch}
          aria-label={t('adminShell.search')}
        >
          <Search className="h-4 w-4" />
        </Button>

        <NotificationBell />

        <UpdateIndicator />

        {/* Telegram link */}
        <Button
          variant="ghost"
          size="icon"
          asChild
          className="hidden sm:inline-flex"
          aria-label={t('adminShell.telegramAria')}
        >
          <a href="https://t.me/rezies_reiwa" target="_blank" rel="noreferrer">
            <TelegramIcon className="h-4 w-4 text-[#2AABEE]" />
          </a>
        </Button>

        <div className="hidden sm:block">
          <SupportDropdown />
        </div>
        <LanguageToggle />
        <ThemeToggle />

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              className="relative h-8 w-8 rounded-full"
              aria-label={t('adminShell.accountMenu', { defaultValue: 'Admin account menu' })}
            >
              <Avatar className="h-8 w-8">
                <AvatarFallback className="bg-primary text-[11px] font-semibold text-primary-foreground">
                  {adminInitials}
                </AvatarFallback>
              </Avatar>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-48" align="end">
            <DropdownMenuItem disabled>
              <span className="text-sm font-medium">{admin?.login ?? t('adminShell.administrator')}</span>
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => navigate('/settings/panel')}>
              <Palette className="mr-2 h-4 w-4" />
              {t('panelSettings.title')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void handleRevokeOtherSessions()}>
              <ShieldOff className="mr-2 h-4 w-4" />
              {t('adminShell.signOutAll')}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={handleLogout}>
              <LogOut className="mr-2 h-4 w-4" />
              {t('adminShell.signOut')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  )
}

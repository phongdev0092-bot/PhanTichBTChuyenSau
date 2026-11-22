import React, { useEffect, useState } from 'react'
import { Link, Outlet, useLocation } from 'react-router-dom'
import {
  Building2,
  ChevronRight,
  Languages,
  LogIn,
  Moon,
  Sun,
} from 'lucide-react'
import { Toaster } from 'sonner'
import nextsuLogo from '@/assets/nextsu-logo.jpg'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'
import { useBranch } from '@/contexts/BranchContext'
import { useLoginStatus } from '@/hooks/useLoginStatus'
import { UserMenu } from '@/components/auth/UserMenu'
import { AccountConfigModal } from '@/components/auth/AccountConfigModal'
import { ManualOtpModal } from '@/components/auth/ManualOtpModal'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from '@/components/ui/sidebar'
import { PLATFORM_NAV_ITEMS } from './navConfig'
import type { AppUser } from '@/types/auth'

interface AppShellLayoutProps {
  appUser: AppUser
  onAppLogout: () => void
  onOpenChangePassword: () => void
}

export const AppShellLayout: React.FC<AppShellLayoutProps> = ({
  appUser,
  onAppLogout,
  onOpenChangePassword,
}) => {
  const location = useLocation()
  const { lang, setLang, t } = useLanguage()
  const { currentSelectedBranch } = useBranch()
  const branchName = currentSelectedBranch || 'SG01'

  const [accountModalOpen, setAccountModalOpen] = useState(false)
  const [darkMode, setDarkMode] = useState(() => {
    try {
      return localStorage.getItem('mybae_theme') === 'dark'
    } catch {
      return false
    }
  })

  useEffect(() => {
    const root = document.documentElement
    if (darkMode) root.classList.add('dark')
    else root.classList.remove('dark')
    try {
      localStorage.setItem('mybae_theme', darkMode ? 'dark' : 'light')
    } catch {
      // ignore storage errors
    }
  }, [darkMode])

  const {
    loginStatus,
    loginMode,
    isLoggedIn,
    isLoggingIn,
    loginLabel,
    pendingServerMessage,
    statusMessage,
    manualOtpOpen,
    setManualOtpOpen,
    setPendingConnecting,
    setLoginErrorBadge,
    submitManualOtp,
    resetLoginDriver,
  } = useLoginStatus()

  const activeNav =
    PLATFORM_NAV_ITEMS.find(
      (item) =>
        location.pathname === item.path ||
        location.pathname.startsWith(`${item.path}/`)
    ) ?? PLATFORM_NAV_ITEMS[2]

  const resolvedLoginBadge = (() => {
    if (loginStatus === 'ok') {
      return loginMode === 'custom'
        ? t('header.statusOkCustom')
        : t('header.statusOkDefault')
    }
    if (loginStatus === 'waiting_otp') return t('header.statusWaitingOtp')
    if (loginStatus === 'pending') {
      if (pendingServerMessage) {
        return pendingServerMessage.length > 24
          ? `${pendingServerMessage.slice(0, 24)}...`
          : pendingServerMessage
      }
      return t('header.statusPending')
    }
    if (loginStatus === 'error') return t('header.statusError')
    if (loginLabel && loginLabel === 'Đang kết nối đăng nhập...') {
      return t('header.statusConnecting')
    }
    return t('header.statusIdle')
  })()

  return (
    <SidebarProvider defaultOpen>
      <Sidebar collapsible="icon" className="border-r border-sidebar-border">
        <SidebarHeader className="border-b border-sidebar-border/80 px-2.5 py-2.5">
          <Link
            to="/qa-qs/mybae-auto"
            className="flex items-center gap-2.5 rounded-md px-1 py-0.5 transition-colors hover:bg-sidebar-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
          >
            <img
              src={nextsuLogo}
              alt="NextSu Ai HCM-DNI"
              className="h-7 w-7 shrink-0 rounded-md border border-border/60 object-cover"
            />
            <div className="grid flex-1 text-left leading-tight group-data-[collapsible=icon]:hidden">
              <span className="truncate text-[13px] font-extrabold tracking-tight text-sidebar-foreground">
                {t('platform.brandName')}
              </span>
              <span className="truncate text-[10.5px] font-medium text-muted-foreground">
                {t('platform.brandSub')}
              </span>
            </div>
          </Link>
        </SidebarHeader>

        <SidebarContent>
          <SidebarGroup>
            <SidebarGroupLabel className="text-[10.5px] font-bold uppercase tracking-wider text-muted-foreground/80">
              {t('platform.workspaceGroup')}
            </SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {PLATFORM_NAV_ITEMS.map((item) => {
                  const Icon = item.icon
                  const isActive =
                    location.pathname === item.path ||
                    location.pathname.startsWith(`${item.path}/`)
                  const label = t(item.labelKey)
                  return (
                    <SidebarMenuItem key={item.id}>
                      <SidebarMenuButton
                        asChild
                        isActive={isActive}
                        tooltip={label}
                        className={cn(
                          'h-8 text-[13px] font-medium transition-colors',
                          isActive &&
                            'bg-primary/10 font-semibold text-primary hover:bg-primary/15 hover:text-primary'
                        )}
                      >
                        <Link to={item.path}>
                          <Icon className="h-4 w-4 shrink-0" />
                          <span>{label}</span>
                        </Link>
                      </SidebarMenuButton>
                      {item.badge === 'soon' && (
                        <SidebarMenuBadge className="text-[10px] font-medium text-muted-foreground/80">
                          Soon
                        </SidebarMenuBadge>
                      )}
                    </SidebarMenuItem>
                  )
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>

        <SidebarFooter className="border-t border-sidebar-border/80 p-2">
          <div className="flex items-center gap-2 rounded-md px-1.5 py-1 text-xs group-data-[collapsible=icon]:justify-center">
            <span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-primary/10 text-[11px] font-bold text-primary">
              {(appUser.name || appUser.email || 'U').charAt(0).toUpperCase()}
            </span>
            <div className="min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
              <div className="truncate text-[12px] font-semibold text-sidebar-foreground">
                {appUser.name || appUser.email}
              </div>
              <div className="truncate text-[10.5px] text-muted-foreground">
                {t('header.branchPrefix')} {branchName}
              </div>
            </div>
          </div>
        </SidebarFooter>

        <SidebarRail />
      </Sidebar>

      <SidebarInset className="min-w-0 bg-background">
        {/* Compact High-Density Topbar */}
        <header className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/95 px-3 backdrop-blur-sm">
          <div className="flex min-w-0 items-center gap-2">
            <SidebarTrigger
              className="h-7 w-7 text-muted-foreground hover:text-foreground"
              aria-label={t('platform.toggleSidebar')}
            />
            <Separator orientation="vertical" className="h-4" />
            <nav
              aria-label="Breadcrumb"
              className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
            >
              <span className="hidden truncate font-medium sm:inline">
                {t('platform.brandName')}
              </span>
              <ChevronRight className="hidden h-3.5 w-3.5 shrink-0 opacity-60 sm:inline" />
              <span className="truncate font-semibold text-foreground">
                {t(activeNav.labelKey)}
              </span>
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {/* Branch pill */}
            <span className="hidden items-center gap-1 rounded-md border border-emerald-500/25 bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 sm:inline-flex">
              <Building2 className="h-3 w-3" />
              {branchName}
            </span>

            {/* MyPT / Inside System Login status + trigger */}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={isLoggingIn}
              onClick={() => setAccountModalOpen(true)}
              title={statusMessage || t('header.systemLogin')}
              className="h-7 gap-1.5 px-2 text-[11px] font-semibold"
            >
              <span
                className={cn(
                  'h-1.5 w-1.5 rounded-full',
                  isLoggedIn ? 'bg-emerald-500' : 'bg-amber-500'
                )}
              />
              <LogIn className="h-3 w-3 text-muted-foreground" />
              <span className="hidden lg:inline">{resolvedLoginBadge}</span>
              <span className="lg:hidden">MyPT</span>
            </Button>

            {/* VI | EN language toggle */}
            <div
              role="group"
              aria-label={t('header.languageLabel')}
              title={t('header.languageLabel')}
              className="inline-flex h-7 items-center rounded-md border border-border bg-muted/60 p-0.5"
            >
              <Languages className="ml-1 mr-0.5 hidden h-3 w-3 text-muted-foreground sm:block" />
              {(['vi', 'en'] as const).map((code) => {
                const active = lang === code
                return (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setLang(code)}
                    aria-pressed={active}
                    className={cn(
                      'rounded px-1.5 py-0.5 text-[10.5px] font-bold uppercase transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      active
                        ? 'bg-card text-primary shadow-xs'
                        : 'text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {code.toUpperCase()}
                  </button>
                )
              })}
            </div>

            {/* Theme toggle */}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={t('header.toggleTheme')}
              title={darkMode ? t('header.toLightMode') : t('header.toDarkMode')}
              className="h-7 w-7 text-muted-foreground hover:text-foreground"
            >
              {darkMode ? (
                <Sun className="h-3.5 w-3.5" />
              ) : (
                <Moon className="h-3.5 w-3.5" />
              )}
            </Button>

            {/* UserMenu */}
            <UserMenu
              user={appUser}
              onLogout={onAppLogout}
              onChangePassword={onOpenChangePassword}
            />
          </div>
        </header>

        {/* Main Content */}
        <main className="flex-1 min-w-0 p-3 sm:p-4">
          <Outlet />
        </main>

        <AccountConfigModal
          open={accountModalOpen}
          onOpenChange={setAccountModalOpen}
          isLoggingIn={isLoggingIn}
          onLoginStarted={setPendingConnecting}
          onLoginFailed={setLoginErrorBadge}
          onResetDriver={resetLoginDriver}
        />

        <ManualOtpModal
          open={manualOtpOpen}
          onOpenChange={setManualOtpOpen}
          onSubmitOtp={submitManualOtp}
        />

        <Toaster
          position="top-right"
          richColors
          closeButton
          theme={darkMode ? 'dark' : 'light'}
        />
      </SidebarInset>
    </SidebarProvider>
  )
}

import React from 'react'
import { Menu, LogIn, Sun, Moon, Building2, Languages } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Animated } from '@/components/ui/Animated'
import { UserMenu } from '@/components/auth/UserMenu'
import { useLanguage } from '@/contexts/LanguageContext'
import type { AppUser } from '@/types/auth'
import type { LoginStatusValue } from '@/types/account'

interface HeaderProps {
  onOpenMobileMenu: () => void
  branchName?: string
  isLoggedIn: boolean
  loginStatus?: LoginStatusValue
  loginMode?: 'custom' | 'default'
  pendingServerMessage?: string
  loginLabel?: string
  loginTitle?: string
  loginDisabled?: boolean
  onLoginClick: () => void
  darkMode: boolean
  onToggleDarkMode: () => void
  appUser?: AppUser | null
  onAppLogout?: () => void
  onOpenChangePassword?: () => void
}

export const Header: React.FC<HeaderProps> = ({
  onOpenMobileMenu,
  branchName = 'SG01',
  isLoggedIn,
  loginStatus = 'idle',
  loginMode = 'default',
  pendingServerMessage = '',
  loginLabel,
  loginTitle,
  loginDisabled = false,
  onLoginClick,
  darkMode,
  onToggleDarkMode,
  appUser,
  onAppLogout,
  onOpenChangePassword,
}) => {
  const { lang, setLang, t } = useLanguage()

  const resolvedLoginBadge = (() => {
    if (loginStatus === 'ok') {
      return loginMode === 'custom' ? t('header.statusOkCustom') : t('header.statusOkDefault')
    }
    if (loginStatus === 'waiting_otp') return t('header.statusWaitingOtp')
    if (loginStatus === 'pending') {
      if (pendingServerMessage) {
        return pendingServerMessage.length > 28
          ? `${pendingServerMessage.slice(0, 28)}...`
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
    <header className="sticky top-0 z-30 border-b border-border bg-card/80 backdrop-blur-md">
      <div className="flex h-14 items-center justify-between gap-3 px-4">
        {/* Left: mobile menu + FPT branding */}
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label={t('header.openMobileMenu')}
            className="inline-flex md:hidden items-center justify-center rounded-lg border border-border p-2 text-muted-foreground hover:bg-muted"
          >
            <Menu className="h-4 w-4" />
          </button>

          <div className="flex items-center gap-3 min-w-0">
            {/* Logo FPT Telecom chính thức */}
            <img
              src="https://management.mypt.vn/images/fpt-logo-2.svg"
              alt="FPT Telecom"
              className="h-9 w-auto shrink-0 object-contain"
              onError={(e) => {
                e.currentTarget.style.display = 'none'
              }}
            />
            <div className="min-w-0">
              <h1 className="truncate text-sm font-extrabold tracking-tight text-foreground sm:text-[15px]">
                {t('header.title')}
              </h1>
              <p className="truncate text-[11px] font-medium text-muted-foreground">
                {t('header.authorLabel')}{' '}
                <span className="font-semibold text-foreground/80">
                  {t('header.authorName')}
                </span>
              </p>
            </div>
          </div>
        </div>

        {/* Right: Branch badge, Login badge, Language, Dark mode, Login button */}
        <div className="flex items-center gap-2 shrink-0">
          <span className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-bold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
            <Building2 className="h-3.5 w-3.5" />
            {t('header.branchPrefix')} {branchName}
          </span>

          <Animated name="bounceIn" active={isLoggedIn} speed="fast">
            <span
              title={loginTitle || undefined}
              className={cn(
                'hidden md:inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold',
                isLoggedIn
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                  : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
              )}
            >
              <span
                className={cn(
                  'h-2 w-2 rounded-full',
                  isLoggedIn ? 'bg-emerald-500' : 'bg-amber-500 animate-pulse'
                )}
              />
              {resolvedLoginBadge}
            </span>
          </Animated>

          {/* Segmented VI | EN */}
          <div
            role="group"
            aria-label={t('header.languageLabel')}
            title={t('header.languageLabel')}
            className="inline-flex h-8 items-center rounded-lg border border-border bg-muted/60 p-0.5"
          >
            <Languages className="ml-1.5 mr-1 hidden h-3.5 w-3.5 text-muted-foreground sm:block" />
            {(['vi', 'en'] as const).map((code) => {
              const active = lang === code
              return (
                <button
                  key={code}
                  type="button"
                  onClick={() => setLang(code)}
                  aria-pressed={active}
                  className={cn(
                    'rounded-md px-1.5 py-0.5 text-[11px] font-extrabold uppercase transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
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

          <button
            type="button"
            onClick={onToggleDarkMode}
            aria-label={t('header.toggleTheme')}
            title={darkMode ? t('header.toLightMode') : t('header.toDarkMode')}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>

          <button
            type="button"
            disabled={loginDisabled}
            onClick={onLoginClick}
            style={!isLoggedIn ? ({ '--animate-duration': '2.5s' } as React.CSSProperties) : undefined}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-bold text-primary-foreground shadow-sm hover:bg-primary/90 disabled:opacity-60 disabled:cursor-not-allowed transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              !isLoggedIn && 'animate__animated animate__pulse animate__infinite'
            )}
          >
            <LogIn className="h-3.5 w-3.5" />
            <span>{t('header.systemLogin')}</span>
          </button>

          {appUser && onAppLogout && onOpenChangePassword && (
            <UserMenu
              user={appUser}
              onLogout={onAppLogout}
              onChangePassword={onOpenChangePassword}
            />
          )}
        </div>
      </div>
    </header>
  )
}

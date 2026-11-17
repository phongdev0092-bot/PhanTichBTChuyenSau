import React, { useEffect, useState } from 'react'
import { Home, ChevronRight } from 'lucide-react'
import { Toaster } from 'sonner'
import { Sidebar } from './Sidebar'
import { Header } from './Header'
import { AccountConfigModal } from '@/components/auth/AccountConfigModal'
import { ManualOtpModal } from '@/components/auth/ManualOtpModal'
import { useLoginStatus } from '@/hooks/useLoginStatus'
import { useLanguage } from '@/contexts/LanguageContext'
import type { AppUser } from '@/types/auth'

interface AppShellProps {
  children: React.ReactNode
  activeId?: string
  breadcrumbGroup?: string
  breadcrumbCurrent?: string
  flowRunning?: boolean
  branchName?: string
  onSelectLegacyTab?: (tabId: string) => void
  appUser?: AppUser | null
  onAppLogout?: () => void
  onOpenChangePassword?: () => void
}

export const AppShell: React.FC<AppShellProps> = ({
  children,
  activeId: controlledActiveId,
  breadcrumbGroup = 'Tự Động Hóa',
  breadcrumbCurrent = 'Toàn trình tự động',
  flowRunning = false,
  branchName = 'SG01',
  onSelectLegacyTab,
  appUser,
  onAppLogout,
  onOpenChangePassword,
}) => {
  const [collapsed, setCollapsed] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const [accountModalOpen, setAccountModalOpen] = useState(false)
  const [internalActiveId, setInternalActiveId] = useState('flow')
  const activeId = controlledActiveId ?? internalActiveId

  const { t } = useLanguage()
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
      // Bỏ qua nếu trình duyệt chặn storage
    }
  }, [darkMode])

  // Phím tắt Ctrl+B thu gọn / mở rộng sidebar
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        setCollapsed((c) => !c)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const handleSelectTab = (id: string) => {
    setInternalActiveId(id)
    onSelectLegacyTab?.(id)
  }

  return (
    <div className="min-h-screen flex flex-col bg-background text-foreground">
      <Header
        onOpenMobileMenu={() => setMobileOpen(true)}
        branchName={branchName}
        isLoggedIn={isLoggedIn}
        loginStatus={loginStatus}
        loginMode={loginMode}
        pendingServerMessage={pendingServerMessage}
        loginLabel={loginLabel}
        loginTitle={statusMessage}
        loginDisabled={isLoggingIn}
        onLoginClick={() => setAccountModalOpen(true)}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        appUser={appUser}
        onAppLogout={onAppLogout}
        onOpenChangePassword={onOpenChangePassword}
      />

      <div className="flex flex-1 min-h-0">
        <Sidebar
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed((c) => !c)}
          mobileOpen={mobileOpen}
          onCloseMobile={() => setMobileOpen(false)}
          activeId={activeId}
          onSelectTab={handleSelectTab}
          flowRunning={flowRunning}
          branchName={branchName}
          userName={appUser?.name || appUser?.email || ''}
          isLoggedIn={isLoggedIn}
        />

        <div className="flex-1 min-w-0 flex flex-col">
          {/* Breadcrumb */}
          <nav
            aria-label="Breadcrumb"
            className="flex items-center gap-2 border-b border-border bg-card/50 px-5 py-2.5 text-xs text-muted-foreground"
          >
            <span className="inline-flex items-center gap-1.5 font-medium hover:text-foreground cursor-pointer">
              <Home className="h-3.5 w-3.5" />
              {t('common.system')}
            </span>
            <ChevronRight className="h-3.5 w-3.5 opacity-60" />
            <span>{breadcrumbGroup}</span>
            <ChevronRight className="h-3.5 w-3.5 opacity-60" />
            <span className="font-bold text-foreground">{breadcrumbCurrent}</span>
          </nav>

          {/* Main Workspace */}
          <main className="flex-1 p-4 sm:p-6 w-full space-y-5">
            {children}
          </main>
        </div>
      </div>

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

      <Toaster position="top-right" richColors closeButton />
    </div>
  )
}

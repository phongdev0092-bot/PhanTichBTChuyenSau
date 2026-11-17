import React, { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { useAppAuth } from '@/hooks/useAppAuth'
import { useLanguage } from '@/contexts/LanguageContext'
import { LoginPage } from './LoginPage'
import { ChangePasswordDialog } from './ChangePasswordDialog'
import type { AppUser } from '@/types/auth'

interface AuthGuardProps {
  children: (ctx: {
    user: AppUser
    onLogout: () => void
    onOpenChangePassword: () => void
  }) => React.ReactNode
}

export const AuthGuard: React.FC<AuthGuardProps> = ({ children }) => {
  const { user, checking, setUser, logout } = useAppAuth()
  const { t } = useLanguage()
  const [changePwdOpen, setChangePwdOpen] = useState(false)

  if (checking) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background text-foreground">
        <Loader2 className="h-7 w-7 animate-spin text-primary" />
        <p className="text-xs font-semibold text-muted-foreground">
          {t('auth.checkingSession')}
        </p>
      </div>
    )
  }

  if (!user) {
    return <LoginPage onLoginSuccess={(u) => setUser(u)} />
  }

  return (
    <>
      {children({
        user,
        onLogout: () => void logout(),
        onOpenChangePassword: () => setChangePwdOpen(true),
      })}
      <ChangePasswordDialog
        open={changePwdOpen}
        onOpenChange={setChangePwdOpen}
      />
    </>
  )
}

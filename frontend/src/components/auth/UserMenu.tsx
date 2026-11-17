import React, { useEffect, useRef, useState } from 'react'
import { ChevronDown, KeyRound, LogOut } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'
import type { AppUser } from '@/types/auth'

interface UserMenuProps {
  user: AppUser
  onChangePassword: () => void
  onLogout: () => void
}

export const UserMenu: React.FC<UserMenuProps> = ({
  user,
  onChangePassword,
  onLogout,
}) => {
  const { t } = useLanguage()
  const [open, setOpen] = useState(false)
  const menuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDocClick)
    window.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDocClick)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const initial = (user.name || user.email || '?').trim().charAt(0).toUpperCase()

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={t('userMenu.ariaLabel')}
        className="inline-flex h-8 items-center gap-2 rounded-lg border border-border bg-card px-2 text-xs font-semibold text-foreground hover:bg-muted transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary text-[11px] font-extrabold text-primary-foreground">
          {initial}
        </span>
        <span className="hidden max-w-[120px] truncate sm:inline">
          {user.name || user.email}
        </span>
        <span className="hidden rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold text-primary lg:inline">
          {user.role}
        </span>
        <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 z-50 mt-1.5 w-60 rounded-xl border border-border bg-card p-1.5 shadow-xl animate__animated animate__fadeIn animate__faster"
        >
          <div className="border-b border-border px-2.5 py-2">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs font-extrabold text-foreground">
                {user.name}
              </span>
              <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-bold text-primary">
                {user.role}
              </span>
            </div>
            <div className="truncate text-[11px] text-muted-foreground">
              {user.email}
            </div>
          </div>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false)
              onChangePassword()
            }}
            className="mt-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-foreground hover:bg-muted transition-colors"
          >
            <KeyRound className="h-3.5 w-3.5 text-muted-foreground" />
            <span>{t('userMenu.changePassword')}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false)
              onLogout()
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-red-600 hover:bg-red-50 dark:text-red-400 dark:hover:bg-red-950/40 transition-colors"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span>{t('userMenu.signOut')}</span>
          </button>
        </div>
      )}
    </div>
  )
}

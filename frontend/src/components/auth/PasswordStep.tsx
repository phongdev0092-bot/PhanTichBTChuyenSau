import React, { useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowLeft,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'

interface PasswordStepProps {
  email: string
  password: string
  onPasswordChange: (v: string) => void
  remember: boolean
  onRememberChange: (v: boolean) => void
  loading: boolean
  requestingOtp: boolean
  error: string
  shakeKey: number
  onBackToEmail: () => void
  onRequestOtp: () => void
  onSubmit: () => void
}

export const PasswordStep: React.FC<PasswordStepProps> = ({
  email,
  password,
  onPasswordChange,
  remember,
  onRememberChange,
  loading,
  requestingOtp,
  error,
  shakeKey,
  onBackToEmail,
  onRequestOtp,
  onSubmit,
}) => {
  const { t } = useLanguage()
  const [showPwd, setShowPwd] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        onSubmit()
      }}
      style={{ '--animate-duration': '320ms' } as React.CSSProperties}
      className="space-y-4 animate__animated animate__fadeIn"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-xl font-extrabold tracking-tight text-foreground">
            {t('auth.passwordTitle')}
          </h2>
          <p className="mt-0.5 truncate text-xs font-medium text-muted-foreground">
            {email}
          </p>
        </div>
        <button
          type="button"
          onClick={onBackToEmail}
          disabled={loading || requestingOtp}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border bg-background/70 px-2.5 py-1.5 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>{t('auth.changeEmailBtn')}</span>
        </button>
      </div>

      {error && (
        <div
          key={shakeKey}
          role="alert"
          style={{ '--animate-duration': '420ms' } as React.CSSProperties}
          className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50/90 px-3.5 py-2.5 text-xs font-medium text-red-700 animate__animated animate__shakeX dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="space-y-1.5">
        <label
          htmlFor="app-login-password"
          className="block text-[13px] font-semibold text-foreground"
        >
          {t('auth.passwordLabel')}
        </label>
        <div className="relative flex items-center">
          <Lock className="pointer-events-none absolute left-3.5 h-4 w-4 text-muted-foreground" />
          <input
            ref={inputRef}
            id="app-login-password"
            type={showPwd ? 'text' : 'password'}
            autoComplete="current-password"
            value={password}
            onChange={(e) => onPasswordChange(e.target.value)}
            placeholder={t('auth.passwordPlaceholder')}
            disabled={loading}
            className="h-11 w-full rounded-xl border border-border bg-background/80 pl-10 pr-10 text-sm text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/25 disabled:opacity-60"
          />
          <button
            type="button"
            onClick={() => setShowPwd((s) => !s)}
            aria-label={showPwd ? t('auth.hidePassword') : t('auth.showPassword')}
            className="absolute right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            {showPwd ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
          </button>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2 flex-wrap">
        <button
          type="button"
          role="switch"
          aria-checked={remember}
          onClick={() => onRememberChange(!remember)}
          className="inline-flex items-center gap-2 text-xs font-medium text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-md py-0.5"
        >
          <span
            className={cn(
              'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors',
              remember ? 'bg-primary' : 'bg-muted-foreground/30'
            )}
          >
            <span
              className={cn(
                'inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform',
                remember ? 'translate-x-4.5' : 'translate-x-1'
              )}
            />
          </span>
          <span>{t('auth.rememberMe')}</span>
        </button>

        <button
          type="button"
          onClick={onRequestOtp}
          disabled={loading || requestingOtp}
          className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded-md"
        >
          {requestingOtp && <Loader2 className="h-3 w-3 animate-spin" />}
          <span>{t('auth.firstTimeOrForgot')}</span>
        </button>
      </div>

      <button
        type="submit"
        disabled={loading}
        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-primary to-blue-700 px-4 text-sm font-bold text-primary-foreground shadow-md shadow-primary/20 transition hover:brightness-110 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
      >
        {loading ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{t('auth.signingInBtn')}</span>
          </>
        ) : (
          <>
            <KeyRound className="h-4 w-4" />
            <span>{t('auth.signInBtn')}</span>
          </>
        )}
      </button>
    </form>
  )
}

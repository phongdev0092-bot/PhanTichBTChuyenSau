import React, { useEffect, useRef } from 'react'
import { AlertCircle, ArrowRight, Loader2, Mail } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'

interface EmailStepProps {
  email: string
  onEmailChange: (v: string) => void
  loading: boolean
  error: string
  onSubmit: () => void
}

export const EmailStep: React.FC<EmailStepProps> = ({
  email,
  onEmailChange,
  loading,
  error,
  onSubmit,
}) => {
  const { t } = useLanguage()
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
      <div>
        <h2 className="text-xl font-extrabold tracking-tight text-foreground">
          {t('auth.emailTitle')}
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {t('auth.emailSubtitle')}
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50/90 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
        >
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="space-y-1.5">
        <label
          htmlFor="app-login-email"
          className="block text-[13px] font-semibold text-foreground"
        >
          {t('auth.emailLabel')}
        </label>
        <div className="relative flex items-center">
          <Mail className="pointer-events-none absolute left-3.5 h-4 w-4 text-muted-foreground" />
          <input
            ref={inputRef}
            id="app-login-email"
            type="email"
            autoComplete="username"
            value={email}
            onChange={(e) => onEmailChange(e.target.value)}
            placeholder={t('auth.emailPlaceholder')}
            disabled={loading}
            className="h-11 w-full rounded-xl border border-border bg-background/80 pl-10 pr-3.5 text-sm text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/25 disabled:opacity-60"
          />
        </div>
      </div>

      <button
        type="submit"
        disabled={loading}
        className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-primary to-blue-700 px-4 text-sm font-bold text-primary-foreground shadow-md shadow-primary/20 transition hover:brightness-110 disabled:opacity-60 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
      >
        {loading ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            <span>{t('auth.checkingBtn')}</span>
          </>
        ) : (
          <>
            <span>{t('auth.continueBtn')}</span>
            <ArrowRight className="h-4 w-4" />
          </>
        )}
      </button>
    </form>
  )
}

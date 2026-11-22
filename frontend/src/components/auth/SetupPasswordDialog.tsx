import React, { useEffect, useMemo, useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import {
  AlertCircle,
  Check,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'
import { resolveAuthError } from '@/lib/authError'
import type { AppUser, AuthLoginResponse } from '@/types/auth'

interface SetupPasswordDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  email: string
  remember: boolean
  onResendOtp: () => Promise<boolean>
  onSuccess: (user: AppUser) => void
}

const OTP_EXPIRE_SECONDS = 300

export const SetupPasswordDialog: React.FC<SetupPasswordDialogProps> = ({
  open,
  onOpenChange,
  email,
  remember,
  onResendOtp,
  onSuccess,
}) => {
  const { lang, t } = useLanguage()
  const [otp, setOtp] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showPwd, setShowPwd] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [resending, setResending] = useState(false)
  const [secondsLeft, setSecondsLeft] = useState(OTP_EXPIRE_SECONDS)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) {
      setOtp('')
      setPassword('')
      setConfirmPassword('')
      setShowPwd(false)
      setShowConfirm(false)
      setError('')
      setSubmitting(false)
      return
    }
    setSecondsLeft(OTP_EXPIRE_SECONDS)
    const timer = window.setInterval(() => {
      setSecondsLeft((s) => (s > 0 ? s - 1 : 0))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [open])

  const rules = useMemo(() => {
    const byteLen = new TextEncoder().encode(password).length
    return {
      minLen: password.length >= 8,
      hasLetter: /[A-Za-z]/.test(password),
      hasNumber: /\d/.test(password),
      maxBytes: password.length > 0 && byteLen <= 72,
      matches: password.length > 0 && password === confirmPassword,
    }
  }, [password, confirmPassword])

  const strengthCount = useMemo(() => {
    let score = 0
    if (rules.minLen) score++
    if (rules.hasLetter) score++
    if (rules.hasNumber) score++
    if (password.length >= 12) score++
    if (/[^A-Za-z0-9]/.test(password)) score++
    return score
  }, [rules, password])

  const strengthLabel =
    !password
      ? t('auth.strengthEmpty')
      : strengthCount <= 2
        ? t('auth.strengthWeak')
        : strengthCount <= 3
          ? t('auth.strengthMedium')
          : t('auth.strengthStrong')

  const allValid =
    /^\d{6}$/.test(otp.trim()) &&
    rules.minLen &&
    rules.hasLetter &&
    rules.hasNumber &&
    rules.maxBytes &&
    rules.matches

  const handleResend = async () => {
    if (resending) return
    setResending(true)
    setError('')
    const ok = await onResendOtp()
    if (ok) {
      setSecondsLeft(OTP_EXPIRE_SECONDS)
    }
    setResending(false)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!allValid || submitting) return
    setSubmitting(true)
    setError('')

    try {
      const r = await fetch('/api/auth/setup_password', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email,
          otp: otp.trim(),
          password,
          remember,
        }),
      })
      const d: AuthLoginResponse = await r.json()
      if (r.ok && d.success && d.user) {
        onOpenChange(false)
        onSuccess(d.user)
      } else {
        setError(resolveAuthError(r.status, d.error, lang, t))
      }
    } catch {
      setError(t('auth.networkError'))
    } finally {
      setSubmitting(false)
    }
  }

  const mm = String(Math.floor(secondsLeft / 60)).padStart(2, '0')
  const ss = String(secondsLeft % 60).padStart(2, '0')

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs" />
        <DialogPrimitive.Content
          aria-describedby="setup-pwd-desc"
          className="fixed left-1/2 top-1/2 z-50 w-[94vw] max-w-[460px] -translate-x-1/2 -translate-y-1/2 focus:outline-none"
        >
          <div
            style={{ '--animate-duration': '320ms' } as React.CSSProperties}
            className="rounded-2xl border border-border bg-card p-6 text-foreground shadow-2xl animate__animated animate__fadeInUp"
          >
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <DialogPrimitive.Title className="text-base font-extrabold">
                  {t('auth.setupTitle')}
                </DialogPrimitive.Title>
                <DialogPrimitive.Description
                  id="setup-pwd-desc"
                  className="mt-0.5 text-xs text-muted-foreground"
                >
                  {t('auth.setupDesc')}
                </DialogPrimitive.Description>
              </div>
            </div>
            <DialogPrimitive.Close asChild>
              <button
                type="button"
                aria-label={t('common.close')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </DialogPrimitive.Close>
          </div>

          {/* Cảnh báo chung hiển thị cho mọi người (không phụ thuộc h_kind) */}
          <div
            role="note"
            className="mt-3 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[11.5px] leading-relaxed text-amber-800 dark:text-amber-300"
          >
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t('auth.setupLegacyApkWarning')}</span>
          </div>

          <form onSubmit={handleSubmit} className="mt-4 space-y-4">
            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50/90 px-3 py-2.5 text-xs font-medium text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {/* Mã OTP 6 số + đếm ngược + gửi lại */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <label
                  htmlFor="setup-otp-input"
                  className="font-semibold text-foreground"
                >
                  {t('auth.otpLabel')}
                </label>
                <span className="tabular-nums text-muted-foreground">
                  {t('auth.otpExpiresIn')}{' '}
                  <strong className="text-foreground">
                    {mm}:{ss}
                  </strong>
                </span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  id="setup-otp-input"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  value={otp}
                  onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                  placeholder="• • • • • •"
                  className="h-10 flex-1 rounded-xl border border-border bg-background px-3 text-center text-base font-extrabold tracking-[0.35em] text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/25"
                />
                <button
                  type="button"
                  onClick={() => void handleResend()}
                  disabled={resending}
                  className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-border bg-background px-3 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50 transition-colors"
                >
                  <RefreshCw
                    className={cn('h-3.5 w-3.5', resending && 'animate-spin')}
                  />
                  <span>{t('auth.resendBtn')}</span>
                </button>
              </div>
            </div>

            {/* Mật khẩu mới */}
            <div className="space-y-1.5">
              <label
                htmlFor="setup-new-password"
                className="block text-xs font-semibold text-foreground"
              >
                {t('auth.newPasswordLabel')}
              </label>
              <div className="relative flex items-center">
                <input
                  id="setup-new-password"
                  type={showPwd ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t('auth.newPasswordPlaceholder')}
                  className="h-10 w-full rounded-xl border border-border bg-background pl-3 pr-10 text-sm text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/25"
                />
                <button
                  type="button"
                  onClick={() => setShowPwd((s) => !s)}
                  aria-label={showPwd ? t('auth.hidePassword') : t('auth.showPassword')}
                  className="absolute right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {showPwd ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>

              {/* Thanh độ mạnh */}
              <div className="space-y-1 pt-1">
                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>{t('auth.strengthTitle')}</span>
                  <span className="font-semibold text-foreground">
                    {strengthLabel}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-1">
                  {[1, 2, 3, 4].map((step) => {
                    const active =
                      password.length > 0 &&
                      ((step === 1 && strengthCount >= 1) ||
                        (step === 2 && strengthCount >= 2) ||
                        (step === 3 && strengthCount >= 3) ||
                        (step === 4 && strengthCount >= 4))
                    return (
                      <div
                        key={step}
                        className={cn(
                          'h-1.5 rounded-full transition-colors',
                          !active
                            ? 'bg-muted'
                            : strengthCount <= 2
                              ? 'bg-red-500'
                              : strengthCount === 3
                                ? 'bg-amber-500'
                                : 'bg-emerald-500'
                        )}
                      />
                    )
                  })}
                </div>
              </div>
            </div>

            {/* Xác nhận mật khẩu */}
            <div className="space-y-1.5">
              <label
                htmlFor="setup-confirm-password"
                className="block text-xs font-semibold text-foreground"
              >
                {t('auth.confirmPasswordLabel')}
              </label>
              <div className="relative flex items-center">
                <input
                  id="setup-confirm-password"
                  type={showConfirm ? 'text' : 'password'}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder={t('auth.confirmPasswordPlaceholder')}
                  className="h-10 w-full rounded-xl border border-border bg-background pl-3 pr-10 text-sm text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/25"
                />
                <button
                  type="button"
                  onClick={() => setShowConfirm((s) => !s)}
                  aria-label={showConfirm ? t('auth.hidePassword') : t('auth.showPassword')}
                  className="absolute right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  {showConfirm ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
            </div>

            {/* Danh sách tiêu chí */}
            <ul className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-xl border border-border bg-muted/40 p-3 text-[11px]">
              {[
                { ok: rules.minLen, label: t('auth.ruleMinLen') },
                { ok: rules.hasLetter, label: t('auth.ruleHasLetter') },
                { ok: rules.hasNumber, label: t('auth.ruleHasNumber') },
                { ok: rules.maxBytes, label: t('auth.ruleMaxBytes') },
                { ok: rules.matches, label: t('auth.ruleMatches') },
              ].map((item) => (
                <li
                  key={item.label}
                  className={cn(
                    'flex items-center gap-1.5 font-medium',
                    item.ok
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-muted-foreground'
                  )}
                >
                  <Check
                    className={cn(
                      'h-3.5 w-3.5 shrink-0',
                      item.ok ? 'opacity-100' : 'opacity-30'
                    )}
                  />
                  <span>{item.label}</span>
                </li>
              ))}
            </ul>

            <button
              type="submit"
              disabled={!allValid || submitting}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 text-xs font-bold text-primary-foreground shadow-sm hover:bg-primary/90 disabled:opacity-50 transition-colors"
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <KeyRound className="h-4 w-4" />
              )}
              <span>{t('auth.setupSubmitBtn')}</span>
            </button>
          </form>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

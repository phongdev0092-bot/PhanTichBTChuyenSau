import React, { useEffect, useMemo, useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { AlertCircle, Check, Eye, EyeOff, KeyRound, Loader2, X } from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'
import { resolveAuthError } from '@/lib/authError'
import type { AuthBasicResponse } from '@/types/auth'

interface ChangePasswordDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export const ChangePasswordDialog: React.FC<ChangePasswordDialogProps> = ({
  open,
  onOpenChange,
}) => {
  const { lang, t } = useLanguage()
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [showCur, setShowCur] = useState(false)
  const [showNew, setShowNew] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) {
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setShowCur(false)
      setShowNew(false)
      setShowConfirm(false)
      setError('')
      setSubmitting(false)
    }
  }, [open])

  const rules = useMemo(() => {
    const byteLen = new TextEncoder().encode(newPassword).length
    return {
      minLen: newPassword.length >= 8,
      hasLetter: /[A-Za-z]/.test(newPassword),
      hasNumber: /\d/.test(newPassword),
      maxBytes: newPassword.length > 0 && byteLen <= 72,
      matches: newPassword.length > 0 && newPassword === confirmPassword,
    }
  }, [newPassword, confirmPassword])

  const allValid =
    currentPassword.length > 0 &&
    rules.minLen &&
    rules.hasLetter &&
    rules.hasNumber &&
    rules.maxBytes &&
    rules.matches

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!allValid || submitting) return
    setSubmitting(true)
    setError('')

    try {
      const r = await fetch('/api/auth/change_password', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          current_password: currentPassword,
          new_password: newPassword,
        }),
      })
      const d: AuthBasicResponse = await r.json()
      if (r.ok && d.success) {
        toast.success(lang === 'en' ? t('auth.changePwdSuccess') : (d.message || t('auth.changePwdSuccess')))
        onOpenChange(false)
      } else {
        setError(resolveAuthError(r.status, d.error, lang, t))
      }
    } catch {
      setError(t('auth.networkError'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs" />
        <DialogPrimitive.Content
          aria-describedby="change-pwd-desc"
          className="fixed left-1/2 top-1/2 z-50 w-[94vw] max-w-[440px] -translate-x-1/2 -translate-y-1/2 focus:outline-none"
        >
          <div className="rounded-2xl border border-border bg-card p-6 text-foreground shadow-2xl animate__animated animate__fadeInUp animate__faster">
          <div className="flex items-start justify-between gap-3">
            <div>
              <DialogPrimitive.Title className="text-base font-extrabold">
                {t('auth.changePwdTitle')}
              </DialogPrimitive.Title>
              <DialogPrimitive.Description
                id="change-pwd-desc"
                className="mt-0.5 text-xs text-muted-foreground"
              >
                {t('auth.changePwdDesc')}
              </DialogPrimitive.Description>
            </div>
            <DialogPrimitive.Close asChild>
              <button
                type="button"
                aria-label={t('common.close')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </DialogPrimitive.Close>
          </div>

          <form onSubmit={handleSubmit} className="mt-4 space-y-3.5">
            {error && (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50/90 px-3 py-2 text-xs font-medium text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
              >
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {[
              {
                id: 'chg-cur-pwd',
                label: t('auth.currentPasswordLabel'),
                val: currentPassword,
                setVal: setCurrentPassword,
                show: showCur,
                toggleShow: () => setShowCur((s) => !s),
                autoComplete: 'current-password',
              },
              {
                id: 'chg-new-pwd',
                label: t('auth.newPasswordLabel'),
                val: newPassword,
                setVal: setNewPassword,
                show: showNew,
                toggleShow: () => setShowNew((s) => !s),
                autoComplete: 'new-password',
              },
              {
                id: 'chg-confirm-pwd',
                label: t('auth.confirmNewPasswordLabel'),
                val: confirmPassword,
                setVal: setConfirmPassword,
                show: showConfirm,
                toggleShow: () => setShowConfirm((s) => !s),
                autoComplete: 'new-password',
              },
            ].map((f) => (
              <div key={f.id} className="space-y-1">
                <label
                  htmlFor={f.id}
                  className="block text-xs font-semibold text-foreground"
                >
                  {f.label}
                </label>
                <div className="relative flex items-center">
                  <input
                    id={f.id}
                    type={f.show ? 'text' : 'password'}
                    autoComplete={f.autoComplete}
                    value={f.val}
                    onChange={(e) => f.setVal(e.target.value)}
                    className="h-10 w-full rounded-xl border border-border bg-background pl-3 pr-10 text-sm text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/25"
                  />
                  <button
                    type="button"
                    onClick={f.toggleShow}
                    aria-label={f.show ? t('auth.hidePassword') : t('auth.showPassword')}
                    className="absolute right-2.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    {f.show ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>
            ))}

            <ul className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-xl border border-border bg-muted/40 p-2.5 text-[11px]">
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
                      'h-3 w-3 shrink-0',
                      item.ok ? 'opacity-100' : 'opacity-30'
                    )}
                  />
                  <span>{item.label}</span>
                </li>
              ))}
            </ul>

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                className="h-9 rounded-xl border border-border bg-background px-4 text-xs font-bold text-foreground hover:bg-muted"
              >
                {t('common.close')}
              </button>
              <button
                type="submit"
                disabled={!allValid || submitting}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-4 text-xs font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <KeyRound className="h-3.5 w-3.5" />
                )}
                <span>{t('auth.changePwdSubmitBtn')}</span>
              </button>
            </div>
          </form>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

import React, { useEffect, useRef, useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Check, Loader2, ShieldCheck } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'

interface ManualOtpModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onSubmitOtp: (otp: string) => Promise<{
    success: boolean
    invalidFormat?: boolean
    error?: string
  }>
}

export const ManualOtpModal: React.FC<ManualOtpModalProps> = ({
  open,
  onOpenChange,
  onSubmitOtp,
}) => {
  const { t } = useLanguage()
  const [otp, setOtp] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [statusText, setStatusText] = useState('')
  const [isError, setIsError] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (open) {
      setStatusText('')
      setIsError(false)
      const timer = window.setTimeout(() => {
        inputRef.current?.focus()
      }, 60)
      return () => window.clearTimeout(timer)
    } else {
      setOtp('')
      setStatusText('')
      setIsError(false)
      setSubmitting(false)
    }
  }, [open])

  const handleCancel = () => {
    setOtp('')
    setStatusText('')
    setIsError(false)
    onOpenChange(false)
  }

  const handleSubmit = async () => {
    if (submitting) return
    setSubmitting(true)
    setIsError(false)
    setStatusText(t('manualOtp.verifying'))

    const res = await onSubmitOtp(otp)
    if (res.invalidFormat) {
      setStatusText('')
      setSubmitting(false)
      inputRef.current?.focus()
      return
    }
    if (!res.success) {
      setIsError(true)
      setStatusText(res.error || t('manualOtp.invalidOtp'))
    }
    setSubmitting(false)
  }

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) handleCancel()
        else onOpenChange(true)
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-[60] bg-slate-950/60 backdrop-blur-xs" />
        <DialogPrimitive.Content
          aria-describedby="manual-otp-desc"
          className="fixed left-1/2 top-1/2 z-[60] w-[92vw] max-w-[440px] -translate-x-1/2 -translate-y-1/2 focus:outline-none"
        >
          <div className="rounded-2xl border border-border bg-card p-6 text-center shadow-2xl animate__animated animate__fadeInUp animate__faster">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-primary/10 text-primary">
            <ShieldCheck className="h-6 w-6" />
          </div>

          <DialogPrimitive.Title className="text-lg font-extrabold text-foreground">
            {t('manualOtp.title')}
          </DialogPrimitive.Title>

          <DialogPrimitive.Description
            id="manual-otp-desc"
            className="mt-1.5 text-[13px] leading-relaxed text-muted-foreground"
          >
            {t('manualOtp.descLine1')}
            <br />
            {t('manualOtp.descLine2')}
          </DialogPrimitive.Description>

          <div className="mt-4">
            <input
              ref={inputRef}
              type="text"
              inputMode="numeric"
              maxLength={6}
              value={otp}
              onChange={(e) => setOtp(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void handleSubmit()
                }
              }}
              aria-label={t('manualOtp.inputAria')}
              placeholder="• • • • • •"
              className="mx-auto block h-12 w-52 rounded-xl border-2 border-primary bg-muted/40 text-center text-2xl font-extrabold tracking-[0.35em] text-foreground outline-none transition focus:ring-2 focus:ring-primary/30"
            />
          </div>

          <div
            className={`mt-3 min-h-[20px] text-xs font-medium ${
              isError ? 'text-red-600 dark:text-red-400' : 'text-primary'
            }`}
          >
            {submitting ? (
              <span className="inline-flex items-center gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {statusText}
              </span>
            ) : (
              statusText
            )}
          </div>

          <div className="mt-4 flex items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={handleCancel}
              disabled={submitting}
              className="rounded-xl border border-border bg-background px-4 py-2 text-xs font-bold text-foreground hover:bg-muted disabled:opacity-50 transition-colors"
            >
              {t('manualOtp.cancelBtn')}
            </button>
            <button
              type="button"
              onClick={() => void handleSubmit()}
              disabled={submitting}
              className="inline-flex min-w-[140px] items-center justify-center gap-1.5 rounded-xl bg-primary px-4 py-2 text-xs font-bold text-primary-foreground shadow-sm hover:bg-primary/90 disabled:opacity-50 transition-colors"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" />
              )}
              <span>{t('manualOtp.confirmBtn')}</span>
            </button>
          </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

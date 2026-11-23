import React, { useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  FlaskConical,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useLanguage } from '@/contexts/LanguageContext'
import { mobileAppApi } from './api'
import { formatNowStrings } from './useRequestHistory'
import type { MobileAppMeta, TrackedRequest } from './types'

const SHD_REGEX = /^[A-Z0-9][A-Z0-9._/-]{3,29}$/

interface ResetMacPanelProps {
  meta: MobileAppMeta
  dryRun: boolean
  onRequestCreated: (req: TrackedRequest) => void
  onGoToRequests: () => void
}

export const ResetMacPanel: React.FC<ResetMacPanelProps> = ({
  meta,
  dryRun,
  onRequestCreated,
  onGoToRequests,
}) => {
  const { t } = useLanguage()
  const taskLockedDryRun = !(meta.live_tasks || []).includes('RESETMAC')
  const effectiveDryRun = taskLockedDryRun || dryRun

  const [shd, setShd] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const [successInfo, setSuccessInfo] = useState<{
    id: string
    taskName: string
    shd: string
    status: string
    dryRun: boolean
    msg: string
  } | null>(null)

  const cleanShd = shd.trim().toUpperCase()

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!SHD_REGEX.test(cleanShd)) {
      setFormError(t('mobileApp.errInvalidShd'))
      return
    }
    setFormError(null)
    setConfirmOpen(true)
  }

  const executeSubmit = async () => {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    setFormError(null)
    setSuccessInfo(null)
    try {
      const res = await mobileAppApi.submitTask({
        taskType: 'RESETMAC',
        shd: cleanShd,
        dry_run: effectiveDryRun,
      })
      const now = formatNowStrings()
      const isDryResp = Boolean(res.dry_run)
      const reqId = res.id || `DRY-${String(now.timestamp).slice(-5)}`
      const taskName = res.taskName || 'Reset MAC'
      const statusText =
        res.status || (isDryResp ? 'Chế độ thử (chưa ghi Data Base)' : 'Chưa cập nhật')

      onRequestCreated({
        id: reqId,
        taskType: 'RESETMAC',
        taskName,
        shd: res.shd || cleanShd,
        status: statusText,
        pending: !isDryResp && Boolean(res.pending ?? true),
        dryRun: isDryResp,
        createdAt: now.createdAt,
        timestamp: now.timestamp,
        dateStr: now.dateStr,
      })

      setSuccessInfo({
        id: reqId,
        taskName,
        shd: res.shd || cleanShd,
        status: statusText,
        dryRun: isDryResp,
        msg: res.msg || t('mobileApp.submitSuccessDefault'),
      })
      setShd('')
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gửi yêu cầu Reset MAC thất bại.')
    } finally {
      submittingRef.current = false
      setSubmitting(false)
      setConfirmOpen(false)
    }
  }

  return (
    <div className="space-y-4">
      {taskLockedDryRun && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-800 dark:text-amber-300"
        >
          <FlaskConical className="h-4 w-4 shrink-0" />
          <span>{t('mobileApp.taskLockedDryRunBanner')}</span>
        </div>
      )}

      {formError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{formError}</span>
          </div>
          <button
            type="button"
            onClick={() => setFormError(null)}
            aria-label={t('common.close')}
            className="rounded p-0.5 hover:bg-destructive/15"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {successInfo && (
        <div
          role="status"
          className={cn(
            'rounded-lg border p-3 text-xs space-y-2',
            successInfo.dryRun
              ? 'border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200'
              : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200'
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold">
              {successInfo.dryRun ? (
                <FlaskConical className="h-4 w-4 shrink-0" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              )}
              <span>{successInfo.msg}</span>
            </div>
            <Badge variant="outline" className="font-mono text-[11px] tabular-nums">
              #{successInfo.id}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] opacity-90">
            <span>
              {successInfo.taskName} • <strong className="font-mono">{successInfo.shd}</strong> •{' '}
              {successInfo.status}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2.5 text-xs"
              onClick={onGoToRequests}
            >
              <span>{t('mobileApp.viewInRequests')}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="resetmac-shd-input" className="block text-xs font-semibold text-foreground">
            {t('mobileApp.fieldShdLabel')} <span className="text-destructive">*</span>
          </label>
          <Input
            id="resetmac-shd-input"
            value={shd}
            onChange={(e) => {
              setShd(e.target.value.toUpperCase())
              if (formError) setFormError(null)
            }}
            placeholder="VD: SGH992751, SGAAC5785..."
            maxLength={30}
            autoComplete="off"
            className="h-9 font-mono text-xs uppercase"
          />
          <p className="text-[11px] text-muted-foreground">{t('mobileApp.resetMacHint')}</p>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
          <span className="text-[11px] text-muted-foreground">
            {effectiveDryRun ? t('mobileApp.submitDryHint') : t('mobileApp.submitLiveHint')}
          </span>
          <Button
            type="submit"
            size="sm"
            disabled={submitting}
            className="h-8 gap-1.5 px-4 text-xs"
          >
            {effectiveDryRun ? (
              <FlaskConical className="h-3.5 w-3.5" />
            ) : (
              <RefreshCw className="h-3.5 w-3.5" />
            )}
            <span>
              {submitting
                ? t('common.processing')
                : effectiveDryRun
                  ? t('mobileApp.submitDryBtn')
                  : t('mobileApp.submitLiveBtn')}
            </span>
          </Button>
        </div>
      </form>

      <Dialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!submitting) setConfirmOpen(open)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {effectiveDryRun ? (
                <FlaskConical className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              ) : (
                <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              )}
              <span>{t('mobileApp.confirmLiveTitle')}</span>
            </DialogTitle>
            <DialogDescription>
              {effectiveDryRun ? t('mobileApp.dryRunBanner') : t('mobileApp.confirmLiveWarning')}
            </DialogDescription>
          </DialogHeader>

          <div className="rounded-lg border border-border bg-muted/30 p-3 text-xs space-y-1.5 tabular-nums">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">{t('mobileApp.colTask')}:</span>
              <span className="font-semibold text-foreground">{t('mobileApp.taskResetMac')}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">{t('mobileApp.colShd')}:</span>
              <span className="font-mono font-semibold text-primary">{cleanShd}</span>
            </div>
            <div className="flex justify-between gap-2 border-t border-border/60 pt-1.5">
              <span className="text-muted-foreground">{t('mobileApp.confirmActorLabel')}:</span>
              <span className="font-mono text-foreground">{meta.user.email}</span>
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={() => setConfirmOpen(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={submitting}
              onClick={() => void executeSubmit()}
            >
              {submitting
                ? t('common.processing')
                : effectiveDryRun
                  ? t('mobileApp.submitDryBtn')
                  : t('mobileApp.confirmLiveSubmitBtn')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

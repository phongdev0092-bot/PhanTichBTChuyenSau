import React, { useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  FlaskConical,
  Info,
  ShieldAlert,
  ShieldCheck,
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

interface OspAdminPanelProps {
  meta: MobileAppMeta
  dryRun: boolean
  onRequestCreated: (req: TrackedRequest) => void
  onGoToRequests: () => void
}

export const OspAdminPanel: React.FC<OspAdminPanelProps> = ({
  meta,
  dryRun,
  onRequestCreated,
  onGoToRequests,
}) => {
  const { t } = useLanguage()
  const isAdmin = meta.user.role === 'Admin'
  const taskLockedDryRun = !(meta.live_tasks || []).includes('OSP')
  const effectiveDryRun = taskLockedDryRun || dryRun
  const actions = meta.options.ospActions

  const [ospActionType, setOspActionType] = useState(actions[0] || 'Điều chuyển OSP')
  const [shd, setShd] = useState('')
  const [note, setNote] = useState('')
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

  if (!isAdmin) {
    return (
      <div
        role="alert"
        className="flex items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-3 text-xs font-medium text-destructive"
      >
        <ShieldAlert className="h-4 w-4 shrink-0" />
        <span>{t('mobileApp.ospAdminOnlyError')}</span>
      </div>
    )
  }

  const cleanShd = shd.trim().toUpperCase()
  const cleanNote = note.trim()

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    if (!SHD_REGEX.test(cleanShd)) {
      setFormError(t('mobileApp.ospErrShd'))
      return
    }
    if (!actions.includes(ospActionType)) {
      setFormError(t('mobileApp.ospErrAction'))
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
        taskType: 'OSP',
        shd: cleanShd,
        ospActionType,
        note: cleanNote,
        dry_run: effectiveDryRun,
      })
      const now = formatNowStrings()
      const isDryResp = Boolean(res.dry_run)
      const reqId = res.id || `OSP-${String(now.timestamp).slice(-5)}`
      const taskName = res.taskName || `OSP (${ospActionType})`
      const statusText =
        res.status || (isDryResp ? 'Chế độ thử (Admin)' : 'Đã duyệt (Admin)')

      onRequestCreated({
        id: reqId,
        taskType: 'OSP',
        taskName,
        shd: res.shd || cleanShd,
        status: statusText,
        note: res.note || cleanNote || undefined,
        pending: false,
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
      setNote('')
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Ghi nhận tác vụ OSP thất bại.')
    } finally {
      submittingRef.current = false
      setSubmitting(false)
      setConfirmOpen(false)
    }
  }

  return (
    <div className="space-y-4">
      <div
        role="status"
        className="flex items-center gap-2 rounded-lg border border-amber-500/45 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-900 dark:text-amber-200"
      >
        <AlertCircle className="h-4 w-4 shrink-0" />
        <span>{t('mobileApp.notConnectedBanner')}</span>
      </div>

      {taskLockedDryRun && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-800 dark:text-amber-300"
        >
          <FlaskConical className="h-4 w-4 shrink-0" />
          <span>{t('mobileApp.taskLockedDryRunBanner')}</span>
        </div>
      )}

      <div
        role="note"
        className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
      >
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <span>{t('mobileApp.ospScopeNote')}</span>
      </div>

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
          <span className="block text-xs font-semibold text-foreground">
            {t('mobileApp.ospActionLabel')} <span className="text-destructive">*</span>
          </span>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
            {actions.map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => {
                  setOspActionType(opt)
                  if (formError) setFormError(null)
                }}
                className={cn(
                  'h-9 rounded-lg border px-3 text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  ospActionType === opt
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                {opt}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="osp-shd-input" className="block text-xs font-semibold text-foreground">
            {t('mobileApp.ospShdLabel')} <span className="text-destructive">*</span>
          </label>
          <Input
            id="osp-shd-input"
            value={shd}
            onChange={(e) => {
              setShd(e.target.value.toUpperCase())
              if (formError) setFormError(null)
            }}
            placeholder={t('mobileApp.ospShdPlaceholder')}
            maxLength={30}
            autoComplete="off"
            className="h-9 font-mono text-xs uppercase"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="osp-note-input" className="block text-xs font-semibold text-foreground">
            {t('mobileApp.ospNoteLabel')}
          </label>
          <Input
            id="osp-note-input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('mobileApp.ospNotePlaceholder')}
            maxLength={300}
            className="h-9 text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
          <span className="text-[11px] text-muted-foreground">
            {effectiveDryRun ? t('mobileApp.submitDryHint') : t('mobileApp.ospConfirmHint')}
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
              <ShieldCheck className="h-3.5 w-3.5" />
            )}
            <span>
              {submitting
                ? t('common.processing')
                : effectiveDryRun
                  ? t('mobileApp.submitDryBtn')
                  : t('mobileApp.ospSubmitBtn')}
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
                <ShieldAlert className="h-4 w-4 text-destructive" />
              )}
              <span>{t('mobileApp.ospConfirmTitle')}</span>
            </DialogTitle>
            <DialogDescription>
              {effectiveDryRun ? t('mobileApp.taskLockedDryRunBanner') : t('mobileApp.ospConfirmDesc')}
            </DialogDescription>
          </DialogHeader>

          <div
            className={cn(
              'flex items-start gap-2 rounded-lg border px-3 py-2 text-xs font-medium',
              effectiveDryRun
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
                : 'border-destructive/40 bg-destructive/10 text-destructive'
            )}
          >
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {effectiveDryRun ? t('mobileApp.taskLockedDryRunBanner') : t('mobileApp.ospStrongWarning')}
            </span>
          </div>

          <div className="rounded-lg border border-border bg-muted/30 p-3 text-xs space-y-1.5 tabular-nums">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">{t('mobileApp.ospActionLabel')}:</span>
              <span className="font-semibold text-foreground">{ospActionType}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">{t('mobileApp.ospShdLabel')}:</span>
              <span className="font-mono font-semibold text-primary">{cleanShd}</span>
            </div>
            {cleanNote && (
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">{t('mobileApp.ospNoteLabel')}:</span>
                <span className="text-right font-medium text-foreground">{cleanNote}</span>
              </div>
            )}
            <div className="flex justify-between gap-2 border-t border-border/60 pt-1.5">
              <span className="text-muted-foreground">{t('mobileApp.confirmActorLabel')}:</span>
              <span className="font-mono text-foreground">{meta.user.email} (Admin)</span>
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
                  : t('mobileApp.ospConfirmSubmitBtn')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

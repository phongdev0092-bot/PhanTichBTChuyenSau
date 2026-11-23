import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  FlaskConical,
  Network,
  RefreshCw,
  Search,
  Send,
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

type RecallSearchBy = 'SHD' | 'TAP_DIEM'

interface RecallPortPanelProps {
  meta: MobileAppMeta
  dryRun: boolean
  onRequestCreated: (req: TrackedRequest) => void
  onGoToRequests: () => void
}

export const RecallPortPanel: React.FC<RecallPortPanelProps> = ({
  meta,
  dryRun,
  onRequestCreated,
  onGoToRequests,
}) => {
  const { t } = useLanguage()
  const taskLockedDryRun = !(meta.live_tasks || []).includes('RECALL_PORT')
  const effectiveDryRun = taskLockedDryRun || dryRun
  const causes = meta.options.recallPortCauses
  const ports = meta.options.ports

  const [searchBy, setSearchBy] = useState<RecallSearchBy>('SHD')
  const [shd, setShd] = useState('')
  const [tapDiemList, setTapDiemList] = useState<string[]>([])
  const [tapDiemLoading, setTapDiemLoading] = useState(false)
  const [tapDiemError, setTapDiemError] = useState<string | null>(null)
  const [tapDiemSearch, setTapDiemSearch] = useState('')
  const [selectedTapDiem, setSelectedTapDiem] = useState('')
  const [manualTapDiemMode, setManualTapDiemMode] = useState(false)
  const [selectedPort, setSelectedPort] = useState<number>(1)

  const [cause, setCause] = useState(causes[0] || '')
  const [otherText, setOtherText] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const loadedTapDiemRef = useRef(false)

  const [successInfo, setSuccessInfo] = useState<{
    id: string
    taskName: string
    shd: string
    status: string
    dryRun: boolean
    msg: string
  } | null>(null)

  const loadTapDiem = useCallback(async () => {
    setTapDiemLoading(true)
    setTapDiemError(null)
    try {
      const res = await mobileAppApi.getTapDiem()
      const items = res.items || []
      setTapDiemList(items)
      loadedTapDiemRef.current = true
      if (items.length === 0) {
        setManualTapDiemMode(true)
      }
    } catch (err) {
      setTapDiemError(err instanceof Error ? err.message : 'Không thể tải danh sách Tập Điểm.')
      setManualTapDiemMode(true)
    } finally {
      setTapDiemLoading(false)
    }
  }, [])

  useEffect(() => {
    if (searchBy === 'TAP_DIEM' && !loadedTapDiemRef.current && !tapDiemLoading) {
      void loadTapDiem()
    }
  }, [searchBy, tapDiemLoading, loadTapDiem])

  const filteredTapDiems = useMemo(() => {
    const q = tapDiemSearch.trim().toUpperCase()
    if (!q) return tapDiemList.slice(0, 200)
    return tapDiemList.filter((item) => item.toUpperCase().includes(q)).slice(0, 200)
  }, [tapDiemList, tapDiemSearch])

  const cleanShd = shd.trim().toUpperCase()
  const cleanTapDiem = selectedTapDiem.trim().toUpperCase()
  const trimmedOther = otherText.trim()

  const validate = (): string | null => {
    if (searchBy === 'SHD') {
      if (!SHD_REGEX.test(cleanShd)) {
        return t('mobileApp.errInvalidShd')
      }
    } else {
      if (!cleanTapDiem || cleanTapDiem.length > 80) {
        return t('mobileApp.recallErrTapDiem')
      }
      if (!Number.isInteger(selectedPort) || selectedPort < 1 || selectedPort > 16) {
        return t('mobileApp.recallErrPort')
      }
    }
    if (!cause || !causes.includes(cause)) {
      return t('mobileApp.errMissingCause')
    }
    if (cause === 'Khác' && (trimmedOther.length < 1 || trimmedOther.length > 200)) {
      return t('mobileApp.recallErrOtherLen')
    }
    return null
  }

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const err = validate()
    if (err) {
      setFormError(err)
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
        taskType: 'RECALL_PORT',
        searchBy,
        shd: searchBy === 'SHD' ? cleanShd : '',
        tapDiem: searchBy === 'TAP_DIEM' ? cleanTapDiem : '',
        port: searchBy === 'TAP_DIEM' ? selectedPort : '',
        cause,
        other: cause === 'Khác' ? trimmedOther : '',
        dry_run: effectiveDryRun,
      })

      const now = formatNowStrings()
      const isDryResp = Boolean(res.dry_run)
      const reqId = res.id || `DRY-${String(now.timestamp).slice(-5)}`
      const taskName = res.taskName || 'Thu Hồi Port'
      const targetDisplay =
        res.shd || (searchBy === 'TAP_DIEM' ? `${cleanTapDiem} (P.${selectedPort})` : cleanShd)
      const statusText =
        res.status || (isDryResp ? 'Chế độ thử (chưa ghi Data Base)' : 'Chưa cập nhật')

      onRequestCreated({
        id: reqId,
        taskType: 'RECALL_PORT',
        taskName,
        shd: targetDisplay,
        status: statusText,
        note: cause === 'Khác' ? `Khác: ${trimmedOther}` : cause,
        pending: !isDryResp && Boolean(res.pending ?? true),
        dryRun: isDryResp,
        createdAt: now.createdAt,
        timestamp: now.timestamp,
        dateStr: now.dateStr,
      })

      setSuccessInfo({
        id: reqId,
        taskName,
        shd: targetDisplay,
        status: statusText,
        dryRun: isDryResp,
        msg: res.msg || t('mobileApp.submitSuccessDefault'),
      })

      if (searchBy === 'SHD') {
        setShd('')
      }
      setOtherText('')
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gửi yêu cầu Thu Hồi Port thất bại.')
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
        {/* Phương thức Thu Hồi Port: theo SHD hoặc theo Tập Điểm & Port */}
        <div className="space-y-1.5">
          <span className="block text-xs font-semibold text-foreground">
            {t('mobileApp.recallModeLabel')} <span className="text-destructive">*</span>
          </span>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                { id: 'SHD' as const, label: t('mobileApp.recallModeShd') },
                { id: 'TAP_DIEM' as const, label: t('mobileApp.recallModeTapDiem') },
              ]
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  setSearchBy(m.id)
                  setFormError(null)
                }}
                className={cn(
                  'flex items-center justify-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  searchBy === m.id
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                <Network className="h-3.5 w-3.5 shrink-0" />
                <span>{m.label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Chế độ SHD */}
        {searchBy === 'SHD' ? (
          <div className="space-y-1.5">
            <label htmlFor="recall-shd-input" className="block text-xs font-semibold text-foreground">
              {t('mobileApp.fieldShdLabel')} <span className="text-destructive">*</span>
            </label>
            <Input
              id="recall-shd-input"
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
          </div>
        ) : (
          /* Chế độ Tập Điểm & Port (1..16) */
          <div className="space-y-3">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="recall-tapdiem-input" className="text-xs font-semibold text-foreground">
                  {t('mobileApp.recallTapDiemLabel')} <span className="text-destructive">*</span>
                </label>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setManualTapDiemMode((v) => !v)}
                    className="font-medium text-primary hover:underline"
                  >
                    {manualTapDiemMode
                      ? t('mobileApp.recallUseListBtn')
                      : t('mobileApp.recallManualInputBtn')}
                  </button>
                  <button
                    type="button"
                    disabled={tapDiemLoading}
                    onClick={() => void loadTapDiem()}
                    className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground"
                  >
                    <RefreshCw className={cn('h-3 w-3', tapDiemLoading && 'animate-spin')} />
                    {t('common.refresh')}
                  </button>
                </div>
              </div>

              {tapDiemError && (
                <p className="text-[11px] text-amber-700 dark:text-amber-300">
                  {tapDiemError} ({t('mobileApp.recallFallbackHint')})
                </p>
              )}

              {manualTapDiemMode ? (
                <Input
                  id="recall-tapdiem-input"
                  value={selectedTapDiem}
                  onChange={(e) => {
                    setSelectedTapDiem(e.target.value.toUpperCase())
                    if (formError) setFormError(null)
                  }}
                  placeholder={t('mobileApp.recallTapDiemManualPlaceholder')}
                  maxLength={80}
                  autoComplete="off"
                  className="h-9 font-mono text-xs uppercase"
                />
              ) : (
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="recall-tapdiem-input"
                      value={tapDiemSearch}
                      onChange={(e) => setTapDiemSearch(e.target.value)}
                      placeholder={
                        tapDiemLoading
                          ? t('common.loading')
                          : t('mobileApp.recallTapDiemSearchPlaceholder')
                      }
                      className="h-9 pl-8 text-xs"
                    />
                  </div>
                  <select
                    aria-label={t('mobileApp.recallTapDiemLabel')}
                    value={selectedTapDiem}
                    disabled={tapDiemLoading || tapDiemList.length === 0}
                    onChange={(e) => {
                      setSelectedTapDiem(e.target.value)
                      if (formError) setFormError(null)
                    }}
                    className="h-9 w-full rounded-md border border-input bg-background px-2.5 font-mono text-xs text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="">
                      {tapDiemLoading
                        ? t('common.loading')
                        : `-- ${t('mobileApp.recallSelectTapDiemPlaceholder')} (${filteredTapDiems.length}) --`}
                    </option>
                    {filteredTapDiems.map((td) => (
                      <option key={td} value={td}>
                        {td}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {/* Grid chọn nhanh Port 1..16 */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-foreground">
                  {t('mobileApp.recallPortLabel')} <span className="text-destructive">*</span>
                </span>
                <Badge variant="secondary" className="font-mono text-[10.5px] tabular-nums">
                  Port {selectedPort}
                </Badge>
              </div>
              <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-8">
                {ports.map((p) => {
                  const active = selectedPort === p
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() => {
                        setSelectedPort(p)
                        if (formError) setFormError(null)
                      }}
                      className={cn(
                        'h-8 rounded-md border font-mono text-xs font-semibold tabular-nums transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        active
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border bg-background text-foreground hover:bg-muted/60'
                      )}
                    >
                      {p}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        )}

        {/* Nguyên nhân */}
        <div className="space-y-1.5">
          <span className="block text-xs font-semibold text-foreground">
            {t('mobileApp.confirmCauseLabel')} <span className="text-destructive">*</span>
          </span>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
            {causes.map((opt) => {
              const selected = cause === opt
              return (
                <button
                  key={opt}
                  type="button"
                  onClick={() => {
                    setCause(opt)
                    if (formError) setFormError(null)
                  }}
                  className={cn(
                    'flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    selected
                      ? 'border-primary bg-primary/10 font-semibold text-primary'
                      : 'border-border bg-background text-foreground hover:bg-muted/50'
                  )}
                >
                  <span
                    className={cn(
                      'h-3.5 w-3.5 shrink-0 rounded-full border',
                      selected
                        ? 'border-primary bg-primary ring-2 ring-primary/25'
                        : 'border-muted-foreground/50'
                    )}
                  />
                  <span>{opt}</span>
                </button>
              )
            })}
          </div>
        </div>

        {/* Lý do khác (cho phép có dấu tiếng Việt theo Code.gs) */}
        {cause === 'Khác' && (
          <div className="space-y-1.5">
            <label htmlFor="recall-other-input" className="block text-xs font-semibold text-foreground">
              {t('mobileApp.recallOtherLabel')} <span className="text-destructive">*</span>
            </label>
            <Input
              id="recall-other-input"
              value={otherText}
              onChange={(e) => {
                setOtherText(e.target.value)
                if (formError) setFormError(null)
              }}
              placeholder={t('mobileApp.recallOtherPlaceholder')}
              maxLength={200}
              className="h-9 text-xs"
            />
          </div>
        )}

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
              <Send className="h-3.5 w-3.5" />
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
              <span className="font-semibold text-foreground">{t('mobileApp.taskRecallPort')}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">{t('mobileApp.recallModeLabel')}:</span>
              <span className="font-medium text-foreground">
                {searchBy === 'SHD' ? t('mobileApp.recallModeShd') : t('mobileApp.recallModeTapDiem')}
              </span>
            </div>
            {searchBy === 'SHD' ? (
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">{t('mobileApp.colShd')}:</span>
                <span className="font-mono font-semibold text-primary">{cleanShd}</span>
              </div>
            ) : (
              <>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">{t('mobileApp.recallTapDiemLabel')}:</span>
                  <span className="font-mono font-semibold text-primary">{cleanTapDiem}</span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Port:</span>
                  <span className="font-mono font-semibold text-foreground">{selectedPort}</span>
                </div>
              </>
            )}
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">{t('mobileApp.confirmCauseLabel')}:</span>
              <span className="text-right font-medium text-foreground">
                {cause === 'Khác' ? `Khác: ${trimmedOther}` : cause}
              </span>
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

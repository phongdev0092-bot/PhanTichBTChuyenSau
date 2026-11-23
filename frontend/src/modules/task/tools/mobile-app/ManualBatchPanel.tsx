import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  FlaskConical,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  Trash2,
  Users,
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
import type {
  ManualBatchRowResult,
  MobileAppMeta,
  StaffOption,
  TrackedRequest,
} from './types'

const SHD_REGEX = /^[A-Z0-9][A-Z0-9._/-]{3,29}$/

interface PendingManualRow {
  rowKey: string
  shd: string
  type: string
  staff: string
  partner: string
  block: string
  lastError?: string
}

interface ManualBatchPanelProps {
  meta: MobileAppMeta
  dryRun: boolean
  onRequestCreated: (req: TrackedRequest) => void
  onGoToRequests: () => void
}

export const ManualBatchPanel: React.FC<ManualBatchPanelProps> = ({
  meta,
  dryRun,
  onRequestCreated,
  onGoToRequests,
}) => {
  const { t } = useLanguage()
  const maxBatch = meta.manual_max_batch || 30
  const taskLockedDryRun = !(meta.live_tasks || []).includes('MANUAL')
  const effectiveDryRun = taskLockedDryRun || dryRun

  const [staffList, setStaffList] = useState<StaffOption[]>([])
  const [staffLoading, setStaffLoading] = useState(true)
  const [staffError, setStaffError] = useState<string | null>(null)
  const [staffSearch, setStaffSearch] = useState('')
  const [selectedStaffKey, setSelectedStaffKey] = useState('')

  const [manualType, setManualType] = useState<string>(
    meta.options.manualTypes[0] || 'TRIỂN KHAI'
  )
  const [shdInput, setShdInput] = useState('')
  const [rows, setRows] = useState<PendingManualRow[]>([])
  const [formError, setFormError] = useState<string | null>(null)

  const [confirmOpen, setConfirmOpen] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const [batchSummary, setBatchSummary] = useState<{
    dryRun: boolean
    succeeded: ManualBatchRowResult[]
    failed: ManualBatchRowResult[]
    msg: string
  } | null>(null)

  const loadStaff = async () => {
    setStaffLoading(true)
    setStaffError(null)
    try {
      const res = await mobileAppApi.getStaffList()
      setStaffList(res.items || [])
    } catch (err) {
      setStaffError(err instanceof Error ? err.message : 'Không tải được danh sách nhân sự.')
    } finally {
      setStaffLoading(false)
    }
  }

  useEffect(() => {
    void loadStaff()
  }, [])

  const filteredStaff = useMemo(() => {
    const q = staffSearch.trim().toLowerCase()
    if (!q) return staffList.slice(0, 60)
    return staffList
      .filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.partner.toLowerCase().includes(q) ||
          s.block.toLowerCase().includes(q)
      )
      .slice(0, 60)
  }, [staffList, staffSearch])

  const selectedStaff = useMemo(() => {
    if (!selectedStaffKey) return null
    return (
      staffList.find((s) => `${s.name}|${s.partner}|${s.block}` === selectedStaffKey) ||
      null
    )
  }, [staffList, selectedStaffKey])

  const handleAddRows = () => {
    setFormError(null)
    if (!selectedStaff) {
      setFormError(t('mobileApp.manualErrNoStaff'))
      return
    }
    const rawTokens = shdInput
      .split(/[\r\n,;\s]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)

    if (rawTokens.length === 0) {
      setFormError(t('mobileApp.manualErrNoShd'))
      return
    }

    const existingKeys = new Set(rows.map((r) => `${r.shd}|${r.type}`))
    const nextRows: PendingManualRow[] = []
    const invalidTokens: string[] = []
    const dupTokens: string[] = []

    for (const token of rawTokens) {
      if (!SHD_REGEX.test(token)) {
        invalidTokens.push(token)
        continue
      }
      const key = `${token}|${manualType}`
      if (existingKeys.has(key)) {
        dupTokens.push(token)
        continue
      }
      if (rows.length + nextRows.length >= maxBatch) {
        setFormError(t('mobileApp.manualErrMaxBatch', { max: String(maxBatch) }))
        break
      }
      existingKeys.add(key)
      nextRows.push({
        rowKey: `${Date.now()}_${Math.random().toString(36).slice(2)}_${token}`,
        shd: token,
        type: manualType,
        staff: selectedStaff.name,
        partner: selectedStaff.partner,
        block: selectedStaff.block,
      })
    }

    if (nextRows.length > 0) {
      setRows((prev) => [...prev, ...nextRows])
      setShdInput('')
    }

    const warnings: string[] = []
    if (invalidTokens.length > 0) {
      warnings.push(
        t('mobileApp.manualWarnInvalidShd', { list: invalidTokens.slice(0, 5).join(', ') })
      )
    }
    if (dupTokens.length > 0) {
      warnings.push(
        t('mobileApp.manualWarnDupShd', { list: dupTokens.slice(0, 5).join(', ') })
      )
    }
    if (warnings.length > 0) {
      setFormError(warnings.join(' • '))
    }
  }

  const handleOpenConfirm = () => {
    setFormError(null)
    if (rows.length === 0) {
      setFormError(t('mobileApp.manualErrEmptyBatch'))
      return
    }
    if (rows.length > maxBatch) {
      setFormError(t('mobileApp.manualErrMaxBatch', { max: String(maxBatch) }))
      return
    }
    setConfirmOpen(true)
  }

  const executeBatchSubmit = async () => {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    setFormError(null)
    setBatchSummary(null)

    try {
      const { httpStatus, data } = await mobileAppApi.submitManualBatchRaw({
        items: rows.map((r) => ({
          shd: r.shd,
          type: r.type,
          partner: r.partner,
          block: r.block,
          staff: r.staff,
        })),
        dry_run: effectiveDryRun,
      })

      const results = Array.isArray(data.results) ? data.results : []
      if (results.length === 0) {
        setFormError(data.msg || data.error || `HTTP ${httpStatus}`)
        return
      }

      const succeeded: ManualBatchRowResult[] = []
      const failed: ManualBatchRowResult[] = []
      const failedByIdx = new Map<number, string>()
      const now = formatNowStrings()

      for (const item of results) {
        if (item.ok) {
          succeeded.push(item)
          const isDry = Boolean(item.dry_run ?? data.dry_run)
          onRequestCreated({
            id: item.id || `M-${Date.now()}-${item.index}`,
            taskType: 'MANUAL',
            taskName: item.taskName || `Phân Công Tay (${item.type})`,
            shd: item.shd,
            status: item.status || (isDry ? 'Chế độ thử (chưa ghi Data Base)' : 'Chưa cập nhật'),
            note: `${item.staff} (${item.partner} • ${item.block})`,
            pending: !isDry && Boolean(item.pending ?? true),
            dryRun: isDry,
            createdAt: now.createdAt,
            timestamp: now.timestamp,
            dateStr: now.dateStr,
          })
        } else {
          failed.push(item)
          failedByIdx.set(item.index, item.msg || 'Thất bại')
        }
      }

      // CHỈ giữ lại các dòng thất bại trong danh sách chờ -> tuyệt đối không gửi lại dòng đã thành công
      setRows((prev) =>
        prev.reduce<PendingManualRow[]>((acc, r, idx) => {
          if (failedByIdx.has(idx)) {
            acc.push({ ...r, lastError: failedByIdx.get(idx) })
          }
          return acc
        }, [])
      )

      setBatchSummary({
        dryRun: Boolean(data.dry_run ?? effectiveDryRun),
        succeeded,
        failed,
        msg:
          data.msg ||
          t('mobileApp.manualBatchSummary', {
            ok: String(succeeded.length),
            total: String(results.length),
          }),
      })
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gửi danh sách Phân Công Tay thất bại.')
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

      {/* Kết quả từng dòng sau khi gửi batch */}
      {batchSummary && (
        <div
          role="status"
          className={cn(
            'rounded-lg border p-3 text-xs space-y-2',
            batchSummary.failed.length > 0
              ? 'border-amber-500/45 bg-amber-500/10 text-amber-900 dark:text-amber-200'
              : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200'
          )}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold">
              {batchSummary.dryRun ? (
                <FlaskConical className="h-4 w-4 shrink-0" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              )}
              <span>{batchSummary.msg}</span>
            </div>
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

          {batchSummary.succeeded.length > 0 && (
            <div className="space-y-1">
              <p className="text-[11px] font-semibold">
                ✓ {t('mobileApp.manualSucceededLabel')} ({batchSummary.succeeded.length}):
              </p>
              <div className="flex flex-wrap gap-1.5">
                {batchSummary.succeeded.map((item) => (
                  <Badge
                    key={`${item.index}-${item.shd}`}
                    variant="outline"
                    className="font-mono text-[10.5px] tabular-nums"
                  >
                    {item.shd} → #{item.id}
                  </Badge>
                ))}
              </div>
            </div>
          )}

          {batchSummary.failed.length > 0 && (
            <div className="space-y-1 border-t border-border/50 pt-1.5 text-destructive">
              <p className="text-[11px] font-semibold">
                ✕ {t('mobileApp.manualFailedLabel')} ({batchSummary.failed.length}) — {t('mobileApp.manualKeptFailedHint')}:
              </p>
              <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                {batchSummary.failed.map((item) => (
                  <li key={`${item.index}-${item.shd}`}>
                    <strong className="font-mono">{item.shd || `#${item.index + 1}`}</strong>: {item.msg}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Bước 1: Chọn Loại tác vụ + Nhân viên nhận (tự điền Đối tác & Block) */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="space-y-1.5">
          <span className="block text-xs font-semibold text-foreground">
            {t('mobileApp.manualTypeLabel')} <span className="text-destructive">*</span>
          </span>
          <div className="flex gap-1.5">
            {meta.options.manualTypes.map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => setManualType(opt)}
                className={cn(
                  'flex-1 h-8 rounded-md border text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  manualType === opt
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
          <div className="flex items-center justify-between gap-2">
            <label htmlFor="manual-staff-search" className="text-xs font-semibold text-foreground">
              {t('mobileApp.manualStaffLabel')} <span className="text-destructive">*</span>
            </label>
            {staffError && (
              <button
                type="button"
                onClick={() => void loadStaff()}
                className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
              >
                <RefreshCw className="h-3 w-3" />
                {t('common.refresh')}
              </button>
            )}
          </div>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="manual-staff-search"
              value={staffSearch}
              onChange={(e) => setStaffSearch(e.target.value)}
              placeholder={
                staffLoading ? t('common.loading') : t('mobileApp.manualStaffSearchPlaceholder')
              }
              className="h-8 pl-8 text-xs"
            />
          </div>
        </div>
      </div>

      {/* Select nhân sự + hiển thị tự động Đối tác / Block */}
      <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
        <div className="md:col-span-1">
          <select
            aria-label={t('mobileApp.manualStaffLabel')}
            value={selectedStaffKey}
            disabled={staffLoading || staffList.length === 0}
            onChange={(e) => setSelectedStaffKey(e.target.value)}
            className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <option value="">
              {staffLoading
                ? t('common.loading')
                : `-- ${t('mobileApp.manualSelectStaffPlaceholder')} (${filteredStaff.length}) --`}
            </option>
            {filteredStaff.map((s) => {
              const k = `${s.name}|${s.partner}|${s.block}`
              return (
                <option key={k} value={k}>
                  {s.name} — {s.block} ({s.partner})
                </option>
              )
            })}
          </select>
        </div>
        <div className="flex items-center gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-1.5 text-xs">
          <span className="text-muted-foreground">{t('mobileApp.manualPartnerLabel')}:</span>
          <span className="truncate font-semibold text-foreground">
            {selectedStaff?.partner || '—'}
          </span>
        </div>
        <div className="flex items-center gap-2 rounded-md border border-border bg-muted/30 px-2.5 py-1.5 text-xs">
          <span className="text-muted-foreground">{t('mobileApp.manualBlockLabel')}:</span>
          <span className="truncate font-semibold text-foreground">
            {selectedStaff?.block || '—'}
          </span>
        </div>
      </div>

      {/* Bước 2: Nhập 1 hoặc nhiều SHD (mỗi dòng 1 SHD) để thêm vào batch */}
      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <label htmlFor="manual-shd-batch" className="text-xs font-semibold text-foreground">
            {t('mobileApp.manualShdInputLabel')}
          </label>
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {rows.length} / {maxBatch}
          </span>
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          <textarea
            id="manual-shd-batch"
            rows={2}
            value={shdInput}
            onChange={(e) => setShdInput(e.target.value.toUpperCase())}
            placeholder={t('mobileApp.manualShdPlaceholder')}
            className="min-h-[60px] flex-1 rounded-md border border-input bg-background px-3 py-2 font-mono text-xs uppercase text-foreground placeholder:text-muted-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={rows.length >= maxBatch || !selectedStaff || !shdInput.trim()}
            onClick={handleAddRows}
            className="h-auto min-h-[36px] gap-1.5 px-3 text-xs sm:self-end"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t('mobileApp.manualAddBtn')}</span>
          </Button>
        </div>
      </div>

      {/* Bảng danh sách batch đang chờ gửi */}
      <div className="overflow-hidden rounded-lg border border-border">
        <div className="flex items-center justify-between border-b border-border bg-muted/40 px-3 py-1.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Users className="h-3.5 w-3.5 text-primary" />
            <span>{t('mobileApp.manualQueueTitle')}</span>
            <Badge variant="secondary" className="h-4 px-1.5 text-[10px] tabular-nums">
              {rows.length} / {maxBatch}
            </Badge>
          </div>
          {rows.length > 0 && (
            <button
              type="button"
              onClick={() => setRows([])}
              className="text-[11px] font-medium text-destructive hover:underline"
            >
              {t('mobileApp.manualClearQueue')}
            </button>
          )}
        </div>

        {rows.length === 0 ? (
          <p className="px-3 py-4 text-center text-xs text-muted-foreground">
            {t('mobileApp.manualQueueEmpty')}
          </p>
        ) : (
          <div className="max-h-60 overflow-auto">
            <table className="w-full border-collapse text-xs tabular-nums">
              <thead>
                <tr className="border-b border-border bg-muted/20 text-left text-[10.5px] font-semibold uppercase text-muted-foreground">
                  <th className="px-2.5 py-1.5">#</th>
                  <th className="px-2.5 py-1.5">SHD</th>
                  <th className="px-2.5 py-1.5">{t('mobileApp.manualTypeLabel')}</th>
                  <th className="px-2.5 py-1.5">{t('mobileApp.manualStaffShort')}</th>
                  <th className="px-2.5 py-1.5">{t('mobileApp.manualPartnerLabel')} / Block</th>
                  <th className="px-2.5 py-1.5 text-right">{t('mobileApp.colActions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {rows.map((r, idx) => (
                  <tr key={r.rowKey} className={cn(r.lastError && 'bg-destructive/5')}>
                    <td className="px-2.5 py-1.5 text-muted-foreground">{idx + 1}</td>
                    <td className="px-2.5 py-1.5 font-mono font-semibold text-primary">
                      <div>{r.shd}</div>
                      {r.lastError && (
                        <div className="font-sans text-[10.5px] font-normal text-destructive">
                          {r.lastError}
                        </div>
                      )}
                    </td>
                    <td className="px-2.5 py-1.5">{r.type}</td>
                    <td className="px-2.5 py-1.5 font-medium text-foreground">{r.staff}</td>
                    <td className="px-2.5 py-1.5 text-muted-foreground">
                      {r.partner} • {r.block}
                    </td>
                    <td className="px-2.5 py-1.5 text-right">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-6 w-6 p-0 text-muted-foreground hover:text-destructive"
                        aria-label={t('common.delete')}
                        onClick={() =>
                          setRows((prev) => prev.filter((item) => item.rowKey !== r.rowKey))
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Nút mở hộp xác nhận batch */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
        <span className="text-[11px] text-muted-foreground">
          {t('mobileApp.manualConfirmHint')}
        </span>
        <Button
          type="button"
          size="sm"
          disabled={submitting || rows.length === 0}
          onClick={handleOpenConfirm}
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
                ? t('mobileApp.manualSubmitDryBtn', { count: String(rows.length) })
                : t('mobileApp.manualSubmitLiveBtn', { count: String(rows.length) })}
          </span>
        </Button>
      </div>

      {/* Hộp xác nhận liệt kê ĐỦ từng dòng sẽ gửi */}
      <Dialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!submitting) setConfirmOpen(open)
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {effectiveDryRun ? (
                <FlaskConical className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              ) : (
                <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              )}
              <span>
                {t('mobileApp.manualConfirmTitle', { count: String(rows.length) })}
              </span>
            </DialogTitle>
            <DialogDescription>
              {effectiveDryRun
                ? t('mobileApp.dryRunBanner')
                : t('mobileApp.confirmLiveWarning')}
            </DialogDescription>
          </DialogHeader>

          <div className="max-h-72 overflow-auto rounded-lg border border-border">
            <table className="w-full border-collapse text-xs tabular-nums">
              <thead>
                <tr className="sticky top-0 border-b border-border bg-muted text-left text-[10.5px] font-semibold uppercase text-muted-foreground">
                  <th className="px-2.5 py-1.5">#</th>
                  <th className="px-2.5 py-1.5">SHD</th>
                  <th className="px-2.5 py-1.5">{t('mobileApp.manualTypeLabel')}</th>
                  <th className="px-2.5 py-1.5">{t('mobileApp.manualStaffShort')}</th>
                  <th className="px-2.5 py-1.5">{t('mobileApp.manualPartnerLabel')}</th>
                  <th className="px-2.5 py-1.5">{t('mobileApp.manualBlockLabel')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {rows.map((r, idx) => (
                  <tr key={r.rowKey}>
                    <td className="px-2.5 py-1.5 text-muted-foreground">{idx + 1}</td>
                    <td className="px-2.5 py-1.5 font-mono font-semibold text-primary">
                      {r.shd}
                    </td>
                    <td className="px-2.5 py-1.5">{r.type}</td>
                    <td className="px-2.5 py-1.5 font-medium">{r.staff}</td>
                    <td className="px-2.5 py-1.5">{r.partner}</td>
                    <td className="px-2.5 py-1.5">{r.block}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between text-[11.5px] text-muted-foreground">
            <span>
              {t('mobileApp.confirmActorLabel')}: <strong className="font-mono text-foreground">{meta.user.email}</strong>
            </span>
            <Badge variant={effectiveDryRun ? 'secondary' : 'default'}>
              {effectiveDryRun ? t('mobileApp.modeDryRun') : t('mobileApp.modeLive')}
            </Badge>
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
              onClick={() => void executeBatchSubmit()}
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

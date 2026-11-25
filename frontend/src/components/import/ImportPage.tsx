import React, { useRef, useState } from 'react'
import {
  Server,
  Building2,
  RotateCw,
  Wrench,
  Clock,
  Users,
  CloudUpload,
  PlusCircle,
  ShieldCheck,
  Database,
  FileSpreadsheet,
  FileCheck2,
  Trash2,
  Table,
  Sparkles,
  ChevronLeft,
  ChevronRight,
  Search,
  Rocket,
  Play,
  Square,
  AlertTriangle,
  CalendarClock,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'
import { isSameBranch } from '@/contexts/BranchContext'
import { isAllowedImportFile, useImportData, type ImportTableName } from '@/hooks/useImportData'
import { StatusBadge } from '@/components/common/StatusBadge'
import { DataTable } from '@/components/common/DataTable'
import { EmptyState } from '@/components/common/EmptyState'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { FilterBar } from '@/components/common/FilterBar'
import { NewBranchDialog } from './NewBranchDialog'
import { CaptainMappingDialog } from './CaptainMappingDialog'

interface UploadDropzoneStepProps {
  stepNumber: number
  title: string
  inputId: string
  dropzoneId: string
  file: File | null
  branch: string
  uploading: boolean
  clearButtonLabel: string
  onPickFile: (file: File | undefined) => void
  onRequestClear: () => void
  onSubmit: () => void
}

const UploadDropzoneStep: React.FC<UploadDropzoneStepProps> = ({
  stepNumber,
  title,
  inputId,
  dropzoneId,
  file,
  branch,
  uploading,
  clearButtonLabel,
  onPickFile,
  onRequestClear,
  onSubmit,
}) => {
  const { t } = useLanguage()
  const inputRef = useRef<HTMLInputElement>(null)
  const [dragActive, setDragActive] = useState(false)

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 text-sm font-extrabold text-foreground">
        <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
          {stepNumber}
        </span>
        {title}
      </div>

      <input
        ref={inputRef}
        type="file"
        id={inputId}
        accept=".csv,.xlsx,.xls,.json"
        className="hidden"
        onChange={(e) => onPickFile(e.target.files?.[0])}
      />

      <div
        id={dropzoneId}
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => {
          e.preventDefault()
          setDragActive(true)
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault()
          setDragActive(false)
          onPickFile(e.dataTransfer.files?.[0])
        }}
        className={cn(
          'cursor-pointer rounded-xl border-2 border-dashed p-7 text-center transition-colors',
          dragActive
            ? 'border-primary bg-primary/5'
            : 'border-border bg-muted/25 hover:border-primary/50'
        )}
      >
        {file ? (
          <div className="flex flex-col items-center gap-1.5">
            <FileCheck2 className="h-9 w-9 text-primary" />
            <div className="text-sm font-bold text-primary">
              {t('importPage.selectedFileInfo', {
                name: file.name,
                kb: (file.size / 1024).toFixed(1),
              })}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-1.5">
            <FileSpreadsheet className="h-9 w-9 text-muted-foreground" />
            <div className="text-sm font-bold text-foreground">
              {t('importPage.dropzoneTitle')}
            </div>
            <div className="text-xs text-muted-foreground">
              {t('importPage.dropzoneDesc')}
            </div>
          </div>
        )}
      </div>

      {file && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-4 py-2.5">
          <StatusBadge variant="info">
            {t('importPage.readyBadge', {
              name: file.name,
              branch: branch || t('importPage.branchFallback'),
            })}
          </StatusBadge>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onRequestClear}
              className="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {clearButtonLabel}
            </button>
            <button
              type="button"
              disabled={uploading}
              onClick={onSubmit}
              className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-1.5 text-xs font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              <CloudUpload className="h-3.5 w-3.5" />
              {uploading
                ? t('importPage.uploadingForBranch', { branch })
                : t('importPage.uploadSupabaseBtn')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

export const ImportPage: React.FC = () => {
  const { t, lang } = useLanguage()
  const imp = useImportData()
  const [newBranchOpen, setNewBranchOpen] = useState(false)
  const [captainModalOpen, setCaptainModalOpen] = useState(false)

  // ConfirmDialogs
  const [confirmClearBeforeTarget, setConfirmClearBeforeTarget] = useState<
    ImportTableName | null
  >(null)
  const [confirmClearBrowser, setConfirmClearBrowser] = useState(false)
  const [confirmDedup, setConfirmDedup] = useState(false)
  const [tkSchedInterval, setTkSchedInterval] = useState<number>(30)
  const [showManualTonTk, setShowManualTonTk] = useState(false)

  React.useEffect(() => {
    setTkSchedInterval(imp.tonTkSchedule.interval_minutes || 30)
  }, [imp.tonTkSchedule.interval_minutes])

  const handlePickedFile = (
    file: File | undefined,
    setter: (f: File | null) => void
  ) => {
    if (!file) return
    if (!isAllowedImportFile(file)) {
      toast.warning(t('importPage.errInvalidFile'))
      return
    }
    if (!imp.currentSelectedBranch) {
      toast.warning(t('importPage.warnSelectBranchFirst'))
      setNewBranchOpen(true)
    }
    setter(file)
  }

  const isDefaultSG01 =
    !imp.currentSelectedBranch || isSameBranch(imp.currentSelectedBranch, 'SG01')

  const branchText = imp.currentSelectedBranch
    ? t('importPage.branchPrefixText', { branch: imp.currentSelectedBranch })
    : t('importPage.defaultBranchText')

  const dynamicKeys =
    imp.browserRecords.length > 0
      ? Object.keys(imp.browserRecords[0]).filter((k) => k !== 'id')
      : []

  return (
    <div id="import-tab" className="space-y-4">
      {/* CARD 1: TỔNG QUAN SUPABASE */}
      <section className="rounded-xl border border-border bg-card p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Server className="h-4 w-4" />
            </div>
            <h2 className="text-[15px] font-extrabold text-foreground">
              {t('importPage.supabaseTitle')}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <label
              htmlFor="sbSummaryBranchSelect"
              className="inline-flex items-center gap-1.5 text-xs font-bold text-muted-foreground whitespace-nowrap"
            >
              <Building2 className="h-3.5 w-3.5" />
              {t('importPage.viewBranchLabel')}
            </label>
            <select
              id="sbSummaryBranchSelect"
              value={imp.currentSelectedBranch}
              onChange={(e) => imp.handleBranchSelect(e.target.value)}
              className="h-8 min-w-[170px] rounded-lg border border-primary/50 bg-background px-2.5 text-xs font-bold text-foreground focus:border-primary focus:outline-none"
            >
              <option value="">{t('importPage.allBranchesOpt')}</option>
              {imp.allBranches.map((b) => (
                <option key={b} value={b}>
                  🏢 {b}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void imp.loadSupabaseSummary()}
              title={t('importPage.refreshMetricsTitle')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-muted transition-colors"
            >
              <RotateCw className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {/* Data Sau Bảo Trì */}
          <div className="flex items-center justify-between rounded-xl border border-blue-200 bg-blue-50/80 dark:border-blue-800 dark:bg-blue-950/30 p-4">
            <div>
              <div
                id="summary-bao_tri-title"
                className="text-xs font-extrabold uppercase text-blue-800 dark:text-blue-300"
              >
                {t('importPage.kpiPostMaint')}
              </div>
              <div
                id="summary-bao_tri"
                className="mt-1 text-2xl font-extrabold text-blue-950 dark:text-blue-100 tabular-nums"
              >
                {imp.summary.bao_tri.toLocaleString(lang === 'en' ? 'en-US' : 'vi-VN')}
              </div>
              <div
                id="summary-bao_tri-branch"
                className="mt-1 text-xs font-semibold text-blue-700 dark:text-blue-300"
              >
                {t('importPage.kpiPostMaintSub', { branchText, table: imp.summary.bt_table })}
              </div>
            </div>
            <Wrench className="h-10 w-10 text-blue-500/80 shrink-0" />
          </div>

          {/* Data Trước Bảo Trì */}
          <div className="flex items-center justify-between rounded-xl border border-orange-200 bg-orange-50/80 dark:border-orange-800 dark:bg-orange-950/30 p-4">
            <div>
              <div className="text-xs font-extrabold uppercase text-orange-800 dark:text-orange-300">
                {t('importPage.kpiPreMaint')}
              </div>
              <div
                id="summary-ton_bao_tri"
                className="mt-1 text-2xl font-extrabold text-orange-950 dark:text-orange-100 tabular-nums"
              >
                {imp.summary.ton_bao_tri.toLocaleString(lang === 'en' ? 'en-US' : 'vi-VN')}
              </div>
              <div
                id="summary-ton_bao_tri-branch"
                className="mt-1 text-xs font-semibold text-orange-700 dark:text-orange-300"
              >
                {branchText}
              </div>
            </div>
            <Clock className="h-10 w-10 text-orange-500/80 shrink-0" />
          </div>

          {/* DATA Trước Triển Khai (ton_tk) */}
          <button
            type="button"
            onClick={() => imp.setBrowserTable('ton_tk')}
            className="flex items-center justify-between rounded-xl border border-cyan-200 bg-cyan-50/80 dark:border-cyan-800 dark:bg-cyan-950/30 p-4 text-left hover:shadow-md transition-all"
          >
            <div>
              <div className="flex items-center gap-1.5 text-xs font-extrabold uppercase text-cyan-800 dark:text-cyan-300">
                <span>{t('importPage.kpiPreDeploy')}</span>
                {imp.summary.ton_tk_missing && (
                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-800 dark:text-amber-300">
                    Chưa tạo bảng
                  </span>
                )}
              </div>
              <div
                id="summary-ton_tk"
                className="mt-1 text-2xl font-extrabold text-cyan-950 dark:text-cyan-100 tabular-nums"
              >
                {imp.summary.ton_tk.toLocaleString(lang === 'en' ? 'en-US' : 'vi-VN')}
              </div>
              <div
                id="summary-ton_tk-branch"
                className="mt-1 text-xs font-semibold text-cyan-700 dark:text-cyan-300"
              >
                {branchText} • Bảng: ton_tk
              </div>
            </div>
            <Rocket className="h-10 w-10 text-cyan-500/80 shrink-0" />
          </button>

          {/* MAP Đội trưởng */}
          <button
            type="button"
            onClick={() => setCaptainModalOpen(true)}
            title={t('importPage.kpiCaptainsTooltip')}
            className="flex items-center justify-between rounded-xl border border-violet-200 bg-violet-50/80 dark:border-violet-800 dark:bg-violet-950/30 p-4 text-left hover:shadow-md transition-all"
          >
            <div>
              <div className="text-xs font-extrabold uppercase text-violet-800 dark:text-violet-300">
                {t('importPage.kpiCaptainsTitle')}
              </div>
              <div
                id="summary-captains"
                className="mt-1 text-2xl font-extrabold text-violet-950 dark:text-violet-100 tabular-nums"
              >
                {imp.captainsCount}
              </div>
              <div
                id="summary-captains-desc"
                className="mt-1 text-xs font-semibold text-violet-700 dark:text-violet-300"
              >
                {t('importPage.kpiCaptainsSub')}
              </div>
            </div>
            <Users className="h-10 w-10 text-violet-500/80 shrink-0" />
          </button>
        </div>

        {imp.summary.ton_tk_missing && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-900 dark:text-amber-200">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <div>
              <strong>Bảng <code>public.ton_tk</code> chưa tồn tại trên Supabase.</strong> Hãy mở{' '}
              <strong>Supabase SQL Editor</strong> (cùng project với <code>ton_bao_tri</code>), chạy 1 lần file{' '}
              <code>docs/supabase_ton_tk.sql</code> rồi bấm Làm mới để bắt đầu lưu DATA Trước Triển Khai.
            </div>
          </div>
        )}
      </section>

      {/* CARD 2: IMPORT DỮ LIỆU THEO CHI NHÁNH */}
      <section className="rounded-xl border border-border bg-card p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <CloudUpload className="h-4 w-4" />
            </div>
            <h2 className="text-[15px] font-extrabold text-foreground">
              {t('importPage.importCardTitle')}
            </h2>
          </div>
          <StatusBadge variant="info" id="activeBranchBadge">
            <Building2 className="h-3.5 w-3.5" />
            {t('importPage.branchBadge', {
              branch: imp.currentSelectedBranch || t('importPage.branchUnselected'),
            })}
          </StatusBadge>
        </div>

        {/* BƯỚC 1: CHI NHÁNH */}
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-extrabold text-emerald-900 dark:text-emerald-200">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 text-xs font-bold text-white">
                1
              </span>
              {t('importPage.step1Title')}
            </div>
            <button
              type="button"
              onClick={() => setNewBranchOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 transition-colors"
            >
              <PlusCircle className="h-3.5 w-3.5" />
              {t('importPage.newBranchBtn')}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex-1 min-w-[240px]">
              <label
                htmlFor="importBranchSelect"
                className="mb-1 block text-xs font-bold text-emerald-800 dark:text-emerald-300"
              >
                {t('importPage.yourBranchLabel')}
              </label>
              <select
                id="importBranchSelect"
                value={imp.currentSelectedBranch}
                onChange={(e) => {
                  if (e.target.value === '__new__') {
                    setNewBranchOpen(true)
                    return
                  }
                  imp.handleBranchSelect(e.target.value)
                }}
                className="h-10 w-full rounded-xl border-2 border-emerald-500 bg-card px-3 text-sm font-bold text-foreground focus:outline-none"
              >
                {imp.allBranches.map((b) => (
                  <option key={b} value={b}>
                    🏢 {b}
                  </option>
                ))}
                <option value="__new__">{t('importPage.newBranchOpt')}</option>
              </select>
            </div>

            <div className="flex-[2] min-w-[260px] rounded-xl border border-dashed border-emerald-300 bg-white/70 dark:bg-slate-900/50 dark:border-emerald-700 px-3.5 py-2.5 text-xs leading-relaxed text-emerald-900 dark:text-emerald-200">
              <ShieldCheck className="mr-1 inline h-4 w-4 text-emerald-600" />
              <strong>{t('importPage.isolationTitle')}</strong> {t('importPage.isolationPrefix')}{' '}
              <strong>{t('importPage.isolationBold')}</strong>.
            </div>
          </div>
        </div>

        {/* IMPORT TỰ ĐỘNG TỪ FPT INSIDE (TỒN BẢO TRÌ & DATA TRƯỚC TRIỂN KHAI) */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
          {/* 1. Auto Import Tồn Bảo Trì (ton_bao_tri) */}
          <div className="rounded-xl border border-orange-500/30 bg-orange-500/5 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-extrabold text-orange-900 dark:text-orange-200">
                <Clock className="h-4 w-4 text-orange-600" />
                <span>Import Tự Động — DATA Trước Bảo Trì (ton_bao_tri)</span>
              </div>
              <div className="flex items-center gap-1.5">
                {imp.autoImportState?.running ? (
                  <button
                    type="button"
                    onClick={() => void imp.cancelAutoImport()}
                    className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700"
                  >
                    <Square className="h-3.5 w-3.5" />
                    Dừng
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={imp.confirmBusy || Boolean(imp.autoImportTkState?.running)}
                    onClick={() => void imp.startAutoImport()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-orange-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-orange-700 disabled:opacity-50"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Đổ Tồn Bảo Trì
                  </button>
                )}
              </div>
            </div>
            <p className="text-[11.5px] text-muted-foreground">
              Inside New V5 → Hỗ trợ kỹ thuật → Thông tin chung → <strong>BẢO TRÌ</strong> → TỒN POP → Xuất Excel → Xóa sạch data cũ chi nhánh <strong>{imp.currentSelectedBranch || 'SG01'}</strong> &amp; lưu mới lên <code>ton_bao_tri</code>.
            </p>
            {(imp.autoImportVisible || imp.autoImportState?.running) && imp.autoImportState && (
              <div className="space-y-1.5 rounded-lg border border-border bg-background/80 p-2.5 text-xs">
                <div className="flex items-center justify-between font-semibold">
                  <span>Trạng thái: {imp.autoImportState.status}</span>
                  <span className="tabular-nums">{imp.autoImportState.percent}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full bg-orange-500 transition-all"
                    style={{ width: `${imp.autoImportState.percent}%` }}
                  />
                </div>
                {imp.autoImportState.logs.length > 0 && (
                  <div className="max-h-28 overflow-y-auto rounded bg-muted/40 p-2 font-mono text-[11px] space-y-0.5">
                    {imp.autoImportState.logs.slice(-12).map((l, idx) => (
                      <div key={idx}>
                        <span className="text-muted-foreground">[{l.time}]</span> {l.msg}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 2. Auto Import DATA Trước Triển Khai (ton_tk) */}
          <div className="rounded-xl border border-cyan-500/35 bg-cyan-500/5 p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-extrabold text-cyan-900 dark:text-cyan-200">
                <Rocket className="h-4 w-4 text-cyan-600" />
                <span>DATA Trước Triển Khai (ton_tk)</span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setShowManualTonTk((v) => !v)}
                  className="rounded-lg border border-cyan-500/40 bg-background px-2.5 py-1.5 text-[11px] font-bold text-cyan-800 dark:text-cyan-200 hover:bg-muted"
                >
                  {showManualTonTk ? 'Ẩn upload tay' : 'Upload tay'}
                </button>
                {imp.autoImportTkState?.running ? (
                  <button
                    type="button"
                    onClick={() => void imp.cancelAutoImportTk()}
                    className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-red-700"
                  >
                    <Square className="h-3.5 w-3.5" />
                    Dừng
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={imp.confirmBusy || Boolean(imp.autoImportState?.running)}
                    onClick={() => void imp.startAutoImportTk()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-cyan-700 disabled:opacity-50"
                  >
                    <Play className="h-3.5 w-3.5" />
                    Đổ Trước Triển Khai
                  </button>
                )}
              </div>
            </div>
            <p className="text-[11.5px] text-muted-foreground">
              Inside New V5 → Hỗ trợ kỹ thuật → Thông tin chung → <strong>TRIỂN KHAI</strong> → <strong>Tình trạng PTC</strong> (chọn tất cả trừ <em>Hủy thi công</em>) → <strong>Từ ngày</strong> (1 tháng trước → cuối tháng này) → <strong>Xem danh sách</strong> → chờ 5s → <strong>Xuất Excel</strong> → OK → xóa sạch cũ &amp; lưu mới lên <code>ton_tk</code>.
            </p>

            {/* Lịch tự động định kỳ cho ton_tk */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-cyan-500/25 bg-background/80 px-2.5 py-2 text-xs">
              <label className="flex cursor-pointer items-center gap-2 font-semibold text-foreground">
                <input
                  type="checkbox"
                  checked={imp.tonTkSchedule.enabled}
                  disabled={imp.savingTonTkSchedule}
                  onChange={(e) =>
                    void imp.saveTonTkSchedule({
                      enabled: e.target.checked,
                      interval_minutes: tkSchedInterval,
                      chi_nhanh: imp.currentSelectedBranch || imp.tonTkSchedule.chi_nhanh || 'SG01',
                    })
                  }
                  className="h-3.5 w-3.5 accent-cyan-600"
                />
                <CalendarClock className="h-3.5 w-3.5 text-cyan-600" />
                <span>Tự động đổ định kỳ</span>
              </label>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">Mỗi</span>
                <input
                  type="number"
                  min={10}
                  max={240}
                  value={tkSchedInterval}
                  onChange={(e) => setTkSchedInterval(Number(e.target.value) || 30)}
                  className="h-7 w-14 rounded border border-border bg-background px-1.5 text-center text-xs font-bold"
                />
                <span className="text-[11px] text-muted-foreground">phút</span>
                <button
                  type="button"
                  disabled={imp.savingTonTkSchedule}
                  onClick={() =>
                    void imp.saveTonTkSchedule({
                      enabled: imp.tonTkSchedule.enabled,
                      interval_minutes: tkSchedInterval,
                      chi_nhanh: imp.currentSelectedBranch || imp.tonTkSchedule.chi_nhanh || 'SG01',
                    })
                  }
                  className="rounded border border-cyan-500/40 bg-cyan-600/10 px-2 py-1 text-[11px] font-bold text-cyan-800 dark:text-cyan-200 hover:bg-cyan-600/20"
                >
                  Lưu lịch
                </button>
              </div>
              {(imp.tonTkSchedule.last_run || imp.tonTkSchedule.next_run) && (
                <div className="w-full text-[11px] text-muted-foreground">
                  {imp.tonTkSchedule.last_run && (
                    <span>
                      Gần nhất: <strong>{imp.tonTkSchedule.last_run}</strong> ({imp.tonTkSchedule.last_status})
                    </span>
                  )}
                  {imp.tonTkSchedule.next_run && (
                    <span>
                      {imp.tonTkSchedule.last_run ? ' · ' : ''}Kế tiếp: <strong>{imp.tonTkSchedule.next_run}</strong>
                    </span>
                  )}
                </div>
              )}
            </div>

            {(imp.autoImportTkVisible || imp.autoImportTkState?.running) && imp.autoImportTkState && (
              <div className="space-y-1.5 rounded-lg border border-border bg-background/80 p-2.5 text-xs">
                <div className="flex items-center justify-between font-semibold">
                  <span>Trạng thái: {imp.autoImportTkState.status}</span>
                  <span className="tabular-nums">{imp.autoImportTkState.percent}%</span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full bg-cyan-500 transition-all"
                    style={{ width: `${imp.autoImportTkState.percent}%` }}
                  />
                </div>
                {imp.autoImportTkState.logs.length > 0 && (
                  <div className="max-h-32 overflow-y-auto rounded bg-muted/40 p-2 font-mono text-[11px] space-y-0.5">
                    {imp.autoImportTkState.logs.slice(-15).map((l, idx) => (
                      <div key={idx}>
                        <span className="text-muted-foreground">[{l.time}]</span> {l.msg}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Upload thủ công DATA Trước Triển Khai (ton_tk) */}
        {showManualTonTk && (
          <UploadDropzoneStep
            stepNumber={2}
            title={t('importPage.stepTonTkTitle')}
            inputId="importTonTkFileInput"
            dropzoneId="dropzoneTonTkArea"
            file={imp.selectedTonTkFile}
            branch={imp.currentSelectedBranch}
            uploading={imp.uploadingTonTk}
            clearButtonLabel={t('importPage.clearPreDeployBtn')}
            onPickFile={(f) => handlePickedFile(f, imp.setSelectedTonTkFile)}
            onRequestClear={() => setConfirmClearBeforeTarget('ton_tk')}
            onSubmit={() => void imp.submitImportTonTkData()}
          />
        )}

        {!isDefaultSG01 && (
          <>
            {/* BƯỚC 2: DATA TRƯỚC BẢO TRÌ (ton_bao_tri) */}
            <UploadDropzoneStep
              stepNumber={2}
              title={t('importPage.step2Title')}
              inputId="importFileInput"
              dropzoneId="dropzoneArea"
              file={imp.selectedFile}
              branch={imp.currentSelectedBranch}
              uploading={imp.uploading}
              clearButtonLabel={t('importPage.clearPreMaintBtn')}
              onPickFile={(f) => handlePickedFile(f, imp.setSelectedFile)}
              onRequestClear={() => setConfirmClearBeforeTarget('ton_bao_tri')}
              onSubmit={() => void imp.submitImportData()}
            />

            {/* BƯỚC 3: DATA SAU BẢO TRÌ (bao_tri) */}
            <UploadDropzoneStep
              stepNumber={3}
              title={t('importPage.step3Title')}
              inputId="importBaoTriFileInput"
              dropzoneId="dropzoneBaoTriArea"
              file={imp.selectedBaoTriFile}
              branch={imp.currentSelectedBranch}
              uploading={imp.uploadingBaoTri}
              clearButtonLabel={t('importPage.clearPostMaintBtn')}
              onPickFile={(f) => handlePickedFile(f, imp.setSelectedBaoTriFile)}
              onRequestClear={() => setConfirmClearBeforeTarget('bao_tri')}
              onSubmit={() => void imp.submitImportBaoTriData()}
            />
          </>
        )}
      </section>

      {/* CARD 3: BẢNG TRỰC TRUYỀN DỮ LIỆU SUPABASE */}
      <section className="rounded-xl border border-border bg-card p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Table className="h-4 w-4" />
            </div>
            <h2 className="text-[15px] font-extrabold text-foreground">
              {t('importPage.browserTitle')}
            </h2>
          </div>

          <FilterBar className="p-2">
            <select
              id="browserBranchSelect"
              value={imp.currentSelectedBranch}
              onChange={(e) => imp.handleBranchSelect(e.target.value)}
              className="h-8 rounded-lg border border-emerald-400 bg-background px-2 text-xs font-bold text-foreground"
            >
              <option value="">{t('importPage.allBranchesOpt')}</option>
              {imp.allBranches.map((b) => (
                <option key={b} value={b}>
                  🏢 {b}
                </option>
              ))}
            </select>

            <select
              id="browserTableSelect"
              value={imp.browserTable}
              onChange={(e) => imp.setBrowserTable(e.target.value as ImportTableName)}
              className="h-8 rounded-lg border border-border bg-background px-2 text-xs font-bold text-foreground"
            >
              <option value="bao_tri">{t('importPage.optBaoTri')}</option>
              <option value="ton_bao_tri">{t('importPage.optTonBaoTri')}</option>
              <option value="ton_tk">{t('importPage.optTonTk')}</option>
            </select>

            <div className="relative">
              <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                id="browserSearchInput"
                value={imp.browserSearch}
                onChange={(e) => imp.setBrowserSearch(e.target.value)}
                placeholder={t('importPage.searchTablePlaceholder')}
                className="h-8 w-44 rounded-lg border border-border bg-background pl-8 pr-2.5 text-xs focus:border-primary focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => void imp.loadSupabaseTableData(imp.browserPage)}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-background px-2.5 text-xs font-bold text-foreground hover:bg-muted"
            >
              <RotateCw className="h-3.5 w-3.5" />
              {t('common.refresh')}
            </button>

            <button
              type="button"
              id="btnDeduplicateBaoTri"
              onClick={() => setConfirmDedup(true)}
              title={t('importPage.dedupTooltip')}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-amber-500 px-2.5 text-xs font-bold text-white hover:bg-amber-600"
            >
              <Sparkles className="h-3.5 w-3.5" />
              {t('importPage.dedupBtn')}
            </button>

            <button
              type="button"
              onClick={() => setConfirmClearBrowser(true)}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-red-600 px-2.5 text-xs font-bold text-white hover:bg-red-700"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t('importPage.clearTableBtn')}
            </button>
          </FilterBar>
        </div>

        {imp.browserLoading ? (
          <div className="space-y-2">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-10 rounded-lg bg-muted/50 animate-pulse" />
            ))}
          </div>
        ) : imp.browserError ? (
          <EmptyState title={imp.browserError} />
        ) : imp.browserRecords.length === 0 ? (
          <EmptyState
            icon={Database}
            title={t('importPage.emptyTableTitle', {
              table: imp.browserTable,
              branchPart: imp.currentSelectedBranch
                ? t('importPage.ofBranchPart', { branch: imp.currentSelectedBranch })
                : '',
            })}
            description={t('importPage.emptyTableDesc')}
          />
        ) : (
          <DataTable
            maxHeightClass="max-h-[420px]"
            headers={
              <tr>
                <th className="px-3 py-2.5">#</th>
                {dynamicKeys.map((k) => (
                  <th key={k} className="px-3 py-2.5 whitespace-nowrap">
                    {k}
                  </th>
                ))}
              </tr>
            }
          >
            {imp.browserRecords.map((rec, i) => (
              <tr key={i} className="hover:bg-muted/40">
                <td className="px-3 py-2 text-muted-foreground tabular-nums">
                  {(imp.browserPage - 1) * 50 + i + 1}
                </td>
                {dynamicKeys.map((k) => {
                  const val = String(rec[k] ?? '')
                  return (
                    <td key={k} className="px-3 py-2 whitespace-nowrap">
                      {k === 'chi_nhanh' ? (
                        <StatusBadge variant="success">{val}</StatusBadge>
                      ) : (
                        val
                      )}
                    </td>
                  )
                })}
              </tr>
            ))}
          </DataTable>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
          <span id="sbBrowserPaginationInfo" className="font-semibold">
            {t('importPage.paginationInfo', {
              page: imp.browserPage,
              totalPages: imp.browserTotalPages,
              total: imp.browserTotal,
              branchTag: imp.currentSelectedBranch ? ` [${imp.currentSelectedBranch}]` : '',
            })}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              id="btnSbPrev"
              disabled={imp.browserPage <= 1}
              onClick={() => imp.setBrowserPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1.5 font-bold text-foreground hover:bg-muted disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              {t('importPage.prevPage')}
            </button>
            <button
              type="button"
              id="btnSbNext"
              disabled={imp.browserPage >= imp.browserTotalPages}
              onClick={() => imp.setBrowserPage((p) => Math.min(imp.browserTotalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1.5 font-bold text-foreground hover:bg-muted disabled:opacity-40"
            >
              {t('importPage.nextPage')}
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </section>

      {/* Dialog tạo chi nhánh mới */}
      <NewBranchDialog
        open={newBranchOpen}
        onOpenChange={setNewBranchOpen}
        onCreateBranch={imp.createBranch}
      />

      {/* Dialog cấu hình MAP Đội Trưởng & Nhân Viên */}
      <CaptainMappingDialog
        open={captainModalOpen}
        onOpenChange={setCaptainModalOpen}
        branch={imp.currentSelectedBranch}
        onSaved={() => void imp.loadSupabaseSummary()}
      />

      {/* ConfirmDialogs */}
      <ConfirmDialog
        open={confirmClearBeforeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmClearBeforeTarget(null)
        }}
        title={
          confirmClearBeforeTarget === 'bao_tri'
            ? t('importPage.confirmClearPostTitle')
            : confirmClearBeforeTarget === 'ton_tk'
              ? t('importPage.confirmClearPreDeployTitle')
              : t('importPage.confirmClearPreTitle')
        }
        description={t('importPage.confirmClearBeforeDesc', {
          target:
            confirmClearBeforeTarget === 'bao_tri'
              ? t('importPage.targetPostLabel')
              : confirmClearBeforeTarget === 'ton_tk'
                ? t('importPage.targetPreDeployLabel')
                : t('importPage.targetPreLabel'),
          branch: imp.currentSelectedBranch,
        })}
        confirmLabel={t('importPage.confirmClearBtn')}
        destructive
        loading={imp.confirmBusy}
        onConfirm={async () => {
          if (confirmClearBeforeTarget) {
            await imp.clearTableBeforeImport(confirmClearBeforeTarget)
          }
          setConfirmClearBeforeTarget(null)
        }}
      />

      <ConfirmDialog
        open={confirmClearBrowser}
        onOpenChange={setConfirmClearBrowser}
        title={t('importPage.confirmClearTableTitle', { table: imp.browserTable })}
        description={
          imp.currentSelectedBranch
            ? t('importPage.confirmClearTableBranchDesc', {
                branch: imp.currentSelectedBranch,
                table: imp.browserTable,
              })
            : t('importPage.confirmClearTableAllDesc', { table: imp.browserTable })
        }
        confirmLabel={t('importPage.clearTableBtn')}
        destructive
        loading={imp.confirmBusy}
        onConfirm={async () => {
          await imp.confirmClearSupabaseTable()
          setConfirmClearBrowser(false)
        }}
      />

      <ConfirmDialog
        open={confirmDedup}
        onOpenChange={setConfirmDedup}
        title={t('importPage.confirmDedupTitle')}
        description={t('importPage.confirmDedupDesc', {
          scope: imp.currentSelectedBranch
            ? t('importPage.scopeBranch', { branch: imp.currentSelectedBranch })
            : t('importPage.scopeAll'),
        })}
        confirmLabel={t('importPage.confirmDedupBtn')}
        destructive={false}
        loading={imp.confirmBusy}
        onConfirm={async () => {
          await imp.doDeduplicateBaoTri()
          setConfirmDedup(false)
        }}
      />
    </div>
  )
}

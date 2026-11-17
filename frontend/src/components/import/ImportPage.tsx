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
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'
import { isSameBranch } from '@/contexts/BranchContext'
import { isAllowedImportFile, useImportData } from '@/hooks/useImportData'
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
    'ton_bao_tri' | 'bao_tri' | null
  >(null)
  const [confirmClearBrowser, setConfirmClearBrowser] = useState(false)
  const [confirmDedup, setConfirmDedup] = useState(false)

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
    <div id="import-tab" className="space-y-5">
      {/* CARD 1: TỔNG QUAN SUPABASE */}
      <section className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-4">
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

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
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
      </section>

      {/* CARD 2: IMPORT DỮ LIỆU THEO CHI NHÁNH */}
      <section className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-5">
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
        <div className="rounded-xl border-2 border-emerald-200 bg-emerald-50/60 dark:border-emerald-800 dark:bg-emerald-950/25 p-4 space-y-3">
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
      <section className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-4">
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
              onChange={(e) => imp.setBrowserTable(e.target.value as 'bao_tri' | 'ton_bao_tri')}
              className="h-8 rounded-lg border border-border bg-background px-2 text-xs font-bold text-foreground"
            >
              <option value="bao_tri">{t('importPage.optBaoTri')}</option>
              <option value="ton_bao_tri">{t('importPage.optTonBaoTri')}</option>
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
            : t('importPage.confirmClearPreTitle')
        }
        description={t('importPage.confirmClearBeforeDesc', {
          target:
            confirmClearBeforeTarget === 'bao_tri'
              ? t('importPage.targetPostLabel')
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

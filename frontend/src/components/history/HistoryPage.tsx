import React, { useState } from 'react'
import {
  Cpu,
  Bot,
  Clock,
  RotateCw,
  Trash2,
  CalendarCheck,
  Users,
  Calendar,
  ChevronDown,
  ChevronUp,
  Download,
  Wrench,
  ListChecks,
  CheckCircle2,
  PauseCircle,
  AlertTriangle,
  WifiOff,
  Check,
  X,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useHistory } from '@/hooks/useHistory'
import { StatusBadge } from '@/components/common/StatusBadge'
import { EmptyState } from '@/components/common/EmptyState'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { PaginationBar } from '@/components/common/PaginationBar'
import { DataTable } from '@/components/common/DataTable'
import { useLanguage } from '@/contexts/LanguageContext'
import { formatAttentionText } from '@/lib/bypassDisplay'
import {
  doiChieuTagItems,
  dropCountLevel,
  exportNoteHistoryCSV,
  exportResultsArray,
  getRxLevel,
  splitPipeTags,
} from '@/lib/formatters'

export const HistoryPage: React.FC = () => {
  const { lang, t } = useLanguage()
  const {
    subTab,
    switchHistorySubTab,
    historyRuns,
    historyLoading,
    historyError,
    historyCurrentPage,
    historyRowsPerPage,
    expandedHistoryIds,
    loadHistory,
    changeHistoryPage,
    changeHistoryRowsPerPage,
    toggleHistoryDetails,
    clearHistory,
    startAutoNoteFromHistory,
    noteHistoryRuns,
    noteLoading,
    noteError,
    noteHistoryCurrentPage,
    noteHistoryRowsPerPage,
    expandedNoteIds,
    loadNoteHistory,
    changeNoteHistoryPage,
    changeNoteHistoryRowsPerPage,
    toggleNoteHistoryDetails,
    clearNoteHistory,
  } = useHistory()

  const [confirmClearAnalysis, setConfirmClearAnalysis] = useState(false)
  const [confirmClearNote, setConfirmClearNote] = useState(false)

  // Phân trang Lịch sử Phân tích
  const totalAnalysis = historyRuns.length
  const totalAnalysisPages = Math.ceil(totalAnalysis / historyRowsPerPage) || 1
  const safeAnalysisPage = Math.min(Math.max(1, historyCurrentPage), totalAnalysisPages)
  const analysisStart = (safeAnalysisPage - 1) * historyRowsPerPage
  const pageAnalysisRuns = historyRuns.slice(analysisStart, analysisStart + historyRowsPerPage)

  // Phân trang Lịch sử Note
  const totalNote = noteHistoryRuns.length
  const totalNotePages = Math.ceil(totalNote / noteHistoryRowsPerPage) || 1
  const safeNotePage = Math.min(Math.max(1, noteHistoryCurrentPage), totalNotePages)
  const noteStart = (safeNotePage - 1) * noteHistoryRowsPerPage
  const pageNoteRuns = noteHistoryRuns.slice(noteStart, noteStart + noteHistoryRowsPerPage)

  const renderRxCell = (val?: string) => {
    const level = getRxLevel(val)
    if (level === 'none') return <span className="text-muted-foreground">—</span>
    const cls =
      level === 'bad'
        ? 'font-bold text-red-700 dark:text-red-400'
        : level === 'warn'
          ? 'font-bold text-amber-700 dark:text-amber-400'
          : 'font-bold text-emerald-700 dark:text-emerald-400'
    return <span className={cn('tabular-nums whitespace-nowrap', cls)}>{val} dBm</span>
  }

  const renderDropCell = (val?: string | number) => {
    const lvl = dropCountLevel(val)
    if (lvl === 'none') return <span className="text-muted-foreground">—</span>
    if (lvl === 'drop') {
      return (
        <StatusBadge variant="danger" className="tabular-nums">
          {val}
        </StatusBadge>
      )
    }
    return <span className="font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums">{val}</span>
  }

  const renderPipeBadges = (
    text: string | undefined,
    variant: 'info' | 'warning' | 'orange'
  ) => {
    const items = splitPipeTags(text)
    if (!items.length) return <span className="text-muted-foreground">—</span>
    return (
      <div className="flex flex-col gap-1 min-w-[200px] max-w-[320px]">
        {items.map((item, i) => (
          <StatusBadge
            key={i}
            variant={variant}
            title={item}
            className="w-fit max-w-full whitespace-normal break-words text-left rounded-md py-1 leading-snug"
          >
            {item}
          </StatusBadge>
        ))}
      </div>
    )
  }

  const renderDoiChieu = (text: string | undefined) => {
    const items = doiChieuTagItems(text)
    if (!items.length) return <span className="text-muted-foreground">—</span>
    return (
      <div className="flex flex-col gap-1 min-w-[200px] max-w-[320px]">
        {items.map((item, i) => (
          <StatusBadge
            key={i}
            variant={
              item.variant === 'warn' ? 'warning' : item.variant === 'auto' ? 'info' : 'neutral'
            }
            title={item.text}
            className="w-fit max-w-full whitespace-normal break-words text-left rounded-md py-1 leading-snug"
          >
            {item.text}
          </StatusBadge>
        ))}
      </div>
    )
  }

  return (
    <div id="history-tab" className="space-y-4">
      {/* SUB-TABS: LỊCH SỬ PHÂN TÍCH & LỊCH SỬ NOTE */}
      <div className="inline-flex items-center gap-1 rounded-xl border border-border bg-card p-1 shadow-xs">
        <button
          id="subtabBtn-hist-analysis"
          type="button"
          onClick={() => switchHistorySubTab('analysis')}
          className={cn(
            'inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-bold transition-all',
            subTab === 'analysis'
              ? 'bg-primary text-primary-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted/60'
          )}
        >
          <Cpu className="h-3.5 w-3.5" />
          {t('history.tabAnalysis')}
        </button>
        <button
          id="subtabBtn-hist-note"
          type="button"
          onClick={() => switchHistorySubTab('note')}
          className={cn(
            'inline-flex items-center gap-2 rounded-lg px-3.5 py-2 text-xs font-bold transition-all',
            subTab === 'note'
              ? 'bg-primary text-primary-foreground shadow-xs'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted/60'
          )}
        >
          <Bot className="h-3.5 w-3.5" />
          {t('history.tabNote')}
        </button>
      </div>

      {/* SUBPANEL 1: LỊCH SỬ PHÂN TÍCH */}
      {subTab === 'analysis' && (
        <section
          id="subpanel-hist-analysis"
          className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-4 animate__animated animate__fadeInUp animate__faster"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <Clock className="h-4 w-4" />
              </div>
              <h2 className="text-[15px] font-extrabold text-foreground">
                {t('history.analysisHeading')}
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={loadHistory}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-bold text-foreground hover:bg-muted transition-colors"
              >
                <RotateCw className="h-3.5 w-3.5" />
                {t('common.refresh')}
              </button>
              <button
                type="button"
                onClick={() => setConfirmClearAnalysis(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-600 hover:text-white dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300 transition-colors"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t('history.clearHistoryBtn')}
              </button>
            </div>
          </div>

          <div id="historyList" className="space-y-3">
            {historyLoading ? (
              <div className="space-y-3">
                {[1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="h-28 rounded-xl border border-border bg-muted/40 animate-pulse"
                  />
                ))}
              </div>
            ) : historyError ? (
              <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">
                <WifiOff className="h-4 w-4 shrink-0" />
                {historyError}
              </div>
            ) : pageAnalysisRuns.length === 0 ? (
              <EmptyState title={t('history.emptyAnalysis')} />
            ) : (
              pageAnalysisRuns.map((run, idx) => {
                const runNumber = totalAnalysis - (analysisStart + idx)
                const isTon = run.data_source === 'ton_bao_tri'
                const isExpanded = !!expandedHistoryIds[run.id]
                const delayMs = idx < 12 ? idx * 50 : 0

                return (
                  <div
                    key={run.id}
                    style={{ animationDelay: `${delayMs}ms`, '--animate-duration': '320ms' } as React.CSSProperties}
                    className="history-card rounded-xl border border-border bg-card p-4 shadow-xs hover:border-primary/40 transition-colors animate__animated animate__fadeInUp"
                  >
                    {/* Meta + Badges */}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-foreground tabular-nums">
                        <CalendarCheck className="h-4 w-4 text-primary shrink-0" />
                        <span>
                          {t('history.sessionAnalysisTitle', {
                            num: runNumber,
                            time: run.timestamp,
                          })}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                        {isTon ? (
                          <StatusBadge variant="orange">
                            <ListChecks className="h-3 w-3" />
                            {t('history.sourceTonBt')}
                          </StatusBadge>
                        ) : (
                          <StatusBadge variant="info">
                            <Wrench className="h-3 w-3" />
                            {t('history.sourceBaoTri')}
                          </StatusBadge>
                        )}
                        <StatusBadge variant="neutral">
                          {run.total_contracts} {t('overview.contractsShort')}
                        </StatusBadge>
                        <StatusBadge variant="danger">
                          {t('history.badgeNeed', { count: run.need_count || 0 })}
                        </StatusBadge>
                        <StatusBadge variant="warning">
                          {t('history.badgeWarn', { count: run.warn_count || 0 })}
                        </StatusBadge>
                        <StatusBadge variant="success">
                          {t('history.badgeAuto', { count: run.auto_count || 0 })}
                        </StatusBadge>
                      </div>
                    </div>

                    {/* Employees & Date range */}
                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1.5">
                        <Users className="h-3.5 w-3.5 shrink-0" />
                        {t('history.employeesCount', { count: (run.employees || []).length })}{' '}
                        {(run.employees || []).join(', ')}
                      </span>
                      {(run.start_date || run.end_date) && (
                        <span className="inline-flex items-center gap-1.5 tabular-nums">
                          <Calendar className="h-3.5 w-3.5 shrink-0" />
                          {t('history.dateRangeFilter', {
                            from: run.start_date || '...',
                            to: run.end_date || '...',
                          })}
                        </span>
                      )}
                    </div>

                    {/* Footer actions */}
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
                      <button
                        type="button"
                        onClick={() => toggleHistoryDetails(run.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold text-primary hover:bg-primary/10 transition-colors"
                      >
                        {isExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                        {t('history.viewDetailsContracts', { count: run.total_contracts })}
                      </button>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => startAutoNoteFromHistory(run.id)}
                          title={t('history.sendToAutoNoteTitle')}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-bold text-white hover:bg-accent/90 transition-colors"
                        >
                          <Bot className="h-3.5 w-3.5" />
                          {t('history.sendToAutoNoteBtn')}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            exportResultsArray(
                              run.results || [],
                              `history_${(run.timestamp || '').replace(/[: ]/g, '_')}.csv`
                            )
                          }
                          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-bold text-foreground hover:bg-muted transition-colors"
                        >
                          <Download className="h-3.5 w-3.5" />
                          {t('history.exportCsvBtn')}
                        </button>
                      </div>
                    </div>

                    {/* Expanded 11-column Table */}
                    {isExpanded && (
                      <div id={`details-${run.id}`} className="mt-3 animate__animated animate__fadeIn animate__faster">
                        <DataTable
                          headers={
                            <tr>
                              <th className="px-3 py-2.5">{t('history.colSoHd')}</th>
                              <th className="px-3 py-2.5">{t('history.colEmployee')}</th>
                              <th className="px-3 py-2.5">{t('history.colAutoFix')}</th>
                              <th className="px-3 py-2.5">{t('history.colNeedAction')}</th>
                              <th className="px-3 py-2.5">{t('history.colWarning')}</th>
                              <th className="px-3 py-2.5">{t('history.colRx')}</th>
                              <th className="px-3 py-2.5">{t('history.colDrop')}</th>
                              <th className="px-3 py-2.5">{t('history.colModel')}</th>
                              <th className="px-3 py-2.5">{t('history.colCheckDrop')}</th>
                              <th className="px-3 py-2.5">{t('history.colCheckSplitter')}</th>
                              <th className="px-3 py-2.5">{t('history.colClient')}</th>
                            </tr>
                          }
                        >
                          {(run.results || []).map((r, rIdx) => (
                            <tr key={`${run.id}-${r.so_hd}-${rIdx}`} className="hover:bg-muted/40">
                              <td className="px-3 py-2 font-extrabold text-foreground whitespace-nowrap">
                                {r.so_hd}
                              </td>
                              <td className="px-3 py-2 text-foreground/90 whitespace-nowrap">
                                {r.nhan_vien || ''}
                              </td>
                              <td className="px-3 py-2">
                                {renderPipeBadges(formatAttentionText(r.xu_ly_loi_tu_dong || '', lang), 'info')}
                              </td>
                              <td className="px-3 py-2">
                                {renderPipeBadges(formatAttentionText(r.can_xu_ly || '', lang), 'warning')}
                              </td>
                              <td className="px-3 py-2">
                                {renderPipeBadges(formatAttentionText(r.canh_bao || '', lang), 'orange')}
                              </td>
                              <td className="px-3 py-2">{renderRxCell(r.cong_suat_thu)}</td>
                              <td className="px-3 py-2">{renderDropCell(r.so_lan_rot)}</td>
                              <td className="px-3 py-2 font-semibold text-primary whitespace-nowrap">
                                {r.mo_hinh_mang || r.loai_modem || '—'}
                              </td>
                              <td className="px-3 py-2">
                                {renderDoiChieu(formatAttentionText(r.doi_chieu_rot_mang || '', lang))}
                              </td>
                              <td className="px-3 py-2">
                                {renderDoiChieu(formatAttentionText(r.doi_chieu_tap_diem || '', lang))}
                              </td>
                              <td className="px-3 py-2">
                                {renderDoiChieu(formatAttentionText(r.phan_tich_client || '', lang))}
                              </td>
                            </tr>
                          ))}
                        </DataTable>
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>

          <div id="historyPagination">
            <PaginationBar
              totalItems={totalAnalysis}
              currentPage={safeAnalysisPage}
              rowsPerPage={historyRowsPerPage}
              unitLabel={t('history.unitSession')}
              onPageChange={changeHistoryPage}
              onRowsPerPageChange={changeHistoryRowsPerPage}
            />
          </div>
        </section>
      )}

      {/* SUBPANEL 2: LỊCH SỬ NOTE FPT INSIDE */}
      {subTab === 'note' && (
        <section
          id="subpanel-hist-note"
          className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-4 animate__animated animate__fadeInUp animate__faster"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/10 text-accent">
                <Bot className="h-4 w-4" />
              </div>
              <h2 className="text-[15px] font-extrabold text-foreground">
                {t('history.noteHeading')}
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={loadNoteHistory}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-bold text-foreground hover:bg-muted transition-colors"
              >
                <RotateCw className="h-3.5 w-3.5" />
                {t('common.refresh')}
              </button>
              <button
                type="button"
                onClick={() => setConfirmClearNote(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-600 hover:text-white dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300 transition-colors"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {t('history.clearNoteBtn')}
              </button>
            </div>
          </div>

          <div id="noteHistoryList" className="space-y-3">
            {noteLoading ? (
              <div className="space-y-3">
                {[1, 2, 3].map((i) => (
                  <div
                    key={i}
                    className="h-24 rounded-xl border border-border bg-muted/40 animate-pulse"
                  />
                ))}
              </div>
            ) : noteError ? (
              <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-semibold text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">
                <WifiOff className="h-4 w-4 shrink-0" />
                {noteError}
              </div>
            ) : pageNoteRuns.length === 0 ? (
              <EmptyState title={t('history.emptyNote')} />
            ) : (
              pageNoteRuns.map((run, idx) => {
                const runNumber = totalNote - (noteStart + idx)
                const successCount = run.success_count || 0
                const failCount = run.fail_count || 0
                const totalCount = run.total || successCount + failCount
                const statusText =
                  run.status === 'done'
                    ? t('history.statusDone')
                    : run.status === 'cancelled'
                      ? t('history.statusCancelled')
                      : run.status === 'error'
                        ? t('history.statusError')
                        : run.status
                const statusVariant =
                  run.status === 'done'
                    ? 'success'
                    : run.status === 'cancelled'
                      ? 'orange'
                      : 'danger'
                const isExpanded = !!expandedNoteIds[run.id]
                const delayMs = idx < 12 ? idx * 50 : 0

                return (
                  <div
                    key={run.id}
                    style={{ animationDelay: `${delayMs}ms`, '--animate-duration': '320ms' } as React.CSSProperties}
                    className="history-card rounded-xl border border-border bg-card p-4 shadow-xs hover:border-primary/40 transition-colors animate__animated animate__fadeInUp"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-foreground tabular-nums">
                        <Bot className="h-4 w-4 text-accent shrink-0" />
                        <span>
                          {t('history.sessionNoteTitle', { num: runNumber, time: run.timestamp })}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 tabular-nums">
                        <StatusBadge variant={statusVariant}>
                          {run.status === 'done' ? (
                            <CheckCircle2 className="h-3 w-3" />
                          ) : run.status === 'cancelled' ? (
                            <PauseCircle className="h-3 w-3" />
                          ) : (
                            <AlertTriangle className="h-3 w-3" />
                          )}
                          {statusText}
                        </StatusBadge>
                        <StatusBadge variant="neutral">
                          {totalCount} {t('overview.contractsShort')}
                        </StatusBadge>
                        <StatusBadge variant="success">
                          <Check className="h-3 w-3" />
                          {t('history.badgeSuccessCount', { count: successCount })}
                        </StatusBadge>
                        {failCount > 0 && (
                          <StatusBadge variant="danger">
                            <X className="h-3 w-3" />
                            {t('history.badgeFailCount', { count: failCount })}
                          </StatusBadge>
                        )}
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5">
                      <button
                        type="button"
                        onClick={() => toggleNoteHistoryDetails(run.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-bold text-primary hover:bg-primary/10 transition-colors"
                      >
                        {isExpanded ? (
                          <ChevronUp className="h-3.5 w-3.5" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5" />
                        )}
                        {t('history.viewDetailsNote', { count: totalCount })}
                      </button>

                      <button
                        type="button"
                        onClick={() => exportNoteHistoryCSV(run)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-bold text-foreground hover:bg-muted transition-colors"
                      >
                        <Download className="h-3.5 w-3.5" />
                        {t('history.exportNoteCsvBtn')}
                      </button>
                    </div>

                    {isExpanded && (
                      <div id={`details-note-${run.id}`} className="mt-3 animate__animated animate__fadeIn animate__faster">
                        <DataTable
                          headers={
                            <tr>
                              <th className="px-3 py-2.5 w-10">#</th>
                              <th className="px-3 py-2.5 w-24">{t('history.colTime')}</th>
                              <th className="px-3 py-2.5 w-32">{t('history.colSoHd')}</th>
                              <th className="px-3 py-2.5 w-32">{t('history.colStatus')}</th>
                              <th className="px-3 py-2.5">{t('history.colNoteContent')}</th>
                            </tr>
                          }
                        >
                          {(run.results || []).map((r, i) => (
                            <tr key={`${run.id}-${r.so_hd}-${i}`} className="hover:bg-muted/40">
                              <td className="px-3 py-2 text-muted-foreground tabular-nums">{i + 1}</td>
                              <td className="px-3 py-2 text-muted-foreground tabular-nums whitespace-nowrap">
                                {r.time || '—'}
                              </td>
                              <td className="px-3 py-2 font-extrabold text-foreground whitespace-nowrap">
                                {r.so_hd}
                              </td>
                              <td className="px-3 py-2">
                                {r.status === 'success' ? (
                                  <StatusBadge variant="success">
                                    <Check className="h-3 w-3" />
                                    {t('history.noteSuccess')}
                                  </StatusBadge>
                                ) : (
                                  <StatusBadge variant="danger">
                                    <X className="h-3 w-3" />
                                    {t('history.noteFail')}
                                  </StatusBadge>
                                )}
                              </td>
                              <td className="px-3 py-2">
                                <div
                                  className={cn(
                                    'font-semibold',
                                    r.status === 'success'
                                      ? 'text-[#15803d] dark:text-emerald-400'
                                      : 'text-[#b91c1c] dark:text-red-400'
                                  )}
                                >
                                  {r.message || ''}
                                </div>
                                {r.note_parts && (
                                  <pre className="mt-1.5 rounded-lg border border-border bg-muted/50 px-2.5 py-1.5 font-mono text-[11px] text-foreground/85 whitespace-pre-wrap">
                                    {Array.isArray(r.note_parts)
                                      ? r.note_parts.join('\n')
                                      : r.note_parts}
                                  </pre>
                                )}
                              </td>
                            </tr>
                          ))}
                        </DataTable>
                      </div>
                    )}
                  </div>
                )
              })
            )}
          </div>

          <div id="noteHistoryPagination">
            <PaginationBar
              totalItems={totalNote}
              currentPage={safeNotePage}
              rowsPerPage={noteHistoryRowsPerPage}
              unitLabel={t('history.unitSession')}
              onPageChange={changeNoteHistoryPage}
              onRowsPerPageChange={changeNoteHistoryRowsPerPage}
            />
          </div>
        </section>
      )}

      {/* Dialog xác nhận Xóa Lịch Sử Phân Tích */}
      <ConfirmDialog
        open={confirmClearAnalysis}
        onOpenChange={setConfirmClearAnalysis}
        title={t('history.confirmClearAnalysisTitle')}
        description={t('history.confirmClearAnalysisDesc')}
        confirmLabel={t('history.clearHistoryBtn')}
        cancelLabel={t('common.cancel')}
        onConfirm={clearHistory}
      />

      {/* Dialog xác nhận Xóa Lịch Sử Note */}
      <ConfirmDialog
        open={confirmClearNote}
        onOpenChange={setConfirmClearNote}
        title={t('history.confirmClearNoteTitle')}
        description={t('history.confirmClearNoteDesc')}
        confirmLabel={t('history.clearNoteBtn')}
        cancelLabel={t('common.cancel')}
        onConfirm={clearNoteHistory}
      />
    </div>
  )
}

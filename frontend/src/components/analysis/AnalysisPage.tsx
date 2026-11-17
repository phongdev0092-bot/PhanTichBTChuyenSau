import React, { useEffect, useRef, useState } from 'react'
import {
  CheckCircle2,
  Cpu,
  Eye,
  FileText,
  Loader2,
  Play,
  RotateCw,
  Search,
  Table2,
  XCircle,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'
import { useSingleAnalyze } from '@/hooks/useSingleAnalyze'
import { StatusBadge } from '@/components/common/StatusBadge'
import { FilterBar } from '@/components/common/FilterBar'
import { DataTable } from '@/components/common/DataTable'
import { EmptyState } from '@/components/common/EmptyState'
import { SingleDetailDialog } from './SingleDetailDialog'
import type { SingleAnalyzeLogItem, SinglePreset } from '@/types/analysis'

export const AnalysisPage: React.FC = () => {
  const { t } = useLanguage()
  const ana = useSingleAnalyze()
  const [detailItem, setDetailItem] = useState<SingleAnalyzeLogItem | null>(null)
  const logsBoxRef = useRef<HTMLDivElement>(null)

  const presetLabels: Array<{ id: SinglePreset; label: string }> = [
    { id: 'today', label: t('common.today') },
    { id: '7days', label: t('common.days7') },
    { id: '30days', label: t('common.days30') },
    { id: 'all', label: t('q360.presetAll') },
  ]

  useEffect(() => {
    if (logsBoxRef.current) {
      logsBoxRef.current.scrollTop = logsBoxRef.current.scrollHeight
    }
  }, [ana.statusState?.logs])

  const st = ana.statusState

  return (
    <div id="analysis-tab" className="space-y-5">
      {/* CARD 1: PHÂN TÍCH NHANH 1 HỢP ĐỒNG */}
      <section className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Cpu className="h-4 w-4" />
            </div>
            <h2 className="text-[15px] font-extrabold text-foreground">
              {t('analysisPage.title')}
            </h2>
            <StatusBadge variant="info">{t('analysisPage.fullModeBadge')}</StatusBadge>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[240px]">
            <FileText className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              type="search"
              id="singleHdInput"
              name="single_hd_input_field"
              autoComplete="off"
              data-lpignore="true"
              value={ana.soHdInput}
              onChange={(e) => ana.setSoHdInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !ana.running) {
                  void ana.runSingleAnalyze()
                }
              }}
              placeholder={t('analysisPage.inputPlaceholder')}
              className="h-10 w-full rounded-xl border border-border bg-background pl-9 pr-3 text-sm font-bold uppercase text-foreground focus:border-primary focus:outline-none"
            />
          </div>
          <button
            type="button"
            id="btnSingleAnalyze"
            disabled={ana.running}
            onClick={() => void ana.runSingleAnalyze()}
            className="inline-flex h-10 items-center gap-2 rounded-xl bg-accent px-5 text-sm font-bold text-white hover:bg-accent/90 transition-colors disabled:opacity-50"
          >
            {ana.running ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4" />
            )}
            {t('analysisPage.runBtn')}
          </button>
        </div>

        {ana.showProgress && st && (
          <div
            id="singleProgressBox"
            className="rounded-xl border border-border bg-muted/35 p-3.5 space-y-2"
          >
            <div className="flex items-center gap-2 text-xs font-bold text-foreground">
              {st.running ? (
                <Loader2 id="singleProgSpinner" className="h-4 w-4 animate-spin text-primary" />
              ) : st.error ? (
                <XCircle id="singleProgSpinner" className="h-4 w-4 text-red-600" />
              ) : (
                <CheckCircle2 id="singleProgSpinner" className="h-4 w-4 text-emerald-600" />
              )}
              <span id="singleProgText">
                {st.step_msg ||
                  (st.running
                    ? t('analysisPage.analyzingPrefix', { shd: st.so_hd || '' })
                    : t('analysisPage.doneText'))}
              </span>
            </div>
            <div
              ref={logsBoxRef}
              id="singleProgLogs"
              className="max-h-36 overflow-y-auto rounded-lg bg-slate-950 px-3 py-2 font-mono text-[11.5px] leading-relaxed text-slate-200"
            >
              {(st.logs || []).map((line, i) => (
                <div key={i}>{line}</div>
              ))}
            </div>
          </div>
        )}
      </section>

      {/* CARD 2: NHẬT KÝ & KẾT QUẢ PHÂN TÍCH */}
      <section className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Table2 className="h-4 w-4" />
            </div>
            <h2 className="text-[15px] font-extrabold text-foreground">
              {t('analysisPage.logsTitle')}
            </h2>
            <StatusBadge variant="info" id="singleLogTotalBadge">
              {t('analysisPage.resultCount', { count: ana.logs.length })}
            </StatusBadge>
          </div>
          <button
            type="button"
            onClick={() => void ana.loadSingleLogs()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-bold text-foreground hover:bg-muted transition-colors"
          >
            <RotateCw className="h-3.5 w-3.5" />
            {t('analysisPage.reloadBtn')}
          </button>
        </div>

        {/* Bộ lọc thời gian & tìm kiếm */}
        <FilterBar className="p-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {presetLabels.map((p) => (
              <button
                key={p.id}
                type="button"
                data-spreset={p.id}
                onClick={() => ana.applyPreset(p.id)}
                className={cn(
                  'rounded-lg px-2.5 py-1 text-xs font-bold transition-colors',
                  ana.preset === p.id
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-background text-muted-foreground border border-border hover:bg-muted'
                )}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5">
            <span className="text-xs font-bold text-muted-foreground">{t('analysisPage.fromLabel')}</span>
            <input
              type="date"
              id="singleDateFrom"
              value={ana.dateFrom}
              onChange={(e) => ana.handleDateFromChange(e.target.value)}
              className="h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground focus:border-primary focus:outline-none"
            />
            <span className="text-xs font-bold text-muted-foreground">{t('analysisPage.toLabel')}</span>
            <input
              type="date"
              id="singleDateTo"
              value={ana.dateTo}
              onChange={(e) => ana.handleDateToChange(e.target.value)}
              className="h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground focus:border-primary focus:outline-none"
            />
          </div>

          <div className="relative flex-1 min-w-[190px]">
            <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
            <input
              type="search"
              id="singleSearchHd"
              name="single_hd_search_filter"
              autoComplete="off"
              data-lpignore="true"
              value={ana.searchHd}
              onChange={(e) => ana.handleSearchHdChange(e.target.value)}
              placeholder={t('analysisPage.searchPlaceholder')}
              className="h-8 w-full rounded-lg border border-border bg-background pl-8 pr-2.5 text-xs uppercase text-foreground focus:border-primary focus:outline-none"
            />
          </div>
        </FilterBar>

        {ana.logsLoading ? (
          <div className="space-y-2">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-10 rounded-lg bg-muted/50 animate-pulse" />
            ))}
          </div>
        ) : ana.logs.length === 0 ? (
          <EmptyState
            icon={FileText}
            title={t('analysisPage.emptyTitle')}
            description={t('analysisPage.emptyDesc')}
          />
        ) : (
          <DataTable
            maxHeightClass="max-h-[520px]"
            className="overflow-x-hidden"
            tableClassName="table-fixed"
            headers={
              <tr>
                <th className="w-8 px-2 py-2.5 text-center">#</th>
                <th className="w-[96px] px-2 py-2.5">{t('analysisPage.colTime')}</th>
                <th className="w-[92px] px-2 py-2.5">{t('analysisPage.colShd')}</th>
                <th className="w-[88px] px-2 py-2.5">{t('analysisPage.colStatus')}</th>
                <th className="w-[14%] px-2 py-2.5">{t('analysisPage.colAutoFix')}</th>
                <th className="w-[16%] px-2 py-2.5">{t('analysisPage.colNeedFix')}</th>
                <th className="w-[16%] px-2 py-2.5">{t('analysisPage.colWarning')}</th>
                <th className="w-[84px] px-2 py-2.5">{t('analysisPage.colRx')}</th>
                <th className="w-[11%] px-2 py-2.5">{t('analysisPage.colDisconnect')}</th>
                <th className="w-[11%] px-2 py-2.5">{t('analysisPage.colModel')}</th>
                <th className="w-12 px-2 py-2.5 text-center">{t('analysisPage.colView')}</th>
              </tr>
            }
          >
            {ana.logs.map((it, idx) => {
              const isErr = it.status === 'error'
              const rx = it.cong_suat_thu ? `${it.cong_suat_thu} dBm` : '—'
              const rot = String(
                it.so_lan_rot_ket_noi ?? it.so_lan_rot ?? it.doi_chieu_rot_mang ?? '—'
              )
              const autoFix = it.xu_ly_loi_tu_dong || '—'
              const needFix = it.can_xu_ly || it.error || '—'
              const warn = it.canh_bao || '—'
              const model = it.mo_hinh_mang || '—'
              return (
                <tr key={`${it.so_hd || 'row'}-${it.run_at || idx}-${idx}`} className="hover:bg-muted/40 align-top">
                  <td className="px-2 py-2 text-center text-muted-foreground tabular-nums">{idx + 1}</td>
                  <td className="px-2 py-2 text-[11px] leading-tight text-muted-foreground tabular-nums break-words">
                    {it.run_at ?? '—'}
                  </td>
                  <td className="px-2 py-2 font-extrabold text-blue-700 dark:text-blue-400 break-all">
                    {it.so_hd ?? '—'}
                  </td>
                  <td className="px-2 py-2">
                    {isErr ? (
                      <StatusBadge variant="danger">{t('analysisPage.statusError')}</StatusBadge>
                    ) : (
                      <StatusBadge variant="success">{t('analysisPage.statusDone')}</StatusBadge>
                    )}
                  </td>
                  <td className="px-2 py-2 text-xs whitespace-normal break-words">{autoFix}</td>
                  <td className="px-2 py-2 text-xs text-red-700 dark:text-red-400 whitespace-normal break-words">
                    {needFix}
                  </td>
                  <td className="px-2 py-2 text-xs text-amber-700 dark:text-amber-400 whitespace-normal break-words">
                    {warn}
                  </td>
                  <td className="px-2 py-2 text-xs tabular-nums break-words">{rx}</td>
                  <td className="px-2 py-2 text-xs whitespace-normal break-words">{rot}</td>
                  <td className="px-2 py-2 text-xs whitespace-normal break-words">{model}</td>
                  <td className="px-2 py-2 text-center">
                    <button
                      type="button"
                      title={t('analysisPage.viewDetailTitle')}
                      onClick={() => setDetailItem(it)}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-muted transition-colors"
                    >
                      <Eye className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              )
            })}
          </DataTable>
        )}
      </section>

      <SingleDetailDialog item={detailItem} onClose={() => setDetailItem(null)} />
    </div>
  )
}

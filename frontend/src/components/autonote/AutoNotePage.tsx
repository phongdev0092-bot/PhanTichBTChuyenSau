import React, { useEffect, useRef } from 'react'
import {
  AlertTriangle,
  BarChart3,
  Bot,
  CheckCircle2,
  Cpu,
  Hand,
  History,
  ListChecks,
  Loader2,
  RotateCw,
  Terminal,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'
import { useAutoNote } from '@/hooks/useAutoNote'
import { StatusBadge } from '@/components/common/StatusBadge'
import { DataTable } from '@/components/common/DataTable'
import { EmptyState } from '@/components/common/EmptyState'

function getStatusBadge(
  status: string | undefined,
  t: (k: string, vars?: Record<string, string | number>) => string,
  current?: string,
  progress?: number,
  total?: number
): { variant: 'neutral' | 'info' | 'success' | 'danger'; label: string } {
  switch (status) {
    case 'logging_in':
      return { variant: 'info', label: t('autoNote.statusLoggingIn') }
    case 'navigating':
      return { variant: 'info', label: t('autoNote.statusNavigating') }
    case 'running':
      return {
        variant: 'info',
        label: t('autoNote.statusRunning', {
          current: current || '',
          progress: progress ?? 0,
          total: total ?? 0,
        }),
      }
    case 'done':
      return { variant: 'success', label: t('autoNote.statusDone') }
    case 'error':
      return { variant: 'danger', label: t('autoNote.statusError') }
    case 'cancelled':
      return { variant: 'neutral', label: t('autoNote.statusCancelled') }
    default:
      return { variant: 'neutral', label: t('autoNote.statusReady') }
  }
}

interface AutoNotePageProps {
  onNavigate?: (tab: 'analysis' | 'history') => void
}

export const AutoNotePage: React.FC<AutoNotePageProps> = ({ onNavigate }) => {
  const { t } = useLanguage()
  const an = useAutoNote()
  const logBoxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight
    }
  }, [an.state?.logs])

  const running = Boolean(an.state?.running)
  const pct = an.state?.percent || 0
  const stBadge = getStatusBadge(
    an.state?.status,
    t,
    an.state?.current,
    an.state?.progress,
    an.state?.total
  )

  const successCount = an.results.filter((r) => r.status === 'success').length
  const failCount = an.results.length - successCount

  return (
    <div id="autonote-tab" className="space-y-5">
      {/* CARD 1: THÔNG TIN & TOTP */}
      <section className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Bot className="h-4 w-4" />
          </div>
          <h2 className="text-[15px] font-extrabold text-foreground">
            {t('autoNote.title')}
          </h2>
          <StatusBadge variant="info">{t('autoNote.subtitleBadge')}</StatusBadge>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/70 dark:border-amber-900 dark:bg-amber-950/25 px-4 py-3 text-xs text-amber-900 dark:text-amber-200">
          <div>
            <AlertTriangle className="mr-1.5 inline h-3.5 w-3.5 text-amber-600" />
            <strong>{t('autoNote.noteLabel')}</strong> {t('autoNote.notePrefix')}{' '}
            <strong>{t('autoNote.noteBold')}</strong> {t('autoNote.noteSuffix')}
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate?.('analysis')}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-bold text-primary-foreground hover:bg-primary/90 transition-colors"
            >
              <Cpu className="h-3.5 w-3.5" />
              {t('autoNote.analyzeBtn')}
            </button>
            <button
              type="button"
              onClick={() => onNavigate?.('history')}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-card px-3 text-xs font-bold text-foreground hover:bg-muted transition-colors"
            >
              <History className="h-3.5 w-3.5" />
              {t('autoNote.historyBtn')}
            </button>
          </div>
        </div>
      </section>

      {/* CARD 2: DANH SÁCH HỢP ĐỒNG SẼ GHI CHÚ */}
      <section className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/10 text-accent">
              <ListChecks className="h-4 w-4" />
            </div>
            <h2 className="text-[15px] font-extrabold text-foreground">
              {t('autoNote.listTitle')}
            </h2>
          </div>

          <button
            type="button"
            disabled={an.listLoading}
            onClick={() => void an.refreshAutoNoteList()}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-3 text-xs font-bold text-foreground hover:bg-muted transition-colors disabled:opacity-50"
          >
            <RotateCw className={cn('h-3.5 w-3.5', an.listLoading && 'animate-spin')} />
            {t('autoNote.refreshFromAnalysis')}
          </button>
        </div>

        <div id="autoNoteContractList">
          {an.listLoading ? (
            <div className="space-y-2">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-10 rounded-lg bg-muted/50 animate-pulse" />
              ))}
            </div>
          ) : !an.listLoaded || an.totalAnalyzed === 0 ? (
            <EmptyState
              icon={ListChecks}
              title={t('autoNote.emptyNoResultTitle')}
              description={t('autoNote.emptyNoResultDesc')}
            />
          ) : an.contracts.length === 0 ? (
            <EmptyState
              icon={CheckCircle2}
              title={t('autoNote.emptyAllCleanTitle', { total: an.totalAnalyzed })}
              description={t('autoNote.emptyAllCleanDesc')}
            />
          ) : (
            <div className="space-y-2.5">
              <div className="text-xs text-muted-foreground">
                {t('autoNote.foundPrefix')}{' '}
                <strong className="text-red-600">{an.contracts.length}</strong>{' '}
                {t('autoNote.foundMiddle', { total: an.totalAnalyzed })}
              </div>
              <DataTable
                maxHeightClass="max-h-[300px]"
                className="overflow-x-hidden"
                tableClassName="table-fixed"
                headers={
                  <tr>
                    <th className="w-9 px-2.5 py-2 text-center">#</th>
                    <th className="w-[105px] px-2.5 py-2">{t('autoNote.colShd')}</th>
                    <th className="w-[130px] px-2.5 py-2">{t('autoNote.colEmployee')}</th>
                    <th className="w-[140px] px-2.5 py-2">{t('autoNote.colNetworkModel')}</th>
                    <th className="px-2.5 py-2">{t('autoNote.colWarning')}</th>
                    <th className="px-2.5 py-2">{t('autoNote.colActionNeeded')}</th>
                  </tr>
                }
              >
                {an.contracts.map((r, i) => (
                  <tr key={`${r.so_hd || 'c'}-${i}`} className="hover:bg-muted/40 align-top">
                    <td className="px-2.5 py-2 text-center text-muted-foreground tabular-nums">
                      {i + 1}
                    </td>
                    <td className="px-2.5 py-2 font-extrabold text-blue-700 dark:text-blue-400">
                      {r.so_hd || '—'}
                    </td>
                    <td className="px-2.5 py-2 text-xs truncate">{r.nhan_vien || '—'}</td>
                    <td className="px-2.5 py-2 text-xs font-semibold text-primary break-words">
                      {r.mo_hinh_mang || r.loai_modem || '—'}
                    </td>
                    <td className="px-2.5 py-2 text-xs text-red-700 dark:text-red-400 whitespace-normal break-words">
                      {r.canh_bao || '—'}
                    </td>
                    <td className="px-2.5 py-2 text-xs text-amber-700 dark:text-amber-400 whitespace-normal break-words">
                      {r.can_xu_ly || '—'}
                    </td>
                  </tr>
                ))}
              </DataTable>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <button
            type="button"
            id="btnStartAutoNote"
            disabled={running || an.contracts.length === 0}
            onClick={() => void an.startAutoNote()}
            className="inline-flex h-9 items-center gap-2 rounded-xl bg-primary px-4 text-xs font-bold text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-50"
          >
            {running ? <Loader2 className="h-4 w-4 animate-spin" /> : <Bot className="h-4 w-4" />}
            {t('autoNote.startBtn')}
          </button>

          {running && (
            <button
              type="button"
              id="btnCancelAutoNote"
              onClick={() => void an.cancelAutoNote()}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-red-600 px-3.5 text-xs font-bold text-white hover:bg-red-700 transition-colors"
            >
              <Hand className="h-3.5 w-3.5" />
              {t('autoNote.stopBtn')}
            </button>
          )}

          {an.state && (
            <StatusBadge variant={stBadge.variant} id="autoNoteStatusBadge">
              {stBadge.label}
            </StatusBadge>
          )}
        </div>
      </section>

      {/* CARD 3: LIVE LOG */}
      {an.showLogCard && (
        <section
          id="autoNoteLogCard"
          className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-3"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Terminal className="h-4 w-4 text-primary" />
              <h2 className="text-[15px] font-extrabold text-foreground">
                {t('autoNote.logTitle')}
              </h2>
            </div>
            <StatusBadge variant="info" id="autoNoteProgressBadge">
              {pct}%
            </StatusBadge>
          </div>

          <div
            id="autoNoteProgressBar"
            className="h-2 w-full overflow-hidden rounded-full bg-muted"
          >
            <div
              id="autoNoteProgressFill"
              style={{ width: `${pct}%` }}
              className="h-full rounded-full bg-gradient-to-r from-indigo-500 to-violet-500 transition-all duration-300"
            />
          </div>

          <div
            ref={logBoxRef}
            id="autoNoteLogBox"
            className="min-h-[180px] max-h-[380px] overflow-y-auto rounded-xl bg-slate-950 p-3.5 font-mono text-xs leading-relaxed text-slate-300"
          >
            {!an.state?.logs || an.state.logs.length === 0 ? (
              <span className="text-slate-500">{t('autoNote.waitingLog')}</span>
            ) : (
              an.state.logs.map((log, i) => {
                const colorClass =
                  log.level === 'error'
                    ? 'text-red-400'
                    : log.level === 'warning'
                      ? 'text-amber-300'
                      : 'text-slate-300'
                const prefix = log.level === 'error' ? '❌' : log.level === 'warning' ? '⚠️' : '→'
                return (
                  <div key={i} className={colorClass}>
                    <span className="text-slate-500">[{log.time}]</span> {prefix} {log.msg}
                  </div>
                )
              })
            )}
          </div>
        </section>
      )}

      {/* CARD 4: KẾT QUẢ */}
      {an.showResultCard && (
        <section
          id="autoNoteResultCard"
          className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-4"
        >
          <div className="flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-emerald-600" />
            <h2 className="text-[15px] font-extrabold text-foreground">
              {t('autoNote.resultTitle')}
            </h2>
          </div>

          <div id="autoNoteResultSummary" className="grid grid-cols-1 sm:grid-cols-3 gap-3 max-w-xl">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 dark:border-emerald-800 dark:bg-emerald-950/30 p-3 text-center">
              <div className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300">
                {t('autoNote.kpiSuccess')}
              </div>
              <div className="mt-0.5 text-2xl font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
                {successCount}
              </div>
            </div>
            <div className="rounded-xl border border-red-200 bg-red-50/70 dark:border-red-800 dark:bg-red-950/30 p-3 text-center">
              <div className="text-[11px] font-bold text-red-700 dark:text-red-300">
                {t('autoNote.kpiFail')}
              </div>
              <div className="mt-0.5 text-2xl font-extrabold text-red-700 dark:text-red-400 tabular-nums">
                {failCount}
              </div>
            </div>
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 dark:border-blue-800 dark:bg-blue-950/30 p-3 text-center">
              <div className="text-[11px] font-bold text-blue-700 dark:text-blue-300">
                {t('autoNote.kpiTotal')}
              </div>
              <div className="mt-0.5 text-2xl font-extrabold text-blue-700 dark:text-blue-400 tabular-nums">
                {an.results.length}
              </div>
            </div>
          </div>

          {an.results.length === 0 ? (
            <EmptyState title={t('autoNote.emptyResults')} />
          ) : (
            <DataTable
              maxHeightClass="max-h-[360px]"
              className="overflow-x-hidden"
              tableClassName="table-fixed"
              headers={
                <tr>
                  <th className="w-10 px-3 py-2 text-center">#</th>
                  <th className="w-[140px] px-3 py-2">{t('autoNote.colContractFull')}</th>
                  <th className="w-[140px] px-3 py-2">{t('autoNote.colStatus')}</th>
                  <th className="px-3 py-2">{t('autoNote.colDetails')}</th>
                </tr>
              }
            >
              {an.results.map((r, i) => (
                <tr key={`${r.so_hd || 'res'}-${i}`} className="hover:bg-muted/40">
                  <td className="px-3 py-2 text-center text-muted-foreground tabular-nums">
                    {i + 1}
                  </td>
                  <td className="px-3 py-2 font-extrabold text-foreground">{r.so_hd || '—'}</td>
                  <td className="px-3 py-2">
                    {r.status === 'success' ? (
                      <StatusBadge variant="success">{t('autoNote.badgeSuccess')}</StatusBadge>
                    ) : (
                      <StatusBadge variant="danger">{t('autoNote.badgeFail')}</StatusBadge>
                    )}
                  </td>
                  <td className="px-3 py-2 text-xs text-muted-foreground whitespace-normal break-words">
                    {r.message || r.error || '—'}
                  </td>
                </tr>
              ))}
            </DataTable>
          )}
        </section>
      )}
    </div>
  )
}

import React from 'react'
import { Building2, CalendarDays, Cpu, Globe, RotateCw, Sparkles } from 'lucide-react'
import { cn } from '@/lib/utils'
import { StatusBadge } from '@/components/common/StatusBadge'
import { useLanguage } from '@/contexts/LanguageContext'
import type { CoordinatorStatus } from '@/types/flow'
import type { OverviewResponse } from '@/types/overview'
import type { DashboardRange } from '@/contexts/DashboardFilterContext'

interface OverviewHeaderProps {
  range: DashboardRange
  dateFrom: string
  dateTo: string
  onRangeChange: (r: DashboardRange) => void
  onDateFromChange: (val: string) => void
  onDateToChange: (val: string) => void
  onRefresh: () => void
  refreshing: boolean
  branchName: string
  lastUpdatedAt: string
  overview: OverviewResponse | null
  coordinator: CoordinatorStatus | null
}

function getGreetingKey(): string {
  const hour = new Date().getHours()
  if (hour < 12) return 'overview.greetingMorning'
  if (hour < 18) return 'overview.greetingAfternoon'
  return 'overview.greetingEvening'
}

function formatTodayDate(lang: 'vi' | 'en'): string {
  return new Date().toLocaleDateString(lang === 'en' ? 'en-US' : 'vi-VN', {
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })
}

const RANGES: Array<{ id: DashboardRange; labelKey: string }> = [
  { id: 'today', labelKey: 'common.today' },
  { id: '7d', labelKey: 'common.days7' },
  { id: '30d', labelKey: 'common.days30' },
  { id: 'all', labelKey: 'overview.rangeAll' },
  { id: 'custom', labelKey: 'common.custom' },
]

export const OverviewHeader: React.FC<OverviewHeaderProps> = ({
  range,
  dateFrom,
  dateTo,
  onRangeChange,
  onDateFromChange,
  onDateToChange,
  onRefresh,
  refreshing,
  branchName,
  lastUpdatedAt,
  overview,
  coordinator,
}) => {
  const { lang, t } = useLanguage()
  const mypt = overview?.connections?.mypt
  const myptVariant =
    mypt?.status === 'success' || mypt?.status === 'logged_in'
      ? 'success'
      : mypt?.status === 'error' || mypt?.status === 'failed'
        ? 'danger'
        : 'neutral'
  const myptLabel =
    mypt?.status === 'success' || mypt?.status === 'logged_in'
      ? t('overview.myptReady')
      : mypt?.status === 'error' || mypt?.status === 'failed'
        ? t('overview.myptError')
        : t('overview.myptUnchecked')

  const fptInside = overview?.connections?.fpt_inside
  const insideVariant =
    fptInside?.status === 'error' ? 'danger' : fptInside ? 'success' : 'neutral'

  const activeTask = coordinator?.current_task
  const queueLen = coordinator?.queue?.length ?? 0

  return (
    <section
      className={cn(
        'rounded-[16px] border border-sky-200/80 dark:border-sky-900/60 p-5 shadow-sm',
        'bg-gradient-to-br from-sky-50 via-blue-50/70 to-emerald-50/50',
        'dark:from-slate-900 dark:via-sky-950/40 dark:to-slate-900'
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-extrabold tracking-tight text-foreground">
              {t(getGreetingKey())} 👋
            </h1>
            <StatusBadge variant="info">
              <Building2 className="h-3 w-3" />
              {branchName || t('overview.allBranches')}
            </StatusBadge>
          </div>

          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1 capitalize">
              <CalendarDays className="h-3.5 w-3.5 text-primary" />
              {formatTodayDate(lang)}
            </span>
            {lastUpdatedAt && (
              <span>• {t('overview.updatedAt', { time: lastUpdatedAt })}</span>
            )}
            {overview?.excluded_runs_note && (
              <span className="text-amber-700 dark:text-amber-400 font-semibold">
                • {overview.excluded_runs_note}
              </span>
            )}
          </div>

          {/* 3 Chips trạng thái */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <StatusBadge variant={myptVariant}>
              <Globe className="h-3 w-3" />
              {myptLabel}
            </StatusBadge>

            {fptInside && (
              <StatusBadge variant={insideVariant}>
                <Sparkles className="h-3 w-3" />
                {t('overview.lastNotePrefix')}{' '}
                {fptInside.status === 'error' ? t('overview.statusError') : t('overview.statusOk')} (
                {fptInside.success_count} {t('overview.contractsShort')} • {fptInside.timestamp})
              </StatusBadge>
            )}

            <StatusBadge variant={activeTask ? 'warning' : 'success'}>
              <Cpu className="h-3 w-3" />
              {activeTask
                ? `${t('overview.coordBusy', { name: activeTask.name })}${
                    queueLen > 0 ? t('overview.coordQueueBusy', { count: queueLen }) : ''
                  }`
                : `${t('overview.coordIdle')}${
                    queueLen > 0 ? t('overview.coordQueueIdle', { count: queueLen }) : ''
                  }`}
            </StatusBadge>
          </div>
        </div>

        {/* Segmented range + Làm mới */}
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label={t('overview.rangeAria')}
            className="inline-flex rounded-xl border border-border bg-card p-1 shadow-xs"
          >
            {RANGES.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => onRangeChange(r.id)}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-xs font-bold transition-colors',
                  range === r.id
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {t(r.labelKey)}
              </button>
            ))}
          </div>

          {range === 'custom' && (
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-border bg-card px-2.5 py-1 shadow-xs">
              <span className="text-[11px] font-bold text-muted-foreground">
                {t('overview.dateFrom')}
              </span>
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => onDateFromChange(e.target.value)}
                className="h-7 rounded-lg border border-border bg-background px-2 text-xs text-foreground focus:border-primary focus:outline-none"
              />
              <span className="text-[11px] font-bold text-muted-foreground">
                {t('overview.dateTo')}
              </span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => onDateToChange(e.target.value)}
                className="h-7 rounded-lg border border-border bg-background px-2 text-xs text-foreground focus:border-primary focus:outline-none"
              />
            </div>
          )}

          <button
            type="button"
            onClick={onRefresh}
            disabled={refreshing}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-border bg-card px-3.5 text-xs font-bold text-foreground hover:bg-muted transition-colors disabled:opacity-50 shadow-xs"
          >
            <RotateCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
            {t('common.refresh')}
          </button>
        </div>
      </div>
    </section>
  )
}

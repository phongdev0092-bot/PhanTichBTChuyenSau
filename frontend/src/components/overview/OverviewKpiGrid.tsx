import React from 'react'
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileCheck2,
  Info,
  TrendingDown,
  TrendingUp,
  Wrench,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Animated } from '@/components/ui/Animated'
import { useLanguage } from '@/contexts/LanguageContext'
import type { OverviewKpiMetric, OverviewResponse } from '@/types/overview'

interface OverviewKpiGridProps {
  overview: OverviewResponse | null
  loading: boolean
}

const Sparkline: React.FC<{ data: Array<number | null> | null; color: string }> = ({
  data,
  color,
}) => {
  if (!data || data.length === 0) return null
  const valid = data.filter((v): v is number => v !== null)
  if (valid.length === 0) return null

  const max = Math.max(...valid, 1)
  const min = Math.min(...valid, 0)
  const span = max - min || 1
  const w = 96
  const h = 28

  // Build segments breaking on null values
  const segments: string[] = []
  let cur = ''
  data.forEach((v, idx) => {
    const x = data.length === 1 ? w / 2 : (idx / (data.length - 1)) * w
    if (v === null) {
      if (cur) {
        segments.push(cur)
        cur = ''
      }
      return
    }
    const y = h - 3 - ((v - min) / span) * (h - 6)
    cur += `${cur ? ' L ' : 'M '}${x.toFixed(1)} ${y.toFixed(1)}`
  })
  if (cur) segments.push(cur)

  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="shrink-0 overflow-visible">
      {segments.map((d, i) => (
        <path
          key={i}
          d={d}
          fill="none"
          stroke={color}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  )
}

interface KpiCardProps {
  title: string
  metric?: OverviewKpiMetric
  suffix?: string
  subtitle?: string
  badgeText?: string
  tooltip?: string
  icon: React.ReactNode
  iconBgClass: string
  sparkColor: string
  inverseGood?: boolean
  delayMs: number
}

const KpiCard: React.FC<KpiCardProps> = ({
  title,
  metric,
  suffix = '',
  subtitle,
  badgeText,
  tooltip,
  icon,
  iconBgClass,
  sparkColor,
  inverseGood = false,
  delayMs,
}) => {
  const { lang, t } = useLanguage()
  const val = metric?.value
  const delta = metric?.delta_pct
  const unit = metric?.delta_unit === 'pp' ? ' pp' : '%'
  const hasDelta = delta !== null && delta !== undefined
  const isPositive = (delta ?? 0) > 0
  const isGood = inverseGood ? !isPositive : isPositive

  return (
    <Animated name="fadeInUp" delayMs={delayMs} durationMs={360}>
      <div className="flex h-full flex-col justify-between rounded-2xl border border-border bg-card p-4 shadow-xs">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs font-bold text-muted-foreground">
              <span className="truncate">{title}</span>
              {badgeText && (
                <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-bold text-muted-foreground">
                  {badgeText}
                </span>
              )}
              {tooltip && (
                <span title={tooltip} className="cursor-help text-muted-foreground/80">
                  <Info className="h-3.5 w-3.5" />
                </span>
              )}
            </div>
            <div className="mt-1.5 text-2xl font-extrabold text-foreground tabular-nums">
              {val === null || val === undefined
                ? '—'
                : `${val.toLocaleString(lang === 'en' ? 'en-US' : 'vi-VN')}${suffix}`}
            </div>
          </div>
          <div className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-xl', iconBgClass)}>
            {icon}
          </div>
        </div>

        {subtitle && (
          <div className="mt-1 text-[11px] font-semibold text-red-600 dark:text-red-400">
            {subtitle}
          </div>
        )}

        <div className="mt-3 flex items-end justify-between gap-2 min-h-[28px]">
          {hasDelta ? (
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums',
                delta === 0
                  ? 'bg-muted text-muted-foreground'
                  : isGood
                    ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-400'
                    : 'bg-red-50 text-red-700 dark:bg-red-950/40 dark:text-red-400'
              )}
            >
              {delta !== 0 &&
                (isPositive ? (
                  <TrendingUp className="h-3 w-3" />
                ) : (
                  <TrendingDown className="h-3 w-3" />
                ))}
              {isPositive ? '+' : ''}
              {delta}
              {unit}
            </span>
          ) : (
            <span className="text-[11px] text-muted-foreground">
              {metric?.reason ? t('overview.snapshotCurrent') : '—'}
            </span>
          )}

          <Sparkline data={metric?.sparkline ?? null} color={sparkColor} />
        </div>
      </div>
    </Animated>
  )
}

export const OverviewKpiGrid: React.FC<OverviewKpiGridProps> = ({ overview, loading }) => {
  const { t } = useLanguage()
  if (loading && !overview) {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3.5">
        {[1, 2, 3, 4, 5, 6].map((i) => (
          <div key={i} className="h-32 rounded-2xl border border-border bg-card p-4 animate-pulse" />
        ))}
      </div>
    )
  }

  const k = overview?.kpis
  const errCount = k?.analyzed?.analysis_errors?.value ?? 0

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3.5">
      <KpiCard
        title={t('overview.kpiTonBt')}
        metric={k?.ton_bt}
        icon={<Clock className="h-4 w-4" />}
        iconBgClass="bg-orange-100 text-orange-600 dark:bg-orange-950/50 dark:text-orange-400"
        sparkColor="#ea580c"
        inverseGood
        delayMs={0}
      />

      <KpiCard
        title={t('overview.kpiAnalyzed')}
        metric={k?.analyzed}
        subtitle={errCount > 0 ? t('overview.kpiAnalysisErr', { count: errCount }) : undefined}
        icon={<FileCheck2 className="h-4 w-4" />}
        iconBgClass="bg-sky-100 text-sky-600 dark:bg-sky-950/50 dark:text-sky-400"
        sparkColor="#0284c7"
        delayMs={40}
      />

      <KpiCard
        title={t('overview.kpiAutoNoted')}
        metric={k?.auto_noted}
        badgeText={k?.auto_noted?.scope === 'matched_by_so_hd' ? t('overview.kpiEstimated') : undefined}
        tooltip={k?.auto_noted?.reason || undefined}
        icon={<CheckCircle2 className="h-4 w-4" />}
        iconBgClass="bg-emerald-100 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400"
        sparkColor="#10b981"
        delayMs={80}
      />

      <KpiCard
        title={t('overview.kpiNeedAction')}
        metric={k?.need_action}
        icon={<Wrench className="h-4 w-4" />}
        iconBgClass="bg-red-100 text-red-600 dark:bg-red-950/50 dark:text-red-400"
        sparkColor="#dc2626"
        inverseGood
        delayMs={120}
      />

      <KpiCard
        title={t('overview.kpiWarnings')}
        metric={k?.warnings}
        icon={<AlertTriangle className="h-4 w-4" />}
        iconBgClass="bg-amber-100 text-amber-600 dark:bg-amber-950/50 dark:text-amber-400"
        sparkColor="#d97706"
        inverseGood
        delayMs={160}
      />

      <KpiCard
        title={t('overview.kpiSuyHaoRate')}
        metric={k?.suy_hao_fail_rate}
        suffix="%"
        tooltip={k?.suy_hao_fail_rate?.note || undefined}
        icon={<Activity className="h-4 w-4" />}
        iconBgClass="bg-violet-100 text-violet-600 dark:bg-violet-950/50 dark:text-violet-400"
        sparkColor="#8b5cf6"
        inverseGood
        delayMs={200}
      />
    </div>
  )
}

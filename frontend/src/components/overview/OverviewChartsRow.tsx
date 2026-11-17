import React from 'react'
import { BarChart3, PieChart } from 'lucide-react'
import { Animated } from '@/components/ui/Animated'
import { EmptyState } from '@/components/common/EmptyState'
import { useLanguage } from '@/contexts/LanguageContext'
import type { OverviewErrorGroup, OverviewTrendPoint } from '@/types/overview'

interface OverviewChartsRowProps {
  trend: OverviewTrendPoint[]
  groups: OverviewErrorGroup[]
  loading: boolean
}

const GROUP_LABELS_EN: Record<string, string> = {
  c1_wifi: 'Weak Wi-Fi signal (poor Rx/Tx)',
  c2_suy_hao: 'Out-of-spec Rx Power (< -23.5dBm)',
  c3_rot: 'Unstable connection / Frequent disconnects',
  c4_uptime: 'Main device long uptime without reboot',
}

export const OverviewChartsRow: React.FC<OverviewChartsRowProps> = ({
  trend,
  groups,
  loading,
}) => {
  const { lang, t } = useLanguage()
  const hasTrendData = trend.some((t) => t.total > 0)
  const maxTrend = Math.max(...trend.map((t) => t.total), 1)
  const totalGroupHits = groups.reduce((acc, g) => acc + g.count, 0)

  // Build SVG Donut arcs
  const radius = 52
  const circumference = 2 * Math.PI * radius
  let cumulative = 0
  const donutSegments = groups.map((g) => {
    const ratio = totalGroupHits > 0 ? g.count / totalGroupHits : 0
    const dash = ratio * circumference
    const offset = -cumulative * circumference
    cumulative += ratio
    return { ...g, dash, offset }
  })

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
      {/* Xu hướng HĐ lỗi */}
      <Animated name="fadeInUp" delayMs={100} durationMs={380} className="lg:col-span-2">
        <section className="flex h-full flex-col rounded-2xl border border-border bg-card p-4 shadow-xs">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BarChart3 className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-extrabold text-foreground">
                {t('overview.chartTrendTitle')}
              </h3>
            </div>
            <div className="flex flex-wrap items-center gap-3 text-[11px] font-semibold text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-xs bg-red-500" />
                {t('overview.kpiNeedAction')}
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-xs bg-amber-500" />
                {t('overview.kpiWarnings')}
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="h-2.5 w-2.5 rounded-xs bg-slate-500" />
                {t('overview.chartAnalysisErr')}
              </span>
            </div>
          </div>

          {loading && trend.length === 0 ? (
            <div className="h-52 rounded-xl bg-muted/40 animate-pulse" />
          ) : !hasTrendData ? (
            <EmptyState
              icon={BarChart3}
              title={t('overview.chartTrendEmpty')}
            />
          ) : (
            <div className="flex h-52 items-end gap-1.5 pt-4">
              {trend.map((pt) => {
                const totalPct = Math.round((pt.total / maxTrend) * 100)
                const needPct = pt.total > 0 ? (pt.need_action / pt.total) * 100 : 0
                const warnPct = pt.total > 0 ? (pt.warnings / pt.total) * 100 : 0
                const errPct = pt.total > 0 ? (pt.analysis_errors / pt.total) * 100 : 0
                const shortLabel =
                  pt.label.length === 10 ? pt.label.slice(5) : pt.label.slice(0, 2) + 'h'

                return (
                  <div
                    key={pt.label}
                    title={`${pt.label}: ${t('overview.kpiNeedAction')} ${pt.need_action} | ${t('overview.kpiWarnings')} ${pt.warnings} | ${t('overview.chartAnalysisErr')} ${pt.analysis_errors}`}
                    className="group flex flex-1 flex-col items-center gap-1.5 h-full justify-end min-w-0"
                  >
                    <div className="relative flex w-full max-w-[26px] flex-1 items-end">
                      <div
                        style={{ height: `${Math.max(totalPct, pt.total > 0 ? 6 : 0)}%` }}
                        className="flex w-full flex-col overflow-hidden rounded-t-md transition-all group-hover:opacity-85"
                      >
                        {pt.analysis_errors > 0 && (
                          <div style={{ height: `${errPct}%` }} className="bg-slate-500" />
                        )}
                        {pt.warnings > 0 && (
                          <div style={{ height: `${warnPct}%` }} className="bg-amber-500" />
                        )}
                        {pt.need_action > 0 && (
                          <div style={{ height: `${needPct}%` }} className="bg-red-500" />
                        )}
                      </div>
                    </div>
                    <span className="truncate text-[10px] font-medium text-muted-foreground tabular-nums">
                      {shortLabel}
                    </span>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      </Animated>

      {/* Donut phân nhóm lỗi */}
      <Animated name="fadeInUp" delayMs={140} durationMs={380}>
        <section className="flex h-full flex-col rounded-2xl border border-border bg-card p-4 shadow-xs">
          <div className="mb-3 flex items-center gap-2">
            <PieChart className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-extrabold text-foreground">
              {t('overview.chartGroupTitle')}
            </h3>
          </div>

          {loading && groups.length === 0 ? (
            <div className="h-52 rounded-xl bg-muted/40 animate-pulse" />
          ) : totalGroupHits === 0 ? (
            <EmptyState
              icon={PieChart}
              title={t('overview.chartGroupEmpty')}
            />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-4">
              <div className="relative flex items-center justify-center">
                <svg width="136" height="136" viewBox="0 0 136 136" className="-rotate-90">
                  <circle
                    cx="68"
                    cy="68"
                    r={radius}
                    fill="none"
                    stroke="currentColor"
                    className="text-muted/40"
                    strokeWidth="16"
                  />
                  {donutSegments.map((seg) => (
                    <circle
                      key={seg.key}
                      cx="68"
                      cy="68"
                      r={radius}
                      fill="none"
                      stroke={seg.color}
                      strokeWidth="16"
                      strokeDasharray={`${seg.dash} ${circumference}`}
                      strokeDashoffset={seg.offset}
                    />
                  ))}
                </svg>
                <div className="absolute text-center">
                  <div className="text-lg font-extrabold text-foreground tabular-nums">
                    {totalGroupHits.toLocaleString(lang === 'en' ? 'en-US' : 'vi-VN')}
                  </div>
                  <div className="text-[10px] font-semibold text-muted-foreground">
                    {t('overview.chartErrorHits')}
                  </div>
                </div>
              </div>

              <div className="w-full space-y-1.5">
                {groups.map((g) => {
                  const displayLabel =
                    lang === 'en' ? GROUP_LABELS_EN[g.key] || g.label : g.label
                  return (
                    <div key={g.key} className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          style={{ backgroundColor: g.color }}
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                        />
                        <span className="truncate text-muted-foreground" title={displayLabel}>
                          {displayLabel}
                        </span>
                      </div>
                      <span className="shrink-0 font-bold text-foreground tabular-nums">
                        {g.count} ({g.pct}%)
                      </span>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </section>
      </Animated>
    </div>
  )
}

import React from 'react'
import { Activity, Award, ChevronRight, ShieldAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import { getRxLevel } from '@/lib/formatters'
import { Animated } from '@/components/ui/Animated'
import { EmptyState } from '@/components/common/EmptyState'
import { StatusBadge } from '@/components/common/StatusBadge'
import { useLanguage } from '@/contexts/LanguageContext'
import { formatBypassStatusLabel } from '@/lib/bypassDisplay'
import type {
  OverviewActivityItem,
  OverviewBypassSummary,
  OverviewTopEmployee,
} from '@/types/overview'

interface OverviewBottomRowProps {
  topEmployees: OverviewTopEmployee[]
  bypassSummary: OverviewBypassSummary | undefined
  recentActivities: OverviewActivityItem[]
  onNavigate: (tab: string) => void
}

function getBypassResultVariant(ketQua: string): 'success' | 'danger' | 'warning' | 'neutral' {
  const up = (ketQua || '').toUpperCase()
  if (up.includes('KHÔNG ĐẠT') || up.includes('KHONG DAT')) return 'danger'
  if (up.includes('ĐẠT') || up.includes('DAT')) return 'success'
  if (up.includes('MẤT TÍN HIỆU') || up.includes('MAT TIN HIEU')) return 'warning'
  return 'neutral'
}

export const OverviewBottomRow: React.FC<OverviewBottomRowProps> = ({
  topEmployees,
  bypassSummary,
  recentActivities,
  onNavigate,
}) => {
  const { lang, t } = useLanguage()
  const bpStats = bypassSummary?.stats
  const bpRows = bypassSummary?.rows || []

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
      {/* Top nhân viên */}
      <Animated name="fadeInUp" delayMs={260} durationMs={380}>
        <section className="flex h-full flex-col rounded-2xl border border-border bg-card p-4 shadow-xs">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Award className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-extrabold text-foreground">
                {t('overview.topEmployeesTitle')}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('analytics')}
              className="inline-flex items-center gap-1 text-xs font-bold text-primary hover:underline"
            >
              {t('overview.detailsLink')}
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {topEmployees.length === 0 ? (
            <EmptyState icon={Award} title={t('overview.topEmployeesEmpty')} />
          ) : (
            <div className="space-y-1.5 overflow-y-auto max-h-[300px]">
              {topEmployees.map((emp, i) => {
                const rateVariant =
                  emp.violation_rate > 40
                    ? 'danger'
                    : emp.violation_rate > 20
                      ? 'warning'
                      : 'success'
                return (
                  <div
                    key={`${emp.branch}-${emp.nhan_vien}-${i}`}
                    className="flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/20 px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="w-5 text-center font-bold text-muted-foreground tabular-nums">
                        {i + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="truncate font-bold text-foreground">{emp.nhan_vien}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {emp.branch} • {emp.total_contracts} {t('overview.contractsShort')}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-bold text-red-600 dark:text-red-400 tabular-nums">
                        {t('overview.violationsCount', { count: emp.total_violations })}
                      </span>
                      <StatusBadge variant={rateVariant}>{emp.violation_rate}%</StatusBadge>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      </Animated>

      {/* Hậu kiểm Bypass */}
      <Animated name="fadeInUp" delayMs={300} durationMs={380}>
        <section className="flex h-full flex-col rounded-2xl border border-border bg-card p-4 shadow-xs">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-extrabold text-foreground">
                {t('overview.bypassTitle')}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('bypass')}
              className="inline-flex items-center gap-1 text-xs font-bold text-primary hover:underline"
            >
              {t('overview.openBypassLink')}
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {bpStats && (
            <div className="mb-3 grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/30 p-2">
                <div className="text-base font-extrabold text-emerald-700 dark:text-emerald-400 tabular-nums">
                  {bpStats.dat_count}
                </div>
                <div className="text-[10px] font-bold text-emerald-800 dark:text-emerald-300">
                  {t('overview.bypassDat')}
                </div>
              </div>
              <div className="rounded-lg border border-red-200 bg-red-50/70 dark:border-red-900 dark:bg-red-950/30 p-2">
                <div className="text-base font-extrabold text-red-700 dark:text-red-400 tabular-nums">
                  {bpStats.khong_dat_count}
                </div>
                <div className="text-[10px] font-bold text-red-800 dark:text-red-300">
                  {t('overview.bypassKhongDat')}
                </div>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 dark:border-amber-900 dark:bg-amber-950/30 p-2">
                <div className="text-base font-extrabold text-amber-700 dark:text-amber-400 tabular-nums">
                  {bpStats.mat_tin_hieu_count}
                </div>
                <div className="text-[10px] font-bold text-amber-800 dark:text-amber-300">
                  {t('overview.bypassMatTinHieu')}
                </div>
              </div>
            </div>
          )}

          {bpRows.length === 0 ? (
            <EmptyState
              icon={ShieldAlert}
              title={
                lang === 'vi' && bypassSummary?.reason
                  ? bypassSummary.reason
                  : t('overview.bypassEmptyFallback')
              }
            />
          ) : (
            <div className="space-y-1.5 overflow-y-auto max-h-[210px]">
              {bpRows.map((row, idx) => {
                const lvl = getRxLevel(row.suy_hao)
                return (
                  <div
                    key={`${row.so_hd}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-2.5 py-1.5 text-xs"
                  >
                    <span className="font-bold text-blue-700 dark:text-blue-400">
                      {row.so_hd}
                    </span>
                    <div className="flex items-center gap-2">
                      <span
                        className={cn(
                          'tabular-nums text-[11px] font-semibold',
                          lvl === 'bad'
                            ? 'text-red-600'
                            : lvl === 'warn'
                              ? 'text-amber-600'
                              : lvl === 'ok'
                                ? 'text-emerald-600'
                                : 'text-muted-foreground'
                        )}
                      >
                        {row.suy_hao !== null && row.suy_hao !== undefined
                          ? `${row.suy_hao} dBm`
                          : '—'}
                      </span>
                      <StatusBadge variant={getBypassResultVariant(row.ket_qua)}>
                        {formatBypassStatusLabel(row.ket_qua, lang)}
                      </StatusBadge>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      </Animated>

      {/* Hoạt động gần đây */}
      <Animated name="fadeInUp" delayMs={340} durationMs={380}>
        <section className="flex h-full flex-col rounded-2xl border border-border bg-card p-4 shadow-xs">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-extrabold text-foreground">
                {t('overview.recentActivitiesTitle')}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="inline-flex items-center gap-1 text-xs font-bold text-primary hover:underline"
            >
              {t('overview.historyLink')}
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {recentActivities.length === 0 ? (
            <EmptyState icon={Activity} title={t('overview.recentActivitiesEmpty')} />
          ) : (
            <div className="space-y-2 overflow-y-auto max-h-[300px]">
              {recentActivities.map((act, i) => (
                <div
                  key={`${act.type}-${act.timestamp}-${i}`}
                  className="flex items-start justify-between gap-2 rounded-xl border border-border/70 bg-muted/20 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-bold text-foreground truncate">{act.title}</div>
                    <div className="mt-0.5 text-[11px] text-muted-foreground">
                      {act.detail} • {act.timestamp}
                    </div>
                  </div>
                  <StatusBadge variant={act.status === 'error' ? 'danger' : 'success'}>
                    {act.status === 'error' ? t('overview.statusError') : t('overview.statusOk')}
                  </StatusBadge>
                </div>
              ))}
            </div>
          )}
        </section>
      </Animated>
    </div>
  )
}

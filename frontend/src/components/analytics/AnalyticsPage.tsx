import React, { useState } from 'react'
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Building2,
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  FileText,
  Filter,
  Layers,
  LineChart,
  RotateCw,
  Search,
  Unplug,
  UserCheck,
  Users,
  Wifi,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useAnalytics } from '@/hooks/useAnalytics'
import { StatusBadge } from '@/components/common/StatusBadge'
import { FilterBar } from '@/components/common/FilterBar'
import { DataTable } from '@/components/common/DataTable'
import { EmptyState } from '@/components/common/EmptyState'
import { EmployeeContractsDialog } from './EmployeeContractsDialog'
import { useLanguage } from '@/contexts/LanguageContext'
import { formatEmployeeConclusion, formatEmployeeRating } from '@/lib/bypassDisplay'
import type { AnaSortCol } from '@/types/analytics'

const CRITERIA_LABELS_EN: Record<string, string> = {
  c1_wifi: 'Weak Wi-Fi signal (poor Rx/Tx)',
  c2_suy_hao: 'Out-of-spec Rx Power (< -23.5dBm)',
  c3_rot: 'Unstable connection / Frequent disconnects',
  c4_uptime: 'Main device long uptime without reboot',
}

function renderCriteriaIcon(iconName: string) {
  const lower = (iconName || '').toLowerCase()
  if (lower.includes('wifi')) return <Wifi className="h-5 w-5" />
  if (lower.includes('signal') || lower.includes('wave') || lower.includes('chart')) {
    return <Activity className="h-5 w-5" />
  }
  if (lower.includes('plug') || lower.includes('link') || lower.includes('bolt')) {
    return <Unplug className="h-5 w-5" />
  }
  if (lower.includes('clock') || lower.includes('power') || lower.includes('time')) {
    return <Clock className="h-5 w-5" />
  }
  return <AlertTriangle className="h-5 w-5" />
}

function getLevelVariant(level: string): 'danger' | 'warning' | 'info' | 'success' {
  if (level === 'canh_bao') return 'danger'
  if (level === 'luu_y') return 'warning'
  if (level === 'dat') return 'info'
  return 'success'
}

export const AnalyticsPage: React.FC = () => {
  const { lang, t } = useLanguage()
  const ana = useAnalytics()
  const [selectedEmp, setSelectedEmp] = useState<{ nhan_vien: string; branch: string } | null>(
    null
  )
  const d = ana.data
  const criteriaEntries = Object.entries(d?.criteria_summary || {})
  const branches = d?.available_branches || []

  const SortIcon: React.FC<{ col: AnaSortCol }> = ({ col }) => {
    if (ana.sortCol !== col) {
      return <ArrowUpDown className="ml-1 inline h-3 w-3 opacity-45" />
    }
    return ana.sortAsc ? (
      <ArrowUp className="ml-1 inline h-3 w-3 text-primary" />
    ) : (
      <ArrowDown className="ml-1 inline h-3 w-3 text-primary" />
    )
  }

  return (
    <div id="analytics-tab" className="space-y-4">
      {/* HEADER & ACTIONS */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold tracking-tight text-foreground">
            <LineChart className="h-4 w-4 text-primary" />
            {t('analytics.title')}
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            {t('analytics.subtitlePrefix')}{' '}
            <strong>{t('analytics.crit1')}</strong>, <strong>{t('analytics.crit2')}</strong>,{' '}
            <strong>{t('analytics.crit3')}</strong>, <strong>{t('analytics.crit4')}</strong>.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void ana.loadAnalytics()}
            disabled={ana.loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3.5 py-2 text-xs font-bold text-foreground hover:bg-muted transition-colors disabled:opacity-50"
          >
            <RotateCw className={cn('h-3.5 w-3.5', ana.loading && 'animate-spin')} />
            {t('analytics.refreshData')}
          </button>
          <button
            type="button"
            onClick={ana.exportAssessmentExcel}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-emerald-700 transition-colors"
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            {t('analytics.exportExcel')}
          </button>
        </div>
      </div>

      {/* 4 KPI OVERVIEW CARDS */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="flex items-center gap-3.5 rounded-2xl border border-border bg-card p-4 shadow-sm">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-sky-100 text-sky-600 dark:bg-sky-950/50 dark:text-sky-400">
            <FileText className="h-5 w-5" />
          </div>
          <div>
            <div id="anaTotalContracts" className="text-2xl font-extrabold text-foreground tabular-nums">
              {(d?.total_contracts_analyzed ?? 0).toLocaleString(lang === 'en' ? 'en-US' : 'vi-VN')}
            </div>
            <div className="text-xs font-semibold text-muted-foreground">
              {t('analytics.kpiTotalContracts')}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3.5 rounded-2xl border border-border bg-card p-4 shadow-sm">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-violet-100 text-violet-600 dark:bg-violet-950/50 dark:text-violet-400">
            <Users className="h-5 w-5" />
          </div>
          <div>
            <div id="anaTotalEmployees" className="text-2xl font-extrabold text-foreground tabular-nums">
              {(d?.total_employees ?? 0).toLocaleString(lang === 'en' ? 'en-US' : 'vi-VN')}
            </div>
            <div className="text-xs font-semibold text-muted-foreground">
              {t('analytics.kpiTotalEmployees')}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3.5 rounded-2xl border border-border bg-card p-4 shadow-sm">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-red-100 text-red-600 dark:bg-red-950/50 dark:text-red-400">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div>
            <div id="anaTotalViolations" className="text-2xl font-extrabold text-foreground tabular-nums">
              {(d?.total_violations ?? 0).toLocaleString(lang === 'en' ? 'en-US' : 'vi-VN')}
            </div>
            <div className="text-xs font-semibold text-muted-foreground">
              {t('analytics.kpiTotalErrors')}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3.5 rounded-2xl border border-border bg-card p-4 shadow-sm">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-600 dark:bg-emerald-950/50 dark:text-emerald-400">
            <CheckCircle2 className="h-5 w-5" />
          </div>
          <div>
            <div id="anaOverallPassRate" className="text-2xl font-extrabold text-foreground tabular-nums">
              {d?.overall_pass_rate ?? 100}%
            </div>
            <div className="text-xs font-semibold text-muted-foreground">
              {t('analytics.kpiPassRate')}
            </div>
          </div>
        </div>
      </div>

      {/* 4 TIÊU CHÍ CHI TIẾT */}
      <section className="rounded-2xl border border-border bg-card p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Layers className="h-4 w-4 text-primary" />
          <h3 className="text-sm font-extrabold text-foreground">
            {t('analytics.criteriaSectionTitle')}
          </h3>
          <StatusBadge variant="neutral">{t('analytics.criteriaSectionBadge')}</StatusBadge>
        </div>

        {ana.loading && criteriaEntries.length === 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-20 rounded-xl bg-muted/50 animate-pulse" />
            ))}
          </div>
        ) : (
          <div id="criteriaCardsGrid" className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {criteriaEntries.map(([key, c]) => (
              <div
                key={key}
                style={{ borderLeftColor: c.color }}
                className="flex items-center justify-between gap-3 rounded-xl border border-border border-l-4 bg-card p-3.5 shadow-xs"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div
                    style={{ backgroundColor: c.bg, color: c.color }}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                  >
                    {renderCriteriaIcon(c.icon)}
                  </div>
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-foreground break-words">
                      {lang === 'en' ? CRITERIA_LABELS_EN[key] || c.label : c.label}
                    </div>
                    <div className="mt-0.5 text-[11px] text-muted-foreground">
                      {t('analytics.ratioPrefix')}{' '}
                      <strong style={{ color: c.color }} className="font-bold tabular-nums">
                        {c.pct}%
                      </strong>{' '}
                      {t('analytics.ratioSuffix')}
                    </div>
                  </div>
                </div>
                <div
                  style={{ color: c.color }}
                  className="text-xl font-extrabold tabular-nums shrink-0"
                >
                  {c.count}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* BẢNG ĐÁNH GIÁ NHÂN SỰ */}
      <section className="rounded-2xl border border-border bg-card p-4 shadow-sm space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <UserCheck className="h-4 w-4 text-primary" />
            <h3 className="text-sm font-extrabold text-foreground">
              {t('analytics.tableTitle')}
            </h3>
            <StatusBadge variant="success" id="anaFilterCountBadge">
              {t('analytics.employeeCount', { count: ana.filteredAndSorted.length })}
            </StatusBadge>
          </div>

          <FilterBar className="p-2">
            <div className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-background p-0.5">
              {(
                [
                  { id: 'today', label: t('common.today') },
                  { id: '7d', label: t('common.days7') },
                  { id: '30d', label: t('common.days30') },
                  { id: 'all', label: t('overview.rangeAll') },
                  { id: 'custom', label: t('common.custom') },
                ] as const
              ).map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => ana.handleRangeChange(r.id)}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-xs font-bold transition-colors',
                    ana.range === r.id
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  {r.label}
                </button>
              ))}
            </div>

            {ana.range === 'custom' && (
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-bold text-muted-foreground">
                  {t('overview.dateFrom')}
                </span>
                <input
                  type="date"
                  id="anaDateFrom"
                  value={ana.dateFrom}
                  onChange={(e) => ana.handleDateFromChange(e.target.value)}
                  className="h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground focus:border-primary focus:outline-none"
                />
                <span className="text-xs font-bold text-muted-foreground">
                  {t('overview.dateTo')}
                </span>
                <input
                  type="date"
                  id="anaDateTo"
                  value={ana.dateTo}
                  onChange={(e) => ana.handleDateToChange(e.target.value)}
                  className="h-8 rounded-lg border border-border bg-background px-2 text-xs text-foreground focus:border-primary focus:outline-none"
                />
              </div>
            )}

            <div className="flex items-center gap-1.5">
              <Building2 className="h-3.5 w-3.5 text-muted-foreground" />
              <select
                id="anaBranchFilterSelect"
                value={ana.selectedBranch}
                onChange={(e) => ana.handleBranchChange(e.target.value)}
                className="h-8 min-w-[160px] rounded-lg border border-border bg-background px-2 text-xs font-bold text-foreground focus:border-primary focus:outline-none"
              >
                <option value="">{t('analytics.allBranchesOpt')}</option>
                {branches.map((b) => (
                  <option key={b} value={b}>
                    🏢 {b}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-1.5">
              <Filter className="h-3.5 w-3.5 text-muted-foreground" />
              <select
                id="anaRatingFilterSelect"
                value={ana.ratingFilter}
                onChange={(e) => ana.setRatingFilter(e.target.value)}
                className="h-8 rounded-lg border border-border bg-background px-2 text-xs font-bold text-foreground focus:border-primary focus:outline-none"
              >
                <option value="">{t('analytics.allRatingsOpt')}</option>
                <option value="canh_bao">{t('analytics.ratingHigh')}</option>
                <option value="luu_y">{t('analytics.ratingWarn')}</option>
                <option value="dat">{t('analytics.ratingPass')}</option>
                <option value="tot">{t('analytics.ratingGreat')}</option>
              </select>
            </div>

            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                id="anaSearchNvInput"
                value={ana.searchNv}
                onChange={(e) => ana.setSearchNv(e.target.value)}
                placeholder={t('analytics.searchPlaceholder')}
                className="h-8 w-44 rounded-lg border border-border bg-background pl-8 pr-2.5 text-xs focus:border-primary focus:outline-none"
              />
            </div>
          </FilterBar>
        </div>

        {ana.loading ? (
          <div className="space-y-2">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="h-10 rounded-lg bg-muted/50 animate-pulse" />
            ))}
          </div>
        ) : ana.filteredAndSorted.length === 0 ? (
          <EmptyState
            icon={Users}
            title={t('analytics.emptyTitle')}
            description={t('analytics.emptyDesc')}
          />
        ) : (
          <DataTable
            maxHeightClass="max-h-[650px]"
            className="overflow-x-hidden"
            tableClassName="table-fixed"
            headers={
              <tr>
                <th className="w-9 px-2 py-2.5 text-center">#</th>
                <th
                  onClick={() => ana.handleSort('branch')}
                  className="w-[88px] cursor-pointer px-2 py-2.5 select-none hover:text-foreground"
                >
                  {t('analytics.colBranch')}
                  <SortIcon col="branch" />
                </th>
                <th
                  onClick={() => ana.handleSort('nhan_vien')}
                  className="w-[130px] cursor-pointer px-2 py-2.5 select-none hover:text-foreground"
                >
                  {t('analytics.colEmployee')}
                  <SortIcon col="nhan_vien" />
                </th>
                <th
                  onClick={() => ana.handleSort('total_contracts')}
                  className="w-[74px] cursor-pointer px-2 py-2.5 text-center select-none hover:text-foreground"
                >
                  {t('analytics.colTotalContracts')}
                  <SortIcon col="total_contracts" />
                </th>
                <th
                  onClick={() => ana.handleSort('c1_wifi')}
                  className="w-[80px] cursor-pointer px-2 py-2.5 text-center text-violet-600 select-none"
                >
                  {t('analytics.colWifi')}
                  <SortIcon col="c1_wifi" />
                </th>
                <th
                  onClick={() => ana.handleSort('c2_suy_hao')}
                  className="w-[84px] cursor-pointer px-2 py-2.5 text-center text-red-600 select-none"
                >
                  {t('analytics.colSuyHao')}
                  <SortIcon col="c2_suy_hao" />
                </th>
                <th
                  onClick={() => ana.handleSort('c3_rot')}
                  className="w-[78px] cursor-pointer px-2 py-2.5 text-center text-amber-600 select-none"
                >
                  {t('analytics.colRotKn')}
                  <SortIcon col="c3_rot" />
                </th>
                <th
                  onClick={() => ana.handleSort('c4_uptime')}
                  className="w-[82px] cursor-pointer px-2 py-2.5 text-center text-sky-600 select-none"
                >
                  {t('analytics.colTatMo')}
                  <SortIcon col="c4_uptime" />
                </th>
                <th
                  onClick={() => ana.handleSort('total_violations')}
                  className="w-[80px] cursor-pointer px-2 py-2.5 text-center select-none hover:text-foreground"
                >
                  {t('analytics.colWarnings')}
                  <SortIcon col="total_violations" />
                </th>
                <th
                  onClick={() => ana.handleSort('violation_rate')}
                  className="w-[82px] cursor-pointer px-2 py-2.5 text-center select-none hover:text-foreground"
                >
                  {t('analytics.colErrorRate')}
                  <SortIcon col="violation_rate" />
                </th>
                <th className="px-2 py-2.5">{t('analytics.colConclusion')}</th>
              </tr>
            }
          >
            {ana.filteredAndSorted.map((r, i) => {
              const rateVariant =
                r.violation_rate > 40 ? 'danger' : r.violation_rate > 20 ? 'warning' : 'success'
              return (
                <tr
                  key={`${r.branch}-${r.nhan_vien}-${i}`}
                  onClick={() => setSelectedEmp({ nhan_vien: r.nhan_vien, branch: r.branch })}
                  title={t('analytics.rowClickTitle')}
                  className="cursor-pointer hover:bg-muted/50 transition-colors align-top"
                >
                  <td className="px-2 py-2.5 text-center font-semibold text-muted-foreground tabular-nums">
                    {i + 1}
                  </td>
                  <td className="px-2 py-2.5">
                    <StatusBadge variant="success">🏢 {r.branch}</StatusBadge>
                  </td>
                  <td className="px-2 py-2.5 font-extrabold text-blue-700 dark:text-blue-400 break-words hover:underline">
                    {r.nhan_vien}
                  </td>
                  <td className="px-2 py-2.5 text-center font-bold tabular-nums">
                    {r.total_contracts}
                  </td>
                  <td
                    className={cn(
                      'px-2 py-2.5 text-center tabular-nums',
                      r.c1_wifi > 0 ? 'font-bold text-violet-600' : 'text-muted-foreground'
                    )}
                  >
                    {r.c1_wifi}
                  </td>
                  <td
                    className={cn(
                      'px-2 py-2.5 text-center tabular-nums',
                      r.c2_suy_hao > 0 ? 'font-bold text-red-600' : 'text-muted-foreground'
                    )}
                  >
                    {r.c2_suy_hao}
                  </td>
                  <td
                    className={cn(
                      'px-2 py-2.5 text-center tabular-nums',
                      r.c3_rot > 0 ? 'font-bold text-amber-600' : 'text-muted-foreground'
                    )}
                  >
                    {r.c3_rot}
                  </td>
                  <td
                    className={cn(
                      'px-2 py-2.5 text-center tabular-nums',
                      r.c4_uptime > 0 ? 'font-bold text-sky-600' : 'text-muted-foreground'
                    )}
                  >
                    {r.c4_uptime}
                  </td>
                  <td
                    className={cn(
                      'px-2 py-2.5 text-center text-sm font-extrabold tabular-nums',
                      r.total_violations > 0 ? 'text-red-700 dark:text-red-400' : 'text-muted-foreground'
                    )}
                  >
                    {r.total_violations}
                  </td>
                  <td className="px-2 py-2.5 text-center">
                    <StatusBadge variant={rateVariant}>{r.violation_rate}%</StatusBadge>
                  </td>
                  <td className="px-2 py-2.5 whitespace-normal break-words">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge variant={getLevelVariant(r.level)}>
                        {formatEmployeeRating(r.level, r.rating, lang)}
                      </StatusBadge>
                      <span className="text-xs leading-snug text-muted-foreground">
                        {formatEmployeeConclusion(r.conclusion, lang)}
                      </span>
                    </div>
                  </td>
                </tr>
              )
            })}
          </DataTable>
        )}
      </section>

      <EmployeeContractsDialog
        employee={selectedEmp}
        dateFrom={ana.dateFrom}
        dateTo={ana.dateTo}
        onClose={() => setSelectedEmp(null)}
      />
    </div>
  )
}

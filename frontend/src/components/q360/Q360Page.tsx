import React, { useState } from 'react'
import { Calendar, Search, UserCheck, FileText, Filter, Crosshair, Eye, AlertTriangle } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'
import { BHV_PAGE_SIZE, useQ360 } from '@/hooks/useQ360'
import { FilterBar } from '@/components/common/FilterBar'
import { DataTable } from '@/components/common/DataTable'
import { EmptyState } from '@/components/common/EmptyState'
import { Q360AutoBar } from './Q360AutoBar'
import { BhvOverallBadge, Q360DetailDialog } from './Q360DetailDialog'
import type { BhvItem, BhvPreset } from '@/types/q360'

export const Q360Page: React.FC = () => {
  const { t } = useLanguage()
  const q360 = useQ360()
  const [selectedItem, setSelectedItem] = useState<BhvItem | null>(null)

  const presets: Array<{ id: BhvPreset; label: string }> = [
    { id: 'this_month', label: t('q360.presetThisMonth') },
    { id: 'last_month', label: t('q360.presetLastMonth') },
    { id: '7days', label: t('q360.preset7Days') },
    { id: '30days', label: t('q360.preset30Days') },
    { id: 'all', label: t('q360.presetAll') },
    { id: 'custom', label: t('q360.presetCustom') },
  ]

  const readyAll = q360.allItems.filter((x) => x.overall !== 'chua_doi_chieu')
  const pendingAll = q360.allItems.filter((x) => x.overall === 'chua_doi_chieu')

  const stats = {
    total: readyAll.length,
    rat_tot: readyAll.filter((x) => x.overall === 'rat_tot').length,
    dat: readyAll.filter((x) => x.overall === 'dat').length,
    canh_bao: readyAll.filter((x) => x.overall === 'canh_bao').length,
    chua_dat: readyAll.filter((x) => x.overall === 'chua_dat').length,
    khan_cap: readyAll.filter((x) => x.overall === 'khan_cap').length,
    chua_doi_chieu: pendingAll.length,
  }

  let filtered = q360.viewMode === 'pending' ? pendingAll : readyAll
  if (q360.viewMode === 'ready' && q360.filterResult) {
    filtered = readyAll.filter((x) => x.overall === q360.filterResult)
  }

  const total = filtered.length
  const totalPages = Math.max(1, Math.ceil(total / BHV_PAGE_SIZE))
  const safePage = Math.min(Math.max(1, q360.currentPage), totalPages)
  const startIdx = (safePage - 1) * BHV_PAGE_SIZE
  const pageItems = filtered.slice(startIdx, startIdx + BHV_PAGE_SIZE)

  // Tính danh sách trang theo logic maxShow = 5 bản cũ
  const maxShow = 5
  let startP = Math.max(1, safePage - Math.floor(maxShow / 2))
  const endP = Math.min(totalPages, startP + maxShow - 1)
  if (endP - startP < maxShow - 1) startP = Math.max(1, endP - maxShow + 1)
  const pageNums: number[] = []
  for (let p = startP; p <= endP; p++) pageNums.push(p)

  const statPills = [
    { key: '', label: t('q360.statTotal'), val: stats.total, border: 'border-l-violet-600', text: 'text-violet-600' },
    { key: 'rat_tot', label: t('q360.statRatTot'), val: stats.rat_tot, border: 'border-l-emerald-600', text: 'text-emerald-600' },
    { key: 'dat', label: t('q360.statDat'), val: stats.dat, border: 'border-l-blue-600', text: 'text-blue-600' },
    { key: 'canh_bao', label: t('q360.statCanhBao'), val: stats.canh_bao, border: 'border-l-amber-500', text: 'text-amber-500' },
    { key: 'chua_dat', label: t('q360.statChuaDat'), val: stats.chua_dat, border: 'border-l-orange-600', text: 'text-orange-600' },
    { key: 'khan_cap', label: t('q360.statKhanCap'), val: stats.khan_cap, border: 'border-l-red-600', text: 'text-red-600' },
  ]

  const renderMetricCell = (item: BhvItem, key: string) => {
    const c = item.criteria?.[key]
    if (!c) {
      return (
        <span className="text-[11.5px] font-medium text-violet-600 dark:text-violet-400">
          {t('q360.pendingCell')}
        </span>
      )
    }
    return (
      <div className="text-xs leading-snug">
        <div
          className={cn(
            'font-bold',
            c.pass ? 'text-[#15803d] dark:text-emerald-400' : 'text-[#b91c1c] dark:text-red-400'
          )}
        >
          {c.pass ? '✓' : '✗'} {String(c.label || '').replace(/\bTB\b/g, 'thiết bị')}
        </div>
        {c.detail && (
          <div className="mt-0.5 max-w-[220px] break-words text-[11px] text-muted-foreground">
            {c.detail}
          </div>
        )}
      </div>
    )
  }

  return (
    <div id="behavior-tab" className="space-y-3.5">
      {/* 1. Thanh Auto 1 dòng */}
      <Q360AutoBar
        autoState={q360.autoState}
        eligiblePreview={q360.eligiblePreview}
        cfgEnabled={q360.cfgEnabled}
        cfgRunTime={q360.cfgRunTime}
        cfgMode={q360.cfgMode}
        cfgDateFrom={q360.cfgDateFrom}
        cfgDateTo={q360.cfgDateTo}
        actionBusy={q360.actionBusy}
        onFieldFocus={q360.setFieldFocus}
        onChangeEnabled={q360.setCfgEnabled}
        onChangeRunTime={q360.setCfgRunTime}
        onChangeMode={q360.setCfgMode}
        onChangeDateFrom={q360.setCfgDateFrom}
        onChangeDateTo={q360.setCfgDateTo}
        onSaveConfig={q360.saveQ360AutoConfig}
        onClearDateRange={q360.clearQ360DateRange}
        onRunNow={q360.runQ360Now}
        onStopNow={q360.stopQ360Now}
      />

      {/* 2. Thanh lọc */}
      <FilterBar className="border-violet-200 dark:border-violet-800 bg-card shadow-xs flex-col items-stretch gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-xs font-bold text-violet-800 dark:text-violet-300 mr-1">
            <Calendar className="h-3.5 w-3.5" />
            {t('q360.timeLabel')}
          </span>
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              data-bhv-preset={p.id}
              onClick={() => q360.setBhvPreset(p.id)}
              className={cn(
                'rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors',
                q360.preset === p.id
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
              )}
            >
              {p.label}
            </button>
          ))}
          <span id="bhvDateRangeHint" className="ml-1 text-xs text-muted-foreground tabular-nums">
            {q360.dateRangeHint}
          </span>
        </div>

        <div className="flex flex-wrap items-end gap-2.5">
          {q360.preset === 'custom' && (
            <div id="bhvCustomDateWrap" className="flex items-end gap-2">
              <div>
                <label className="block text-[11px] font-bold text-muted-foreground mb-1">
                  {t('q360.fromDate')}
                </label>
                <input
                  type="date"
                  id="bhvDateFrom"
                  value={q360.dateFrom}
                  onChange={(e) => q360.setDateFrom(e.target.value)}
                  className="h-8 rounded-lg border border-border bg-background px-2 text-xs tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-muted-foreground mb-1">
                  {t('q360.toDate')}
                </label>
                <input
                  type="date"
                  id="bhvDateTo"
                  value={q360.dateTo}
                  onChange={(e) => q360.setDateTo(e.target.value)}
                  className="h-8 rounded-lg border border-border bg-background px-2 text-xs tabular-nums"
                />
              </div>
            </div>
          )}

          <div className="flex-1 min-w-[160px]">
            <label className="flex items-center gap-1 text-[11px] font-bold text-muted-foreground mb-1">
              <UserCheck className="h-3 w-3" />
              {t('q360.employeeLabel')}
            </label>
            <input
              type="text"
              id="bhvEmployee"
              value={q360.employee}
              onChange={(e) => q360.setEmployee(e.target.value)}
              placeholder={t('q360.empPlaceholder')}
              className="h-8 w-full rounded-lg border border-border bg-background px-2.5 text-xs uppercase focus:border-primary focus:outline-none"
            />
          </div>

          <div className="flex-1 min-w-[150px]">
            <label className="flex items-center gap-1 text-[11px] font-bold text-muted-foreground mb-1">
              <FileText className="h-3 w-3" />
              {t('q360.soHdLabel')}
            </label>
            <input
              type="text"
              id="bhvSoHD"
              value={q360.soHd}
              onChange={(e) => q360.setSoHd(e.target.value)}
              placeholder={t('q360.soHdPlaceholder')}
              className="h-8 w-full rounded-lg border border-border bg-background px-2.5 text-xs uppercase focus:border-primary focus:outline-none"
            />
          </div>

          <div className="flex-1 min-w-[160px]">
            <label className="flex items-center gap-1 text-[11px] font-bold text-muted-foreground mb-1">
              <Filter className="h-3 w-3" />
              {t('q360.resultLabel')}
            </label>
            <select
              id="bhvFilterResult"
              value={q360.filterResult}
              onChange={(e) => q360.onBhvFilterResultChange(e.target.value)}
              className="h-8 w-full rounded-lg border border-border bg-background px-2 text-xs font-medium"
            >
              <option value="">{t('q360.allResultsOpt')}</option>
              <option value="rat_tot">{t('q360.optRatTot')}</option>
              <option value="dat">{t('q360.optDat')}</option>
              <option value="canh_bao">{t('q360.optCanhBao')}</option>
              <option value="chua_dat">{t('q360.optChuaDat')}</option>
              <option value="khan_cap">{t('q360.optKhanCap')}</option>
              <option value="chua_doi_chieu">{t('q360.optChuaDoiChieu')}</option>
            </select>
          </div>

          <button
            type="button"
            onClick={() => void q360.loadBehaviorAnalysis(1)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-4 text-xs font-bold text-primary-foreground hover:bg-primary/90 transition-colors"
          >
            <Search className="h-3.5 w-3.5" />
            {t('q360.analyzeBtn')}
          </button>
        </div>
      </FilterBar>

      {/* 3. 6 thẻ thống kê gọn 1 hàng */}
      <div
        id="bhvStatsRow"
        className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2"
      >
        {statPills.map((p) => {
          const active = q360.viewMode === 'ready' && q360.filterResult === p.key
          return (
            <button
              key={p.label}
              type="button"
              data-bhv-stat={p.key}
              onClick={() => q360.filterBhvByResult(p.key)}
              className={cn(
                'bhv-stat-pill flex items-center justify-between rounded-xl border border-border border-l-4 bg-card px-3 py-2 text-left transition-all hover:shadow-xs',
                p.border,
                active && 'ring-2 ring-violet-500 bg-violet-50/70 dark:bg-violet-950/40'
              )}
            >
              <span className="text-xs font-bold text-muted-foreground">{p.label}</span>
              <strong className={cn('text-lg font-extrabold tabular-nums', p.text)}>
                {p.val}
              </strong>
            </button>
          )
        })}
      </div>

      {/* Thông báo nếu dữ liệu vượt quá giới hạn 30 trang (3.000 dòng) */}
      {q360.truncatedAtLimit && (
        <div className="flex items-center gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-semibold text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {t('q360.truncatedWarn')}
        </div>
      )}

      {/* 4. Bảng Kết Quả 360 Quality */}
      <section
        id="bhvResultCard"
        className="rounded-2xl border border-border bg-card shadow-sm overflow-hidden"
      >
        <div className="flex flex-wrap items-center gap-2.5 border-b border-border px-4 py-3">
          <Crosshair className="h-4 w-4 text-violet-600" />
          <h2 className="text-sm font-extrabold text-foreground">{t('q360.tableTitle')}</h2>
          <span
            id="bhvResultCount"
            className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-bold text-muted-foreground tabular-nums"
          >
            {t('q360.resultCount', { count: total })}
          </span>

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              id="bhvModeReadyBtn"
              onClick={() => q360.setBhvViewMode('ready')}
              className={cn(
                'rounded-lg border px-2.5 py-1 text-xs font-bold tabular-nums transition-colors',
                q360.viewMode === 'ready'
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-background text-muted-foreground hover:bg-muted'
              )}
            >
              {t('q360.modeReadyBtn')} (<span id="bhvReadyCount">{stats.total}</span>)
            </button>
            <button
              type="button"
              id="bhvModePendingBtn"
              onClick={() => q360.setBhvViewMode('pending')}
              className={cn(
                'rounded-lg border px-2.5 py-1 text-xs font-bold tabular-nums transition-colors',
                q360.viewMode === 'pending'
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-background text-muted-foreground hover:bg-muted'
              )}
            >
              {t('q360.modePendingBtn')} (<span id="bhvStatChua">{stats.chua_doi_chieu}</span>)
            </button>
          </div>
        </div>

        <div className="p-0">
          {q360.loadingTable ? (
            <div className="space-y-2 p-4">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-11 rounded-lg bg-muted/50 animate-pulse" />
              ))}
            </div>
          ) : pageItems.length === 0 ? (
            <div className="p-4">
              <EmptyState title={t('q360.emptyResults')} />
            </div>
          ) : (
            <DataTable
              maxHeightClass="max-h-[580px]"
              className="rounded-none border-0"
              headers={
                <tr>
                  <th className="px-3 py-2.5 w-10">#</th>
                  <th className="px-3 py-2.5 min-w-[100px]">{t('q360.colShd')}</th>
                  <th className="px-3 py-2.5 min-w-[120px]">{t('q360.colEmployee')}</th>
                  <th className="px-3 py-2.5 min-w-[140px]">
                    {t('q360.colSuyHao')}
                    <div className="text-[10px] font-normal text-muted-foreground">
                      {t('q360.colSuyHaoSub')}
                    </div>
                  </th>
                  <th className="px-3 py-2.5 min-w-[140px]">
                    {t('q360.colWifiKem')}
                    <div className="text-[10px] font-normal text-muted-foreground">
                      {t('q360.colWifiKemSub')}
                    </div>
                  </th>
                  <th className="px-3 py-2.5 min-w-[140px]">
                    {t('q360.colKetNoi')}
                    <div className="text-[10px] font-normal text-muted-foreground">
                      {t('q360.colKetNoiSub')}
                    </div>
                  </th>
                  <th className="px-3 py-2.5 min-w-[120px]">{t('q360.colMoHinh')}</th>
                  <th className="px-3 py-2.5 min-w-[110px]">{t('q360.colResult')}</th>
                  <th className="px-3 py-2.5 w-16 text-center">{t('q360.colDetail')}</th>
                </tr>
              }
            >
              {pageItems.map((item, idx) => (
                <tr
                  key={item.so_hd}
                  onClick={() => setSelectedItem(item)}
                  title={t('q360.rowClickTitle')}
                  className="cursor-pointer hover:bg-muted/40 transition-colors"
                >
                  <td className="px-3 py-2.5 text-muted-foreground tabular-nums">
                    {startIdx + idx + 1}
                  </td>
                  <td className="px-3 py-2.5 font-extrabold text-primary whitespace-nowrap">
                    {item.so_hd}
                  </td>
                  <td className="px-3 py-2.5 text-foreground/90 whitespace-nowrap">
                    {item.nhan_vien}
                  </td>
                  <td className="px-3 py-2.5">{renderMetricCell(item, 'suy_hao')}</td>
                  <td className="px-3 py-2.5">{renderMetricCell(item, 'wifi_kem')}</td>
                  <td className="px-3 py-2.5">{renderMetricCell(item, 'ket_noi')}</td>
                  <td className="px-3 py-2.5">{renderMetricCell(item, 'mo_hinh')}</td>
                  <td className="px-3 py-2.5">
                    <BhvOverallBadge overall={item.overall} score={item.score} />
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation()
                        setSelectedItem(item)
                      }}
                      aria-label={t('q360.viewDetailAria', { shd: item.so_hd })}
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-muted hover:bg-primary/15 hover:text-primary transition-colors"
                    >
                      <Eye className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
            </DataTable>
          )}

          {/* Pagination (20 dòng/trang, maxShow = 5) */}
          {totalPages > 1 && (
            <div
              id="bhvPagination"
              className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2.5 text-xs text-muted-foreground tabular-nums"
            >
              <div id="bhvPageInfo">
                {t('q360.pageInfo', { page: safePage, totalPages, total })}
              </div>
              <div id="bhvPageButtons" className="flex flex-wrap items-center gap-1.5">
                {safePage > 1 && (
                  <button
                    type="button"
                    onClick={() => q360.setCurrentPage(safePage - 1)}
                    className="rounded-lg border border-border bg-background px-2.5 py-1 font-semibold hover:bg-muted"
                  >
                    {t('q360.prevPage')}
                  </button>
                )}
                {pageNums.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => q360.setCurrentPage(p)}
                    className={cn(
                      'rounded-lg border px-2.5 py-1 font-bold',
                      p === safePage
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-background hover:bg-muted'
                    )}
                  >
                    {p}
                  </button>
                ))}
                {safePage < totalPages && (
                  <button
                    type="button"
                    onClick={() => q360.setCurrentPage(safePage + 1)}
                    className="rounded-lg border border-border bg-background px-2.5 py-1 font-semibold hover:bg-muted"
                  >
                    {t('q360.nextPage')}
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* Modal chi tiết 360 Quality */}
      <Q360DetailDialog item={selectedItem} onClose={() => setSelectedItem(null)} />
    </div>
  )
}

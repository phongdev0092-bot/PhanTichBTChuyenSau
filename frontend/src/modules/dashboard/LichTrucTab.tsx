import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Calendar,
  Download,
  RefreshCw,
  Search,
  Settings,
  Users,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useBranch } from '@/contexts/BranchContext'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  exportRowsToCsv,
  fetchLichTrucDashboard,
  saveLichTrucThresholds,
} from './api'
import type {
  LichTrucDashboardData,
  LichTrucThresholds,
} from './types'

type SortField =
  | 'block'
  | 'doiTruong'
  | 'slActive'
  | 'totTK'
  | 'totBT'
  | 'totAll'
  | 'ca1Ngay0'
  | 'tiLeTruc'
  | 'tonPerNs'
  | 'tonDuKien'
  | 'ca1Ngay1'
  | 'tonDuKien1'
  | 'ca1Ngay2'
  | 'tonDuKien2'

function getTodayIsoLocal(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function numericSortValue(val: number | string): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0
  if (val === '∞') return Number.MAX_SAFE_INTEGER
  const parsed = Number(val)
  return Number.isFinite(parsed) ? parsed : 0
}

const LichTrucTab: React.FC = () => {
  const { currentSelectedBranch } = useBranch()
  const activeBranch = currentSelectedBranch || 'SG01'

  const [ltDate, setLtDate] = useState<string>(getTodayIsoLocal)
  const [doiTruong, setDoiTruong] = useState<string>('__ALL__')
  const [offStaffSearch, setOffStaffSearch] = useState<string>('')
  const [loading, setLoading] = useState<boolean>(false)
  const [error, setError] = useState<string>('')
  const [data, setData] = useState<LichTrucDashboardData | null>(null)

  const [thresholds, setThresholds] = useState<LichTrucThresholds>({
    tiLeTrucMin: 50,
    tonPerNsMax: 5,
  })
  const [thresholdModalOpen, setThresholdModalOpen] = useState<boolean>(false)
  const [tempTiLeMin, setTempTiLeMin] = useState<string>('50')
  const [tempTonMax, setTempTonMax] = useState<string>('5')
  const [savingThreshold, setSavingThreshold] = useState<boolean>(false)

  const [sortField, setSortField] = useState<SortField>('block')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')

  const loadData = useCallback(
    async (targetDate: string, force = false) => {
      setLoading(true)
      setError('')
      try {
        const res = await fetchLichTrucDashboard(targetDate, activeBranch, force)
        setData(res)
        if (res.thresholds) {
          setThresholds(res.thresholds)
          setTempTiLeMin(String(res.thresholds.tiLeTrucMin))
          setTempTonMax(String(res.thresholds.tonPerNsMax))
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Lỗi tải dữ liệu Lịch Trực'
        setError(msg)
        toast.error(msg)
      } finally {
        setLoading(false)
      }
    },
    [activeBranch]
  )

  useEffect(() => {
    void loadData(ltDate, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBranch])

  const teamLeadOptions = useMemo(() => {
    if (!data) return []
    if (Array.isArray(data.teamLeads) && data.teamLeads.length > 0) {
      return data.teamLeads
    }
    const set = new Set<string>()
    data.summaryTable?.forEach((r) => {
      if (r.doiTruong) set.add(r.doiTruong)
    })
    return Array.from(set).sort()
  }, [data])

  const filteredSummary = useMemo(() => {
    const rows = (data?.summaryTable || []).filter(
      (r) => doiTruong === '__ALL__' || r.doiTruong === doiTruong
    )
    const dir = sortDir === 'asc' ? 1 : -1
    return [...rows].sort((a, b) => {
      if (sortField === 'block' || sortField === 'doiTruong') {
        return a[sortField].localeCompare(b[sortField], 'vi') * dir
      }
      const va = numericSortValue(a[sortField])
      const vb = numericSortValue(b[sortField])
      if (va === vb) return a.block.localeCompare(b.block, 'vi')
      return (va - vb) * dir
    })
  }, [data, doiTruong, sortField, sortDir])

  const filteredOffStaff = useMemo(() => {
    const q = offStaffSearch.trim().toLowerCase()
    return (data?.offStaffList || [])
      .filter((s) => doiTruong === '__ALL__' || s.doiTruong === doiTruong)
      .filter((s) => {
        if (!q) return true
        return (
          (s.code || '').toLowerCase().includes(q) ||
          (s.name || '').toLowerCase().includes(q) ||
          (s.mail || '').toLowerCase().includes(q) ||
          (s.block || '').toLowerCase().includes(q) ||
          (s.doiTruong || '').toLowerCase().includes(q)
        )
      })
  }, [data, doiTruong, offStaffSearch])

  const kpiSummary = useMemo(() => {
    const ca1Total = filteredSummary.reduce((acc, r) => acc + (r.ca1Ngay0 || 0), 0)
    const activeTotal = filteredSummary.reduce((acc, r) => acc + (r.slActive || 0), 0)
    const tonTotal = filteredSummary.reduce(
      (acc, r) => acc + (r.totTK || 0) + (r.totBT || 0),
      0
    )
    const offByLead = (data?.offStaffList || []).filter(
      (s) => doiTruong === '__ALL__' || s.doiTruong === doiTruong
    ).length
    return { ca1Total, activeTotal, tonTotal, offByLead }
  }, [filteredSummary, data, doiTruong])

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortField(field)
      setSortDir(field === 'block' || field === 'doiTruong' ? 'asc' : 'desc')
    }
  }

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) {
      return <ArrowUpDown className="ml-1 inline h-3 w-3 opacity-40" />
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="ml-1 inline h-3 w-3 text-primary" />
    ) : (
      <ArrowDown className="ml-1 inline h-3 w-3 text-primary" />
    )
  }

  const handleSaveThresholds = async () => {
    setSavingThreshold(true)
    try {
      const saved = await saveLichTrucThresholds({
        tiLeTrucMin: Number(tempTiLeMin) || 50,
        tonPerNsMax: Number(tempTonMax) || 5,
      })
      setThresholds(saved)
      setThresholdModalOpen(false)
      toast.success('Đã lưu ngưỡng cảnh báo màu')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Lưu ngưỡng thất bại')
    } finally {
      setSavingThreshold(false)
    }
  }

  const handleExportOffCsv = () => {
    if (filteredOffStaff.length === 0) {
      toast.warning('Không có dữ liệu nhân sự Ca O để xuất!')
      return
    }
    exportRowsToCsv(
      ['STT', 'Mã NV', 'Họ Tên', 'Email', 'Block', 'Đội Trưởng', 'Đối Tác', 'Ca Trực', 'Trạng Thái'],
      filteredOffStaff.map((s, idx) => [
        idx + 1,
        s.code,
        s.name,
        s.mail,
        s.block,
        s.doiTruong,
        s.partner,
        s.caTruc,
        s.status,
      ]),
      `DS_Nhan_Su_Ca_O_${ltDate || getTodayIsoLocal()}.csv`
    )
    toast.success(`Đã xuất ${filteredOffStaff.length} nhân sự Ca O ra CSV`)
  }

  return (
    <div className="space-y-4">
      {/* TOOLBAR TRA CỨU & BỘ LỌC */}
      <div className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12 lg:items-end">
          <div className="lg:col-span-3">
            <label className="mb-1 block text-xs font-bold text-foreground">
              Ngày tra cứu
            </label>
            <div className="relative">
              <Input
                type="date"
                value={ltDate}
                onChange={(e) => setLtDate(e.target.value)}
                className="h-9 rounded-lg text-xs"
              />
            </div>
          </div>

          <div className="flex gap-2 sm:col-span-1 lg:col-span-4">
            <Button
              size="sm"
              className="h-9 flex-1 gap-1.5 font-bold"
              onClick={() => void loadData(ltDate, false)}
              disabled={loading}
            >
              <Search className="h-3.5 w-3.5" />
              Tra cứu
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-9 gap-1.5 font-bold"
              onClick={() => {
                const today = getTodayIsoLocal()
                setLtDate(today)
                void loadData(today, false)
              }}
              disabled={loading}
            >
              <Calendar className="h-3.5 w-3.5" />
              Hôm nay
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-9 gap-1.5 font-bold text-sky-700 hover:text-sky-800 dark:text-sky-400"
              onClick={() => void loadData(ltDate, true)}
              disabled={loading}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
              Làm mới
            </Button>
          </div>

          <div className="lg:col-span-3">
            <label className="mb-1 block text-xs font-bold text-foreground">
              Lọc Theo Đội Trưởng
            </label>
            <select
              value={doiTruong}
              onChange={(e) => setDoiTruong(e.target.value)}
              className="flex h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="__ALL__">-- Tất cả Đội Trưởng --</option>
              {teamLeadOptions.map((tl) => (
                <option key={tl} value={tl}>
                  {tl}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2">
            <Button
              size="sm"
              variant="outline"
              className="h-9 w-full gap-1.5 font-bold"
              onClick={() => {
                setTempTiLeMin(String(thresholds.tiLeTrucMin))
                setTempTonMax(String(thresholds.tonPerNsMax))
                setThresholdModalOpen(true)
              }}
            >
              <Settings className="h-3.5 w-3.5" />
              Ngưỡng màu
            </Button>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-destructive">
          {error}
        </div>
      )}

      {/* 4 THẺ KPI SUMMARY */}
      {data && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-blue-200 border-l-4 border-l-blue-600 bg-card p-3.5 dark:border-blue-900/60 dark:border-l-blue-500">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-blue-600 dark:text-blue-400">
              NS ĐI LÀM - {data.date0}
            </p>
            <p className="mt-1 text-3xl font-extrabold tabular-nums text-blue-600 dark:text-blue-400">
              {kpiSummary.ca1Total}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Tổng CA1 {doiTruong !== '__ALL__' ? `(${doiTruong})` : `chi nhánh ${activeBranch}`} ngày tra cứu
            </p>
          </div>

          <div className="rounded-xl border border-teal-200 border-l-4 border-l-teal-600 bg-card p-3.5 dark:border-teal-900/60 dark:border-l-teal-500">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-teal-700 dark:text-teal-400">
              TỔNG NS ACTIVE
            </p>
            <p className="mt-1 text-3xl font-extrabold tabular-nums text-teal-700 dark:text-teal-400">
              {kpiSummary.activeTotal}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Theo Sheet Nhân Sự (17QLc9... · Active)
            </p>
          </div>

          <div className="rounded-xl border border-orange-200 border-l-4 border-l-orange-500 bg-card p-3.5 dark:border-orange-900/60 dark:border-l-orange-500">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-orange-600 dark:text-orange-400">
              TỔNG TỒN (TK + BT)
            </p>
            <p className="mt-1 text-3xl font-extrabold tabular-nums text-orange-600 dark:text-orange-400">
              {kpiSummary.tonTotal}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Tồn Triển Khai + Bảo Trì {doiTruong !== '__ALL__' ? '(đã lọc ĐT)' : `(${activeBranch})`}
            </p>
          </div>

          <div className="rounded-xl border border-pink-200 border-l-4 border-l-pink-600 bg-card p-3.5 dark:border-pink-900/60 dark:border-l-pink-500">
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-pink-600 dark:text-pink-400">
              NS NGHỈ (CA O) - {data.date0}
            </p>
            <p className="mt-1 text-3xl font-extrabold tabular-nums text-pink-600 dark:text-pink-400">
              {kpiSummary.offByLead}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Nhân sự ca O {doiTruong !== '__ALL__' ? `(${doiTruong})` : 'toàn hệ thống'} ngày tra cứu
            </p>
          </div>
        </div>
      )}

      {/* CHÚ THÍCH MÀU & NGUỒN DỮ LIỆU */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-1.5">
            <span className="inline-block h-3.5 w-3.5 rounded-xs border border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-950/60" />
            <span className="text-xs font-semibold text-muted-foreground">
              Tỉ lệ Trực &lt; {thresholds.tiLeTrucMin}% (Tô đỏ toàn dòng)
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="inline-block h-3.5 w-3.5 rounded-xs border border-orange-300 bg-orange-50 dark:border-orange-800 dark:bg-orange-950/60" />
            <span className="text-xs font-semibold text-muted-foreground">
              Tồn/NS &gt; {thresholds.tonPerNsMax} (Tô cam ô Tồn/NS)
            </span>
          </div>
        </div>

        {data?.sources && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
            <Badge variant="secondary" className="font-semibold">
              Tồn TK: {data.sources.tonTkCount}
            </Badge>
            <Badge variant="secondary" className="font-semibold">
              Tồn BT: {data.sources.tonBtCount}
            </Badge>
            <Badge variant="secondary" className="font-semibold">
              Lịch trực tháng: {data.sources.ltMonthRows} NV
            </Badge>
          </div>
        )}
      </div>

      {/* BẢNG 1: TỔNG HỢP LỊCH TRỰC THEO BLOCK (14 CỘT) */}
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2.5">
          <h2 className="text-sm font-extrabold tracking-tight text-foreground">
            BẢNG TỔNG HỢP LỊCH TRỰC THEO BLOCK
          </h2>
          {data && (
            <span className="text-[11px] text-muted-foreground">
              Chi nhánh: <b>{activeBranch}</b> · Cập nhật: {data.generatedAt}
            </span>
          )}
        </div>

        {loading && !data ? (
          <div className="flex items-center justify-center py-14 text-xs text-muted-foreground">
            <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
            Đang tải dữ liệu Lịch Trực...
          </div>
        ) : (
          <div className="max-h-[620px] overflow-auto">
            <table className="w-full border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-muted text-foreground shadow-[0_1px_0_0_var(--border)]">
                <tr>
                  <th
                    onClick={() => toggleSort('block')}
                    className="min-w-[155px] cursor-pointer px-3 py-2 text-left font-extrabold whitespace-nowrap hover:bg-muted/80"
                  >
                    Block {renderSortIcon('block')}
                  </th>
                  <th
                    onClick={() => toggleSort('doiTruong')}
                    className="min-w-[135px] cursor-pointer px-3 py-2 text-left font-extrabold whitespace-nowrap hover:bg-muted/80"
                  >
                    Đội Trưởng {renderSortIcon('doiTruong')}
                  </th>
                  <th
                    onClick={() => toggleSort('slActive')}
                    className="cursor-pointer bg-blue-50/90 px-2.5 py-2 text-center font-extrabold text-blue-700 dark:bg-blue-950/50 dark:text-blue-300"
                  >
                    SL NS
                    <br />
                    Active {renderSortIcon('slActive')}
                  </th>
                  <th
                    onClick={() => toggleSort('totTK')}
                    className="cursor-pointer bg-orange-50/90 px-2.5 py-2 text-center font-extrabold text-orange-700 dark:bg-orange-950/50 dark:text-orange-300"
                  >
                    Tổng Tồn
                    <br />
                    Triển Khai {renderSortIcon('totTK')}
                  </th>
                  <th
                    onClick={() => toggleSort('totBT')}
                    className="cursor-pointer bg-orange-50/90 px-2.5 py-2 text-center font-extrabold text-orange-700 dark:bg-orange-950/50 dark:text-orange-300"
                  >
                    Tổng Tồn
                    <br />
                    Bảo Trì {renderSortIcon('totBT')}
                  </th>
                  <th
                    onClick={() => toggleSort('totAll')}
                    className="cursor-pointer bg-orange-100/90 px-2.5 py-2 text-center font-extrabold text-orange-800 dark:bg-orange-900/50 dark:text-orange-200"
                  >
                    Tổng Tồn
                    <br />
                    (TK + BT) {renderSortIcon('totAll')}
                  </th>
                  <th
                    onClick={() => toggleSort('ca1Ngay0')}
                    className="cursor-pointer bg-blue-50/90 px-2.5 py-2 text-center font-extrabold text-blue-700 dark:bg-blue-950/50 dark:text-blue-300"
                  >
                    NS Đi Làm
                    <br />
                    {data?.date0 || 'Ngày X'} {renderSortIcon('ca1Ngay0')}
                  </th>
                  <th
                    onClick={() => toggleSort('tiLeTruc')}
                    className="cursor-pointer bg-blue-50/90 px-2.5 py-2 text-center font-extrabold text-blue-700 dark:bg-blue-950/50 dark:text-blue-300"
                  >
                    Tỉ lệ
                    <br />
                    Trực (%) {renderSortIcon('tiLeTruc')}
                  </th>
                  <th
                    onClick={() => toggleSort('tonPerNs')}
                    className="cursor-pointer bg-orange-50/90 px-2.5 py-2 text-center font-extrabold text-orange-700 dark:bg-orange-950/50 dark:text-orange-300"
                  >
                    Tồn/NS
                    <br />
                    {data?.date0 || 'Ngày X'} {renderSortIcon('tonPerNs')}
                  </th>
                  <th
                    onClick={() => toggleSort('tonDuKien')}
                    className="cursor-pointer bg-purple-50/90 px-2.5 py-2 text-center font-extrabold text-purple-800 dark:bg-purple-950/50 dark:text-purple-300"
                  >
                    Tồn Dự Kiến
                    <br />
                    (Tổng/Active) {renderSortIcon('tonDuKien')}
                  </th>
                  <th
                    onClick={() => toggleSort('ca1Ngay1')}
                    className="cursor-pointer bg-emerald-50/90 px-2.5 py-2 text-center font-extrabold text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                  >
                    NS Đi Làm
                    <br />
                    {data?.date1 || 'Ngày X+1'} {renderSortIcon('ca1Ngay1')}
                  </th>
                  <th
                    onClick={() => toggleSort('tonDuKien1')}
                    className="cursor-pointer bg-emerald-50/90 px-2.5 py-2 text-center font-extrabold text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
                  >
                    Tồn/NS
                    <br />
                    {data?.date1 || 'Ngày X+1'} {renderSortIcon('tonDuKien1')}
                  </th>
                  <th
                    onClick={() => toggleSort('ca1Ngay2')}
                    className="cursor-pointer bg-cyan-50/90 px-2.5 py-2 text-center font-extrabold text-cyan-800 dark:bg-cyan-950/50 dark:text-cyan-300"
                  >
                    NS Đi Làm
                    <br />
                    {data?.date2 || 'Ngày X+2'} {renderSortIcon('ca1Ngay2')}
                  </th>
                  <th
                    onClick={() => toggleSort('tonDuKien2')}
                    className="cursor-pointer bg-cyan-50/90 px-2.5 py-2 text-center font-extrabold text-cyan-800 dark:bg-cyan-950/50 dark:text-cyan-300"
                  >
                    Tồn/NS
                    <br />
                    {data?.date2 || 'Ngày X+2'} {renderSortIcon('tonDuKien2')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredSummary.length === 0 ? (
                  <tr>
                    <td colSpan={14} className="py-10 text-center text-muted-foreground">
                      Không có dữ liệu Block phù hợp với bộ lọc.
                    </td>
                  </tr>
                ) : (
                  filteredSummary.map((row) => {
                    const lowAttendance =
                      typeof row.tiLeTruc === 'number' &&
                      row.tiLeTruc < thresholds.tiLeTrucMin
                    const tonHigh =
                      typeof row.tonPerNs === 'number' &&
                      row.tonPerNs > thresholds.tonPerNsMax
                    return (
                      <tr
                        key={row.block}
                        className={cn(
                          'transition-colors hover:bg-muted/40',
                          lowAttendance && 'bg-red-50/90 hover:bg-red-100/70 dark:bg-red-950/35 dark:hover:bg-red-950/50'
                        )}
                      >
                        <td className="px-3 py-2 font-bold text-foreground whitespace-nowrap">
                          {row.block}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground whitespace-nowrap">
                          {row.doiTruong}
                        </td>
                        <td className="bg-blue-50/40 px-2.5 py-2 text-center font-bold tabular-nums dark:bg-blue-950/20">
                          {row.slActive}
                        </td>
                        <td className="px-2.5 py-2 text-center font-semibold tabular-nums">
                          {row.totTK}
                        </td>
                        <td className="px-2.5 py-2 text-center font-semibold tabular-nums">
                          {row.totBT}
                        </td>
                        <td className="bg-orange-50/50 px-2.5 py-2 text-center font-bold tabular-nums text-orange-700 dark:bg-orange-950/25 dark:text-orange-300">
                          {row.totAll}
                        </td>
                        <td className="px-2.5 py-2 text-center font-extrabold tabular-nums text-blue-600 dark:text-blue-400">
                          {row.ca1Ngay0}
                        </td>
                        <td
                          className={cn(
                            'px-2.5 py-2 text-center font-bold tabular-nums',
                            lowAttendance && 'font-extrabold text-red-600 dark:text-red-400'
                          )}
                        >
                          {typeof row.tiLeTruc === 'number' ? `${row.tiLeTruc}%` : row.tiLeTruc}
                        </td>
                        <td
                          className={cn(
                            'px-2.5 py-2 text-center font-semibold tabular-nums',
                            tonHigh &&
                              'bg-orange-100 font-extrabold text-orange-700 dark:bg-orange-950/60 dark:text-orange-300'
                          )}
                        >
                          {row.tonPerNs}
                        </td>
                        <td className="bg-purple-50/40 px-2.5 py-2 text-center font-bold tabular-nums text-purple-800 dark:bg-purple-950/20 dark:text-purple-300">
                          {row.tonDuKien}
                        </td>
                        <td className="px-2.5 py-2 text-center font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
                          {row.ca1Ngay1}
                        </td>
                        <td className="px-2.5 py-2 text-center font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">
                          {row.tonDuKien1}
                        </td>
                        <td className="px-2.5 py-2 text-center font-bold tabular-nums text-cyan-700 dark:text-cyan-400">
                          {row.ca1Ngay2}
                        </td>
                        <td className="px-2.5 py-2 text-center font-semibold tabular-nums text-cyan-700 dark:text-cyan-400">
                          {row.tonDuKien2}
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* BẢNG 2: DANH SÁCH NHÂN SỰ NGHỈ (CA O) TRONG NGÀY */}
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-orange-200 bg-orange-50/80 px-4 py-2.5 dark:border-orange-900/50 dark:bg-orange-950/30">
          <div className="flex flex-wrap items-center gap-2">
            <Users className="h-4 w-4 text-orange-700 dark:text-orange-400" />
            <h3 className="text-sm font-extrabold text-orange-900 dark:text-orange-200">
              DANH SÁCH NHÂN SỰ NGHỈ (CA O) - NGÀY {data?.date0 || '...'}
            </h3>
            <Badge className="border border-orange-300 bg-orange-100 text-orange-800 hover:bg-orange-100 dark:border-orange-800 dark:bg-orange-900/50 dark:text-orange-200">
              {filteredOffStaff.length} nhân sự
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Input
              placeholder="Tìm Mã NV, Tên, Block, ĐT..."
              value={offStaffSearch}
              onChange={(e) => setOffStaffSearch(e.target.value)}
              className="h-8 w-56 bg-background text-xs sm:w-64"
            />
            <Button
              size="sm"
              variant="outline"
              className="h-8 gap-1.5 border-orange-300 text-xs font-bold text-orange-800 hover:bg-orange-100 dark:border-orange-800 dark:text-orange-300"
              onClick={handleExportOffCsv}
            >
              <Download className="h-3.5 w-3.5" />
              Xuất File CSV
            </Button>
          </div>
        </div>

        {filteredOffStaff.length === 0 ? (
          <div className="py-8 text-center text-xs italic text-muted-foreground">
            Không có nhân sự nào có ca trực là O (nghỉ trực){' '}
            {doiTruong !== '__ALL__' ? `thuộc ${doiTruong}` : ''} trong ngày{' '}
            {data?.date0 || 'này'}.
          </div>
        ) : (
          <div className="max-h-[420px] overflow-auto">
            <table className="w-full border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-orange-50/95 text-foreground shadow-[0_1px_0_0_var(--border)] dark:bg-orange-950/60">
                <tr>
                  <th className="w-14 px-2.5 py-2 text-center font-extrabold">STT</th>
                  <th className="min-w-[95px] px-2.5 py-2 text-left font-extrabold">Mã NV</th>
                  <th className="min-w-[165px] px-2.5 py-2 text-left font-extrabold">Họ và Tên</th>
                  <th className="min-w-[165px] px-2.5 py-2 text-left font-extrabold">
                    Email / Account
                  </th>
                  <th className="min-w-[155px] px-2.5 py-2 text-left font-extrabold">Block</th>
                  <th className="min-w-[135px] px-2.5 py-2 text-left font-extrabold">Đội Trưởng</th>
                  <th className="min-w-[115px] px-2.5 py-2 text-left font-extrabold">Đối Tác</th>
                  <th className="w-24 px-2.5 py-2 text-center font-extrabold">Ca Trực</th>
                  <th className="w-24 px-2.5 py-2 text-center font-extrabold">Trạng Thái</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {filteredOffStaff.map((st, idx) => (
                  <tr
                    key={`${st.code || st.mail}_${idx}`}
                    className="transition-colors hover:bg-muted/40 even:bg-muted/20"
                  >
                    <td className="px-2.5 py-2 text-center tabular-nums text-muted-foreground">
                      {idx + 1}
                    </td>
                    <td className="px-2.5 py-2 font-bold text-foreground">{st.code || '-'}</td>
                    <td className="px-2.5 py-2 font-semibold text-foreground">{st.name || '-'}</td>
                    <td className="px-2.5 py-2 text-muted-foreground">{st.mail || '-'}</td>
                    <td className="px-2.5 py-2 font-semibold">{st.block}</td>
                    <td className="px-2.5 py-2 font-semibold text-sky-700 dark:text-sky-400">
                      {st.doiTruong}
                    </td>
                    <td className="px-2.5 py-2 text-muted-foreground">{st.partner || '-'}</td>
                    <td className="px-2.5 py-2 text-center">
                      <Badge className="border border-red-200 bg-red-100 font-extrabold text-red-700 hover:bg-red-100 dark:border-red-900 dark:bg-red-950 dark:text-red-300">
                        Ca O
                      </Badge>
                    </td>
                    <td className="px-2.5 py-2 text-center">
                      <Badge
                        variant="outline"
                        className={cn(
                          'text-[11px] font-semibold',
                          st.status === 'Active'
                            ? 'border-emerald-300 text-emerald-700 dark:border-emerald-800 dark:text-emerald-400'
                            : 'text-muted-foreground'
                        )}
                      >
                        {st.status || 'Active'}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* DIALOG CẤU HÌNH NGƯỠNG MÀU */}
      <Dialog open={thresholdModalOpen} onOpenChange={setThresholdModalOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-extrabold">
              <Settings className="h-4 w-4" />
              Cấu Hình Ngưỡng Cảnh Báo Màu
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div>
              <label className="mb-1 block text-xs font-bold text-foreground">
                Tỉ lệ Trực tối thiểu (%) — tô đỏ toàn dòng nếu THẤP HƠN
              </label>
              <Input
                type="number"
                min={0}
                max={100}
                step={1}
                value={tempTiLeMin}
                onChange={(e) => setTempTiLeMin(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-bold text-foreground">
                Tồn/NS tối đa — tô cam ô Tồn/NS nếu CAO HƠN
              </label>
              <Input
                type="number"
                min={0.5}
                max={100}
                step={0.5}
                value={tempTonMax}
                onChange={(e) => setTempTonMax(e.target.value)}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setThresholdModalOpen(false)}>
              Hủy
            </Button>
            <Button onClick={() => void handleSaveThresholds()} disabled={savingThreshold}>
              {savingThreshold ? 'Đang lưu...' : 'Lưu Ngưỡng'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export default LichTrucTab

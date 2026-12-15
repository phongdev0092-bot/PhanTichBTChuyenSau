import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Calendar,
  CalendarClock,
  Clock,
  Download,
  FileSpreadsheet,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Settings,
  Square,
  Upload,
  Users,
  Zap,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useBranch } from '@/contexts/BranchContext'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { AutoCenterBadge } from '@/components/common/AutoCenterBadge'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  cancelLichTrucAutoUpdate,
  downloadLichTrucExcel,
  exportRowsToCsv,
  fetchLichTrucAutoUpdateStatus,
  fetchLichTrucDashboard,
  fetchLichTrucExportPreview,
  runLichTrucAutoUpdateNow,
  saveLichTrucThresholds,
  syncLichTrucDefaultCa1ToSheet,
} from './api'
import type {
  LichTrucAutoUpdateConfig,
  LichTrucAutoUpdateHistoryItem,
  LichTrucAutoUpdateState,
  LichTrucDashboardData,
  LichTrucExportPreviewResponse,
  LichTrucThresholds,
} from './types'
import {
  LichTrucAutoUpdateModal,
  type LichTrucAutoModalTab,
} from './LichTrucAutoUpdateModal'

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
  const [offStaffNextSearch, setOffStaffNextSearch] = useState<string>('')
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

  // ── State Update tự động Lịch Trực (đồng bộ Auto Đổ Data của KPIs Tổng Quan) ──
  const [autoModalOpen, setAutoModalOpen] = useState<boolean>(false)
  const [autoModalTab, setAutoModalTab] = useState<LichTrucAutoModalTab>('auto')
  const [autoConfig, setAutoConfig] = useState<LichTrucAutoUpdateConfig>({
    enabled: false,
    intervalEnabled: false,
    intervalMinutes: 30,
    dailyEnabled: false,
    dailyTimes: ['08:00', '11:30', '14:00', '17:00'],
    branch: activeBranch,
    includeTonBt: true,
    includeTonTk: true,
  })
  const [autoState, setAutoState] = useState<LichTrucAutoUpdateState | null>(null)
  const [autoHistory, setAutoHistory] = useState<LichTrucAutoUpdateHistoryItem[]>([])
  const [triggeringAuto, setTriggeringAuto] = useState<boolean>(false)

  // ── State Xuất Lịch Trực Tháng (Mặc định CA1 cho NS Active chưa ĐK sau ngày đầu tháng) ──
  const [exportModalOpen, setExportModalOpen] = useState<boolean>(false)
  const [exportMonth, setExportMonth] = useState<string>(() => getTodayIsoLocal().slice(0, 7))
  const [exportDoiTruong, setExportDoiTruong] = useState<string>('__ALL__')
  const [exportDefaultCa1Mode, setExportDefaultCa1Mode] = useState<'auto' | '1' | '0'>('auto')
  const [exportPreview, setExportPreview] = useState<LichTrucExportPreviewResponse | null>(null)
  const [exportPreviewLoading, setExportPreviewLoading] = useState<boolean>(false)
  const [exportPreviewError, setExportPreviewError] = useState<string>('')
  const [exportDownloading, setExportDownloading] = useState<boolean>(false)
  const [exportSyncingSheet, setExportSyncingSheet] = useState<boolean>(false)

  const ltDateRef = useRef<string>(ltDate)
  ltDateRef.current = ltDate
  const lastCompletedTsRef = useRef<number | null>(null)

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

  const syncAutoUpdateStatus = useCallback(async () => {
    try {
      const res = await fetchLichTrucAutoUpdateStatus()
      if (res.config) {
        setAutoConfig(res.config)
      }
      if (Array.isArray(res.history)) {
        setAutoHistory(res.history)
      }
      if (res.state) {
        setAutoState(res.state)
        const completedTs = Number(res.state.lastCompletedTs || 0)
        if (lastCompletedTsRef.current === null) {
          lastCompletedTsRef.current = completedTs
        } else if (completedTs > lastCompletedTsRef.current) {
          lastCompletedTsRef.current = completedTs
          if (res.state.lastStatus === 'done') {
            toast.success(res.state.message || 'Đã cập nhật xong dữ liệu Lịch Trực!')
          } else if (res.state.lastStatus === 'partial') {
            toast.warning(res.state.message || 'Cập nhật hoàn tất một phần')
          } else if (res.state.lastStatus === 'error') {
            toast.error(res.state.lastError || 'Cập nhật tự động gặp lỗi')
          }
          if (res.state.lastStatus === 'done' || res.state.lastStatus === 'partial') {
            void loadData(ltDateRef.current, true)
          }
        }
      }
    } catch {
      // Bỏ qua lỗi mạng tạm thời khi polling trạng thái
    }
  }, [loadData])

  useEffect(() => {
    void loadData(ltDate, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBranch])

  useEffect(() => {
    void syncAutoUpdateStatus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const isScheduleActive = Boolean(
    autoConfig.intervalEnabled || (autoConfig.dailyEnabled && (autoConfig.dailyTimes?.length || 0) > 0)
  )

  useEffect(() => {
    const isRunning = Boolean(autoState?.running)
    if (!isRunning && !isScheduleActive && !autoModalOpen) return
    const delayMs = isRunning ? 2500 : 15000
    const timer = window.setInterval(() => {
      void syncAutoUpdateStatus()
    }, delayMs)
    return () => window.clearInterval(timer)
  }, [autoState?.running, isScheduleActive, autoModalOpen, syncAutoUpdateStatus])

  const openAutoModal = (tab: LichTrucAutoModalTab = 'auto') => {
    setAutoModalTab(tab)
    setAutoModalOpen(true)
    void syncAutoUpdateStatus()
  }

  const parseYearMonth = (ym: string): { year: number; month: number } => {
    const parts = (ym || '').split('-')
    const now = new Date()
    const y = Number(parts[0]) || now.getFullYear()
    const m = Number(parts[1]) || now.getMonth() + 1
    return { year: y, month: m }
  }

  const loadExportPreview = useCallback(
    async (
      ym: string,
      lead: string,
      ca1Mode: 'auto' | '1' | '0',
      force = false
    ) => {
      const { year, month } = parseYearMonth(ym)
      setExportPreviewLoading(true)
      setExportPreviewError('')
      try {
        const res = await fetchLichTrucExportPreview({
          year,
          month,
          doiTruong: lead,
          branch: activeBranch,
          applyDefaultCa1: ca1Mode,
          force,
        })
        setExportPreview(res)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Không tải được dữ liệu xuất lịch trực'
        setExportPreviewError(msg)
      } finally {
        setExportPreviewLoading(false)
      }
    },
    [activeBranch]
  )

  const openExportModal = () => {
    const initialYm = (ltDate && ltDate.length >= 7 ? ltDate.slice(0, 7) : getTodayIsoLocal().slice(0, 7))
    setExportMonth(initialYm)
    setExportDoiTruong(doiTruong)
    setExportDefaultCa1Mode('auto')
    setExportModalOpen(true)
    void loadExportPreview(initialYm, doiTruong, 'auto', false)
  }

  useEffect(() => {
    if (!exportModalOpen) return
    void loadExportPreview(exportMonth, exportDoiTruong, exportDefaultCa1Mode, false)
  }, [exportModalOpen, exportMonth, exportDoiTruong, exportDefaultCa1Mode, loadExportPreview])

  const handleDownloadLichTrucExcel = async () => {
    const { year, month } = parseYearMonth(exportMonth)
    setExportDownloading(true)
    try {
      const filename = await downloadLichTrucExcel({
        year,
        month,
        doiTruong: exportDoiTruong,
        branch: activeBranch,
        applyDefaultCa1: exportDefaultCa1Mode,
      })
      toast.success(`Đã xuất file ${filename}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Xuất Excel Lịch Trực thất bại')
    } finally {
      setExportDownloading(false)
    }
  }

  const handleSyncDefaultCa1ToSheet = async () => {
    const { year, month } = parseYearMonth(exportMonth)
    setExportSyncingSheet(true)
    try {
      const res = await syncLichTrucDefaultCa1ToSheet({
        year,
        month,
        doiTruong: exportDoiTruong,
        branch: activeBranch,
        applyDefaultCa1: true,
      })
      toast.success(res.message || `Đã up ${res.uploadedCount} NS mặc định CA1 lên Google Sheet!`)
      await loadExportPreview(exportMonth, exportDoiTruong, exportDefaultCa1Mode, true)
      await loadData(ltDateRef.current, true)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Up lên Google Sheet thất bại')
    } finally {
      setExportSyncingSheet(false)
    }
  }

  const handleRunAutoNow = async () => {
    setTriggeringAuto(true)
    try {
      const res = await runLichTrucAutoUpdateNow({
        branch: activeBranch,
        includeTonBt: autoConfig.includeTonBt,
        includeTonTk: autoConfig.includeTonTk,
      })
      if (res.state) setAutoState(res.state)
      toast.info(res.message || 'Đã bắt đầu đổ data tự động cho Lịch Trực...')
      window.setTimeout(() => void syncAutoUpdateStatus(), 1200)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Không khởi chạy được Update tự động')
    } finally {
      setTriggeringAuto(false)
    }
  }

  const handleCancelAuto = async () => {
    try {
      const res = await cancelLichTrucAutoUpdate()
      if (res.state) setAutoState(res.state)
      toast.info(res.message || 'Đã gửi lệnh dừng tiến trình Update tự động')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Không dừng được tiến trình')
    }
  }

  const scheduleSummaryLabel = useMemo(() => {
    const parts: string[] = []
    if (autoConfig.intervalEnabled) {
      parts.push(`Chu kỳ ${autoConfig.intervalMinutes}p`)
    }
    if (autoConfig.dailyEnabled && (autoConfig.dailyTimes?.length || 0) > 0) {
      parts.push(`${autoConfig.dailyTimes.length} mốc cố định`)
    }
    return parts.join(' + ') || 'Định kỳ'
  }, [autoConfig])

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

  const filteredOffStaffNext = useMemo(() => {
    const q = offStaffNextSearch.trim().toLowerCase()
    return (data?.offStaffListNext || [])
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
  }, [data, doiTruong, offStaffNextSearch])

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
    const offNextByLead = (data?.offStaffListNext || []).filter(
      (s) => doiTruong === '__ALL__' || s.doiTruong === doiTruong
    ).length
    return { ca1Total, activeTotal, tonTotal, offByLead, offNextByLead }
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

  const handleExportOffNextCsv = () => {
    if (filteredOffStaffNext.length === 0) {
      toast.warning(`Không có dữ liệu nhân sự Ca O ngày ${data?.date1 || 'kế tiếp'} để xuất!`)
      return
    }
    const safeDate = (data?.date1 || 'Today_Plus_1').replace(/\//g, '-')
    exportRowsToCsv(
      ['STT', 'Mã NV', 'Họ Tên', 'Email', 'Block', 'Đội Trưởng', 'Đối Tác', 'Ca Trực', 'Trạng Thái'],
      filteredOffStaffNext.map((s, idx) => [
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
      `DS_Nhan_Su_Ca_O_${safeDate}.csv`
    )
    toast.success(`Đã xuất ${filteredOffStaffNext.length} nhân sự Ca O ngày ${data?.date1 || 'kế tiếp'} ra CSV`)
  }

  return (
    <div className="space-y-4">
      {/* TOOLBAR TRA CỨU & BỘ LỌC */}
      <div className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="w-full sm:w-40">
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

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              className="h-9 gap-1.5 px-3 font-bold"
              onClick={() => void loadData(ltDate, false)}
              disabled={loading}
            >
              <Search className="h-3.5 w-3.5" />
              Tra cứu
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-9 gap-1.5 px-2.5 font-bold"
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
              className="h-9 gap-1.5 px-2.5 font-bold text-sky-700 hover:text-sky-800 dark:text-sky-400"
              onClick={() => void loadData(ltDate, true)}
              disabled={loading}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
              Làm mới
            </Button>
          </div>

          <div className="min-w-[190px] flex-1 sm:max-w-[260px]">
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

          {/* 2 nút đồng bộ với Auto Đổ Data + Lịch định kỳ của KPIs Tổng Quan + Xuất Lịch Trực + Ngưỡng */}
          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              className="h-9 gap-1.5 border-indigo-300 bg-indigo-50 px-3 text-xs font-bold text-indigo-700 hover:bg-indigo-100 hover:text-indigo-800 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300"
              onClick={openExportModal}
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              Xuất lịch trực
            </Button>
            <AutoCenterBadge
              running={Boolean(autoState?.running)}
              percent={autoState?.percent || 0}
              active={isScheduleActive}
              label={isScheduleActive ? `Auto Center · ${scheduleSummaryLabel}` : 'Auto Center'}
            />
            <Button
              size="sm"
              variant="outline"
              className="h-9 gap-1.5 px-2.5 text-xs font-bold"
              title="Cấu hình ngưỡng cảnh báo màu"
              onClick={() => {
                setTempTiLeMin(String(thresholds.tiLeTrucMin))
                setTempTonMax(String(thresholds.tonPerNsMax))
                setThresholdModalOpen(true)
              }}
            >
              <Settings className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Ngưỡng</span>
            </Button>
          </div>
        </div>

        {/* THANH TRẠNG THÁI UPDATE TỰ ĐỘNG (hiện khi đang chạy hoặc đang bật lịch định kỳ) */}
        {(autoState?.running || isScheduleActive) && (
          <div className="mt-3 flex flex-col gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs dark:border-emerald-900/70 dark:bg-emerald-950/30">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  className={cn(
                    'gap-1 font-bold text-white',
                    autoState?.running
                      ? 'bg-amber-600 hover:bg-amber-600'
                      : 'bg-emerald-600 hover:bg-emerald-600'
                  )}
                >
                  {autoState?.running ? (
                    <>
                      <Loader2 className="h-3 w-3 animate-spin" />
                      Đang đổ data ({autoState.percent}%)
                    </>
                  ) : (
                    <>
                      <Clock className="h-3 w-3" />
                      {scheduleSummaryLabel}
                    </>
                  )}
                </Badge>
                <span className="font-semibold text-foreground">
                  {autoState?.running
                    ? autoState.message
                    : autoState?.lastSummary
                      ? `Lần cuối (${autoState.lastCompletedAt || autoState.lastRunAt || '—'}): ${autoState.lastSummary}`
                      : `Nguồn: ${[
                          autoConfig.includeTonBt ? 'Tồn BT' : null,
                          autoConfig.includeTonTk ? 'Tồn TK' : null,
                          'Lịch Trực Sheet',
                        ]
                          .filter(Boolean)
                          .join(' + ')}`}
                </span>
                {!autoState?.running && autoState?.nextRunAt && (
                  <span className="text-[11px] font-medium text-muted-foreground">
                    · Lần kế tiếp: <strong className="text-foreground">{autoState.nextRunAt}</strong>
                    {autoState.nextRunReason && <span> ({autoState.nextRunReason})</span>}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                {autoState?.running ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-[11px] font-bold"
                      onClick={() => openAutoModal('auto')}
                    >
                      Xem tiến trình
                    </Button>
                    <Button
                      size="sm"
                      variant="destructive"
                      className="h-7 gap-1 px-2 text-[11px] font-bold"
                      onClick={() => void handleCancelAuto()}
                    >
                      <Square className="h-3 w-3" />
                      Dừng
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 gap-1 border-emerald-300 px-2 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:text-emerald-300"
                      onClick={() => void handleRunAutoNow()}
                      disabled={triggeringAuto}
                    >
                      <Play className="h-3 w-3" />
                      Đổ ngay
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-[11px] font-bold"
                      onClick={() => openAutoModal('schedule')}
                    >
                      Cấu hình
                    </Button>
                  </>
                )}
              </div>
            </div>

            {autoState?.running && (
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-emerald-200/80 dark:bg-emerald-900/60">
                <div
                  className="h-full rounded-full bg-emerald-600 transition-all duration-300"
                  style={{ width: `${Math.max(4, Math.min(100, autoState.percent || 0))}%` }}
                />
              </div>
            )}
          </div>
        )}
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
            <div className="mt-1 flex items-baseline gap-2">
              <p className="text-3xl font-extrabold tabular-nums text-pink-600 dark:text-pink-400">
                {kpiSummary.offByLead}
              </p>
              <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-bold text-indigo-700 dark:border-indigo-900 dark:bg-indigo-950/60 dark:text-indigo-300">
                Ngày mai ({data.date1}): {kpiSummary.offNextByLead} NS
              </span>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Nhân sự ca O {doiTruong !== '__ALL__' ? `(${doiTruong})` : 'toàn hệ thống'} (Hôm nay &amp; Today+1)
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
          <div className="max-h-[620px] overflow-auto bg-card">
            <table className="w-full border-separate border-spacing-0 text-xs">
              <thead className="sticky top-0 z-20 bg-slate-100 text-foreground shadow-[0_1px_0_0_hsl(var(--border)),0_2px_6px_-2px_rgba(15,23,42,0.08)] dark:bg-slate-800">
                <tr className="bg-slate-100 dark:bg-slate-800">
                  <th
                    onClick={() => toggleSort('block')}
                    className="min-w-[155px] cursor-pointer border-b border-border bg-slate-100 px-3 py-2 text-left font-extrabold whitespace-nowrap hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700"
                  >
                    Block {renderSortIcon('block')}
                  </th>
                  <th
                    onClick={() => toggleSort('doiTruong')}
                    className="min-w-[135px] cursor-pointer border-b border-border bg-slate-100 px-3 py-2 text-left font-extrabold whitespace-nowrap hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700"
                  >
                    Đội Trưởng {renderSortIcon('doiTruong')}
                  </th>
                  <th
                    onClick={() => toggleSort('slActive')}
                    className="cursor-pointer border-b border-border bg-blue-50 px-2.5 py-2 text-center font-extrabold text-blue-700 dark:bg-[#102038] dark:text-blue-300"
                  >
                    SL NS
                    <br />
                    Active {renderSortIcon('slActive')}
                  </th>
                  <th
                    onClick={() => toggleSort('totTK')}
                    className="cursor-pointer border-b border-border bg-orange-50 px-2.5 py-2 text-center font-extrabold text-orange-700 dark:bg-[#332010] dark:text-orange-300"
                  >
                    Tổng Tồn
                    <br />
                    Triển Khai {renderSortIcon('totTK')}
                  </th>
                  <th
                    onClick={() => toggleSort('totBT')}
                    className="cursor-pointer border-b border-border bg-orange-50 px-2.5 py-2 text-center font-extrabold text-orange-700 dark:bg-[#332010] dark:text-orange-300"
                  >
                    Tổng Tồn
                    <br />
                    Bảo Trì {renderSortIcon('totBT')}
                  </th>
                  <th
                    onClick={() => toggleSort('totAll')}
                    className="cursor-pointer border-b border-border bg-orange-100 px-2.5 py-2 text-center font-extrabold text-orange-800 dark:bg-[#3d2511] dark:text-orange-200"
                  >
                    Tổng Tồn
                    <br />
                    (TK + BT) {renderSortIcon('totAll')}
                  </th>
                  <th
                    onClick={() => toggleSort('ca1Ngay0')}
                    className="cursor-pointer border-b border-border bg-blue-50 px-2.5 py-2 text-center font-extrabold text-blue-700 dark:bg-[#102038] dark:text-blue-300"
                  >
                    NS Đi Làm
                    <br />
                    {data?.date0 || 'Ngày X'} {renderSortIcon('ca1Ngay0')}
                  </th>
                  <th
                    onClick={() => toggleSort('tiLeTruc')}
                    className="cursor-pointer border-b border-border bg-blue-50 px-2.5 py-2 text-center font-extrabold text-blue-700 dark:bg-[#102038] dark:text-blue-300"
                  >
                    Tỉ lệ
                    <br />
                    Trực (%) {renderSortIcon('tiLeTruc')}
                  </th>
                  <th
                    onClick={() => toggleSort('tonPerNs')}
                    className="cursor-pointer border-b border-border bg-orange-50 px-2.5 py-2 text-center font-extrabold text-orange-700 dark:bg-[#332010] dark:text-orange-300"
                  >
                    Tồn/NS
                    <br />
                    {data?.date0 || 'Ngày X'} {renderSortIcon('tonPerNs')}
                  </th>
                  <th
                    onClick={() => toggleSort('tonDuKien')}
                    className="cursor-pointer border-b border-border bg-purple-50 px-2.5 py-2 text-center font-extrabold text-purple-800 dark:bg-[#231433] dark:text-purple-300"
                  >
                    Tồn Dự Kiến
                    <br />
                    (Tổng/Active) {renderSortIcon('tonDuKien')}
                  </th>
                  <th
                    onClick={() => toggleSort('ca1Ngay1')}
                    className="cursor-pointer border-b border-border bg-emerald-50 px-2.5 py-2 text-center font-extrabold text-emerald-800 dark:bg-[#0d2419] dark:text-emerald-300"
                  >
                    NS Đi Làm
                    <br />
                    {data?.date1 || 'Ngày X+1'} {renderSortIcon('ca1Ngay1')}
                  </th>
                  <th
                    onClick={() => toggleSort('tonDuKien1')}
                    className="cursor-pointer border-b border-border bg-emerald-50 px-2.5 py-2 text-center font-extrabold text-emerald-800 dark:bg-[#0d2419] dark:text-emerald-300"
                  >
                    Tồn/NS
                    <br />
                    {data?.date1 || 'Ngày X+1'} {renderSortIcon('tonDuKien1')}
                  </th>
                  <th
                    onClick={() => toggleSort('ca1Ngay2')}
                    className="cursor-pointer border-b border-border bg-cyan-50 px-2.5 py-2 text-center font-extrabold text-cyan-800 dark:bg-[#0c262e] dark:text-cyan-300"
                  >
                    NS Đi Làm
                    <br />
                    {data?.date2 || 'Ngày X+2'} {renderSortIcon('ca1Ngay2')}
                  </th>
                  <th
                    onClick={() => toggleSort('tonDuKien2')}
                    className="cursor-pointer border-b border-border bg-cyan-50 px-2.5 py-2 text-center font-extrabold text-cyan-800 dark:bg-[#0c262e] dark:text-cyan-300"
                  >
                    Tồn/NS
                    <br />
                    {data?.date2 || 'Ngày X+2'} {renderSortIcon('tonDuKien2')}
                  </th>
                </tr>
              </thead>
              <tbody className="[&>tr>td]:border-b [&>tr>td]:border-border">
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
          <div className="max-h-[420px] overflow-auto bg-card">
            <table className="w-full border-separate border-spacing-0 text-xs">
              <thead className="sticky top-0 z-20 bg-orange-50 text-foreground shadow-[0_1px_0_0_hsl(var(--border)),0_2px_6px_-2px_rgba(15,23,42,0.08)] dark:bg-[#2d1a0e]">
                <tr className="bg-orange-50 dark:bg-[#2d1a0e]">
                  <th className="w-14 border-b border-border bg-orange-50 px-2.5 py-2 text-center font-extrabold dark:bg-[#2d1a0e]">STT</th>
                  <th className="min-w-[95px] border-b border-border bg-orange-50 px-2.5 py-2 text-left font-extrabold dark:bg-[#2d1a0e]">Mã NV</th>
                  <th className="min-w-[165px] border-b border-border bg-orange-50 px-2.5 py-2 text-left font-extrabold dark:bg-[#2d1a0e]">Họ và Tên</th>
                  <th className="min-w-[165px] border-b border-border bg-orange-50 px-2.5 py-2 text-left font-extrabold dark:bg-[#2d1a0e]">
                    Email / Account
                  </th>
                  <th className="min-w-[155px] border-b border-border bg-orange-50 px-2.5 py-2 text-left font-extrabold dark:bg-[#2d1a0e]">Block</th>
                  <th className="min-w-[135px] border-b border-border bg-orange-50 px-2.5 py-2 text-left font-extrabold dark:bg-[#2d1a0e]">Đội Trưởng</th>
                  <th className="min-w-[115px] border-b border-border bg-orange-50 px-2.5 py-2 text-left font-extrabold dark:bg-[#2d1a0e]">Đối Tác</th>
                  <th className="w-24 border-b border-border bg-orange-50 px-2.5 py-2 text-center font-extrabold dark:bg-[#2d1a0e]">Ca Trực</th>
                  <th className="w-24 border-b border-border bg-orange-50 px-2.5 py-2 text-center font-extrabold dark:bg-[#2d1a0e]">Trạng Thái</th>
                </tr>
              </thead>
              <tbody className="[&>tr>td]:border-b [&>tr>td]:border-border">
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

      {/* BẢNG 3: DANH SÁCH NHÂN SỰ NGHỈ (CA O) NGÀY KẾ TIẾP (TODAY + 1) */}
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200 bg-indigo-50/80 px-4 py-2.5 dark:border-indigo-900/50 dark:bg-indigo-950/30">
          <div className="flex flex-wrap items-center gap-2">
            <Users className="h-4 w-4 text-indigo-700 dark:text-indigo-400" />
            <h3 className="text-sm font-extrabold text-indigo-900 dark:text-indigo-200">
              DANH SÁCH NHÂN SỰ NGHỈ (CA O) NGÀY KẾ TIẾP (TODAY+1) - NGÀY {data?.date1 || '...'}
            </h3>
            <Badge className="border border-indigo-300 bg-indigo-100 text-indigo-800 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-900/50 dark:text-indigo-200">
              {filteredOffStaffNext.length} nhân sự
            </Badge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Input
              placeholder="Tìm Mã NV, Tên, Block, ĐT..."
              value={offStaffNextSearch}
              onChange={(e) => setOffStaffNextSearch(e.target.value)}
              className="h-8 w-56 bg-background text-xs sm:w-64"
            />
            <Button
              size="sm"
              variant="outline"
              className="h-8 gap-1.5 border-indigo-300 text-xs font-bold text-indigo-800 hover:bg-indigo-100 dark:border-indigo-800 dark:text-indigo-300"
              onClick={handleExportOffNextCsv}
            >
              <Download className="h-3.5 w-3.5" />
              Xuất File CSV
            </Button>
          </div>
        </div>

        {filteredOffStaffNext.length === 0 ? (
          <div className="py-8 text-center text-xs italic text-muted-foreground">
            Không có nhân sự nào có ca trực là O (nghỉ trực){' '}
            {doiTruong !== '__ALL__' ? `thuộc ${doiTruong}` : ''} trong ngày kế tiếp{' '}
            {data?.date1 || ''}.
          </div>
        ) : (
          <div className="max-h-[420px] overflow-auto bg-card">
            <table className="w-full border-separate border-spacing-0 text-xs">
              <thead className="sticky top-0 z-20 bg-indigo-50 text-foreground shadow-[0_1px_0_0_hsl(var(--border)),0_2px_6px_-2px_rgba(15,23,42,0.08)] dark:bg-[#1a1c38]">
                <tr className="bg-indigo-50 dark:bg-[#1a1c38]">
                  <th className="w-14 border-b border-border bg-indigo-50 px-2.5 py-2 text-center font-extrabold dark:bg-[#1a1c38]">STT</th>
                  <th className="min-w-[95px] border-b border-border bg-indigo-50 px-2.5 py-2 text-left font-extrabold dark:bg-[#1a1c38]">Mã NV</th>
                  <th className="min-w-[165px] border-b border-border bg-indigo-50 px-2.5 py-2 text-left font-extrabold dark:bg-[#1a1c38]">Họ và Tên</th>
                  <th className="min-w-[165px] border-b border-border bg-indigo-50 px-2.5 py-2 text-left font-extrabold dark:bg-[#1a1c38]">
                    Email / Account
                  </th>
                  <th className="min-w-[155px] border-b border-border bg-indigo-50 px-2.5 py-2 text-left font-extrabold dark:bg-[#1a1c38]">Block</th>
                  <th className="min-w-[135px] border-b border-border bg-indigo-50 px-2.5 py-2 text-left font-extrabold dark:bg-[#1a1c38]">Đội Trưởng</th>
                  <th className="min-w-[115px] border-b border-border bg-indigo-50 px-2.5 py-2 text-left font-extrabold dark:bg-[#1a1c38]">Đối Tác</th>
                  <th className="w-24 border-b border-border bg-indigo-50 px-2.5 py-2 text-center font-extrabold dark:bg-[#1a1c38]">Ca Trực</th>
                  <th className="w-24 border-b border-border bg-indigo-50 px-2.5 py-2 text-center font-extrabold dark:bg-[#1a1c38]">Trạng Thái</th>
                </tr>
              </thead>
              <tbody className="[&>tr>td]:border-b [&>tr>td]:border-border">
                {filteredOffStaffNext.map((st, idx) => (
                  <tr
                    key={`next_${st.code || st.mail}_${idx}`}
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
                      <Badge className="border border-indigo-200 bg-indigo-100 font-extrabold text-indigo-700 hover:bg-indigo-100 dark:border-indigo-900 dark:bg-indigo-950 dark:text-indigo-300">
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

      {/* MODAL UPDATE TỰ ĐỘNG & LỊCH ĐỊNH KỲ LỊCH TRỰC (3 TAB ĐỒNG BỘ KPIS TỔNG QUAN) */}
      <LichTrucAutoUpdateModal
        open={autoModalOpen}
        initialTab={autoModalTab}
        onOpenChange={setAutoModalOpen}
        activeBranch={activeBranch}
        config={autoConfig}
        state={autoState}
        history={autoHistory}
        counts={{
          bt: data?.sources?.tonBtCount || 0,
          tk: data?.sources?.tonTkCount || 0,
          ltRows: data?.sources?.ltMonthRows || 0,
        }}
        onRefreshStatus={syncAutoUpdateStatus}
        onAfterManualUpload={() => loadData(ltDateRef.current, true)}
      />

      {/* DIALOG XUẤT LỊCH TRỰC THÁNG (MẶC ĐỊNH CA1 CHO NS ACTIVE CHƯA ĐK SAU NGÀY ĐẦU THÁNG) */}
      <Dialog open={exportModalOpen} onOpenChange={setExportModalOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-extrabold">
              <FileSpreadsheet className="h-4 w-4 text-indigo-600" />
              Xuất Lịch Trực Tháng (Excel)
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-3 py-1">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-bold text-foreground">
                  Tháng / Năm xuất lịch trực
                </label>
                <Input
                  type="month"
                  value={exportMonth}
                  onChange={(e) => {
                    setExportMonth(e.target.value)
                    setExportDefaultCa1Mode('auto')
                  }}
                  className="h-9 rounded-lg text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-bold text-foreground">
                  Đội Trưởng quản lý
                </label>
                <select
                  value={exportDoiTruong}
                  onChange={(e) => setExportDoiTruong(e.target.value)}
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="__ALL__">-- Tất cả Đội Trưởng --</option>
                  {(exportPreview?.teamLeads?.length ? exportPreview.teamLeads : teamLeadOptions).map((tl) => (
                    <option key={tl} value={tl}>
                      {tl}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Quy tắc mặc định CA1 sau ngày đầu mỗi tháng */}
            <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-3 text-xs dark:border-sky-900/70 dark:bg-sky-950/30">
              <label className="flex cursor-pointer items-start gap-2.5">
                <input
                  type="checkbox"
                  className="mt-0.5 h-4 w-4 rounded border-sky-400 accent-indigo-600"
                  checked={
                    exportDefaultCa1Mode === 'auto'
                      ? Boolean(exportPreview?.defaultCa1Applied ?? true)
                      : exportDefaultCa1Mode === '1'
                  }
                  onChange={(e) => setExportDefaultCa1Mode(e.target.checked ? '1' : '0')}
                />
                <div className="space-y-0.5">
                  <div className="font-bold text-foreground">
                    Mặc định CA1 cả tháng cho nhân sự Active chưa đăng ký lịch trực
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    {exportPreview
                      ? exportPreview.isOnOrAfterMonthStart
                        ? `Tự động bật từ ngày 01/${String(exportPreview.month).padStart(2, '0')}/${exportPreview.year} — NS Active chưa ĐK sẽ điền sẵn CA1 từ ${exportPreview.dateRangeLabel}.`
                        : `Tháng ${String(exportPreview.month).padStart(2, '0')}/${exportPreview.year} chưa đến ngày đầu tháng nên mặc định tắt (có thể tích chọn để điền trước CA1).`
                      : 'Tự động áp dụng từ ngày 1 đầu tháng: nhân sự Active thuộc Đội trưởng quản lý nhưng chưa ĐK lịch trực sẽ mặc định CA1 suốt tháng.'}
                  </div>
                </div>
              </label>
            </div>

            {exportPreviewError && (
              <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-medium text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
                {exportPreviewError}
              </div>
            )}

            {/* Xem trước số liệu */}
            {exportPreviewLoading && !exportPreview ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Đang tổng hợp danh sách nhân sự Active & lịch trực...
              </div>
            ) : exportPreview ? (
              <div className="space-y-3">
                <div className="grid grid-cols-3 gap-2">
                  <div className="rounded-lg border border-border bg-muted/30 p-2.5 text-center">
                    <div className="text-[11px] font-semibold text-muted-foreground">NS Active quản lý</div>
                    <div className="mt-0.5 text-lg font-extrabold text-foreground">
                      {exportPreview.totalActive}
                    </div>
                  </div>
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5 text-center dark:border-emerald-900 dark:bg-emerald-950/30">
                    <div className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                      Đã ĐK lịch trực
                    </div>
                    <div className="mt-0.5 text-lg font-extrabold text-emerald-700 dark:text-emerald-300">
                      {exportPreview.registeredCount}
                    </div>
                  </div>
                  <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-2.5 text-center dark:border-sky-900 dark:bg-sky-950/30">
                    <div className="text-[11px] font-semibold text-sky-700 dark:text-sky-300">
                      {exportPreview.defaultCa1Applied ? 'Mặc định CA1 (Chưa ĐK)' : 'Chưa ĐK (Để trống)'}
                    </div>
                    <div className="mt-0.5 text-lg font-extrabold text-sky-700 dark:text-sky-300">
                      {exportPreview.unregisteredCount}
                    </div>
                  </div>
                </div>

                {/* Bảng tóm tắt theo Đội trưởng hoặc danh sách NS chưa ĐK */}
                {exportDoiTruong === '__ALL__' && exportPreview.byTeamLead.length > 0 ? (
                  <div className="max-h-52 overflow-auto rounded-lg border border-border">
                    <table className="w-full border-collapse text-xs">
                      <thead className="sticky top-0 bg-muted/90 text-[11px] font-bold text-foreground">
                        <tr>
                          <th className="px-2.5 py-2 text-left">Đội Trưởng</th>
                          <th className="px-2 py-2 text-center">NS Active</th>
                          <th className="px-2 py-2 text-center">Đã ĐK</th>
                          <th className="px-2 py-2 text-center">
                            {exportPreview.defaultCa1Applied ? 'Mặc định CA1' : 'Chưa ĐK'}
                          </th>
                          <th className="px-2 py-2 text-center">Tổng xuất</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {exportPreview.byTeamLead.map((st) => (
                          <tr key={st.doiTruong} className="hover:bg-muted/30">
                            <td className="px-2.5 py-1.5 font-semibold text-foreground">{st.doiTruong}</td>
                            <td className="px-2 py-1.5 text-center">{st.totalActive}</td>
                            <td className="px-2 py-1.5 text-center font-semibold text-emerald-700 dark:text-emerald-400">
                              {st.registeredCount}
                            </td>
                            <td className="px-2 py-1.5 text-center font-semibold text-sky-700 dark:text-sky-400">
                              {exportPreview.defaultCa1Applied ? st.defaultCa1Count : st.unregisteredCount}
                            </td>
                            <td className="px-2 py-1.5 text-center font-bold">{st.totalExportRows}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : exportPreview.unregisteredStaff.length > 0 ? (
                  <div className="space-y-1">
                    <div className="text-[11px] font-bold text-muted-foreground">
                      Danh sách {exportPreview.unregisteredStaff.length} NS Active chưa ĐK (
                      {exportPreview.defaultCa1Applied
                        ? `sẽ điền mặc định CA1 từ ${exportPreview.dateRangeLabel}`
                        : 'để trống ca'}
                      ):
                    </div>
                    <div className="max-h-48 overflow-auto rounded-lg border border-border">
                      <table className="w-full border-collapse text-xs">
                        <thead className="sticky top-0 bg-muted/90 text-[11px] font-bold text-foreground">
                          <tr>
                            <th className="px-2.5 py-1.5 text-left">Mã NV</th>
                            <th className="px-2.5 py-1.5 text-left">Họ Tên</th>
                            <th className="px-2.5 py-1.5 text-left">Block</th>
                            <th className="px-2.5 py-1.5 text-center">Áp dụng</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                          {exportPreview.unregisteredStaff.map((u, i) => (
                            <tr key={`${u.code}-${u.mail}-${i}`} className="hover:bg-muted/30">
                              <td className="px-2.5 py-1.5 font-mono text-[11px]">{u.code || '-'}</td>
                              <td className="px-2.5 py-1.5 font-medium text-foreground">{u.name || u.mail}</td>
                              <td className="px-2.5 py-1.5 text-muted-foreground">{u.block || '-'}</td>
                              <td className="px-2.5 py-1.5 text-center">
                                <Badge
                                  variant="outline"
                                  className={cn(
                                    'text-[10px] font-bold',
                                    exportPreview.defaultCa1Applied
                                      ? 'border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300'
                                      : 'text-muted-foreground'
                                  )}
                                >
                                  {exportPreview.defaultCa1Applied ? 'CA1 cả tháng' : 'Chưa ĐK'}
                                </Badge>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-300">
                    Toàn bộ nhân sự Active trong phạm vi đã đăng ký lịch trực tháng{' '}
                    {String(exportPreview.month).padStart(2, '0')}/{exportPreview.year}.
                  </div>
                )}

                <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                  <span>
                    File Excel gồm 2 sheet: <strong>Lich_Truc</strong> (chuẩn 38 cột Google Sheet + Đội trưởng) &{' '}
                    <strong>Tong_Hop</strong>.
                  </span>
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 font-semibold text-sky-700 hover:underline dark:text-sky-400"
                    onClick={() => void loadExportPreview(exportMonth, exportDoiTruong, exportDefaultCa1Mode, true)}
                    disabled={exportPreviewLoading}
                  >
                    <RefreshCw className={cn('h-3 w-3', exportPreviewLoading && 'animate-spin')} />
                    Làm mới số liệu
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          <DialogFooter className="flex-wrap gap-2">
            <Button variant="outline" onClick={() => setExportModalOpen(false)}>
              Đóng
            </Button>
            <Button
              variant="outline"
              className="gap-1.5 border-emerald-300 bg-emerald-50 font-bold text-emerald-700 hover:bg-emerald-100 hover:text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
              onClick={() => void handleSyncDefaultCa1ToSheet()}
              disabled={
                exportSyncingSheet ||
                exportPreviewLoading ||
                !exportPreview ||
                !exportPreview.defaultCa1Applied ||
                (exportPreview.defaultCa1Count ?? 0) === 0
              }
              title={
                exportPreview?.sheetWriteStatus?.configured
                  ? `Ghi trực tiếp qua ${exportPreview.sheetWriteStatus.label}`
                  : 'Cần cấu hình LICH_TRUC_WEBHOOK_URL trong .env hoặc service_account.json'
              }
            >
              {exportSyncingSheet ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              {exportSyncingSheet
                ? 'Đang up Sheet...'
                : `Up lên Google Sheet (${exportPreview?.defaultCa1Count ?? 0} NS CA1)`}
            </Button>
            <Button
              className="gap-1.5 bg-indigo-600 font-bold text-white hover:bg-indigo-700"
              onClick={() => void handleDownloadLichTrucExcel()}
              disabled={exportDownloading || exportPreviewLoading || !exportPreview}
            >
              {exportDownloading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Download className="h-3.5 w-3.5" />
              )}
              {exportDownloading
                ? 'Đang xuất Excel...'
                : `Tải Excel (${exportPreview?.totalExportRows ?? 0} NS)`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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

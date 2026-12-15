import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Award,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clock,
  Download,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  Search,
  Square,
  TrendingUp,
  Upload,
  Users,
  Wrench,
  X,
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
  cancelRealtimeProgressSync,
  exportRowsToCsv,
  fetchRealtimeProgressReport,
  fetchRealtimeProgressSyncStatus,
  runRealtimeProgressSyncNow,
  saveRealtimeProgressAutoConfig,
  uploadRealtimeProgressFile,
} from './api'
import type {
  RealtimeProgressAutoConfig,
  RealtimeProgressReportResponse,
  RealtimeProgressSyncState,
} from './types'

type SortField = 'hoTen' | 'insideAccount' | 'doiTruong' | 'block' | 'slTk' | 'slBt' | 'tongHoanTat' | 'rtTk' | 'rtBt'
type WorkFilter = 'all' | 'has_work' | 'zero'

function fmtRtHours(v?: number | null): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—'
  return `${Number(v).toFixed(2)}H`
}

function getTodayIsoLocal(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function getInitials(name: string): string {
  const parts = String(name || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (parts.length === 0) return 'NV'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

const TienDoRealtimeTab: React.FC = () => {
  const { currentSelectedBranch } = useBranch()
  const activeBranch = currentSelectedBranch || 'SG01'

  const [queryDate, setQueryDate] = useState<string>(getTodayIsoLocal)
  const [doiTruong, setDoiTruong] = useState<string>('__ALL__')
  const [searchText, setSearchText] = useState<string>('')
  const [workFilter, setWorkFilter] = useState<WorkFilter>('all')

  const [loading, setLoading] = useState<boolean>(false)
  const [error, setError] = useState<string>('')
  const [data, setData] = useState<RealtimeProgressReportResponse | null>(null)

  const [autoConfig, setAutoConfig] = useState<RealtimeProgressAutoConfig>({
    partner: 'Phương Nam-01',
    includeTk: true,
    includeBt: true,
    dailyEnabled: true,
    dailyTimes: ['13:00', '17:00'],
    intervalEnabled: false,
    intervalMinutes: 120,
    finalizeYesterdayEnabled: true,
    finalizeYesterdayTime: '08:03',
  })
  const [syncState, setSyncState] = useState<RealtimeProgressSyncState | null>(null)
  const [triggeringSync, setTriggeringSync] = useState<boolean>(false)

  // Modal cấu hình Lịch Auto (Định kỳ theo mốc + Chu kỳ lặp + Chốt bù hôm qua)
  const [schedModalOpen, setSchedModalOpen] = useState<boolean>(false)
  const [draftDailyEnabled, setDraftDailyEnabled] = useState<boolean>(true)
  const [draftDailyTimes, setDraftDailyTimes] = useState<string[]>(['13:00', '17:00'])
  const [newTimeInput, setNewTimeInput] = useState<string>('15:00')
  const [draftIntervalEnabled, setDraftIntervalEnabled] = useState<boolean>(false)
  const [draftIntervalMinutes, setDraftIntervalMinutes] = useState<string>('120')
  const [draftFinalizeYesterday, setDraftFinalizeYesterday] = useState<boolean>(true)
  const [draftFinalizeTime, setDraftFinalizeTime] = useState<string>('08:03')
  const [savingSched, setSavingSched] = useState<boolean>(false)

  // Modal upload dự phòng
  const [uploadOpen, setUploadOpen] = useState<boolean>(false)
  const [uploadTarget, setUploadTarget] = useState<'tk' | 'bt'>('tk')
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState<boolean>(false)

  const [sortField, setSortField] = useState<SortField>('tongHoanTat')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc')

  const lastCompletedTsRef = useRef<number | null>(null)
  const queryDateRef = useRef<string>(queryDate)
  queryDateRef.current = queryDate

  const loadReport = useCallback(
    async (targetDate: string, lead: string, force = false) => {
      setLoading(true)
      setError('')
      try {
        const res = await fetchRealtimeProgressReport({
          date: targetDate,
          doiTruong: lead,
          branch: activeBranch,
          force,
        })
        setData(res)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Không tải được Báo Cáo Tiến Độ RealTime'
        setError(msg)
        toast.error(msg)
      } finally {
        setLoading(false)
      }
    },
    [activeBranch]
  )

  const pollSyncStatus = useCallback(async () => {
    try {
      const res = await fetchRealtimeProgressSyncStatus()
      if (res.config) setAutoConfig(res.config)
      if (res.state) {
        setSyncState(res.state)
        const ts = Number(res.state.lastCompletedTs || 0)
        if (lastCompletedTsRef.current === null) {
          lastCompletedTsRef.current = ts
        } else if (ts > lastCompletedTsRef.current) {
          lastCompletedTsRef.current = ts
          if (res.state.lastStatus === 'done') {
            toast.success(res.state.message || 'Đổ data Tiến Độ RealTime hoàn tất!')
          } else if (res.state.lastStatus === 'partial') {
            toast.warning(res.state.message || 'Đổ data hoàn tất một phần')
          } else if (res.state.lastStatus === 'error') {
            toast.error(res.state.lastError || 'Đổ data RealTime gặp lỗi')
          }
          if (res.state.lastStatus === 'done' || res.state.lastStatus === 'partial') {
            void loadReport(queryDateRef.current, doiTruong, false)
          }
        }
      }
    } catch {
      // ignore transient errors
    }
  }, [doiTruong, loadReport])

  useEffect(() => {
    void loadReport(queryDate, doiTruong, false)
  }, [queryDate, doiTruong, activeBranch, loadReport])

  useEffect(() => {
    void pollSyncStatus()
  }, [pollSyncStatus])

  useEffect(() => {
    if (!syncState?.running) return
    const timer = window.setInterval(() => {
      void pollSyncStatus()
    }, 2500)
    return () => window.clearInterval(timer)
  }, [syncState?.running, pollSyncStatus])

  const openScheduleModal = () => {
    setDraftDailyEnabled(Boolean(autoConfig.dailyEnabled))
    setDraftDailyTimes(
      autoConfig.dailyTimes?.length ? [...autoConfig.dailyTimes] : ['13:00', '17:00']
    )
    setDraftIntervalEnabled(Boolean(autoConfig.intervalEnabled))
    setDraftIntervalMinutes(String(autoConfig.intervalMinutes || 120))
    setDraftFinalizeYesterday(autoConfig.finalizeYesterdayEnabled !== false)
    setDraftFinalizeTime(autoConfig.finalizeYesterdayTime || '08:03')
    setSchedModalOpen(true)
  }

  const handleAddDraftTime = () => {
    const val = newTimeInput.trim()
    if (!/^\d{2}:\d{2}$/.test(val)) {
      toast.warning('Chọn giờ hợp lệ dạng HH:MM')
      return
    }
    if (!draftDailyTimes.includes(val)) {
      setDraftDailyTimes([...draftDailyTimes, val].sort())
    }
  }

  const handleSaveSchedule = async () => {
    setSavingSched(true)
    try {
      const res = await saveRealtimeProgressAutoConfig({
        dailyEnabled: draftDailyEnabled,
        dailyTimes: draftDailyTimes,
        intervalEnabled: draftIntervalEnabled,
        intervalMinutes: Math.max(15, Number(draftIntervalMinutes) || 120),
        finalizeYesterdayEnabled: draftFinalizeYesterday,
        finalizeYesterdayTime: draftFinalizeTime || '08:03',
      })
      if (res.config) setAutoConfig(res.config)
      if (res.state) setSyncState(res.state)
      setSchedModalOpen(false)
      toast.success('Đã lưu lịch Auto Đổ Data Tiến Độ RealTime!')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Lưu lịch thất bại')
    } finally {
      setSavingSched(false)
    }
  }

  const handleRunSync = async () => {
    setTriggeringSync(true)
    try {
      const res = await runRealtimeProgressSyncNow({
        date: queryDate,
        partner: autoConfig.partner || 'Phương Nam-01',
        includeTk: true,
        includeBt: true,
      })
      if (res.state) setSyncState(res.state)
      toast.info(res.message || `Đang đổ data RealTime ngày ${queryDate}...`)
      window.setTimeout(() => void pollSyncStatus(), 1200)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Không khởi chạy được Đổ Data RealTime')
    } finally {
      setTriggeringSync(false)
    }
  }

  const handleCancelSync = async () => {
    try {
      const res = await cancelRealtimeProgressSync()
      if (res.state) setSyncState(res.state)
      toast.info(res.message || 'Đã gửi lệnh dừng')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Không dừng được tiến trình')
    }
  }

  const handleUploadSubmit = async () => {
    if (!uploadFile) {
      toast.warning('Vui lòng chọn file Excel/CSV')
      return
    }
    setUploading(true)
    try {
      const res = await uploadRealtimeProgressFile(uploadTarget, uploadFile, queryDate)
      toast.success(res.message || `Đã nạp ${res.count} dòng vào ${res.table}`)
      setUploadOpen(false)
      setUploadFile(null)
      await loadReport(queryDate, doiTruong, false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Nạp file thất bại')
    } finally {
      setUploading(false)
    }
  }

  const filteredRows = useMemo(() => {
    const base = data?.rows || []
    const q = searchText.trim().toLowerCase()
    const list = base.filter((r) => {
      if (workFilter === 'has_work' && r.tongHoanTat <= 0) return false
      if (workFilter === 'zero' && r.tongHoanTat > 0) return false
      if (!q) return true
      const hay = `${r.hoTen} ${r.insideAccount} ${r.maNv} ${r.block} ${r.doiTruong}`.toLowerCase()
      return hay.includes(q)
    })

    return [...list].sort((a, b) => {
      const dir = sortDir === 'asc' ? 1 : -1
      if (sortField === 'slTk' || sortField === 'slBt' || sortField === 'tongHoanTat') {
        const diff = a[sortField] - b[sortField]
        return diff !== 0 ? diff * dir : a.hoTen.localeCompare(b.hoTen, 'vi')
      }
      if (sortField === 'rtTk' || sortField === 'rtBt') {
        const av = a[sortField]
        const bv = b[sortField]
        if (av == null && bv == null) return a.hoTen.localeCompare(b.hoTen, 'vi')
        if (av == null) return 1
        if (bv == null) return -1
        return av !== bv ? (av - bv) * dir : a.hoTen.localeCompare(b.hoTen, 'vi')
      }
      return String(a[sortField] || '').localeCompare(String(b[sortField] || ''), 'vi') * dir
    })
  }, [data?.rows, searchText, workFilter, sortField, sortDir])

  const rtHighlights = useMemo(() => {
    const base = data?.rows || []
    const nonPc02 = base.filter(
      (r) => !String(r.block || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().includes('chien dich pc02')
    )
    const top3Nsld = [...base]
      .filter((r) => r.tongHoanTat > 0)
      .sort((a, b) => b.tongHoanTat - a.tongHoanTat || b.slBt - a.slBt || a.hoTen.localeCompare(b.hoTen, 'vi'))
      .slice(0, 3)
    const fastRt = base.filter(
      (r) => (r.rtTk != null && r.rtTk < 15) || (r.rtBt != null && r.rtBt < 8)
    )
    const highRtTk = [...nonPc02]
      .filter((r) => r.rtTk != null)
      .sort((a, b) => (b.rtTk ?? 0) - (a.rtTk ?? 0))
      .slice(0, 2)
    const highRtBt = [...nonPc02]
      .filter((r) => r.rtBt != null)
      .sort((a, b) => (b.rtBt ?? 0) - (a.rtBt ?? 0))
      .slice(0, 2)
    return {
      top3Nsld,
      fastRt,
      highRtTk,
      highRtBt,
      highRtTkSet: new Set(highRtTk.map((r) => r.insideAccount)),
      highRtBtSet: new Set(highRtBt.map((r) => r.insideAccount)),
    }
  }, [data?.rows])

  const totals = useMemo(() => {
    let tk = 0
    let bt = 0
    let withWork = 0
    let maxRow = 1
    for (const r of filteredRows) {
      tk += r.slTk
      bt += r.slBt
      if (r.tongHoanTat > 0) withWork++
      if (r.tongHoanTat > maxRow) maxRow = r.tongHoanTat
    }
    const total = tk + bt
    const activePct = filteredRows.length > 0 ? Math.round((withWork / filteredRows.length) * 100) : 0
    const avgPerActive = withWork > 0 ? (total / withWork).toFixed(1) : '0.0'
    return { tk, bt, total, withWork, count: filteredRows.length, maxRow, activePct, avgPerActive }
  }, [filteredRows])

  const isAutoActive = Boolean(
    (autoConfig.dailyEnabled && autoConfig.dailyTimes?.length) || autoConfig.intervalEnabled
  )

  const autoLabelSummary = useMemo(() => {
    const parts: string[] = []
    if (autoConfig.dailyEnabled && autoConfig.dailyTimes?.length) {
      parts.push(autoConfig.dailyTimes.join(', '))
    }
    if (autoConfig.intervalEnabled) {
      parts.push(`Lặp ${autoConfig.intervalMinutes}p`)
    }
    return parts.join(' + ') || 'Đang tắt'
  }, [autoConfig])

  const toggleSort = (field: SortField) => {
    if (sortField === field) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortField(field)
      setSortDir(
        field === 'hoTen' || field === 'insideAccount' || field === 'doiTruong' || field === 'block'
          ? 'asc'
          : 'desc'
      )
    }
  }

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) return <ArrowUpDown className="ml-1 inline h-3 w-3 opacity-40" />
    return sortDir === 'asc' ? (
      <ArrowUp className="ml-1 inline h-3 w-3 text-indigo-600 dark:text-indigo-400" />
    ) : (
      <ArrowDown className="ml-1 inline h-3 w-3 text-indigo-600 dark:text-indigo-400" />
    )
  }

  const handleExportCsv = () => {
    if (filteredRows.length === 0) {
      toast.warning('Không có dữ liệu để xuất!')
      return
    }
    exportRowsToCsv(
      ['STT', 'Họ và tên NV', 'Inside Account', 'Đội Trưởng', 'Block', 'SL Hoàn Tất TK', 'SL Hoàn Tất BT', 'Tổng Slg Hoàn Tất', 'RT-TK (H)', 'RT-BT (H)'],
      filteredRows.map((r, idx) => [
        idx + 1,
        r.hoTen,
        r.insideAccount,
        r.doiTruong,
        r.block,
        r.slTk,
        r.slBt,
        r.tongHoanTat,
        r.rtTk != null ? `${r.rtTk.toFixed(2)}H` : '',
        r.rtBt != null ? `${r.rtBt.toFixed(2)}H` : '',
      ]),
      `Tien_Do_RealTime_${queryDate}.csv`
    )
    toast.success(`Đã xuất ${filteredRows.length} dòng ra CSV`)
  }

  return (
    <div className="space-y-4">
      {/* HERO HEADER BANNER */}
      <div className="relative overflow-hidden rounded-2xl border border-indigo-200/70 bg-gradient-to-r from-slate-900 via-indigo-950 to-sky-950 p-4 text-white shadow-sm dark:border-indigo-900/60">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/20">
                <Activity className="h-4.5 w-4.5 text-emerald-300" />
              </div>
              <h1 className="text-base font-extrabold tracking-tight sm:text-lg">
                Báo Cáo Tiến Độ Hoàn Tất RealTime
              </h1>
              <Badge className="border-0 bg-white/15 text-[11px] font-bold text-sky-100 hover:bg-white/20">
                Ngày {data?.queryDateLabel || queryDate}
              </Badge>
              {syncState?.nextRunAt && isAutoActive && (
                <Badge className="border-0 bg-emerald-500/20 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25">
                  <Clock className="mr-1 h-3 w-3" />
                  Kế tiếp: {syncState.nextRunAt}
                </Badge>
              )}
            </div>
            <p className="text-xs text-slate-300">
              Tổng hợp sản lượng hoàn tất trong ngày từ Supabase (<strong>ht_tk_theo_ngay</strong> &{' '}
              <strong>ht_bt_theo_ngay</strong>) · Lịch Auto: <strong className="text-emerald-300">{autoLabelSummary}</strong>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {syncState?.running ? (
              <Button
                size="sm"
                variant="destructive"
                className="h-9 gap-1.5 rounded-xl px-3.5 text-xs font-bold shadow-sm"
                onClick={() => void handleCancelSync()}
              >
                <Square className="h-3.5 w-3.5" />
                Dừng ({syncState.percent}%)
              </Button>
            ) : (
              <Button
                size="sm"
                className="h-9 gap-1.5 rounded-xl bg-emerald-500 px-3.5 text-xs font-extrabold text-slate-950 shadow-sm hover:bg-emerald-400"
                onClick={() => void handleRunSync()}
                disabled={triggeringSync}
              >
                {triggeringSync ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5 fill-current" />
                )}
                Đổ Data RealTime
              </Button>
            )}

            <Button
              size="sm"
              variant="outline"
              className="h-9 gap-1.5 rounded-xl border-white/25 bg-white/10 px-3 text-xs font-bold text-white hover:bg-white/20 hover:text-white"
              onClick={openScheduleModal}
            >
              <CalendarClock className="h-3.5 w-3.5 text-amber-300" />
              Lịch Auto
              {isAutoActive && <span className="h-2 w-2 rounded-full bg-emerald-400" />}
            </Button>

            <AutoCenterBadge
              running={Boolean(syncState?.running)}
              percent={syncState?.percent || 0}
              active={isAutoActive}
              label="Auto Center"
              className="h-9 rounded-xl border-white/20 bg-white/10 text-white hover:bg-white/20"
            />
          </div>
        </div>

        {/* THANH TIẾN TRÌNH TRỰC TIẾP KHI ĐANG ĐỔ DATA */}
        {syncState?.running && (
          <div className="mt-3 space-y-1.5 rounded-xl bg-black/25 px-3.5 py-2.5 text-xs ring-1 ring-white/10">
            <div className="flex items-center justify-between gap-2 font-semibold text-amber-200">
              <span className="flex items-center gap-1.5">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {syncState.message || 'Đang đổ data từ FPT Inside...'}
              </span>
              <span className="font-mono font-bold">{syncState.percent}%</span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/15">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-sky-400 transition-all duration-300"
                style={{ width: `${Math.min(100, Math.max(5, syncState.percent))}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* 4 THẺ KPI NỔI BẬT */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="relative overflow-hidden rounded-2xl border border-indigo-200/80 bg-card p-4 shadow-xs dark:border-indigo-900/60">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-indigo-500 to-violet-500" />
          <div className="flex items-start justify-between">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                Tổng Hoàn Tất
              </div>
              <div className="mt-1.5 text-3xl font-black tracking-tight text-indigo-700 dark:text-indigo-300">
                {totals.total}
              </div>
              <div className="mt-1 text-[11px] font-medium text-muted-foreground">
                TB <strong className="text-foreground">{totals.avgPerActive}</strong> ca / NS có sản lượng
              </div>
            </div>
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
              <TrendingUp className="h-5 w-5" />
            </div>
          </div>
        </div>

        <div className="relative overflow-hidden rounded-2xl border border-emerald-200/80 bg-card p-4 shadow-xs dark:border-emerald-900/60">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-emerald-500 to-teal-500" />
          <div className="flex items-start justify-between">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
                Triển Khai (TK)
              </div>
              <div className="mt-1.5 text-3xl font-black tracking-tight text-emerald-700 dark:text-emerald-300">
                {totals.tk}
              </div>
              <div className="mt-1 truncate text-[11px] text-muted-foreground">
                {data?.summary?.tkLatestTime ? `Ca cuối: ${data.summary.tkLatestTime}` : 'ht_tk_theo_ngay'}
              </div>
            </div>
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400">
              <Zap className="h-5 w-5" />
            </div>
          </div>
        </div>

        <div className="relative overflow-hidden rounded-2xl border border-sky-200/80 bg-card p-4 shadow-xs dark:border-sky-900/60">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-sky-500 to-cyan-500" />
          <div className="flex items-start justify-between">
            <div>
              <div className="text-[11px] font-bold uppercase tracking-wider text-sky-700 dark:text-sky-400">
                Bảo Trì (BT)
              </div>
              <div className="mt-1.5 text-3xl font-black tracking-tight text-sky-700 dark:text-sky-300">
                {totals.bt}
              </div>
              <div className="mt-1 truncate text-[11px] text-muted-foreground">
                {data?.summary?.btLatestTime ? `Ca cuối: ${data.summary.btLatestTime}` : 'ht_bt_theo_ngay'}
              </div>
            </div>
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-sky-50 text-sky-600 dark:bg-sky-950/60 dark:text-sky-400">
              <Wrench className="h-5 w-5" />
            </div>
          </div>
        </div>

        <div className="relative overflow-hidden rounded-2xl border border-amber-200/80 bg-card p-4 shadow-xs dark:border-amber-900/60">
          <div className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-amber-500 to-orange-500" />
          <div className="flex items-start justify-between">
            <div className="w-full pr-2">
              <div className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                NS Có Sản Lượng
              </div>
              <div className="mt-1.5 flex items-baseline gap-1.5">
                <span className="text-3xl font-black tracking-tight text-foreground">{totals.withWork}</span>
                <span className="text-xs font-bold text-muted-foreground">/ {totals.count} NS ({totals.activePct}%)</span>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-amber-500 to-emerald-500 transition-all"
                  style={{ width: `${totals.activePct}%` }}
                />
              </div>
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400">
              <Users className="h-5 w-5" />
            </div>
          </div>
        </div>
      </div>

      {/* THANH BỘ LỌC TINH GỌN */}
      <div className="rounded-2xl border border-border bg-card p-3.5 shadow-xs">
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="w-full sm:w-40">
            <label className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
              Ngày hoàn tất
            </label>
            <Input
              type="date"
              value={queryDate}
              onChange={(e) => setQueryDate(e.target.value)}
              className="h-9 rounded-xl text-xs font-semibold"
            />
          </div>

          <div className="min-w-[180px] flex-1 sm:max-w-[240px]">
            <label className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
              Đội Trưởng
            </label>
            <select
              value={doiTruong}
              onChange={(e) => setDoiTruong(e.target.value)}
              className="flex h-9 w-full rounded-xl border border-input bg-background px-3 text-xs font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="__ALL__">-- Tất cả Đội Trưởng --</option>
              {(data?.teamLeads || []).map((tl) => (
                <option key={tl} value={tl}>
                  {tl}
                </option>
              ))}
            </select>
          </div>

          <div className="min-w-[200px] flex-1 sm:max-w-[280px]">
            <label className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
              Tìm kiếm Nhân Viên
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Họ tên, PNC01.xxx, Block..."
                className="h-9 rounded-xl pl-8 text-xs"
              />
            </div>
          </div>

          {/* Quick filter pills */}
          <div className="flex items-center rounded-xl border border-border bg-muted/40 p-0.5 text-xs font-bold">
            {(
              [
                ['all', 'Tất cả'],
                ['has_work', 'Có ca (>0)'],
                ['zero', 'Chưa có (0)'],
              ] as [WorkFilter, string][]
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setWorkFilter(key)}
                className={cn(
                  'rounded-lg px-2.5 py-1.5 text-[11px] transition-all',
                  workFilter === key
                    ? 'bg-background text-foreground shadow-2xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              className="h-9 gap-1.5 rounded-xl px-2.5 text-xs font-bold"
              onClick={() => setQueryDate(getTodayIsoLocal())}
              disabled={loading}
            >
              <Calendar className="h-3.5 w-3.5" />
              Hôm nay
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-9 gap-1.5 rounded-xl px-2.5 text-xs font-bold text-sky-700 dark:text-sky-400"
              onClick={() => void loadReport(queryDate, doiTruong, true)}
              disabled={loading}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
              Làm mới
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-9 gap-1.5 rounded-xl px-2.5 text-xs font-bold"
              onClick={() => setUploadOpen(true)}
            >
              <Upload className="h-3.5 w-3.5" />
              Upload
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-9 gap-1.5 rounded-xl px-2.5 text-xs font-bold"
              onClick={handleExportCsv}
            >
              <Download className="h-3.5 w-3.5" />
              CSV
            </Button>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-xs font-medium text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
          {error}
        </div>
      )}

      {/* TUYÊN DƯƠNG & PHÊ BÌNH NHANH */}
      {(rtHighlights.top3Nsld.length > 0 || rtHighlights.fastRt.length > 0 || rtHighlights.highRtTk.length > 0 || rtHighlights.highRtBt.length > 0) && (
        <div className="grid gap-2.5 lg:grid-cols-2">
          <div className="space-y-1.5 rounded-xl border border-emerald-500/35 bg-emerald-500/5 p-3 text-xs">
            <div className="font-extrabold text-emerald-700 dark:text-emerald-300">
              🏆 TUYÊN DƯƠNG (Top 3 NSLD tốt nhất · RT-TK &lt; 15H / RT-BT &lt; 8H)
            </div>
            {rtHighlights.top3Nsld.length > 0 && (
              <p className="text-[11.5px] text-foreground">
                <strong>Top 3 NSLD:</strong>{' '}
                {rtHighlights.top3Nsld.map((r, i) => `#${i + 1} ${r.hoTen} (${r.tongHoanTat} ca)`).join(' · ')}
              </p>
            )}
            {rtHighlights.fastRt.length > 0 && (
              <p className="text-[11.5px] text-emerald-800 dark:text-emerald-200">
                <strong>RT đạt chuẩn:</strong>{' '}
                {rtHighlights.fastRt
                  .slice(0, 8)
                  .map((r) => {
                    const tags: string[] = []
                    if (r.rtTk != null && r.rtTk < 15) tags.push(`TK ${fmtRtHours(r.rtTk)}`)
                    if (r.rtBt != null && r.rtBt < 8) tags.push(`BT ${fmtRtHours(r.rtBt)}`)
                    return `${r.hoTen} (${tags.join('/')})`
                  })
                  .join(', ')}
                {rtHighlights.fastRt.length > 8 ? ` (+${rtHighlights.fastRt.length - 8} NS)` : ''}
              </p>
            )}
          </div>

          <div className="space-y-1.5 rounded-xl border border-rose-500/35 bg-rose-500/5 p-3 text-xs">
            <div className="font-extrabold text-rose-700 dark:text-rose-300">
              ⚠️ PHÊ BÌNH RT CAO NHẤT (Top 2 RT-TK &amp; Top 2 RT-BT · loại trừ Chiến Dịch PC02)
            </div>
            {rtHighlights.highRtTk.length > 0 && (
              <p className="text-[11.5px] text-foreground">
                <strong>Top 2 RT-TK cao:</strong>{' '}
                {rtHighlights.highRtTk.map((r, i) => `#${i + 1} ${r.hoTen} (${fmtRtHours(r.rtTk)})`).join(' · ')}
              </p>
            )}
            {rtHighlights.highRtBt.length > 0 && (
              <p className="text-[11.5px] text-foreground">
                <strong>Top 2 RT-BT cao:</strong>{' '}
                {rtHighlights.highRtBt.map((r, i) => `#${i + 1} ${r.hoTen} (${fmtRtHours(r.rtBt)})`).join(' · ')}
              </p>
            )}
          </div>
        </div>
      )}

      {/* BẢNG CHI TIẾT XẾP HẠNG & TIẾN ĐỘ NHÂN VIÊN */}
      <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/25 px-4 py-3">
          <div className="flex items-center gap-2">
            <Award className="h-4 w-4 text-amber-500" />
            <h2 className="text-sm font-extrabold text-foreground">
              Bảng Tiến Độ Hoàn Tất Theo Nhân Sự · {data?.queryDateLabel || queryDate}
            </h2>
            <Badge variant="outline" className="rounded-full text-[11px] font-bold">
              {filteredRows.length} NS
            </Badge>
          </div>
          {syncState?.lastCompletedAt && (
            <span className="text-[11px] text-muted-foreground">
              Cập nhật gần nhất: <strong className="text-foreground">{syncState.lastCompletedAt}</strong> · {syncState.lastSummary}
            </span>
          )}
        </div>

        <div className="max-h-[580px] overflow-auto">
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-slate-100/95 text-[11px] font-extrabold uppercase tracking-wide text-slate-700 backdrop-blur dark:bg-slate-900/95 dark:text-slate-200">
              <tr>
                <th className="w-14 border-b border-border px-3 py-3 text-center">Hạng</th>
                <th
                  className="cursor-pointer border-b border-border px-3 py-3 text-left"
                  onClick={() => toggleSort('hoTen')}
                >
                  Họ và tên NV {renderSortIcon('hoTen')}
                </th>
                <th
                  className="cursor-pointer border-b border-border px-3 py-3 text-left"
                  onClick={() => toggleSort('insideAccount')}
                >
                  Inside Account {renderSortIcon('insideAccount')}
                </th>
                <th
                  className="cursor-pointer border-b border-border px-3 py-3 text-left"
                  onClick={() => toggleSort('doiTruong')}
                >
                  Đội Trưởng {renderSortIcon('doiTruong')}
                </th>
                <th
                  className="cursor-pointer border-b border-border px-3 py-3 text-left"
                  onClick={() => toggleSort('block')}
                >
                  Block {renderSortIcon('block')}
                </th>
                <th
                  className="cursor-pointer border-b border-border px-3 py-3 text-center"
                  onClick={() => toggleSort('slTk')}
                >
                  SL TK {renderSortIcon('slTk')}
                </th>
                <th
                  className="cursor-pointer border-b border-border px-3 py-3 text-center"
                  onClick={() => toggleSort('slBt')}
                >
                  SL BT {renderSortIcon('slBt')}
                </th>
                <th
                  className="w-40 cursor-pointer border-b border-border px-3 py-3 text-center"
                  onClick={() => toggleSort('tongHoanTat')}
                >
                  Slg Hoàn Tất {renderSortIcon('tongHoanTat')}
                </th>
                <th
                  className="cursor-pointer border-b border-border px-3 py-3 text-center"
                  onClick={() => toggleSort('rtTk')}
                  title="(Ngày hoàn tất - Ngày tạo PTC) * 24 giờ (loại trừ Swap & HĐ SGG)"
                >
                  RT-TK {renderSortIcon('rtTk')}
                </th>
                <th
                  className="cursor-pointer border-b border-border px-3 py-3 text-center"
                  onClick={() => toggleSort('rtBt')}
                  title="(Ngày hoàn thành - Ngày checklist) * 24 giờ"
                >
                  RT-BT {renderSortIcon('rtBt')}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/70">
              {loading && filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 text-center text-muted-foreground">
                    <Loader2 className="mr-2 inline h-4 w-4 animate-spin" />
                    Đang tải dữ liệu Tiến Độ RealTime...
                  </td>
                </tr>
              ) : filteredRows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 text-center text-muted-foreground">
                    Chưa có dữ liệu cho ngày {data?.queryDateLabel || queryDate}. Bấm{' '}
                    <strong>Đổ Data RealTime</strong> để kéo dữ liệu từ FPT Inside.
                  </td>
                </tr>
              ) : (
                filteredRows.map((row, idx) => {
                  const isTop = row.tongHoanTat > 0 && idx < 3 && sortField === 'tongHoanTat' && sortDir === 'desc'
                  const barPct = Math.round((row.tongHoanTat / totals.maxRow) * 100)
                  const tkPct = row.tongHoanTat > 0 ? Math.round((row.slTk / row.tongHoanTat) * 100) : 0
                  return (
                    <tr
                      key={row.insideAccount}
                      className={cn(
                        'transition-colors hover:bg-indigo-50/40 dark:hover:bg-indigo-950/20',
                        idx % 2 === 1 && 'bg-muted/15'
                      )}
                    >
                      <td className="px-3 py-2.5 text-center">
                        {isTop ? (
                          <span
                            className={cn(
                              'inline-flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-black shadow-2xs',
                              idx === 0
                                ? 'bg-amber-400 text-amber-950'
                                : idx === 1
                                  ? 'bg-slate-300 text-slate-900'
                                  : 'bg-orange-300 text-orange-950'
                            )}
                          >
                            {idx + 1}
                          </span>
                        ) : (
                          <span className="font-mono text-[11px] font-semibold text-muted-foreground">
                            {idx + 1}
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <div
                            className={cn(
                              'flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10px] font-extrabold',
                              row.tongHoanTat > 0
                                ? 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300'
                                : 'bg-muted text-muted-foreground'
                            )}
                          >
                            {getInitials(row.hoTen)}
                          </div>
                          <span className="font-bold text-foreground">{row.hoTen}</span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="rounded-md bg-sky-50 px-2 py-0.5 font-mono text-[11px] font-bold text-sky-700 dark:bg-sky-950/50 dark:text-sky-300">
                          {row.insideAccount}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 font-medium text-muted-foreground">{row.doiTruong}</td>
                      <td className="px-3 py-2.5 text-muted-foreground">{row.block || '—'}</td>
                      <td className="px-3 py-2.5 text-center">
                        <span
                          className={cn(
                            'inline-block min-w-[28px] rounded-md px-1.5 py-0.5 font-extrabold',
                            row.slTk > 0
                              ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300'
                              : 'text-muted-foreground/60'
                          )}
                        >
                          {row.slTk}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-center">
                        <span
                          className={cn(
                            'inline-block min-w-[28px] rounded-md px-1.5 py-0.5 font-extrabold',
                            row.slBt > 0
                              ? 'bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300'
                              : 'text-muted-foreground/60'
                          )}
                        >
                          {row.slBt}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2">
                          <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                            {row.tongHoanTat > 0 && (
                              <div
                                className="flex h-full overflow-hidden rounded-full"
                                style={{ width: `${Math.max(8, barPct)}%` }}
                              >
                                <div
                                  className="h-full bg-emerald-500"
                                  style={{ width: `${tkPct}%` }}
                                />
                                <div
                                  className="h-full bg-sky-500"
                                  style={{ width: `${100 - tkPct}%` }}
                                />
                              </div>
                            )}
                          </div>
                          <Badge
                            className={cn(
                              'min-w-[34px] justify-center rounded-lg font-black',
                              row.tongHoanTat > 0
                                ? 'bg-indigo-600 text-white hover:bg-indigo-600'
                                : 'bg-muted text-muted-foreground hover:bg-muted'
                            )}
                          >
                            {row.tongHoanTat}
                          </Badge>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-center font-mono font-bold">
                        {row.rtTk != null ? (
                          <span
                            className={cn(
                              'inline-block rounded-md px-2 py-0.5 text-[11px]',
                              rtHighlights.highRtTkSet.has(row.insideAccount)
                                ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                                : row.rtTk < 15
                                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                            )}
                            title={`Trung bình trên ${row.rtTkCount || 0} HĐ TK (đã loại Swap & SGG)`}
                          >
                            {fmtRtHours(row.rtTk)}
                          </span>
                        ) : (
                          <span className="text-muted-foreground/50">—</span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-center font-mono font-bold">
                        {row.rtBt != null ? (
                          <span
                            className={cn(
                              'inline-block rounded-md px-2 py-0.5 text-[11px]',
                              rtHighlights.highRtBtSet.has(row.insideAccount)
                                ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                                : row.rtBt < 8
                                  ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                  : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                            )}
                            title={`Trung bình trên ${row.rtBtCount || 0} ca BT`}
                          >
                            {fmtRtHours(row.rtBt)}
                          </span>
                        ) : (
                          <span className="text-muted-foreground/50">—</span>
                        )}
                      </td>
                    </tr>
                  )
                })
              )}
            </tbody>
            {filteredRows.length > 0 && (
              <tfoot className="sticky bottom-0 bg-slate-100/95 text-xs font-black text-foreground backdrop-blur dark:bg-slate-900/95">
                <tr>
                  <td colSpan={5} className="border-t border-border px-3 py-3 text-right">
                    TỔNG CỘNG ({filteredRows.length} nhân sự):
                  </td>
                  <td className="border-t border-border px-3 py-3 text-center text-emerald-700 dark:text-emerald-400">
                    {totals.tk}
                  </td>
                  <td className="border-t border-border px-3 py-3 text-center text-sky-700 dark:text-sky-400">
                    {totals.bt}
                  </td>
                  <td className="border-t border-border px-3 py-3 text-center text-indigo-700 dark:text-indigo-300">
                    {totals.total}
                  </td>
                  <td className="border-t border-border px-3 py-3 text-center font-mono text-emerald-700 dark:text-emerald-300">
                    {fmtRtHours(data?.summary?.avgRtTk)}
                  </td>
                  <td className="border-t border-border px-3 py-3 text-center font-mono text-sky-700 dark:text-sky-300">
                    {fmtRtHours(data?.summary?.avgRtBt)}
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>

      {/* MODAL CẤU HÌNH LỊCH AUTO ĐỔ DATA (MỐC CỐ ĐỊNH 13:00 & 17:00 + CHU KỲ LẶP) */}
      <Dialog open={schedModalOpen} onOpenChange={setSchedModalOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-extrabold">
              <CalendarClock className="h-4 w-4 text-indigo-600" />
              Lịch Auto Đổ Data Tiến Độ RealTime
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-4 py-1 text-xs">
            {/* Chế độ 1: Mốc cố định hàng ngày */}
            <div className="space-y-2.5 rounded-xl border border-border bg-muted/20 p-3">
              <label className="flex cursor-pointer items-center justify-between font-bold text-foreground">
                <span>Định kỳ theo mốc giờ cố định trong ngày</span>
                <input
                  type="checkbox"
                  checked={draftDailyEnabled}
                  onChange={(e) => setDraftDailyEnabled(e.target.checked)}
                  className="h-4 w-4 accent-indigo-600"
                />
              </label>
              <p className="text-[11px] text-muted-foreground">
                Khuyến nghị: <strong>13:00</strong> (đổ lần 1 giữa ngày) và <strong>17:00</strong> (đổ lần 2 chốt cuối ngày).
              </p>
              <div className="flex flex-wrap gap-1.5">
                {draftDailyTimes.map((t) => (
                  <Badge
                    key={t}
                    variant="outline"
                    className="gap-1 border-indigo-300 bg-indigo-50 px-2 py-1 font-mono text-xs font-bold text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300"
                  >
                    {t}
                    <button
                      type="button"
                      onClick={() => setDraftDailyTimes(draftDailyTimes.filter((x) => x !== t))}
                      className="ml-0.5 hover:text-red-600"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </Badge>
                ))}
              </div>
              <div className="flex items-center gap-2">
                <Input
                  type="time"
                  value={newTimeInput}
                  onChange={(e) => setNewTimeInput(e.target.value)}
                  className="h-8 w-32 text-xs"
                />
                <Button size="sm" variant="outline" className="h-8 gap-1 text-xs font-bold" onClick={handleAddDraftTime}>
                  <Plus className="h-3.5 w-3.5" /> Thêm mốc
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto h-8 text-[11px] font-bold text-indigo-600"
                  onClick={() => {
                    setDraftDailyEnabled(true)
                    setDraftDailyTimes(['13:00', '17:00'])
                  }}
                >
                  Đặt chuẩn 13:00 & 17:00
                </Button>
              </div>
            </div>

            {/* Chế độ 2: Chu kỳ lặp */}
            <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-3">
              <label className="flex cursor-pointer items-center justify-between font-bold text-foreground">
                <span>Lặp theo chu kỳ (phút)</span>
                <input
                  type="checkbox"
                  checked={draftIntervalEnabled}
                  onChange={(e) => setDraftIntervalEnabled(e.target.checked)}
                  className="h-4 w-4 accent-indigo-600"
                />
              </label>
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">Tự động đổ lại sau mỗi</span>
                <Input
                  type="number"
                  min={15}
                  max={720}
                  value={draftIntervalMinutes}
                  onChange={(e) => setDraftIntervalMinutes(e.target.value)}
                  className="h-8 w-20 text-xs"
                />
                <span className="text-muted-foreground">phút</span>
              </div>
            </div>
            {/* Chế độ 3: Chốt bù trọn ngày hôm qua (không sót ca hoàn tất sau 17:00) */}
            <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 dark:border-emerald-900 dark:bg-emerald-950/25">
              <label className="flex cursor-pointer items-center justify-between font-bold text-emerald-900 dark:text-emerald-200">
                <span>Tự động chốt bù toàn bộ ngày hôm qua (ca sau 17:00)</span>
                <input
                  type="checkbox"
                  checked={draftFinalizeYesterday}
                  onChange={(e) => setDraftFinalizeYesterday(e.target.checked)}
                  className="h-4 w-4 accent-emerald-600"
                />
              </label>
              <p className="text-[11px] text-emerald-800/80 dark:text-emerald-300/80">
                Sáng hôm sau tự kéo trọn ngày hôm qua (00:00–23:59) để lấy đủ 100% ca anh em hoàn tất sau 17:00 (kể cả khi tối tắt máy, sáng mở lên vẫn tự bù).
              </p>
              <div className="flex items-center gap-2">
                <span className="text-muted-foreground">Bắt đầu chốt bù từ</span>
                <Input
                  type="time"
                  value={draftFinalizeTime}
                  onChange={(e) => setDraftFinalizeTime(e.target.value)}
                  className="h-8 w-28 text-xs"
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSchedModalOpen(false)}>
              Hủy
            </Button>
            <Button
              className="gap-1.5 bg-indigo-600 font-bold text-white hover:bg-indigo-700"
              onClick={() => void handleSaveSchedule()}
              disabled={savingSched}
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {savingSched ? 'Đang lưu...' : 'Lưu lịch Auto'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* DIALOG UPLOAD EXCEL DỰ PHÒNG */}
      <Dialog open={uploadOpen} onOpenChange={setUploadOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-extrabold">
              <Upload className="h-4 w-4 text-indigo-600" />
              Upload Excel Tiến Độ RealTime (Dự phòng)
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-1 text-xs">
            <div>
              <label className="mb-1 block font-bold">Bảng đích trên Supabase</label>
              <select
                value={uploadTarget}
                onChange={(e) => setUploadTarget(e.target.value as 'tk' | 'bt')}
                className="flex h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs font-medium"
              >
                <option value="tk">Triển Khai — bảng ht_tk_theo_ngay (Cột D: Tổ/Account, Cột I: Ngày hoàn tất)</option>
                <option value="bt">Bảo Trì — bảng ht_bt_theo_ngay (Cột I: Nhân viên, Cột P: Ngày hoàn thành)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block font-bold">File Excel / CSV từ FPT Inside</label>
              <Input
                type="file"
                accept=".xlsx,.xls,.csv"
                onChange={(e) => setUploadFile(e.target.files?.[0] || null)}
                className="h-9 text-xs"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setUploadOpen(false)}>
              Hủy
            </Button>
            <Button onClick={() => void handleUploadSubmit()} disabled={uploading || !uploadFile}>
              {uploading ? 'Đang nạp...' : 'Nạp vào Supabase'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export default TienDoRealtimeTab

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Calendar,
  Clock,
  Download,
  Play,
  RefreshCw,
  Search,
  Settings,
  Square,
  Users,
  Zap,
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
  cancelLichTrucAutoUpdate,
  exportRowsToCsv,
  fetchLichTrucAutoUpdateStatus,
  fetchLichTrucDashboard,
  runLichTrucAutoUpdateNow,
  saveLichTrucAutoUpdateConfig,
  saveLichTrucThresholds,
} from './api'
import type {
  LichTrucAutoUpdateConfig,
  LichTrucAutoUpdateState,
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

  // ── State Update tự động Lịch Trực (tận dụng QA/QS ton_bt + ton_tk) ──
  const [autoModalOpen, setAutoModalOpen] = useState<boolean>(false)
  const [autoConfig, setAutoConfig] = useState<LichTrucAutoUpdateConfig>({
    enabled: false,
    intervalMinutes: 30,
    branch: activeBranch,
    includeTonBt: true,
    includeTonTk: true,
  })
  const [autoState, setAutoState] = useState<LichTrucAutoUpdateState | null>(null)
  const [draftEnabled, setDraftEnabled] = useState<boolean>(false)
  const [draftInterval, setDraftInterval] = useState<string>('30')
  const [draftIncludeBt, setDraftIncludeBt] = useState<boolean>(true)
  const [draftIncludeTk, setDraftIncludeTk] = useState<boolean>(true)
  const [savingAutoCfg, setSavingAutoCfg] = useState<boolean>(false)
  const [triggeringAuto, setTriggeringAuto] = useState<boolean>(false)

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

  const syncAutoUpdateStatus = useCallback(
    async (syncDraft = false) => {
      try {
        const res = await fetchLichTrucAutoUpdateStatus()
        if (res.config) {
          setAutoConfig(res.config)
          if (syncDraft) {
            setDraftEnabled(res.config.enabled)
            setDraftInterval(String(res.config.intervalMinutes))
            setDraftIncludeBt(res.config.includeTonBt)
            setDraftIncludeTk(res.config.includeTonTk)
          }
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
    },
    [loadData]
  )

  useEffect(() => {
    void loadData(ltDate, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeBranch])

  useEffect(() => {
    void syncAutoUpdateStatus(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const isRunning = Boolean(autoState?.running)
    const isScheduled = Boolean(autoConfig.enabled)
    if (!isRunning && !isScheduled && !autoModalOpen) return
    const delayMs = isRunning ? 2500 : 20000
    const timer = window.setInterval(() => {
      void syncAutoUpdateStatus(false)
    }, delayMs)
    return () => window.clearInterval(timer)
  }, [autoState?.running, autoConfig.enabled, autoModalOpen, syncAutoUpdateStatus])

  const openAutoModal = () => {
    setDraftEnabled(autoConfig.enabled)
    setDraftInterval(String(autoConfig.intervalMinutes))
    setDraftIncludeBt(autoConfig.includeTonBt)
    setDraftIncludeTk(autoConfig.includeTonTk)
    setAutoModalOpen(true)
    void syncAutoUpdateStatus(false)
  }

  const handleSaveAutoConfig = async () => {
    setSavingAutoCfg(true)
    try {
      const iv = Math.max(5, Math.min(720, Math.round(Number(draftInterval) || 30)))
      const res = await saveLichTrucAutoUpdateConfig({
        enabled: draftEnabled,
        intervalMinutes: iv,
        branch: activeBranch,
        includeTonBt: draftIncludeBt,
        includeTonTk: draftIncludeTk,
      })
      if (res.config) {
        setAutoConfig(res.config)
        setDraftInterval(String(res.config.intervalMinutes))
      }
      if (res.state) setAutoState(res.state)
      toast.success(
        draftEnabled
          ? `Đã bật tự động đổ data Lịch Trực mỗi ${iv} phút (${activeBranch})`
          : 'Đã tắt lịch tự động đổ data Lịch Trực'
      )
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Lưu cấu hình lịch tự động thất bại')
    } finally {
      setSavingAutoCfg(false)
    }
  }

  const handleRunAutoNow = async (useDraftSources = false) => {
    setTriggeringAuto(true)
    try {
      const res = await runLichTrucAutoUpdateNow({
        branch: activeBranch,
        includeTonBt: useDraftSources ? draftIncludeBt : autoConfig.includeTonBt,
        includeTonTk: useDraftSources ? draftIncludeTk : autoConfig.includeTonTk,
      })
      if (res.state) setAutoState(res.state)
      toast.info(res.message || 'Đã bắt đầu đổ data tự động cho Lịch Trực...')
      window.setTimeout(() => void syncAutoUpdateStatus(false), 1200)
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
          <div className="lg:col-span-2">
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

          <div className="flex gap-2 lg:col-span-3">
            <Button
              size="sm"
              variant={autoState?.running || autoConfig.enabled ? 'default' : 'outline'}
              className={cn(
                'h-9 flex-1 gap-1.5 font-bold',
                autoState?.running
                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                  : autoConfig.enabled
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                    : 'border-emerald-300 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-800 dark:text-emerald-400 dark:hover:bg-emerald-950/40'
              )}
              onClick={openAutoModal}
            >
              {autoState?.running ? (
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Zap className="h-3.5 w-3.5" />
              )}
              <span>
                {autoState?.running
                  ? `Đang đổ ${autoState.percent}%`
                  : 'Update tự động'}
              </span>
              {!autoState?.running && autoConfig.enabled && (
                <span className="rounded-sm bg-white/20 px-1 py-0.5 text-[10px] font-extrabold leading-none">
                  {autoConfig.intervalMinutes}p
                </span>
              )}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-9 gap-1.5 px-2.5 font-bold"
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
        {(autoState?.running || autoConfig.enabled) && (
          <div className="mt-3 flex flex-col gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs dark:border-emerald-900/70 dark:bg-emerald-950/30">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  className={cn(
                    'gap-1 font-bold text-white',
                    autoState?.running
                      ? 'bg-emerald-600 hover:bg-emerald-600'
                      : 'bg-sky-600 hover:bg-sky-600'
                  )}
                >
                  {autoState?.running ? (
                    <>
                      <RefreshCw className="h-3 w-3 animate-spin" />
                      Đang đổ data ({autoState.percent}%)
                    </>
                  ) : (
                    <>
                      <Clock className="h-3 w-3" />
                      Tự động mỗi {autoConfig.intervalMinutes} phút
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
                      onClick={openAutoModal}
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
                      onClick={() => void handleRunAutoNow(false)}
                      disabled={triggeringAuto}
                    >
                      <Play className="h-3 w-3" />
                      Đổ ngay
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-[11px] font-bold"
                      onClick={openAutoModal}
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

      {/* DIALOG UPDATE TỰ ĐỘNG & LỊCH ĐỊNH KỲ LỊCH TRỰC */}
      <Dialog open={autoModalOpen} onOpenChange={setAutoModalOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-extrabold">
              <Zap className="h-4 w-4 text-emerald-600" />
              Update Tự Động Dữ Liệu Lịch Trực ({activeBranch})
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4 py-1 text-xs">
            <p className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-muted-foreground">
              Tận dụng bộ import tự động QA/QS để kéo mới{' '}
              <strong className="text-foreground">Tồn Bảo Trì (ton_bao_tri)</strong> &amp;{' '}
              <strong className="text-foreground">Tồn Triển Khai (ton_tk)</strong> từ FPT Inside
              lên Supabase, sau đó tự làm mới{' '}
              <strong className="text-foreground">Google Sheet Lịch Trực &amp; Nhân Sự</strong>.
            </p>

            {/* Nguồn đổ tự động */}
            <div className="space-y-2 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between">
                <span className="font-extrabold text-foreground">1. Nguồn dữ liệu đổ mỗi chu kỳ</span>
                <Badge variant="outline" className="text-[11px] font-bold">
                  Chi nhánh: {activeBranch}
                </Badge>
              </div>
              <div className="flex flex-wrap gap-4 pt-1">
                <label className="flex cursor-pointer items-center gap-2 font-semibold text-foreground">
                  <input
                    type="checkbox"
                    checked={draftIncludeBt}
                    onChange={(e) => setDraftIncludeBt(e.target.checked)}
                    className="h-4 w-4 accent-emerald-600"
                  />
                  Tồn Bảo Trì (ton_bao_tri)
                </label>
                <label className="flex cursor-pointer items-center gap-2 font-semibold text-foreground">
                  <input
                    type="checkbox"
                    checked={draftIncludeTk}
                    onChange={(e) => setDraftIncludeTk(e.target.checked)}
                    className="h-4 w-4 accent-emerald-600"
                  />
                  Tồn Triển Khai (ton_tk)
                </label>
                <span className="text-[11px] text-muted-foreground">
                  + Luôn làm mới Sheet Lịch Trực &amp; Nhân sự
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-2">
                {autoState?.running ? (
                  <Button
                    size="sm"
                    variant="destructive"
                    className="h-8 gap-1.5 font-bold"
                    onClick={() => void handleCancelAuto()}
                  >
                    <Square className="h-3.5 w-3.5" />
                    Dừng tiến trình đang chạy
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    className="h-8 gap-1.5 bg-emerald-600 font-bold text-white hover:bg-emerald-700"
                    onClick={() => void handleRunAutoNow(true)}
                    disabled={triggeringAuto}
                  >
                    <Play className="h-3.5 w-3.5" />
                    {triggeringAuto ? 'Đang khởi chạy...' : 'Đổ data ngay'}
                  </Button>
                )}
              </div>
            </div>

            {/* Cấu hình định kỳ */}
            <div className="space-y-3 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="font-extrabold text-foreground">2. Lịch tự động làm mới định kỳ</p>
                  <p className="text-[11px] text-muted-foreground">
                    Hệ thống tự động chạy nền theo chu kỳ đã đặt kể cả khi chuyển tab.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={draftEnabled}
                  onClick={() => setDraftEnabled((prev) => !prev)}
                  className={cn(
                    'relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors',
                    draftEnabled ? 'bg-emerald-600' : 'bg-muted-foreground/30'
                  )}
                >
                  <span
                    className={cn(
                      'inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform',
                      draftEnabled ? 'translate-x-6' : 'translate-x-1'
                    )}
                  />
                </button>
              </div>

              <div className="flex flex-wrap items-end gap-2">
                <div className="w-36">
                  <label className="mb-1 block text-[11px] font-bold text-foreground">
                    Chu kỳ (phút, 5–720)
                  </label>
                  <Input
                    type="number"
                    min={5}
                    max={720}
                    step={5}
                    value={draftInterval}
                    onChange={(e) => setDraftInterval(e.target.value)}
                    className="h-8 text-xs font-bold"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[15, 30, 60, 120].map((preset) => (
                    <Button
                      key={preset}
                      type="button"
                      size="sm"
                      variant={Number(draftInterval) === preset ? 'default' : 'outline'}
                      className="h-8 px-2.5 text-[11px] font-bold"
                      onClick={() => setDraftInterval(String(preset))}
                    >
                      {preset} phút
                    </Button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 pt-1">
                <div className="text-[11px] text-muted-foreground">
                  {autoConfig.enabled && autoState?.nextRunAt ? (
                    <>
                      Lần chạy kế tiếp:{' '}
                      <strong className="text-foreground">{autoState.nextRunAt}</strong>
                    </>
                  ) : (
                    'Lịch định kỳ hiện đang tắt'
                  )}
                </div>
                <Button
                  size="sm"
                  className="h-8 font-bold"
                  onClick={() => void handleSaveAutoConfig()}
                  disabled={savingAutoCfg}
                >
                  {savingAutoCfg ? 'Đang lưu...' : 'Lưu cấu hình lịch'}
                </Button>
              </div>
            </div>

            {/* Tiến trình & Log trực tiếp */}
            {autoState && (autoState.running || autoState.lastRunAt || (autoState.logs?.length || 0) > 0) && (
              <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-extrabold text-foreground">Tiến trình &amp; Nhật ký</span>
                  <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                    {autoState.lastRunAt && <span>Chạy gần nhất: {autoState.lastRunAt}</span>}
                    {autoState.running && (
                      <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">
                        {autoState.percent}%
                      </Badge>
                    )}
                  </div>
                </div>

                {autoState.running && (
                  <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-emerald-600 transition-all duration-300"
                      style={{ width: `${Math.max(4, Math.min(100, autoState.percent || 0))}%` }}
                    />
                  </div>
                )}

                {autoState.message && (
                  <p className="text-[11px] font-semibold text-foreground">{autoState.message}</p>
                )}

                {((autoState.logs?.length || 0) > 0 || (autoState.subLogs?.length || 0) > 0) && (
                  <div className="max-h-40 overflow-y-auto rounded-md border border-border bg-slate-950 p-2 font-mono text-[11px] text-slate-100">
                    {[...(autoState.logs || []), ...(autoState.subLogs || [])]
                      .slice(-25)
                      .map((entry, idx) => (
                        <div
                          key={`${entry.time}-${idx}`}
                          className={cn(
                            'leading-relaxed',
                            entry.level === 'error'
                              ? 'text-red-400'
                              : entry.level === 'warning'
                                ? 'text-amber-300'
                                : 'text-slate-200'
                          )}
                        >
                          <span className="text-slate-500">[{entry.time}]</span> {entry.msg}
                        </div>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setAutoModalOpen(false)}>
              Đóng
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

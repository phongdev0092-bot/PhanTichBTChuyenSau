import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  Database,
  ExternalLink,
  Loader2,
  Play,
  RefreshCw,
  Send,
  Settings2,
  ShieldCheck,
  Sparkles,
  Square,
  Zap,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useBranch } from '@/contexts/BranchContext'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  cancelKpiAutoImport,
  cancelLichTrucAutoUpdate,
  cancelRealtimeProgressSync,
  fetchKpiAutoImportStatus,
  fetchLichTrucAutoUpdateStatus,
  runKpiAutoImportNow,
  runLichTrucAutoUpdateNow,
  runRealtimeProgressSyncNow,
  saveRealtimeProgressAutoConfig,
} from '@/modules/dashboard/api'
import {
  LichTrucAutoUpdateModal,
  type LichTrucAutoModalTab,
} from '@/modules/dashboard/LichTrucAutoUpdateModal'
import {
  KpiAutoImportModal,
  type KpiImportModalTab,
} from '@/modules/dashboard/KpiAutoImportModal'
import type {
  KpiAutoImportConfig,
  KpiAutoImportHistoryItem,
  KpiAutoImportState,
  LichTrucAutoUpdateConfig,
  LichTrucAutoUpdateHistoryItem,
  LichTrucAutoUpdateState,
} from '@/modules/dashboard/types'
import {
  applyRecommendedAutoSchedule,
  fetchAutoOverview,
  sendBcKpisNow,
  sendBcTonRealtimeNow,
  sendTonTh4Now,
  toggleZaloMailSchedule,
  updateBcKpisQuickConfig,
  updateBcTonRealtimeQuickConfig,
  updateBypassAutoConfig,
  updateQuality360AutoConfig,
} from './api'
import type { AutoCenterOverviewResponse, AutoEngineItem } from './types'

const CATEGORY_STYLE: Record<string, { label: string; badge: string; dot: string }> = {
  inside: {
    label: 'FPT Inside',
    badge: 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300',
    dot: 'bg-emerald-500',
  },
  zalo: {
    label: 'Zalo Auto',
    badge: 'border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300',
    dot: 'bg-sky-500',
  },
  mybae: {
    label: 'MYBAE QA',
    badge: 'border-violet-300 bg-violet-50 text-violet-700 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-300',
    dot: 'bg-violet-500',
  },
}

const AutoCenterModule: React.FC = () => {
  const navigate = useNavigate()
  const { currentSelectedBranch } = useBranch()
  const activeBranch = currentSelectedBranch || 'SG01'

  const [overview, setOverview] = useState<AutoCenterOverviewResponse | null>(null)
  const [loading, setLoading] = useState<boolean>(false)
  const [applyingPreset, setApplyingPreset] = useState<boolean>(false)
  const [busyId, setBusyId] = useState<string>('')

  // Modals tái sử dụng cho Lịch Trực & KPIs Auto Import
  const [ltModalOpen, setLtModalOpen] = useState(false)
  const [ltModalTab, setLtModalTab] = useState<LichTrucAutoModalTab>('schedule')
  const [ltConfig, setLtConfig] = useState<LichTrucAutoUpdateConfig>({
    enabled: false,
    intervalEnabled: false,
    intervalMinutes: 60,
    dailyEnabled: false,
    dailyTimes: ['07:55', '09:30', '11:00', '13:30', '15:00', '16:55'],
    branch: activeBranch,
    includeTonBt: true,
    includeTonTk: true,
  })
  const [ltState, setLtState] = useState<LichTrucAutoUpdateState | null>(null)
  const [ltHistory, setLtHistory] = useState<LichTrucAutoUpdateHistoryItem[]>([])

  const [kpiModalOpen, setKpiModalOpen] = useState(false)
  const [kpiModalTab, setKpiModalTab] = useState<KpiImportModalTab>('schedule')
  const [kpiConfig, setKpiConfig] = useState<KpiAutoImportConfig>({
    partner: 'Phương Nam-01',
    includeTk: true,
    includeBt: true,
    includeCll30n: true,
    intervalEnabled: false,
    intervalMinutes: 120,
    dailyEnabled: true,
    dailyTimes: ['08:10'],
  })
  const [kpiState, setKpiState] = useState<KpiAutoImportState | null>(null)
  const [kpiHistory, setKpiHistory] = useState<KpiAutoImportHistoryItem[]>([])
  const [kpiCanImport, setKpiCanImport] = useState<boolean>(true)
  const [kpiChucDanh, setKpiChucDanh] = useState<string>('')

  // Quick edit inputs cho Tiến Độ RealTime, BC Tồn RealTime, BC KPIs, Bypass, 360
  const [rtTimesInput, setRtTimesInput] = useState('13:00, 17:00')
  const [rtIntervalInput, setRtIntervalInput] = useState('120')
  const [bcTonTimesInput, setBcTonTimesInput] = useState('08:00, 13:35, 17:00')
  const [bcKpisTimesInput, setBcKpisTimesInput] = useState('08:20')
  const [bypassMinutesInput, setBypassMinutesInput] = useState('60')
  const [q360TimeInput, setQ360TimeInput] = useState('12:15')

  const loadOverview = useCallback(async (silent = false) => {
    if (!silent) setLoading(true)
    try {
      const data = await fetchAutoOverview()
      setOverview(data)
      const byId = new Map(data.engines.map((e) => [e.id, e]))
      const rtCfg = (byId.get('realtime_progress_auto')?.config || {}) as {
        dailyTimes?: string[]
        intervalMinutes?: number
      }
      if (Array.isArray(rtCfg.dailyTimes) && rtCfg.dailyTimes.length > 0) {
        setRtTimesInput(rtCfg.dailyTimes.join(', '))
      }
      if (rtCfg.intervalMinutes) {
        setRtIntervalInput(String(rtCfg.intervalMinutes))
      }
      const bcTonCfg = (byId.get('zalo_bc_ton_realtime')?.config || {}) as { daily_times?: string[] }
      if (Array.isArray(bcTonCfg.daily_times) && bcTonCfg.daily_times.length > 0) {
        setBcTonTimesInput(bcTonCfg.daily_times.join(', '))
      }
      const bcKpisCfg = (byId.get('zalo_bc_kpis')?.config || {}) as { daily_times?: string[] }
      if (Array.isArray(bcKpisCfg.daily_times) && bcKpisCfg.daily_times.length > 0) {
        setBcKpisTimesInput(bcKpisCfg.daily_times.join(', '))
      }
      const bypassCfg = (byId.get('bypass_auto')?.config || {}) as { interval_minutes?: number }
      if (bypassCfg.interval_minutes) {
        setBypassMinutesInput(String(bypassCfg.interval_minutes))
      }
      const q360Cfg = (byId.get('quality360_auto')?.config || {}) as { run_time?: string }
      if (q360Cfg.run_time) {
        setQ360TimeInput(String(q360Cfg.run_time))
      }
    } catch (err) {
      if (!silent) {
        toast.error(err instanceof Error ? err.message : 'Không tải được Auto Center')
      }
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  const syncLtModal = useCallback(async () => {
    try {
      const res = await fetchLichTrucAutoUpdateStatus()
      if (res.config) setLtConfig(res.config)
      if (res.state) setLtState(res.state)
      if (Array.isArray(res.history)) setLtHistory(res.history)
    } catch {
      // ignore
    }
  }, [])

  const syncKpiModal = useCallback(async () => {
    try {
      const res = await fetchKpiAutoImportStatus()
      if (res.config) setKpiConfig(res.config)
      if (res.state) setKpiState(res.state)
      if (Array.isArray(res.history)) setKpiHistory(res.history)
      if (typeof res.can_import === 'boolean') setKpiCanImport(res.can_import)
      if (typeof res.user_chuc_danh === 'string') setKpiChucDanh(res.user_chuc_danh)
    } catch {
      // ignore
    }
  }, [])

  useEffect(() => {
    void loadOverview(false)
    void syncLtModal()
    void syncKpiModal()
  }, [loadOverview, syncLtModal, syncKpiModal])

  useEffect(() => {
    const anyRunning = (overview?.summary.runningCount || 0) > 0
    const timer = window.setInterval(() => {
      void loadOverview(true)
      if (ltModalOpen || ltState?.running) void syncLtModal()
      if (kpiModalOpen || kpiState?.running) void syncKpiModal()
    }, anyRunning ? 3000 : 12000)
    return () => window.clearInterval(timer)
  }, [overview?.summary.runningCount, ltModalOpen, ltState?.running, kpiModalOpen, kpiState?.running, loadOverview, syncLtModal, syncKpiModal])

  const engineMap = useMemo(() => {
    const map: Record<string, AutoEngineItem> = {}
    overview?.engines.forEach((e) => {
      map[e.id] = e
    })
    return map
  }, [overview])

  const handleApplyRecommended = async () => {
    setApplyingPreset(true)
    try {
      const res = await applyRecommendedAutoSchedule()
      setOverview(res)
      toast.success(res.message || 'Đã áp dụng bộ lịch chuẩn 08:00–17:30!')
      void syncLtModal()
      void syncKpiModal()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Áp dụng bộ lịch chuẩn thất bại')
    } finally {
      setApplyingPreset(false)
    }
  }

  const parseTimesCsv = (raw: string): string[] =>
    raw
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter((s) => /^\d{1,2}:\d{2}$/.test(s))
      .map((s) => {
        const [h, m] = s.split(':')
        return `${h.padStart(2, '0')}:${m.padStart(2, '0')}`
      })

  const runAction = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id)
    try {
      await fn()
      await loadOverview(true)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Thao tác thất bại')
    } finally {
      setBusyId('')
    }
  }

  const ltEngine = engineMap['lich_truc_auto']
  const kpiEngine = engineMap['kpis_auto']
  const rtEngine = engineMap['realtime_progress_auto']
  const mailEngine = engineMap['zalo_mail_scan']
  const tonEngine = engineMap['zalo_ton_alert']
  const bcTonEngine = engineMap['zalo_bc_ton_realtime']
  const bcKpisEngine = engineMap['zalo_bc_kpis']
  const mybaeEngine = engineMap['mybae_schedules']
  const bypassEngine = engineMap['bypass_auto']
  const q360Engine = engineMap['quality360_auto']

  return (
    <div className="space-y-5">
      {/* HEADER & 1-CLICK PRESET BAR */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4 shadow-xs">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400">
              <Zap className="h-4.5 w-4.5" />
            </div>
            <h1 className="text-lg font-extrabold tracking-tight text-foreground">
              Auto Center · Trung Tâm Điều Phối Tự Động
            </h1>
            <Badge variant="outline" className="text-[11px] font-bold">
              Giờ làm việc 08:00 – 17:30
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            Quản lý tập trung toàn bộ lịch đổ data FPT Inside, gửi báo cáo/cảnh báo Zalo và tác vụ tự động MYBAE.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            className="h-9 gap-1.5 bg-indigo-600 px-3 text-xs font-bold text-white hover:bg-indigo-700"
            onClick={() => void handleApplyRecommended()}
            disabled={applyingPreset}
          >
            {applyingPreset ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            Áp dụng lịch chuẩn 08:00–17:30
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-9 gap-1.5 px-2.5 text-xs font-bold"
            onClick={() => void loadOverview(false)}
            disabled={loading}
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
            Làm mới
          </Button>
        </div>
      </div>

      {/* 4 KPI SUMMARY CARDS */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
          <div className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
            Luồng Auto đang bật
          </div>
          <div className="mt-1 flex items-baseline gap-1.5">
            <span className="text-2xl font-extrabold text-emerald-600 dark:text-emerald-400">
              {overview?.summary.enabledCount ?? 0}
            </span>
            <span className="text-xs font-semibold text-muted-foreground">
              / {overview?.summary.totalEngines ?? 9} luồng
            </span>
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
          <div className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
            Đang chạy ngay lúc này
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span className="text-2xl font-extrabold text-foreground">
              {overview?.summary.runningCount ?? 0}
            </span>
            {(overview?.summary.runningCount ?? 0) > 0 && (
              <Badge className="bg-amber-500 text-[10px] font-bold text-white">Đang xử lý</Badge>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
          <div className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
            Mốc chạy kế tiếp
          </div>
          <div className="mt-1 truncate text-sm font-extrabold text-indigo-700 dark:text-indigo-300">
            {overview?.summary.nextSlot
              ? `${overview.summary.nextSlot.time} · ${overview.summary.nextSlot.title}`
              : 'Chưa có mốc cố định'}
          </div>
        </div>

        <div className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
          <div className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
            Cảnh báo xung đột lịch
          </div>
          <div className="mt-1 flex items-center gap-2">
            <span
              className={cn(
                'text-2xl font-extrabold',
                (overview?.summary.conflictCount ?? 0) > 0
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-emerald-600 dark:text-emerald-400'
              )}
            >
              {overview?.summary.conflictCount ?? 0}
            </span>
            <span className="text-xs text-muted-foreground">
              {(overview?.summary.conflictCount ?? 0) === 0 ? 'Sạch xung đột' : 'Cần rà soát'}
            </span>
          </div>
        </div>
      </div>

      {/* CẢNH BÁO XUNG ĐỘT NẾU CÓ */}
      {overview && overview.conflicts.length > 0 && (
        <div className="space-y-1.5 rounded-xl border border-amber-300 bg-amber-50/80 p-3.5 dark:border-amber-800 dark:bg-amber-950/30">
          <div className="flex items-center gap-2 text-xs font-extrabold text-amber-800 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4" />
            Phát hiện {overview.conflicts.length} lưu ý tối ưu mốc giờ (bấm "Áp dụng lịch chuẩn 08:00–17:30" để tự cân chỉnh):
          </div>
          <ul className="list-disc space-y-1 pl-5 text-xs text-amber-900/90 dark:text-amber-200/90">
            {overview.conflicts.map((c, idx) => (
              <li key={`${c.code}-${idx}`}>{c.message}</li>
            ))}
          </ul>
        </div>
      )}

      {/* TIMELINE TRONG NGÀY */}
      <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-indigo-600" />
            <h2 className="text-sm font-extrabold text-foreground">
              Dòng Thời Gian Chạy Cố Định Trong Ngày ({overview?.timeline.length ?? 0} mốc)
            </h2>
          </div>
          <div className="flex items-center gap-2 text-[11px]">
            <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 dark:text-emerald-400">
              <span className="h-2 w-2 rounded-full bg-emerald-500" /> Đổ Data Inside
            </span>
            <span className="inline-flex items-center gap-1 font-semibold text-sky-700 dark:text-sky-400">
              <span className="h-2 w-2 rounded-full bg-sky-500" /> Gửi Zalo
            </span>
            <span className="inline-flex items-center gap-1 font-semibold text-violet-700 dark:text-violet-400">
              <span className="h-2 w-2 rounded-full bg-violet-500" /> MYBAE QA
            </span>
          </div>
        </div>

        {!overview || overview.timeline.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border py-6 text-center text-xs text-muted-foreground">
            Chưa có mốc giờ cố định nào đang bật. Bấm <strong>Áp dụng lịch chuẩn 08:00–17:30</strong> để kích hoạt ngay.
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {overview.timeline.map((slot, idx) => {
              const st = CATEGORY_STYLE[slot.category] || CATEGORY_STYLE.inside
              return (
                <div
                  key={`${slot.engineId}-${slot.time}-${idx}`}
                  className="flex items-center gap-2.5 rounded-lg border border-border bg-muted/20 px-3 py-2"
                >
                  <div className="flex min-w-[54px] items-center justify-center rounded-md bg-background px-2 py-1 font-mono text-xs font-extrabold text-foreground shadow-2xs">
                    {slot.time}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-bold text-foreground">{slot.title}</div>
                    {slot.note && (
                      <div className="truncate text-[11px] text-muted-foreground">{slot.note}</div>
                    )}
                  </div>
                  <Badge variant="outline" className={cn('shrink-0 text-[10px] font-bold', st.badge)}>
                    {st.label}
                  </Badge>
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* NHÓM A · AUTO ĐỔ DATA (FPT INSIDE) */}
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
          <Database className="h-4 w-4" />
          Nhóm A · Auto Đổ Data từ FPT Inside
        </div>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {/* Card 1: Lịch Trực & Tồn TK-BT */}
          <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-extrabold text-foreground">
                    Lịch Trực & Tồn TK-BT
                  </h3>
                  <Badge
                    variant="outline"
                    className={cn(
                      'text-[10px] font-bold',
                      ltEngine?.enabled
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : 'text-muted-foreground'
                    )}
                  >
                    {ltEngine?.running ? `Đang chạy (${ltEngine.percent || 0}%)` : ltEngine?.enabled ? 'Đang bật' : 'Đang tắt'}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Lịch: <strong className="text-foreground">{ltEngine?.scheduleSummary || 'Đang tắt'}</strong>
                </p>
                {ltEngine?.nextRunAt && (
                  <p className="text-[11px] text-muted-foreground">Kế tiếp: {ltEngine.nextRunAt}</p>
                )}
                {ltEngine?.lastSummary && (
                  <p className="mt-1 truncate text-[11px] text-muted-foreground">
                    Gần nhất ({ltEngine.lastRunAt}): {ltEngine.lastSummary}
                  </p>
                )}
              </div>
              <button
                type="button"
                className="text-[11px] font-semibold text-sky-700 hover:underline dark:text-sky-400"
                onClick={() => navigate('/dashboard/lich-truc')}
              >
                Mở tab <ExternalLink className="inline h-3 w-3" />
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {ltEngine?.running ? (
                <Button
                  size="sm"
                  variant="destructive"
                  className="h-8 gap-1.5 text-xs font-bold"
                  onClick={() =>
                    void runAction('lt-stop', async () => {
                      await cancelLichTrucAutoUpdate()
                      toast.info('Đã gửi lệnh dừng Update Lịch Trực')
                    })
                  }
                  disabled={busyId === 'lt-stop'}
                >
                  <Square className="h-3 w-3" /> Dừng
                </Button>
              ) : (
                <Button
                  size="sm"
                  className="h-8 gap-1.5 bg-emerald-600 text-xs font-bold text-white hover:bg-emerald-700"
                  onClick={() =>
                    void runAction('lt-run', async () => {
                      await runLichTrucAutoUpdateNow({
                        branch: activeBranch,
                        includeTonBt: ltConfig.includeTonBt,
                        includeTonTk: ltConfig.includeTonTk,
                      })
                      toast.info('Đã khởi chạy đổ data Lịch Trực & Tồn TK-BT')
                      void syncLtModal()
                    })
                  }
                  disabled={busyId === 'lt-run'}
                >
                  <Play className="h-3 w-3" /> Chạy ngay
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="h-8 gap-1.5 text-xs font-bold"
                onClick={() => {
                  setLtModalTab('schedule')
                  setLtModalOpen(true)
                  void syncLtModal()
                }}
              >
                <Settings2 className="h-3.5 w-3.5" /> Cấu hình lịch / Upload
              </Button>
            </div>
          </div>

          {/* Card 2: KPIs Tổng Quan */}
          <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-extrabold text-foreground">
                    KPIs Tổng Quan (TK / BT / CLL30N)
                  </h3>
                  <Badge
                    variant="outline"
                    className={cn(
                      'text-[10px] font-bold',
                      kpiEngine?.enabled
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : 'text-muted-foreground'
                    )}
                  >
                    {kpiEngine?.running ? `Đang chạy (${kpiEngine.percent || 0}%)` : kpiEngine?.enabled ? 'Đang bật' : 'Đang tắt'}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Lịch: <strong className="text-foreground">{kpiEngine?.scheduleSummary || 'Đang tắt'}</strong>
                </p>
                {kpiEngine?.nextRunAt && (
                  <p className="text-[11px] text-muted-foreground">Kế tiếp: {kpiEngine.nextRunAt}</p>
                )}
                {kpiEngine?.lastSummary && (
                  <p className="mt-1 truncate text-[11px] text-muted-foreground">
                    Gần nhất ({kpiEngine.lastRunAt}): {kpiEngine.lastSummary}
                  </p>
                )}
              </div>
              <button
                type="button"
                className="text-[11px] font-semibold text-sky-700 hover:underline dark:text-sky-400"
                onClick={() => navigate('/dashboard/kpis-tong-quan')}
              >
                Mở tab <ExternalLink className="inline h-3 w-3" />
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {kpiEngine?.running ? (
                <Button
                  size="sm"
                  variant="destructive"
                  className="h-8 gap-1.5 text-xs font-bold"
                  onClick={() =>
                    void runAction('kpi-stop', async () => {
                      await cancelKpiAutoImport()
                      toast.info('Đã gửi lệnh dừng Auto Đổ KPIs')
                    })
                  }
                  disabled={busyId === 'kpi-stop'}
                >
                  <Square className="h-3 w-3" /> Dừng
                </Button>
              ) : (
                <Button
                  size="sm"
                  className="h-8 gap-1.5 bg-emerald-600 text-xs font-bold text-white hover:bg-emerald-700"
                  onClick={() =>
                    void runAction('kpi-run', async () => {
                      await runKpiAutoImportNow({
                        partner: kpiConfig.partner,
                        includeTk: kpiConfig.includeTk,
                        includeBt: kpiConfig.includeBt,
                        includeCll30n: kpiConfig.includeCll30n,
                      })
                      toast.info('Đã khởi chạy Auto Đổ Data KPIs')
                      void syncKpiModal()
                    })
                  }
                  disabled={busyId === 'kpi-run' || !kpiCanImport}
                >
                  <Play className="h-3 w-3" /> Chạy ngay
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="h-8 gap-1.5 text-xs font-bold"
                onClick={() => {
                  setKpiModalTab('schedule')
                  setKpiModalOpen(true)
                  void syncKpiModal()
                }}
              >
                <Settings2 className="h-3.5 w-3.5" /> Cấu hình lịch / Upload
              </Button>
            </div>
          </div>

          {/* Card 2b: Báo Cáo Tiến Độ RealTime (13:00 & 17:00) */}
          <div className="rounded-xl border border-border bg-card p-4 shadow-xs lg:col-span-2">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-extrabold text-foreground">
                    Báo Cáo Tiến Độ RealTime (ht_tk_theo_ngay &amp; ht_bt_theo_ngay)
                  </h3>
                  <Badge
                    variant="outline"
                    className={cn(
                      'text-[10px] font-bold',
                      rtEngine?.enabled
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : 'text-muted-foreground'
                    )}
                  >
                    {rtEngine?.running ? `Đang chạy (${rtEngine.percent || 0}%)` : rtEngine?.enabled ? 'Đang bật' : 'Đang tắt'}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Lịch: <strong className="text-foreground">{rtEngine?.scheduleSummary || 'Đang tắt'}</strong>
                  {rtEngine?.nextRunAt ? ` · Kế tiếp: ${rtEngine.nextRunAt}` : ''}
                </p>
                {rtEngine?.lastSummary && (
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    Gần nhất ({rtEngine.lastRunAt}): {rtEngine.lastSummary}
                  </p>
                )}
              </div>
              <button
                type="button"
                className="text-[11px] font-semibold text-sky-700 hover:underline dark:text-sky-400"
                onClick={() => navigate('/dashboard/tien-do-realtime')}
              >
                Mở tab <ExternalLink className="inline h-3 w-3" />
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {rtEngine?.running ? (
                <Button
                  size="sm"
                  variant="destructive"
                  className="h-8 gap-1.5 text-xs font-bold"
                  onClick={() =>
                    void runAction('rt-stop', async () => {
                      await cancelRealtimeProgressSync()
                      toast.info('Đã gửi lệnh dừng Đổ Data Tiến Độ RealTime')
                    })
                  }
                  disabled={busyId === 'rt-stop'}
                >
                  <Square className="h-3 w-3" /> Dừng
                </Button>
              ) : (
                <Button
                  size="sm"
                  className="h-8 gap-1.5 bg-emerald-600 text-xs font-bold text-white hover:bg-emerald-700"
                  onClick={() =>
                    void runAction('rt-run', async () => {
                      await runRealtimeProgressSyncNow({ includeTk: true, includeBt: true })
                      toast.info('Đã khởi chạy Đổ Data Tiến Độ RealTime hôm nay')
                    })
                  }
                  disabled={busyId === 'rt-run'}
                >
                  <Play className="h-3 w-3" /> Chạy ngay
                </Button>
              )}
              <Input
                value={rtTimesInput}
                onChange={(e) => setRtTimesInput(e.target.value)}
                placeholder="13:00, 17:00"
                className="h-8 w-36 font-mono text-xs"
              />
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs font-bold"
                disabled={busyId === 'rt-save-daily'}
                onClick={() =>
                  void runAction('rt-save-daily', async () => {
                    const times = parseTimesCsv(rtTimesInput)
                    if (times.length === 0) throw new Error('Nhập mốc giờ dạng HH:MM (vd: 13:00, 17:00)')
                    await saveRealtimeProgressAutoConfig({
                      dailyEnabled: true,
                      dailyTimes: times,
                      intervalEnabled: false,
                    })
                    toast.success(`Đã lưu lịch Tiến Độ RealTime: ${times.join(', ')}`)
                  })
                }
              >
                <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Lưu mốc cố định
              </Button>
              <div className="flex items-center gap-1.5">
                <Input
                  type="number"
                  min={15}
                  max={720}
                  value={rtIntervalInput}
                  onChange={(e) => setRtIntervalInput(e.target.value)}
                  className="h-8 w-20 text-xs"
                />
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs font-bold"
                  disabled={busyId === 'rt-save-int'}
                  onClick={() =>
                    void runAction('rt-save-int', async () => {
                      const mins = Math.max(15, Number(rtIntervalInput) || 120)
                      await saveRealtimeProgressAutoConfig({
                        intervalEnabled: true,
                        intervalMinutes: mins,
                      })
                      toast.success(`Đã bật lặp chu kỳ ${mins} phút cho Tiến Độ RealTime`)
                    })
                  }
                >
                  Bật chu kỳ (phút)
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* NHÓM B · AUTO GỬI BÁO CÁO & CẢNH BÁO ZALO */}
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-sky-700 dark:text-sky-400">
          <Send className="h-4 w-4" />
          Nhóm B · Auto Gửi Báo Cáo & Cảnh Báo Zalo
        </div>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {/* Card 3: BC Tồn RealTime Ảnh (3 mốc 08:00, 13:35, 17:00) */}
          <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-extrabold text-foreground">BC Tồn RealTime (Ảnh)</h3>
                  <Badge
                    variant="outline"
                    className={cn(
                      'text-[10px] font-bold',
                      bcTonEngine?.enabled
                        ? 'border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300'
                        : 'text-muted-foreground'
                    )}
                  >
                    {bcTonEngine?.enabled ? 'Đang bật' : 'Đang tắt'}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Lịch: <strong className="text-foreground">{bcTonEngine?.scheduleSummary || 'Đang tắt'}</strong>
                </p>
              </div>
              <button
                type="button"
                className="text-[11px] font-semibold text-sky-700 hover:underline dark:text-sky-400"
                onClick={() => navigate('/mail/zalo')}
              >
                Cấu hình chi tiết <ExternalLink className="inline h-3 w-3" />
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Input
                value={bcTonTimesInput}
                onChange={(e) => setBcTonTimesInput(e.target.value)}
                placeholder="08:00, 13:35, 17:00"
                className="h-8 w-44 font-mono text-xs"
              />
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs font-bold"
                disabled={busyId === 'bc-ton-save'}
                onClick={() =>
                  void runAction('bc-ton-save', async () => {
                    const times = parseTimesCsv(bcTonTimesInput)
                    if (times.length === 0) throw new Error('Nhập mốc giờ dạng HH:MM (vd: 08:00, 13:35, 17:00)')
                    await updateBcTonRealtimeQuickConfig({
                      enabled: true,
                      daily_enabled: true,
                      daily_times: times,
                      send_on_import: false,
                    })
                    toast.success(`Đã lưu mốc BC Tồn RealTime: ${times.join(', ')}`)
                  })
                }
              >
                <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Lưu 3 mốc
              </Button>
              <Button
                size="sm"
                className="h-8 gap-1 bg-sky-600 text-xs font-bold text-white hover:bg-sky-700"
                disabled={busyId === 'bc-ton-send'}
                onClick={() =>
                  void runAction('bc-ton-send', async () => {
                    await sendBcTonRealtimeNow()
                    toast.success('Đã gửi ảnh BC Tồn RealTime lên Zalo')
                  })
                }
              >
                <Send className="h-3 w-3" /> Gửi ngay
              </Button>
            </div>
          </div>

          {/* Card 4: BC KPIs Tổng Quan Ảnh (1 mốc 08:20) */}
          <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-extrabold text-foreground">BC KPIs Tổng Quan (Ảnh)</h3>
                  <Badge
                    variant="outline"
                    className={cn(
                      'text-[10px] font-bold',
                      bcKpisEngine?.enabled
                        ? 'border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300'
                        : 'text-muted-foreground'
                    )}
                  >
                    {bcKpisEngine?.enabled ? 'Đang bật' : 'Đang tắt'}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  Lịch: <strong className="text-foreground">{bcKpisEngine?.scheduleSummary || 'Đang tắt'}</strong>
                </p>
              </div>
              <button
                type="button"
                className="text-[11px] font-semibold text-sky-700 hover:underline dark:text-sky-400"
                onClick={() => navigate('/mail/zalo')}
              >
                Cấu hình chi tiết <ExternalLink className="inline h-3 w-3" />
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Input
                value={bcKpisTimesInput}
                onChange={(e) => setBcKpisTimesInput(e.target.value)}
                placeholder="08:20"
                className="h-8 w-36 font-mono text-xs"
              />
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs font-bold"
                disabled={busyId === 'bc-kpis-save'}
                onClick={() =>
                  void runAction('bc-kpis-save', async () => {
                    const times = parseTimesCsv(bcKpisTimesInput)
                    if (times.length === 0) throw new Error('Nhập mốc giờ dạng HH:MM (vd: 08:20)')
                    await updateBcKpisQuickConfig({
                      schedule_enabled: true,
                      daily_enabled: true,
                      daily_times: times,
                      interval_enabled: false,
                    })
                    toast.success(`Đã lưu mốc BC KPIs: ${times.join(', ')}`)
                  })
                }
              >
                <CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Lưu mốc
              </Button>
              <Button
                size="sm"
                className="h-8 gap-1 bg-sky-600 text-xs font-bold text-white hover:bg-sky-700"
                disabled={busyId === 'bc-kpis-send'}
                onClick={() =>
                  void runAction('bc-kpis-send', async () => {
                    await sendBcKpisNow()
                    toast.success('Đã gửi ảnh BC KPIs Tổng Quan lên Zalo')
                  })
                }
              >
                <Send className="h-3 w-3" /> Gửi ngay
              </Button>
            </div>
          </div>

          {/* Card 5: Tồn Bảo Trì & TH4 (>24H / >72H) */}
          <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-extrabold text-foreground">
                    Cảnh báo Tồn BT & TH4 (&gt;24H / &gt;72H)
                  </h3>
                  <Badge
                    variant="outline"
                    className={cn(
                      'text-[10px] font-bold',
                      tonEngine?.enabled
                        ? 'border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300'
                        : 'text-muted-foreground'
                    )}
                  >
                    {tonEngine?.enabled ? 'Đang bật' : 'Đang tắt'}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  <strong className="text-foreground">{tonEngine?.scheduleSummary || 'Đang tắt'}</strong>
                </p>
              </div>
              <button
                type="button"
                className="text-[11px] font-semibold text-sky-700 hover:underline dark:text-sky-400"
                onClick={() => navigate('/mail/zalo')}
              >
                Cấu hình chi tiết <ExternalLink className="inline h-3 w-3" />
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                className="h-8 gap-1 bg-sky-600 text-xs font-bold text-white hover:bg-sky-700"
                disabled={busyId === 'ton-th4-send'}
                onClick={() =>
                  void runAction('ton-th4-send', async () => {
                    await sendTonTh4Now()
                    toast.success('Đã gửi bảng ảnh TH4 (BT >24H & TK >72H) lên Zalo')
                  })
                }
              >
                <Send className="h-3 w-3" /> Gửi TH4 ngay
              </Button>
            </div>
          </div>

          {/* Card 6: Quét Mail Trễ Hẹn & SOC-SR */}
          <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-extrabold text-foreground">Quét Mail Trễ Hẹn & SOC-SR</h3>
                  <Badge
                    variant="outline"
                    className={cn(
                      'text-[10px] font-bold',
                      mailEngine?.enabled
                        ? 'border-sky-300 bg-sky-50 text-sky-700 dark:border-sky-800 dark:bg-sky-950/40 dark:text-sky-300'
                        : 'text-muted-foreground'
                    )}
                  >
                    {mailEngine?.enabled ? 'Đang bật' : 'Đang tắt'}
                  </Badge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  <strong className="text-foreground">{mailEngine?.scheduleSummary || 'Đang tắt'}</strong>
                </p>
              </div>
              <button
                type="button"
                className="text-[11px] font-semibold text-sky-700 hover:underline dark:text-sky-400"
                onClick={() => navigate('/mail/zalo')}
              >
                Mở Zalo Mail <ExternalLink className="inline h-3 w-3" />
              </button>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant={mailEngine?.enabled ? 'outline' : 'default'}
                className="h-8 gap-1.5 text-xs font-bold"
                disabled={busyId === 'mail-toggle'}
                onClick={() =>
                  void runAction('mail-toggle', async () => {
                    const next = !mailEngine?.enabled
                    await toggleZaloMailSchedule(next)
                    toast.success(next ? 'Đã bật quét Mail Zalo định kỳ 5p' : 'Đã tắt quét Mail Zalo định kỳ')
                  })
                }
              >
                <Clock className="h-3.5 w-3.5" />
                {mailEngine?.enabled ? 'Tắt lịch quét 5p' : 'Bật lịch quét 5p'}
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* NHÓM C · AUTO MYBAE & KIỂM ĐỊNH (P1 / P2 / P3) */}
      <div className="space-y-3">
        <div className="flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-violet-700 dark:text-violet-400">
          <ShieldCheck className="h-4 w-4" />
          Nhóm C · Auto MYBAE & Kiểm Định (Điều Phối Khóa P1 / P2 / P3)
        </div>
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
          {/* Card 7: Toàn Trình Tự Động (P1) */}
          <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-extrabold text-foreground">Toàn Trình Tự Động (P1)</h3>
              <Badge variant="outline" className="text-[10px] font-bold">
                {mybaeEngine?.enabled ? 'Có lịch' : 'Trống'}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{mybaeEngine?.scheduleSummary || 'Chưa đặt lịch'}</p>
            <div className="mt-3">
              <Button
                size="sm"
                variant="outline"
                className="h-8 gap-1.5 text-xs font-bold"
                onClick={() => navigate('/qa-qs/mybae-auto')}
              >
                Mở lịch Toàn Trình <ExternalLink className="h-3 w-3" />
              </Button>
            </div>
          </div>

          {/* Card 8: Auto Hậu Kiểm Bypass (P2) */}
          <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-extrabold text-foreground">Auto Hậu Kiểm Bypass (P2)</h3>
              <Badge
                variant="outline"
                className={cn(
                  'text-[10px] font-bold',
                  bypassEngine?.enabled
                    ? 'border-violet-300 bg-violet-50 text-violet-700 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-300'
                    : 'text-muted-foreground'
                )}
              >
                {bypassEngine?.enabled ? 'Đang bật' : 'Đang tắt'}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{bypassEngine?.scheduleSummary || 'Đang tắt'}</p>
            <div className="mt-3 flex items-center gap-2">
              <Input
                type="number"
                min={15}
                max={240}
                value={bypassMinutesInput}
                onChange={(e) => setBypassMinutesInput(e.target.value)}
                className="h-8 w-20 text-xs"
              />
              <span className="text-[11px] text-muted-foreground">phút</span>
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs font-bold"
                disabled={busyId === 'bypass-save'}
                onClick={() =>
                  void runAction('bypass-save', async () => {
                    const mins = Math.max(15, Number(bypassMinutesInput) || 60)
                    await updateBypassAutoConfig(true, mins)
                    toast.success(`Đã bật Auto Bypass (${mins} phút/lần)`)
                  })
                }
              >
                Lưu
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-8 text-xs font-bold text-muted-foreground"
                disabled={busyId === 'bypass-toggle'}
                onClick={() =>
                  void runAction('bypass-toggle', async () => {
                    const next = !bypassEngine?.enabled
                    await updateBypassAutoConfig(next, Math.max(15, Number(bypassMinutesInput) || 60))
                    toast.success(next ? 'Đã bật Auto Bypass' : 'Đã tắt Auto Bypass')
                  })
                }
              >
                {bypassEngine?.enabled ? 'Tắt' : 'Bật'}
              </Button>
            </div>
          </div>

          {/* Card 9: 360 Quality Auto (P3) */}
          <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-extrabold text-foreground">360 Quality Auto (P3)</h3>
              <Badge
                variant="outline"
                className={cn(
                  'text-[10px] font-bold',
                  q360Engine?.enabled
                    ? 'border-violet-300 bg-violet-50 text-violet-700 dark:border-violet-800 dark:bg-violet-950/40 dark:text-violet-300'
                    : 'text-muted-foreground'
                )}
              >
                {q360Engine?.enabled ? 'Đang bật' : 'Đang tắt'}
              </Badge>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{q360Engine?.scheduleSummary || 'Đang tắt'}</p>
            <div className="mt-3 flex items-center gap-2">
              <Input
                type="time"
                value={q360TimeInput}
                onChange={(e) => setQ360TimeInput(e.target.value)}
                className="h-8 w-28 text-xs"
              />
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs font-bold"
                disabled={busyId === 'q360-save'}
                onClick={() =>
                  void runAction('q360-save', async () => {
                    await updateQuality360AutoConfig(true, q360TimeInput || '12:15')
                    toast.success(`Đã lưu 360 Quality Auto (${q360TimeInput || '12:15'})`)
                  })
                }
              >
                Lưu
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-8 text-xs font-bold text-muted-foreground"
                disabled={busyId === 'q360-toggle'}
                onClick={() =>
                  void runAction('q360-toggle', async () => {
                    const next = !q360Engine?.enabled
                    await updateQuality360AutoConfig(next, q360TimeInput || '12:15')
                    toast.success(next ? 'Đã bật 360 Quality Auto' : 'Đã tắt 360 Quality Auto')
                  })
                }
              >
                {q360Engine?.enabled ? 'Tắt' : 'Bật'}
              </Button>
            </div>
          </div>
        </div>
      </div>

      {/* MODALS CẤU HÌNH CHI TIẾT LỊCH TRỰC & KPIS */}
      <LichTrucAutoUpdateModal
        open={ltModalOpen}
        initialTab={ltModalTab}
        onOpenChange={setLtModalOpen}
        activeBranch={activeBranch}
        config={ltConfig}
        state={ltState}
        history={ltHistory}
        counts={{ bt: ltState?.btCount || 0, tk: ltState?.tkCount || 0, ltRows: 0 }}
        onRefreshStatus={syncLtModal}
        onAfterManualUpload={() => loadOverview(true)}
      />

      <KpiAutoImportModal
        open={kpiModalOpen}
        initialTab={kpiModalTab}
        onOpenChange={setKpiModalOpen}
        userChucDanh={kpiChucDanh}
        config={kpiConfig}
        state={kpiState}
        history={kpiHistory}
        onRefreshStatus={syncKpiModal}
        onAfterManualUpload={() => loadOverview(true)}
      />
    </div>
  )
}

export default AutoCenterModule

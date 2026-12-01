import React, { useEffect, useRef, useState } from 'react'
import {
  CalendarClock,
  CheckCircle2,
  Clock,
  Database,
  History,
  Loader2,
  Play,
  Plus,
  ShieldCheck,
  Square,
  Upload,
  X,
  Zap,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  cancelKpiAutoImport,
  runKpiAutoImportNow,
  saveKpiAutoImportConfig,
  uploadKpiDatasetFile,
} from './api'
import type {
  KpiAutoImportConfig,
  KpiAutoImportHistoryItem,
  KpiAutoImportState,
  KpiAutoImportTargetResult,
  KpiImportTarget,
} from './types'

export type KpiImportModalTab = 'auto' | 'schedule' | 'upload'

interface KpiAutoImportModalProps {
  open: boolean
  initialTab: KpiImportModalTab
  onOpenChange: (open: boolean) => void
  config: KpiAutoImportConfig | null
  state: KpiAutoImportState | null
  history: KpiAutoImportHistoryItem[]
  counts?: { hr: number; tk: number; bt: number; cll30n: number }
  userChucDanh?: string
  onRefreshStatus: () => Promise<void>
  onAfterManualUpload: () => Promise<void>
}

const nf = new Intl.NumberFormat('vi-VN')

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function getDefaultMonthRange(): { start: string; end: string } {
  const now = new Date()
  if (now.getDate() === 1) {
    // Ngày 01 đầu tháng: tự lấy trọn tháng trước từ ngày 01 → ngày cuối tháng trước
    const prevEnd = new Date(now.getFullYear(), now.getMonth(), 0)
    const py = prevEnd.getFullYear()
    const pm = pad2(prevEnd.getMonth() + 1)
    const pd = pad2(prevEnd.getDate())
    return {
      start: `${py}-${pm}-01`,
      end: `${py}-${pm}-${pd}`,
    }
  }
  const y = now.getFullYear()
  const m = pad2(now.getMonth() + 1)
  const d = pad2(now.getDate())
  return {
    start: `${y}-${m}-01`,
    end: `${y}-${m}-${d}`,
  }
}

export const KpiAutoImportModal: React.FC<KpiAutoImportModalProps> = ({
  open,
  initialTab,
  onOpenChange,
  config,
  state,
  history,
  counts,
  userChucDanh,
  onRefreshStatus,
  onAfterManualUpload,
}) => {
  const [activeTab, setActiveTab] = useState<KpiImportModalTab>(initialTab)

  // Form đổ ngay
  const defDates = getDefaultMonthRange()
  const [runPartner, setRunPartner] = useState(config?.partner || 'Phương Nam-01')
  const [runTk, setRunTk] = useState(config?.includeTk ?? true)
  const [runBt, setRunBt] = useState(config?.includeBt ?? true)
  const [runCll, setRunCll] = useState(config?.includeCll30n ?? true)
  const [runStartDate, setRunStartDate] = useState(defDates.start)
  const [runEndDate, setRunEndDate] = useState(defDates.end)
  const [triggering, setTriggering] = useState(false)

  // Form lịch định kỳ (2 chế độ song song: Chu kỳ N phút + Mốc giờ cố định trong ngày)
  const [schedPartner, setSchedPartner] = useState(config?.partner || 'Phương Nam-01')
  const [schedTk, setSchedTk] = useState(config?.includeTk ?? true)
  const [schedBt, setSchedBt] = useState(config?.includeBt ?? true)
  const [schedCll, setSchedCll] = useState(config?.includeCll30n ?? true)
  const [intervalEnabled, setIntervalEnabled] = useState(config?.intervalEnabled ?? false)
  const [intervalMinutes, setIntervalMinutes] = useState(String(config?.intervalMinutes ?? 120))
  const [dailyEnabled, setDailyEnabled] = useState(config?.dailyEnabled ?? false)
  const [dailyTimes, setDailyTimes] = useState<string[]>(
    config?.dailyTimes?.length ? config.dailyTimes : ['08:00', '13:30', '19:00']
  )
  const [newTimeInput, setNewTimeInput] = useState('08:00')
  const [savingSched, setSavingSched] = useState(false)

  // Form nạp file tay dự phòng
  const [uploadTarget, setUploadTarget] = useState<KpiImportTarget>('tk')
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadRes, setUploadRes] = useState<KpiAutoImportTargetResult | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab)
      const freshDates = getDefaultMonthRange()
      setRunStartDate(freshDates.start)
      setRunEndDate(freshDates.end)
    }
  }, [open, initialTab])

  useEffect(() => {
    if (!config) return
    setRunPartner(config.partner || 'Phương Nam-01')
    setRunTk(config.includeTk)
    setRunBt(config.includeBt)
    setRunCll(config.includeCll30n)

    setSchedPartner(config.partner || 'Phương Nam-01')
    setSchedTk(config.includeTk)
    setSchedBt(config.includeBt)
    setSchedCll(config.includeCll30n)
    setIntervalEnabled(config.intervalEnabled)
    setIntervalMinutes(String(config.intervalMinutes || 120))
    setDailyEnabled(config.dailyEnabled)
    setDailyTimes(config.dailyTimes?.length ? config.dailyTimes : ['08:00', '13:30', '19:00'])
  }, [config])

  const handleRunNow = async () => {
    if (!runTk && !runBt && !runCll) {
      toast.error('Vui lòng chọn ít nhất 1 bảng (TK, BT hoặc CLL30N) để đổ.')
      return
    }
    setTriggering(true)
    try {
      const res = await runKpiAutoImportNow({
        partner: runPartner.trim() || 'Phương Nam-01',
        includeTk: runTk,
        includeBt: runBt,
        includeCll30n: runCll,
        startDate: runStartDate,
        endDate: runEndDate,
      })
      toast.success(res.message || 'Đã khởi chạy Auto Đổ Data KPI từ FPT Inside.')
      await onRefreshStatus()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Không khởi chạy được Auto Đổ Data KPI')
    } finally {
      setTriggering(false)
    }
  }

  const handleCancel = async () => {
    try {
      const res = await cancelKpiAutoImport()
      toast.info(res.message || 'Đã gửi lệnh dừng')
      await onRefreshStatus()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Không dừng được tiến trình')
    }
  }

  const handleAddDailyTime = () => {
    const clean = newTimeInput.trim()
    if (!/^([01]?\d|2[0-3]):([0-5]\d)$/.test(clean)) {
      toast.error('Định dạng giờ không hợp lệ (HH:MM).')
      return
    }
    const [h, m] = clean.split(':')
    const norm = `${pad2(Number(h))}:${pad2(Number(m))}`
    if (dailyTimes.includes(norm)) {
      toast.info(`Mốc giờ ${norm} đã có trong danh sách.`)
      return
    }
    if (dailyTimes.length >= 12) {
      toast.error('Tối đa 12 mốc giờ cố định trong ngày.')
      return
    }
    setDailyTimes((prev) => [...prev, norm].sort())
  }

  const handleRemoveDailyTime = (t: string) => {
    setDailyTimes((prev) => prev.filter((x) => x !== t))
  }

  const handleSaveSchedule = async () => {
    const mins = Math.max(30, Math.min(1440, Number(intervalMinutes) || 120))
    if ((intervalEnabled || dailyEnabled) && !schedTk && !schedBt && !schedCll) {
      toast.error('Cần chọn ít nhất 1 bảng (TK, BT hoặc CLL30N) khi bật lịch tự động.')
      return
    }
    if (dailyEnabled && dailyTimes.length === 0) {
      toast.error('Vui lòng thêm ít nhất 1 mốc giờ cố định khi bật lịch theo khung giờ.')
      return
    }
    setSavingSched(true)
    try {
      await saveKpiAutoImportConfig({
        partner: schedPartner.trim() || 'Phương Nam-01',
        includeTk: schedTk,
        includeBt: schedBt,
        includeCll30n: schedCll,
        intervalEnabled,
        intervalMinutes: mins,
        dailyEnabled,
        dailyTimes,
      })
      toast.success('Đã lưu cấu hình lịch tự động đổ Data KPI!')
      await onRefreshStatus()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Không lưu được cấu hình lịch định kỳ')
    } finally {
      setSavingSched(false)
    }
  }

  const handleManualUpload = async () => {
    if (!uploadFile) {
      toast.error('Vui lòng chọn file Excel/CSV để nạp.')
      return
    }
    setUploading(true)
    setUploadRes(null)
    try {
      const res = await uploadKpiDatasetFile(uploadTarget, uploadFile)
      setUploadRes(res)
      toast.success(res.message || 'Nạp file thành công!')
      setUploadFile(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
      await onRefreshStatus()
      await onAfterManualUpload()
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : 'Import file thất bại'
      setUploadRes({ ok: false, error: errMsg })
      toast.error(errMsg)
    } finally {
      setUploading(false)
    }
  }

  const isRunning = Boolean(state?.running)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader className="border-b border-border pb-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <DialogTitle className="flex items-center gap-2 text-sm font-extrabold">
              <Zap className="h-4 w-4 text-emerald-600" />
              Auto Đổ Data KPIs Từ FPT Inside (TK · BT · CLL30N)
            </DialogTitle>
            {userChucDanh && (
              <Badge
                variant="outline"
                className="gap-1 border-emerald-300 bg-emerald-50 text-[10.5px] font-bold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
              >
                <ShieldCheck className="h-3 w-3" />
                {userChucDanh}
              </Badge>
            )}
          </div>
          <p className="text-[11px] text-muted-foreground">
            Nguyên tắc <strong>MERGE_NO_OVERWRITE + INSERT ONLY</strong>: giữ nguyên 100% lịch sử PostgreSQL,
            kiểm tra chéo loại file &amp; lọc trùng khóa 5 cột (TK/BT) / 3 cột (CLL30N). Không ghi bảng HR.
          </p>
        </DialogHeader>

        {/* Thanh chuyển 3 tab trong Modal */}
        <div className="flex flex-wrap gap-1.5">
          <Button
            type="button"
            size="sm"
            variant={activeTab === 'auto' ? 'default' : 'outline'}
            className="h-8 gap-1.5 text-xs font-bold"
            onClick={() => setActiveTab('auto')}
          >
            <Zap className="h-3.5 w-3.5" />
            Đổ Data Ngay (Inside)
          </Button>
          <Button
            type="button"
            size="sm"
            variant={activeTab === 'schedule' ? 'default' : 'outline'}
            className="h-8 gap-1.5 text-xs font-bold"
            onClick={() => setActiveTab('schedule')}
          >
            <CalendarClock className="h-3.5 w-3.5" />
            Lịch Tự Động Định Kỳ
            {(config?.intervalEnabled || config?.dailyEnabled) && (
              <span className="ml-0.5 inline-block h-2 w-2 rounded-full bg-emerald-400" />
            )}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={activeTab === 'upload' ? 'default' : 'outline'}
            className="h-8 gap-1.5 text-xs font-bold"
            onClick={() => setActiveTab('upload')}
          >
            <Upload className="h-3.5 w-3.5" />
            Nạp File Tay (Dự Phòng)
          </Button>
        </div>

        {/* ── TAB 1: ĐỔ DATA NGAY TỪ FPT INSIDE ── */}
        {activeTab === 'auto' && (
          <div className="space-y-3 text-xs">
            <div className="space-y-2.5 rounded-lg border border-border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-extrabold text-foreground">
                  1. Chọn bảng dữ liệu đổ từ Inside New V5 → Báo cáo
                </span>
                <div className="flex flex-wrap gap-1.5 text-[10.5px]">
                  <Badge variant="secondary" className="font-bold">
                    TK: {nf.format(counts?.tk || 0)}
                  </Badge>
                  <Badge variant="secondary" className="font-bold">
                    BT: {nf.format(counts?.bt || 0)}
                  </Badge>
                  <Badge variant="secondary" className="font-bold">
                    CLL30N: {nf.format(counts?.cll30n || 0)}
                  </Badge>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-border bg-muted/20 p-2.5 hover:bg-muted/40">
                  <input
                    type="checkbox"
                    checked={runTk}
                    onChange={(e) => setRunTk(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-emerald-600"
                  />
                  <div>
                    <div className="font-extrabold text-blue-700 dark:text-blue-400">
                      Data Triển Khai (tk)
                    </div>
                    <div className="text-[10.5px] text-muted-foreground">
                      TRIỂN KHAI → Đúng hẹn - đúng hạn (Block) → Tổng
                    </div>
                  </div>
                </label>

                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-border bg-muted/20 p-2.5 hover:bg-muted/40">
                  <input
                    type="checkbox"
                    checked={runBt}
                    onChange={(e) => setRunBt(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-emerald-600"
                  />
                  <div>
                    <div className="font-extrabold text-teal-700 dark:text-teal-400">
                      Data Bảo Trì (bt)
                    </div>
                    <div className="text-[10.5px] text-muted-foreground">
                      BẢO TRÌ → Đúng hẹn - đúng hạn (Block) → Tổng SLg
                    </div>
                  </div>
                </label>

                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-border bg-muted/20 p-2.5 hover:bg-muted/40">
                  <input
                    type="checkbox"
                    checked={runCll}
                    onChange={(e) => setRunCll(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-emerald-600"
                  />
                  <div>
                    <div className="font-extrabold text-purple-700 dark:text-purple-400">
                      CLL30N (cll30n)
                    </div>
                    <div className="text-[10.5px] text-muted-foreground">
                      BẢO TRÌ → KHG &gt;=3 CL 30N (NV) → KH&gt;=2CL đầu vào
                    </div>
                  </div>
                </label>
              </div>

              <div className="grid grid-cols-1 gap-2.5 pt-1 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11px] font-bold text-foreground">
                    Đối tác trên Inside
                  </label>
                  <Input
                    value={runPartner}
                    onChange={(e) => setRunPartner(e.target.value)}
                    placeholder="Phương Nam-01"
                    className="h-8 text-xs font-semibold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-bold text-foreground">
                    Từ ngày (mặc định 01/tháng)
                  </label>
                  <Input
                    type="date"
                    value={runStartDate}
                    onChange={(e) => setRunStartDate(e.target.value)}
                    className="h-8 text-xs font-semibold"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-bold text-foreground">
                    Đến ngày (mặc định hôm nay)
                  </label>
                  <Input
                    type="date"
                    value={runEndDate}
                    onChange={(e) => setRunEndDate(e.target.value)}
                    className="h-8 text-xs font-semibold"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <div className="text-[11px] text-muted-foreground">
                  Đăng nhập Inside <strong>1 lần duy nhất</strong> cho toàn bộ bảng đã chọn.
                </div>
                {isRunning ? (
                  <Button
                    size="sm"
                    variant="destructive"
                    className="h-8 gap-1.5 font-bold"
                    onClick={() => void handleCancel()}
                  >
                    <Square className="h-3.5 w-3.5" />
                    Dừng tiến trình
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    className="h-8 gap-1.5 bg-emerald-600 font-bold text-white hover:bg-emerald-700"
                    onClick={() => void handleRunNow()}
                    disabled={triggering}
                  >
                    {triggering ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    {triggering ? 'Đang khởi chạy...' : 'Đổ Data Ngay'}
                  </Button>
                )}
              </div>
            </div>

            {/* Tiến trình & Nhật ký trực tiếp */}
            {state && (state.running || state.lastRunAt || (state.logs?.length || 0) > 0) && (
              <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-extrabold text-foreground">Tiến trình &amp; Nhật ký</span>
                  <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                    {state.lastRunAt && <span>Chạy gần nhất: {state.lastRunAt}</span>}
                    {state.running && (
                      <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">
                        {state.percent}%
                      </Badge>
                    )}
                    {!state.running && state.lastStatus === 'done' && (
                      <Badge className="bg-emerald-600 text-white hover:bg-emerald-600">Hoàn tất</Badge>
                    )}
                    {!state.running && state.lastStatus === 'partial' && (
                      <Badge className="bg-amber-500 text-white hover:bg-amber-500">Một phần</Badge>
                    )}
                    {!state.running && state.lastStatus === 'error' && (
                      <Badge variant="destructive">Lỗi</Badge>
                    )}
                  </div>
                </div>

                {state.running && (
                  <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-emerald-600 transition-all duration-300"
                      style={{ width: `${Math.max(4, Math.min(100, state.percent || 0))}%` }}
                    />
                  </div>
                )}

                {state.message && (
                  <p className="text-[11px] font-semibold text-foreground">{state.message}</p>
                )}

                {state.lastResults && Object.keys(state.lastResults).length > 0 && (
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {(['tk', 'bt', 'cll30n'] as KpiImportTarget[]).map((k) => {
                      const r = state.lastResults[k]
                      if (!r) return null
                      return (
                        <div
                          key={k}
                          className={cn(
                            'rounded-md border px-2.5 py-1.5 text-[11px]',
                            r.ok
                              ? 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/30'
                              : 'border-red-200 bg-red-50/70 dark:border-red-900 dark:bg-red-950/30'
                          )}
                        >
                          <div className="font-extrabold uppercase">{k}</div>
                          {r.ok ? (
                            <div className="mt-0.5 text-muted-foreground">
                              <strong className="text-emerald-700 dark:text-emerald-400">
                                +{nf.format(r.added || 0)}
                              </strong>{' '}
                              mới · {nf.format(r.skipped || 0)} trùng
                            </div>
                          ) : (
                            <div className="mt-0.5 text-red-600 dark:text-red-400">
                              {r.error || 'Lỗi'}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}

                {(state.logs?.length || 0) > 0 && (
                  <div className="max-h-44 overflow-y-auto rounded-md border border-border bg-slate-950 p-2 font-mono text-[11px] text-slate-100">
                    {state.logs.slice(-40).map((entry, idx) => (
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

            {/* Lịch sử đổ gần nhất */}
            {history.length > 0 && (
              <div className="space-y-1.5 rounded-lg border border-border p-3">
                <div className="flex items-center gap-1.5 font-extrabold text-foreground">
                  <History className="h-3.5 w-3.5 text-muted-foreground" />
                  Lịch sử đổ dữ liệu gần đây
                </div>
                <div className="max-h-36 space-y-1 overflow-y-auto">
                  {history.slice(0, 6).map((h, i) => (
                    <div
                      key={`${h.time}-${i}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/20 px-2.5 py-1.5 text-[11px]"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono font-bold text-foreground">{h.time}</span>
                        <Badge variant="outline" className="text-[10px] font-bold">
                          {h.trigger === 'daily'
                            ? 'Mốc cố định'
                            : h.trigger === 'interval'
                              ? 'Chu kỳ'
                              : h.trigger === 'upload'
                                ? 'Upload tay'
                                : 'Thủ công'}
                        </Badge>
                        <span className="text-muted-foreground">{h.dateRange}</span>
                      </div>
                      <span
                        className={cn(
                          'font-semibold',
                          h.status === 'done'
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : h.status === 'partial'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-red-600 dark:text-red-400'
                        )}
                      >
                        {h.summary}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── TAB 2: LỊCH TỰ ĐỘNG ĐỊNH KỲ (CHU KỲ + MỐC GIỜ CỐ ĐỊNH) ── */}
        {activeTab === 'schedule' && (
          <div className="space-y-3 text-xs">
            {/* Phạm vi bảng & Đối tác áp dụng cho lịch định kỳ */}
            <div className="space-y-2 rounded-lg border border-border p-3">
              <div className="font-extrabold text-foreground">
                1. Phạm vi dữ liệu mỗi lần lịch chạy tự động (Từ 01/tháng → Hôm nay · Ngày 01 đầu tháng lấy trọn tháng trước)
              </div>
              <div className="flex flex-wrap items-center gap-4 pt-1">
                <label className="flex cursor-pointer items-center gap-1.5 font-semibold">
                  <input
                    type="checkbox"
                    checked={schedTk}
                    onChange={(e) => setSchedTk(e.target.checked)}
                    className="h-4 w-4 accent-emerald-600"
                  />
                  Triển Khai (tk)
                </label>
                <label className="flex cursor-pointer items-center gap-1.5 font-semibold">
                  <input
                    type="checkbox"
                    checked={schedBt}
                    onChange={(e) => setSchedBt(e.target.checked)}
                    className="h-4 w-4 accent-emerald-600"
                  />
                  Bảo Trì (bt)
                </label>
                <label className="flex cursor-pointer items-center gap-1.5 font-semibold">
                  <input
                    type="checkbox"
                    checked={schedCll}
                    onChange={(e) => setSchedCll(e.target.checked)}
                    className="h-4 w-4 accent-emerald-600"
                  />
                  CLL30N (cll30n)
                </label>
                <div className="flex items-center gap-1.5">
                  <span className="font-bold text-muted-foreground">Đối tác:</span>
                  <Input
                    value={schedPartner}
                    onChange={(e) => setSchedPartner(e.target.value)}
                    className="h-7 w-40 text-xs font-semibold"
                  />
                </div>
              </div>
            </div>

            {/* Chế độ A: Lịch theo chu kỳ */}
            <div className="space-y-2.5 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="font-extrabold text-foreground">
                    2. Lịch tự động theo chu kỳ (mỗi N phút / giờ)
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Tự chạy lặp lại liên tục trong nền theo khoảng thời gian đã đặt.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={intervalEnabled}
                  onClick={() => setIntervalEnabled((v) => !v)}
                  className={cn(
                    'relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors',
                    intervalEnabled ? 'bg-emerald-600' : 'bg-muted-foreground/30'
                  )}
                >
                  <span
                    className={cn(
                      'inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform',
                      intervalEnabled ? 'translate-x-6' : 'translate-x-1'
                    )}
                  />
                </button>
              </div>

              <div className="flex flex-wrap items-end gap-2">
                <div className="w-36">
                  <label className="mb-1 block text-[11px] font-bold">Chu kỳ (30–1440 phút)</label>
                  <Input
                    type="number"
                    min={30}
                    max={1440}
                    step={15}
                    value={intervalMinutes}
                    onChange={(e) => setIntervalMinutes(e.target.value)}
                    className="h-8 text-xs font-bold"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[60, 120, 240, 360].map((preset) => (
                    <Button
                      key={preset}
                      type="button"
                      size="sm"
                      variant={Number(intervalMinutes) === preset ? 'default' : 'outline'}
                      className="h-8 px-2.5 text-[11px] font-bold"
                      onClick={() => setIntervalMinutes(String(preset))}
                    >
                      {preset / 60} giờ
                    </Button>
                  ))}
                </div>
              </div>
            </div>

            {/* Chế độ B: Lịch định kỳ theo mốc giờ cố định trong ngày */}
            <div className="space-y-2.5 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <p className="font-extrabold text-foreground">
                    3. Lịch định kỳ theo mốc giờ cố định trong ngày (giờ VN)
                  </p>
                  <p className="text-[11px] text-muted-foreground">
                    Tự động đổ đúng vào các khung giờ cố định mỗi ngày (vd: 08:00, 13:30, 19:00). Có thể bật song song với chu kỳ.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={dailyEnabled}
                  onClick={() => setDailyEnabled((v) => !v)}
                  className={cn(
                    'relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors',
                    dailyEnabled ? 'bg-emerald-600' : 'bg-muted-foreground/30'
                  )}
                >
                  <span
                    className={cn(
                      'inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform',
                      dailyEnabled ? 'translate-x-6' : 'translate-x-1'
                    )}
                  />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {dailyTimes.map((t) => (
                  <span
                    key={t}
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-extrabold text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
                  >
                    <Clock className="h-3 w-3" />
                    {t}
                    <button
                      type="button"
                      onClick={() => handleRemoveDailyTime(t)}
                      className="ml-0.5 rounded-full hover:text-destructive"
                      aria-label={`Xóa mốc ${t}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                ))}
                {dailyTimes.length === 0 && (
                  <span className="text-[11px] italic text-muted-foreground">
                    Chưa có mốc giờ nào — thêm mốc giờ bên dưới.
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Input
                  type="time"
                  value={newTimeInput}
                  onChange={(e) => setNewTimeInput(e.target.value)}
                  className="h-8 w-32 text-xs font-bold"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1 text-xs font-bold"
                  onClick={handleAddDailyTime}
                >
                  <Plus className="h-3.5 w-3.5" />
                  Thêm mốc giờ
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-8 text-[11px] font-semibold text-muted-foreground"
                  onClick={() => setDailyTimes(['08:00', '13:30', '19:00', '23:00'])}
                >
                  Đặt mẫu 4 mốc (08:00 · 13:30 · 19:00 · 23:00)
                </Button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2.5">
              <div className="text-[11px] text-muted-foreground">
                {state?.nextRunAt ? (
                  <>
                    Lần tự đổ kế tiếp:{' '}
                    <strong className="text-foreground">{state.nextRunAt}</strong>
                    {state.nextRunReason && <span> ({state.nextRunReason})</span>}
                  </>
                ) : (
                  'Cả 2 lịch tự động hiện đang tắt.'
                )}
              </div>
              <Button
                size="sm"
                className="h-8 font-bold"
                onClick={() => void handleSaveSchedule()}
                disabled={savingSched}
              >
                {savingSched ? 'Đang lưu...' : 'Lưu cấu hình lịch'}
              </Button>
            </div>
          </div>
        )}

        {/* ── TAB 3: NẠP FILE TAY DỰ PHÒNG ── */}
        {activeTab === 'upload' && (
          <div className="space-y-3 text-xs">
            <div className="rounded-lg border border-border p-3 space-y-3">
              <p className="text-[11px] text-muted-foreground">
                Dùng dự phòng khi FPT Inside bảo trì hoặc cần nạp bù file Excel/CSV tháng cũ. Áp dụng
                đúng 100% kiểm tra chéo loại file, khóa lọc trùng 5 cột / 3 cột và <strong>INSERT ONLY</strong>.
              </p>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {(
                  [
                    { id: 'tk', label: 'Data Triển Khai (tk)', cnt: counts?.tk || 0 },
                    { id: 'bt', label: 'Data Bảo Trì (bt)', cnt: counts?.bt || 0 },
                    { id: 'cll30n', label: 'CLL30N (cll30n)', cnt: counts?.cll30n || 0 },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setUploadTarget(item.id)
                      setUploadRes(null)
                    }}
                    className={cn(
                      'rounded-lg border p-2.5 text-left transition-colors',
                      uploadTarget === item.id
                        ? 'border-primary bg-primary/10'
                        : 'border-border bg-card hover:bg-muted/40'
                    )}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-extrabold text-foreground">{item.label}</span>
                      <Database className="h-3.5 w-3.5 text-primary" />
                    </div>
                    <div className="mt-1 text-[11px] text-muted-foreground">
                      Hiện có: <strong className="text-foreground">{nf.format(item.cnt)}</strong> dòng
                    </div>
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0] || null
                    setUploadFile(f)
                    setUploadRes(null)
                  }}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1.5 text-xs font-bold"
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Upload className="h-3.5 w-3.5" />
                  Chọn file (.xlsx / .xls / .csv)
                </Button>
                {uploadFile && (
                  <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                    {uploadFile.name} ({(uploadFile.size / 1024).toFixed(1)} KB)
                  </span>
                )}
                <Button
                  type="button"
                  size="sm"
                  className="ml-auto h-8 gap-1.5 bg-primary font-bold text-primary-foreground"
                  disabled={!uploadFile || uploading}
                  onClick={() => void handleManualUpload()}
                >
                  {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
                  {uploading ? 'Đang nạp...' : `Nạp vào bảng ${uploadTarget}`}
                </Button>
              </div>

              {uploadRes && (
                <div
                  className={cn(
                    'flex items-start gap-2 rounded-lg border p-2.5 text-[11px]',
                    uploadRes.ok
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300'
                      : 'border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300'
                  )}
                >
                  {uploadRes.ok && <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />}
                  <span className="font-semibold">{uploadRes.message || uploadRes.error}</span>
                </div>
              )}
            </div>
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Đóng
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export default KpiAutoImportModal

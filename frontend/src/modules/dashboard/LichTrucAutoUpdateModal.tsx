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
  cancelLichTrucAutoUpdate,
  runLichTrucAutoUpdateNow,
  saveLichTrucAutoUpdateConfig,
  uploadLichTrucDatasetFile,
} from './api'
import type {
  LichTrucAutoUpdateConfig,
  LichTrucAutoUpdateHistoryItem,
  LichTrucAutoUpdateState,
  LichTrucAutoUpdateTargetResult,
  LichTrucImportTarget,
} from './types'

export type LichTrucAutoModalTab = 'auto' | 'schedule' | 'upload'

interface LichTrucAutoUpdateModalProps {
  open: boolean
  initialTab: LichTrucAutoModalTab
  onOpenChange: (open: boolean) => void
  activeBranch: string
  config: LichTrucAutoUpdateConfig
  state: LichTrucAutoUpdateState | null
  history: LichTrucAutoUpdateHistoryItem[]
  counts?: { bt: number; tk: number; ltRows: number }
  onRefreshStatus: () => Promise<void>
  onAfterManualUpload: () => Promise<void>
}

const nf = new Intl.NumberFormat('vi-VN')

const DEFAULT_DAILY_TIMES = ['08:00', '11:30', '14:00', '17:00']

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export const LichTrucAutoUpdateModal: React.FC<LichTrucAutoUpdateModalProps> = ({
  open,
  initialTab,
  onOpenChange,
  activeBranch,
  config,
  state,
  history,
  counts,
  onRefreshStatus,
  onAfterManualUpload,
}) => {
  const [activeTab, setActiveTab] = useState<LichTrucAutoModalTab>(initialTab)

  // Tab 1: Form đổ ngay
  const [runBt, setRunBt] = useState<boolean>(config.includeTonBt)
  const [runTk, setRunTk] = useState<boolean>(config.includeTonTk)
  const [triggering, setTriggering] = useState<boolean>(false)

  // Tab 2: Form lịch định kỳ (2 chế độ song song: Chu kỳ N phút + Mốc giờ cố định trong ngày)
  const [schedBt, setSchedBt] = useState<boolean>(config.includeTonBt)
  const [schedTk, setSchedTk] = useState<boolean>(config.includeTonTk)
  const [intervalEnabled, setIntervalEnabled] = useState<boolean>(config.intervalEnabled)
  const [intervalMinutes, setIntervalMinutes] = useState<string>(String(config.intervalMinutes || 30))
  const [dailyEnabled, setDailyEnabled] = useState<boolean>(config.dailyEnabled)
  const [dailyTimes, setDailyTimes] = useState<string[]>(
    config.dailyTimes?.length ? config.dailyTimes : DEFAULT_DAILY_TIMES
  )
  const [newTimeInput, setNewTimeInput] = useState<string>('08:00')
  const [savingSched, setSavingSched] = useState<boolean>(false)

  // Tab 3: Form nạp file tay dự phòng
  const [uploadTarget, setUploadTarget] = useState<LichTrucImportTarget>('bt')
  const [uploadFile, setUploadFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState<boolean>(false)
  const [uploadRes, setUploadRes] = useState<LichTrucAutoUpdateTargetResult | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab)
      setUploadRes(null)
    }
  }, [open, initialTab])

  useEffect(() => {
    setRunBt(config.includeTonBt)
    setRunTk(config.includeTonTk)

    setSchedBt(config.includeTonBt)
    setSchedTk(config.includeTonTk)
    setIntervalEnabled(config.intervalEnabled)
    setIntervalMinutes(String(config.intervalMinutes || 30))
    setDailyEnabled(config.dailyEnabled)
    setDailyTimes(config.dailyTimes?.length ? config.dailyTimes : DEFAULT_DAILY_TIMES)
  }, [config])

  const handleRunNow = async () => {
    setTriggering(true)
    try {
      const res = await runLichTrucAutoUpdateNow({
        branch: activeBranch,
        includeTonBt: runBt,
        includeTonTk: runTk,
      })
      toast.success(res.message || 'Đã khởi chạy Update tự động dữ liệu Lịch Trực.')
      await onRefreshStatus()
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Không khởi chạy được Update tự động Lịch Trực')
    } finally {
      setTriggering(false)
    }
  }

  const handleCancel = async () => {
    try {
      const res = await cancelLichTrucAutoUpdate()
      toast.info(res.message || 'Đã gửi lệnh dừng tiến trình Update tự động')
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
    const mins = Math.max(5, Math.min(720, Math.round(Number(intervalMinutes) || 30)))
    if (dailyEnabled && dailyTimes.length === 0) {
      toast.error('Vui lòng thêm ít nhất 1 mốc giờ cố định khi bật lịch theo khung giờ.')
      return
    }
    setSavingSched(true)
    try {
      await saveLichTrucAutoUpdateConfig({
        branch: activeBranch,
        includeTonBt: schedBt,
        includeTonTk: schedTk,
        intervalEnabled,
        intervalMinutes: mins,
        dailyEnabled,
        dailyTimes,
      })
      toast.success('Đã lưu cấu hình lịch tự động cập nhật Lịch Trực!')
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
      const res = await uploadLichTrucDatasetFile(uploadTarget, uploadFile, activeBranch)
      setUploadRes(res)
      toast.success(res.message || 'Nạp file thành công!')
      setUploadFile(null)
      if (fileInputRef.current) fileInputRef.current.value = ''
      await onRefreshStatus()
      await onAfterManualUpload()
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : 'Nạp file thất bại'
      setUploadRes({ ok: false, error: errMsg })
      toast.error(errMsg)
    } finally {
      setUploading(false)
    }
  }

  const isRunning = Boolean(state?.running)
  const isScheduleOn = Boolean(config.intervalEnabled || (config.dailyEnabled && config.dailyTimes?.length > 0))
  const combinedLogs = [...(state?.logs || []), ...(state?.subLogs || [])].slice(-40)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader className="border-b border-border pb-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
            <DialogTitle className="flex items-center gap-2 text-sm font-extrabold">
              <Zap className="h-4 w-4 text-emerald-600" />
              Update Tự Động Dữ Liệu Lịch Trực (Tồn BT · Tồn TK · Sheet)
            </DialogTitle>
            <Badge
              variant="outline"
              className="gap-1 border-emerald-300 bg-emerald-50 text-[10.5px] font-bold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
            >
              <ShieldCheck className="h-3 w-3" />
              Chi nhánh: {activeBranch}
            </Badge>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Tận dụng bộ import tự động QA/QS kéo mới <strong>Tồn Bảo Trì (ton_bao_tri)</strong> &amp;{' '}
            <strong>Tồn Triển Khai (ton_tk)</strong> từ FPT Inside lên Supabase theo chi nhánh, làm mới{' '}
            <strong>Google Sheet Lịch Trực &amp; Nhân Sự</strong> và tự kích hoạt cảnh báo Zalo.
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
            {isScheduleOn && (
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
                  1. Chọn nguồn dữ liệu cập nhật cho chi nhánh {activeBranch}
                </span>
                <div className="flex flex-wrap gap-1.5 text-[10.5px]">
                  <Badge variant="secondary" className="font-bold">
                    Tồn BT: {nf.format(counts?.bt || 0)}
                  </Badge>
                  <Badge variant="secondary" className="font-bold">
                    Tồn TK: {nf.format(counts?.tk || 0)}
                  </Badge>
                  <Badge variant="secondary" className="font-bold">
                    Lịch Trực: {nf.format(counts?.ltRows || 0)}
                  </Badge>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-border bg-muted/20 p-2.5 hover:bg-muted/40">
                  <input
                    type="checkbox"
                    checked={runBt}
                    onChange={(e) => setRunBt(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-emerald-600"
                  />
                  <div>
                    <div className="font-extrabold text-teal-700 dark:text-teal-400">
                      Tồn Bảo Trì (ton_bao_tri)
                    </div>
                    <div className="text-[10.5px] text-muted-foreground">
                      Inside QA/QS → Xóa cũ &amp; nạp mới theo chi nhánh
                    </div>
                  </div>
                </label>

                <label className="flex cursor-pointer items-start gap-2 rounded-lg border border-border bg-muted/20 p-2.5 hover:bg-muted/40">
                  <input
                    type="checkbox"
                    checked={runTk}
                    onChange={(e) => setRunTk(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-emerald-600"
                  />
                  <div>
                    <div className="font-extrabold text-blue-700 dark:text-blue-400">
                      Tồn Triển Khai (ton_tk)
                    </div>
                    <div className="text-[10.5px] text-muted-foreground">
                      Inside DATA Trước TK → Supabase theo chi nhánh
                    </div>
                  </div>
                </label>

                <div className="flex items-start gap-2 rounded-lg border border-emerald-200/80 bg-emerald-50/40 p-2.5 dark:border-emerald-900/60 dark:bg-emerald-950/20">
                  <input
                    type="checkbox"
                    checked
                    readOnly
                    className="mt-0.5 h-4 w-4 accent-emerald-600"
                  />
                  <div>
                    <div className="font-extrabold text-purple-700 dark:text-purple-400">
                      Sheet Lịch Trực &amp; NS
                    </div>
                    <div className="text-[10.5px] text-muted-foreground">
                      Luôn làm mới cache Supabase &amp; Google Sheets
                    </div>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <div className="text-[11px] text-muted-foreground">
                  Sau khi đổ xong tự làm mới Dashboard, kích hoạt <strong>BC Tồn RealTime</strong> &amp;{' '}
                  <strong>Zalo TH 4</strong>.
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
            {state && (state.running || state.lastRunAt || combinedLogs.length > 0) && (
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
                    {!state.running && state.lastStatus === 'cancelled' && (
                      <Badge variant="outline">Đã dừng</Badge>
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
                    {(
                      [
                        { key: 'bt', label: 'Tồn Bảo Trì' },
                        { key: 'tk', label: 'Tồn Triển Khai' },
                        { key: 'sheets', label: 'Sheet Lịch Trực' },
                      ] as const
                    ).map((item) => {
                      const r = state.lastResults?.[item.key]
                      if (!r) return null
                      return (
                        <div
                          key={item.key}
                          className={cn(
                            'rounded-md border px-2.5 py-1.5 text-[11px]',
                            r.ok
                              ? 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/30'
                              : 'border-red-200 bg-red-50/70 dark:border-red-900 dark:bg-red-950/30'
                          )}
                        >
                          <div className="font-extrabold">{item.label}</div>
                          {r.ok ? (
                            <div className="mt-0.5 text-muted-foreground">
                              {typeof r.count === 'number' ? (
                                <>
                                  <strong className="text-emerald-700 dark:text-emerald-400">
                                    {nf.format(r.count)}
                                  </strong>{' '}
                                  bản ghi
                                </>
                              ) : (
                                <strong className="text-emerald-700 dark:text-emerald-400">
                                  Đã làm mới
                                </strong>
                              )}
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

                {combinedLogs.length > 0 && (
                  <div className="max-h-44 overflow-y-auto rounded-md border border-border bg-slate-950 p-2 font-mono text-[11px] text-slate-100">
                    {combinedLogs.map((entry, idx) => (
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
                  Lịch sử cập nhật gần đây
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
                            : h.trigger === 'interval' || h.trigger === 'schedule'
                              ? 'Chu kỳ'
                              : h.trigger === 'upload'
                                ? 'Upload tay'
                                : 'Thủ công'}
                        </Badge>
                        <span className="text-muted-foreground">{h.branch}</span>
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
            {/* Phạm vi nguồn dữ liệu áp dụng cho lịch định kỳ */}
            <div className="space-y-2 rounded-lg border border-border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-extrabold text-foreground">
                  1. Phạm vi dữ liệu mỗi lần lịch chạy tự động
                </span>
                <Badge variant="outline" className="text-[10.5px] font-bold">
                  Chi nhánh: {activeBranch}
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-4 pt-1">
                <label className="flex cursor-pointer items-center gap-1.5 font-semibold">
                  <input
                    type="checkbox"
                    checked={schedBt}
                    onChange={(e) => setSchedBt(e.target.checked)}
                    className="h-4 w-4 accent-emerald-600"
                  />
                  Tồn Bảo Trì (ton_bao_tri)
                </label>
                <label className="flex cursor-pointer items-center gap-1.5 font-semibold">
                  <input
                    type="checkbox"
                    checked={schedTk}
                    onChange={(e) => setSchedTk(e.target.checked)}
                    className="h-4 w-4 accent-emerald-600"
                  />
                  Tồn Triển Khai (ton_tk)
                </label>
                <span className="text-[11px] text-muted-foreground">
                  + Luôn làm mới Sheet Lịch Trực &amp; Nhân sự
                </span>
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
                    Tự chạy lặp lại liên tục trong nền theo khoảng thời gian đã đặt kể cả khi chuyển tab.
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
                  <label className="mb-1 block text-[11px] font-bold">Chu kỳ (5–720 phút)</label>
                  <Input
                    type="number"
                    min={5}
                    max={720}
                    step={5}
                    value={intervalMinutes}
                    onChange={(e) => setIntervalMinutes(e.target.value)}
                    className="h-8 text-xs font-bold"
                  />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { mins: 15, label: '15 phút' },
                    { mins: 30, label: '30 phút' },
                    { mins: 60, label: '1 giờ' },
                    { mins: 120, label: '2 giờ' },
                  ].map((preset) => (
                    <Button
                      key={preset.mins}
                      type="button"
                      size="sm"
                      variant={Number(intervalMinutes) === preset.mins ? 'default' : 'outline'}
                      className="h-8 px-2.5 text-[11px] font-bold"
                      onClick={() => setIntervalMinutes(String(preset.mins))}
                    >
                      {preset.label}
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
                    Tự động đổ đúng vào các khung giờ cố định mỗi ngày (vd: 08:00, 11:30, 14:00, 17:00). Có thể bật song song với chu kỳ.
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
                  onClick={() => setDailyTimes(DEFAULT_DAILY_TIMES)}
                >
                  Đặt mẫu 4 mốc (08:00 · 11:30 · 14:00 · 17:00)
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
            <div className="space-y-3 rounded-lg border border-border p-3">
              <p className="text-[11px] text-muted-foreground">
                Dùng dự phòng khi FPT Inside bảo trì hoặc cần nạp nhanh file Excel/CSV xuất tay cho chi nhánh{' '}
                <strong className="text-foreground">{activeBranch}</strong>. Áp dụng đúng quy tắc ca tồn (xóa cũ nạp mới
                theo chi nhánh) và tự làm mới bảng Lịch Trực.
              </p>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {(
                  [
                    { id: 'bt', label: 'Tồn Bảo Trì (ton_bao_tri)', cnt: counts?.bt || 0 },
                    { id: 'tk', label: 'Tồn Triển Khai (ton_tk)', cnt: counts?.tk || 0 },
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
                      Hiện có ({activeBranch}):{' '}
                      <strong className="text-foreground">{nf.format(item.cnt)}</strong> dòng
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
                  {uploading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  {uploading
                    ? 'Đang nạp...'
                    : `Nạp vào ${uploadTarget === 'bt' ? 'ton_bao_tri' : 'ton_tk'}`}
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

export default LichTrucAutoUpdateModal

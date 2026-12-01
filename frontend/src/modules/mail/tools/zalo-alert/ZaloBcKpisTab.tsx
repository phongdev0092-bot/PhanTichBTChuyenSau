import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  AtSign,
  BarChart3,
  Calendar,
  CalendarClock,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  Loader2,
  Maximize2,
  Plus,
  RefreshCw,
  Save,
  Send,
  Users,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { zaloAlertApi } from './api'
import type {
  BcKpisConfig,
  BcKpisDatePreset,
  BcKpisOptionsResponse,
  BcKpisPreviewResponse,
  BcKpisStatusResponse,
  ZaloGroupItem,
} from './types'

const DEFAULT_GROUP_NAME = '[Team Phong - DVKH] Phước Long - Long Trường'
const DEFAULT_DAILY_TIMES = ['08:30', '17:30']

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function toIsoDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function computePresetDates(preset: BcKpisDatePreset): { start: string; end: string } {
  const now = new Date()
  if (preset === 'today') {
    const s = toIsoDate(now)
    return { start: s, end: s }
  }
  if (preset === 'yesterday') {
    const y = new Date(now)
    y.setDate(y.getDate() - 1)
    const s = toIsoDate(y)
    return { start: s, end: s }
  }
  if (preset === 'last_7_days') {
    const start = new Date(now)
    start.setDate(start.getDate() - 6)
    return { start: toIsoDate(start), end: toIsoDate(now) }
  }
  if (preset === 'month_to_today') {
    const first = new Date(now.getFullYear(), now.getMonth(), 1)
    return { start: toIsoDate(first), end: toIsoDate(now) }
  }
  // Mặc định: Đầu tháng -> Hôm qua (Ngày 1 đầu tháng tự lấy trọn tháng trước 01 -> cuối tháng; ngày 2 quay lại 01 -> 01)
  const y = new Date(now)
  y.setDate(y.getDate() - 1)
  const first = new Date(y.getFullYear(), y.getMonth(), 1)
  return { start: toIsoDate(first), end: toIsoDate(y) }
}

const DEFAULT_CFG: BcKpisConfig = {
  team_leads: [],
  date_preset: 'month_to_yesterday',
  start_date: '',
  end_date: '',
  group_id: '',
  group_name: DEFAULT_GROUP_NAME,
  tag_all: true,
  include_cskh: true,
  include_employee_table: true,
  custom_note: '',
  schedule_enabled: false,
  interval_enabled: false,
  interval_minutes: 180,
  daily_enabled: true,
  daily_times: DEFAULT_DAILY_TIMES,
}

interface ZaloBcKpisTabProps {
  liveEnabled: boolean
  sidecarDown: boolean
  groups: ZaloGroupItem[]
  onLoadGroups: () => void
  onSent: () => void
}

function normStr(s: string): string {
  return s.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()
}

function fmtIso(iso?: string | null): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString('vi-VN', {
      hour12: false,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

function fmtYmdToDmy(ymd: string): string {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd
  const [y, m, d] = ymd.split('-')
  return `${d}/${m}/${y}`
}

const DATE_PRESET_OPTIONS: { id: BcKpisDatePreset; label: string }[] = [
  { id: 'month_to_yesterday', label: 'Đầu tháng → Hôm qua (Mặc định)' },
  { id: 'month_to_today', label: 'Đầu tháng → Hôm nay' },
  { id: 'yesterday', label: 'Hôm qua' },
  { id: 'today', label: 'Hôm nay' },
  { id: 'last_7_days', label: '7 ngày qua' },
  { id: 'custom', label: 'Tùy chọn' },
]

export const ZaloBcKpisTab: React.FC<ZaloBcKpisTabProps> = ({
  liveEnabled,
  sidecarDown,
  groups,
  onLoadGroups,
  onSent,
}) => {
  const [cfg, setCfg] = useState<BcKpisConfig>(DEFAULT_CFG)
  const [savedCfg, setSavedCfg] = useState<BcKpisConfig | null>(null)
  const [statusMeta, setStatusMeta] = useState<BcKpisStatusResponse | null>(null)
  const [options, setOptions] = useState<BcKpisOptionsResponse | null>(null)
  const [loadingInit, setLoadingInit] = useState(true)
  const [loadingOptions, setLoadingOptions] = useState(false)
  const [saving, setSaving] = useState(false)

  const [newDailyTime, setNewDailyTime] = useState('08:30')

  const [previewing, setPreviewing] = useState(false)
  const [preview, setPreview] = useState<BcKpisPreviewResponse | null>(null)
  const [zoomOpen, setZoomOpen] = useState(false)

  const [confirmOpen, setConfirmOpen] = useState(false)
  const [sending, setSending] = useState(false)

  const loadOptions = useCallback(async (force = false) => {
    setLoadingOptions(true)
    const res = await zaloAlertApi.getBcKpisOptions(force)
    setLoadingOptions(false)
    if (res.ok) {
      setOptions(res)
    } else if (res.error) {
      toast.error(res.error)
    }
  }, [])

  const loadAll = useCallback(async () => {
    setLoadingInit(true)
    const cfgRes = await zaloAlertApi.getBcKpisConfig()
    if (cfgRes.ok && cfgRes.config) {
      setCfg(cfgRes.config)
      setSavedCfg(cfgRes.config)
      setStatusMeta(cfgRes)
    }
    await loadOptions(false)
    setLoadingInit(false)
  }, [loadOptions])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  // Tự khớp group_id theo group_name mặc định nếu danh sách nhóm đã tải
  useEffect(() => {
    if (!groups.length || cfg.group_id) return
    const target = normStr(cfg.group_name || DEFAULT_GROUP_NAME)
    const matched =
      groups.find((g) => normStr(g.name) === target) ||
      groups.find((g) => normStr(g.name).includes(target))
    if (matched) {
      setCfg((prev) => ({ ...prev, group_id: matched.id, group_name: matched.name }))
    }
  }, [groups, cfg.group_id, cfg.group_name])

  const isDirty = useMemo(() => {
    if (!savedCfg) return false
    return JSON.stringify(cfg) !== JSON.stringify(savedCfg)
  }, [cfg, savedCfg])

  // Ngày hiển thị trên 2 ô Từ ngày / Đến ngày
  const effectiveDates = useMemo(() => {
    if (cfg.date_preset === 'custom' && cfg.start_date && cfg.end_date) {
      return { start: cfg.start_date, end: cfg.end_date }
    }
    return computePresetDates(cfg.date_preset)
  }, [cfg.date_preset, cfg.start_date, cfg.end_date])

  const effectivePeriodLabel = `${fmtYmdToDmy(effectiveDates.start)} → ${fmtYmdToDmy(effectiveDates.end)}`

  const toggleLead = (lead: string) => {
    const targetNorm = normStr(lead)
    setCfg((prev) => {
      const exists = prev.team_leads.some((x) => normStr(x) === targetNorm)
      return {
        ...prev,
        team_leads: exists
          ? prev.team_leads.filter((x) => normStr(x) !== targetNorm)
          : [...prev.team_leads, lead.normalize('NFC')],
      }
    })
  }

  const handlePresetClick = (preset: BcKpisDatePreset) => {
    if (preset === 'custom') {
      const base = effectiveDates
      setCfg((prev) => ({
        ...prev,
        date_preset: 'custom',
        start_date: prev.start_date || base.start,
        end_date: prev.end_date || base.end,
      }))
    } else {
      setCfg((prev) => ({
        ...prev,
        date_preset: preset,
        start_date: '',
        end_date: '',
      }))
    }
  }

  const handleAddDailyTime = () => {
    const clean = newDailyTime.trim()
    const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(clean)
    if (!m) {
      toast.error('Định dạng giờ không hợp lệ (HH:MM).')
      return
    }
    const norm = `${pad2(Number(m[1]))}:${pad2(Number(m[2]))}`
    setCfg((prev) => {
      const cur = prev.daily_times || []
      if (cur.includes(norm)) {
        toast.info(`Mốc giờ ${norm} đã có trong danh sách.`)
        return prev
      }
      if (cur.length >= 12) {
        toast.error('Tối đa 12 mốc giờ cố định trong ngày.')
        return prev
      }
      return {
        ...prev,
        daily_enabled: true,
        daily_times: [...cur, norm].sort(),
      }
    })
  }

  const handleRemoveDailyTime = (t: string) => {
    setCfg((prev) => ({
      ...prev,
      daily_times: (prev.daily_times || []).filter((x) => x !== t),
    }))
  }

  const handleSaveConfig = async () => {
    if (cfg.schedule_enabled && !cfg.interval_enabled && (!cfg.daily_enabled || (cfg.daily_times || []).length === 0)) {
      toast.error('Khi bật lịch định kỳ, vui lòng chọn Chu kỳ theo phút hoặc thêm ít nhất 1 Mốc giờ cố định.')
      return
    }
    setSaving(true)
    const res = await zaloAlertApi.saveBcKpisConfig(cfg)
    setSaving(false)
    if (res.ok && res.config) {
      setCfg(res.config)
      setSavedCfg(res.config)
      setStatusMeta(res)
      toast.success(
        res.config.schedule_enabled
          ? 'Đã lưu cấu hình & bật lịch gửi tự động Báo cáo KPIs Tổng Quan!'
          : 'Đã lưu cấu hình Báo cáo KPIs Tổng Quan.'
      )
    } else {
      toast.error(res.error || 'Lưu cấu hình thất bại')
    }
  }

  const handlePreview = async (force = false) => {
    setPreviewing(true)
    const res = await zaloAlertApi.previewBcKpis({ config: cfg, force })
    setPreviewing(false)
    if (res.ok) {
      setPreview(res)
      toast.success(`Đã tạo ảnh báo cáo KPIs (${res.width}×${res.height}px · kỳ ${res.periodLabel})`)
    } else {
      toast.error(res.error || 'Không tạo được ảnh xem trước Báo cáo KPIs')
    }
  }

  const handleSendNow = async () => {
    setSending(true)
    const res = await zaloAlertApi.sendBcKpis({
      confirm_send: true,
      config: cfg,
      force: true,
    })
    setSending(false)
    setConfirmOpen(false)
    if (res.ok) {
      toast.success(
        `Đã gửi ảnh Báo cáo KPIs Tổng Quan tới "${res.groupName || cfg.group_name}"${res.hasAtAll ? ' (kèm @All)' : ''}!`
      )
      const st = await zaloAlertApi.getBcKpisConfig()
      if (st.ok) {
        setStatusMeta(st)
        if (st.config) {
          setCfg(st.config)
          setSavedCfg(st.config)
        }
      }
      onSent()
    } else {
      toast.error(res.error || 'Gửi ảnh Báo cáo KPIs Tổng Quan thất bại')
    }
  }

  const handleDownloadPng = () => {
    if (!preview?.imageDataUrl) return
    const link = document.createElement('a')
    link.href = preview.imageDataUrl
    link.download = `BC_KPIs_Tong_Quan_${effectiveDates.start}_den_${effectiveDates.end}.png`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  const effectiveLive = liveEnabled && statusMeta?.liveSendAllowed !== false
  const isScheduleActive = Boolean(
    cfg.schedule_enabled && (cfg.interval_enabled || (cfg.daily_enabled && (cfg.daily_times?.length || 0) > 0))
  )

  return (
    <div className="space-y-3">
      {/* HEADER TRẠNG THÁI */}
      <section className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-extrabold text-foreground">
                <BarChart3 className="h-4 w-4 text-indigo-600" />
                Gửi Báo Cáo Dashboard KPIs Tổng Quan (Dạng Ảnh → Zalo)
              </h3>
              <Badge
                variant="outline"
                className={cn(
                  'text-[11px] font-bold',
                  isScheduleActive
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-border bg-muted text-muted-foreground'
                )}
              >
                {isScheduleActive ? 'Lịch định kỳ: BẬT' : 'Lịch định kỳ: TẮT'}
              </Badge>
              {cfg.tag_all && (
                <Badge
                  variant="outline"
                  className="border-sky-500/40 bg-sky-500/10 text-[11px] font-bold text-sky-700 dark:text-sky-300"
                >
                  <AtSign className="mr-0.5 h-3 w-3" />
                  Tag ALL
                </Badge>
              )}
              {isDirty && (
                <Badge
                  variant="outline"
                  className="border-amber-500/50 bg-amber-500/15 text-[11px] font-bold text-amber-700 dark:text-amber-300"
                >
                  Có thay đổi chưa lưu
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Xuất toàn bộ <strong>Dashboard KPIs Tổng Quan</strong> (8 thẻ KPI kỹ thuật, 4 thẻ CSKH &amp; bảng chi tiết nhân viên) thành ảnh PNG sắc nét gửi trực tiếp vào nhóm Zalo theo Đội Trưởng &amp; khoảng thời gian.
            </p>
            <p className="text-[11px] text-muted-foreground">
              Kỳ đang chọn: <strong className="text-foreground">{effectivePeriodLabel}</strong>
              {' · '}Phạm vi:{' '}
              <strong className="text-foreground">
                {cfg.team_leads.length ? cfg.team_leads.join(', ') : 'Tất cả Đội Trưởng'}
              </strong>
              {statusMeta?.next_run_at && (
                <>
                  {' · '}Gửi kế tiếp:{' '}
                  <strong className="text-emerald-700 dark:text-emerald-400">
                    {fmtIso(statusMeta.next_run_at)}
                    {statusMeta.next_run_reason ? ` (${statusMeta.next_run_reason})` : ''}
                  </strong>
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
            {statusMeta?.last_sent_at && (
              <span className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 px-2 py-1">
                {statusMeta.last_status === 'sent' ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                )}
                Gửi gần nhất: <strong className="text-foreground">{fmtIso(statusMeta.last_sent_at)}</strong>
              </span>
            )}
            <Button
              size="sm"
              variant="outline"
              className="h-8 gap-1 text-xs font-bold"
              onClick={() => void loadOptions(true)}
              disabled={loadingOptions || loadingInit}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loadingOptions && 'animate-spin')} />
              Tải lại Đội Trưởng
            </Button>
          </div>
        </div>

        {statusMeta?.last_error && statusMeta.last_status === 'error' && (
          <div className="mt-2.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
            Lần gửi gần nhất gặp lỗi: {statusMeta.last_error}
          </div>
        )}
      </section>

      {/* FORM CẤU HÌNH: NHÓM ZALO + KHOẢNG THỜI GIAN + ĐỘI TRƯỞNG + LỊCH ĐỊNH KỲ */}
      <section className="space-y-4 rounded-xl border border-border bg-card p-3.5 shadow-xs">
        {/* Hàng 1: Nhóm Zalo nhận + Ghi chú */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          <div className="md:col-span-7">
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="text-xs font-bold text-foreground">Nhóm Zalo nhận Báo cáo KPIs</label>
              <button
                type="button"
                onClick={onLoadGroups}
                className="text-[11px] font-semibold text-sky-600 hover:underline dark:text-sky-400"
              >
                ↻ Tải danh sách nhóm Zalo
              </button>
            </div>
            {groups.length > 0 ? (
              <select
                value={cfg.group_id}
                onChange={(e) => {
                  const gid = e.target.value
                  const g = groups.find((item) => item.id === gid)
                  setCfg((prev) => ({
                    ...prev,
                    group_id: gid,
                    group_name: g ? g.name : prev.group_name,
                  }))
                }}
                className="flex h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="">
                  -- Tự tìm theo tên: {cfg.group_name || DEFAULT_GROUP_NAME} --
                </option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.id})
                  </option>
                ))}
              </select>
            ) : (
              <Input
                value={cfg.group_name}
                onChange={(e) =>
                  setCfg((prev) => ({ ...prev, group_id: '', group_name: e.target.value }))
                }
                placeholder={DEFAULT_GROUP_NAME}
                className="h-9 text-xs"
              />
            )}
            <p className="mt-1 text-[11px] text-muted-foreground">
              {cfg.group_id
                ? `Đã khóa nhóm ID: ${cfg.group_id} (${cfg.group_name})`
                : `Mặc định tự tìm nhóm tên "${cfg.group_name || DEFAULT_GROUP_NAME}" khi gửi.`}
            </p>
          </div>

          <div className="md:col-span-5">
            <label className="mb-1 block text-xs font-bold text-foreground">
              Ghi chú kèm theo (tuỳ chọn)
            </label>
            <Input
              value={cfg.custom_note}
              onChange={(e) => setCfg((prev) => ({ ...prev, custom_note: e.target.value }))}
              placeholder="VD: AE bám sát các chỉ tiêu chưa đạt để cải thiện trong tuần..."
              className="h-9 text-xs"
            />
          </div>
        </div>

        {/* Hàng 2: Khoảng thời gian báo cáo (mặc định Đầu tháng -> Hôm qua) */}
        <div className="space-y-2 rounded-lg border border-border bg-muted/20 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-xs font-extrabold text-foreground">
              <Calendar className="h-3.5 w-3.5 text-indigo-600" />
              Khoảng Thời Gian Báo Cáo
            </label>
            <Badge variant="secondary" className="text-[11px] font-bold">
              Kỳ xuất ảnh: {effectivePeriodLabel}
            </Badge>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {DATE_PRESET_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => handlePresetClick(opt.id)}
                className={cn(
                  'rounded-full border px-2.5 py-1 text-[11px] font-bold transition-colors',
                  cfg.date_preset === opt.id
                    ? 'border-indigo-600 bg-indigo-600 text-white'
                    : 'border-border bg-background text-foreground hover:bg-muted'
                )}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-2.5 pt-1 sm:grid-cols-2 md:grid-cols-4">
            <div>
              <label className="mb-1 block text-[11px] font-bold text-muted-foreground">Từ ngày</label>
              <Input
                type="date"
                value={effectiveDates.start}
                onChange={(e) =>
                  setCfg((prev) => ({
                    ...prev,
                    date_preset: 'custom',
                    start_date: e.target.value,
                    end_date: prev.end_date || effectiveDates.end,
                  }))
                }
                className="h-8 text-xs font-semibold"
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-bold text-muted-foreground">Đến ngày</label>
              <Input
                type="date"
                value={effectiveDates.end}
                onChange={(e) =>
                  setCfg((prev) => ({
                    ...prev,
                    date_preset: 'custom',
                    start_date: prev.start_date || effectiveDates.start,
                    end_date: e.target.value,
                  }))
                }
                className="h-8 text-xs font-semibold"
              />
            </div>
            <div className="flex items-end sm:col-span-2">
              <p className="text-[11px] text-muted-foreground">
                Khi chọn <strong>Đầu tháng → Hôm qua (Mặc định)</strong>, lịch tự động mỗi ngày lấy{' '}
                <code>01/tháng → (Hôm nay - 1)</code>; riêng <strong>ngày 01 đầu tháng</strong> tự động gửi trọn{' '}
                <strong>tháng trước (01 → cuối tháng)</strong> rồi ngày 02 quay lại tháng mới.
              </p>
            </div>
          </div>
        </div>

        {/* Hàng 3: Chọn Đội Trưởng */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-xs font-extrabold text-foreground">
              <Users className="h-3.5 w-3.5 text-sky-600" />
              Chọn Đội Trưởng ({cfg.team_leads.length === 0 ? 'Tất cả' : `${cfg.team_leads.length} đã chọn`})
            </label>
            {cfg.team_leads.length > 0 && (
              <button
                type="button"
                onClick={() => setCfg((prev) => ({ ...prev, team_leads: [] }))}
                className="text-[11px] font-semibold text-muted-foreground hover:text-foreground"
              >
                Chọn tất cả (bỏ lọc)
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setCfg((prev) => ({ ...prev, team_leads: [] }))}
              className={cn(
                'rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors',
                cfg.team_leads.length === 0
                  ? 'border-sky-600 bg-sky-600 text-white'
                  : 'border-border bg-background text-muted-foreground hover:bg-muted'
              )}
            >
              Tất cả Đội Trưởng
            </button>
            {(options?.teamLeads || []).map((lead) => {
              const active = cfg.team_leads.some((x) => normStr(x) === normStr(lead))
              return (
                <button
                  key={lead}
                  type="button"
                  onClick={() => toggleLead(lead)}
                  className={cn(
                    'rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors',
                    active
                      ? 'border-sky-600 bg-sky-600 text-white'
                      : 'border-border bg-background text-foreground hover:bg-muted'
                  )}
                >
                  {lead}
                </button>
              )
            })}
          </div>
        </div>

        {/* Hàng 4: Tùy chọn nội dung ảnh & Tag */}
        <div className="flex flex-wrap items-center gap-5 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs">
          <label className="flex cursor-pointer items-center gap-2 font-bold text-foreground">
            <input
              type="checkbox"
              checked={cfg.tag_all}
              onChange={(e) => setCfg((prev) => ({ ...prev, tag_all: e.target.checked }))}
              className="h-4 w-4 accent-sky-600"
            />
            Tag @All cả nhóm Zalo
          </label>
          <label className="flex cursor-pointer items-center gap-2 font-semibold text-foreground">
            <input
              type="checkbox"
              checked={cfg.include_cskh}
              onChange={(e) => setCfg((prev) => ({ ...prev, include_cskh: e.target.checked }))}
              className="h-4 w-4 accent-indigo-600"
            />
            Kèm 4 thẻ Chăm Sóc Khách Hàng (Công nợ &amp; Rời mạng)
          </label>
          <label className="flex cursor-pointer items-center gap-2 font-semibold text-foreground">
            <input
              type="checkbox"
              checked={cfg.include_employee_table}
              onChange={(e) =>
                setCfg((prev) => ({ ...prev, include_employee_table: e.target.checked }))
              }
              className="h-4 w-4 accent-emerald-600"
            />
            Kèm bảng KPI chi tiết theo nhân viên
          </label>
        </div>

        {/* Hàng 5: Đặt Lịch Định Kỳ Tự Động (2 chế độ song song: Chu kỳ + Mốc giờ cố định) */}
        <div className="space-y-3 rounded-lg border border-indigo-200/80 bg-indigo-50/40 p-3 dark:border-indigo-900/60 dark:bg-indigo-950/20">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="flex items-center gap-1.5 text-xs font-extrabold text-foreground">
                <CalendarClock className="h-4 w-4 text-indigo-600" />
                Đặt Lịch Gửi Ảnh Tự Động Định Kỳ
              </p>
              <p className="text-[11px] text-muted-foreground">
                Tự động chụp ảnh mới nhất và gửi vào nhóm Zalo theo chu kỳ hoặc các mốc giờ cố định trong ngày (giờ VN).
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={cfg.schedule_enabled}
              onClick={() => setCfg((prev) => ({ ...prev, schedule_enabled: !prev.schedule_enabled }))}
              className={cn(
                'relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full transition-colors',
                cfg.schedule_enabled ? 'bg-emerald-600' : 'bg-muted-foreground/30'
              )}
            >
              <span
                className={cn(
                  'inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform',
                  cfg.schedule_enabled ? 'translate-x-6' : 'translate-x-1'
                )}
              />
            </button>
          </div>

          <div className={cn('grid grid-cols-1 gap-3 md:grid-cols-2 text-xs', !cfg.schedule_enabled && 'opacity-55')}>
            {/* Chế độ A: Chu kỳ N phút */}
            <div className="space-y-2 rounded-lg border border-border bg-card p-2.5">
              <label className="flex cursor-pointer items-center gap-2 font-bold text-foreground">
                <input
                  type="checkbox"
                  checked={cfg.interval_enabled}
                  onChange={(e) => setCfg((prev) => ({ ...prev, interval_enabled: e.target.checked }))}
                  className="h-4 w-4 accent-emerald-600"
                />
                Theo chu kỳ (mỗi N phút / giờ)
              </label>
              <div className="flex flex-wrap items-center gap-1.5">
                <Input
                  type="number"
                  min={30}
                  max={1440}
                  step={30}
                  value={cfg.interval_minutes}
                  onChange={(e) =>
                    setCfg((prev) => ({
                      ...prev,
                      interval_minutes: Math.max(30, Math.min(1440, Number(e.target.value) || 180)),
                    }))
                  }
                  className="h-7 w-20 px-2 text-center text-xs font-bold"
                />
                <span className="text-[11px] text-muted-foreground">phút</span>
                {[
                  { m: 60, label: '1 giờ' },
                  { m: 120, label: '2 giờ' },
                  { m: 180, label: '3 giờ' },
                  { m: 360, label: '6 giờ' },
                ].map((p) => (
                  <Button
                    key={p.m}
                    type="button"
                    size="sm"
                    variant={cfg.interval_enabled && cfg.interval_minutes === p.m ? 'default' : 'outline'}
                    className="h-7 px-2 text-[11px] font-bold"
                    onClick={() =>
                      setCfg((prev) => ({
                        ...prev,
                        schedule_enabled: true,
                        interval_enabled: true,
                        interval_minutes: p.m,
                      }))
                    }
                  >
                    {p.label}
                  </Button>
                ))}
              </div>
            </div>

            {/* Chế độ B: Mốc giờ cố định trong ngày */}
            <div className="space-y-2 rounded-lg border border-border bg-card p-2.5">
              <label className="flex cursor-pointer items-center gap-2 font-bold text-foreground">
                <input
                  type="checkbox"
                  checked={cfg.daily_enabled}
                  onChange={(e) => setCfg((prev) => ({ ...prev, daily_enabled: e.target.checked }))}
                  className="h-4 w-4 accent-emerald-600"
                />
                Theo các mốc giờ cố định trong ngày (giờ VN)
              </label>

              <div className="flex flex-wrap items-center gap-1.5">
                <Input
                  type="time"
                  value={newDailyTime}
                  onChange={(e) => setNewDailyTime(e.target.value)}
                  className="h-7 w-32 px-2 text-xs font-bold"
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 gap-1 px-2 text-[11px] font-bold"
                  onClick={handleAddDailyTime}
                >
                  <Plus className="h-3 w-3" />
                  Thêm mốc
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-[10.5px] text-muted-foreground"
                  onClick={() =>
                    setCfg((prev) => ({
                      ...prev,
                      daily_enabled: true,
                      daily_times: ['08:30', '13:30', '17:30'],
                    }))
                  }
                >
                  Mẫu 3 mốc
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(cfg.daily_times || []).map((t) => (
                  <span
                    key={t}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-extrabold',
                      cfg.daily_enabled
                        ? 'border-indigo-300 bg-indigo-50 text-indigo-800 dark:border-indigo-800 dark:bg-indigo-950/50 dark:text-indigo-300'
                        : 'border-border bg-muted text-muted-foreground line-through'
                    )}
                  >
                    <Clock className="h-2.5 w-2.5" />
                    {t}
                    <button
                      type="button"
                      onClick={() => handleRemoveDailyTime(t)}
                      className="ml-0.5 rounded-full hover:text-destructive"
                      aria-label={`Xóa mốc ${t}`}
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  </span>
                ))}
                {(cfg.daily_times || []).length === 0 && (
                  <span className="text-[10.5px] italic text-muted-foreground">
                    Chưa có mốc giờ nào.
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Thanh nút hành động */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              className={cn(
                'h-9 gap-1.5 font-bold',
                isDirty && 'bg-amber-600 text-white hover:bg-amber-700'
              )}
              onClick={() => void handleSaveConfig()}
              disabled={saving || loadingInit}
            >
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              {isDirty ? 'Lưu cấu hình*' : 'Lưu cấu hình'}
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-9 gap-1.5 font-bold"
              onClick={() => void handlePreview(false)}
              disabled={previewing || loadingInit}
            >
              {previewing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Eye className="h-3.5 w-3.5" />
              )}
              Tạo ảnh xem trước
            </Button>
            <Button
              size="sm"
              variant="ghost"
              className="h-9 gap-1 text-xs font-semibold"
              onClick={() => void handlePreview(true)}
              disabled={previewing || loadingInit}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', previewing && 'animate-spin')} />
              Nạp mới DB &amp; xem trước
            </Button>
          </div>

          <Button
            size="sm"
            className="h-9 gap-1.5 bg-emerald-600 font-bold text-white hover:bg-emerald-700"
            onClick={() => {
              if (!preview) {
                void handlePreview(false)
              }
              setConfirmOpen(true)
            }}
            disabled={!effectiveLive || sidecarDown || sending}
            title={
              !effectiveLive
                ? 'Chế độ gửi thật đang khóa (ZALO_LIVE_SEND=false)'
                : sidecarDown
                  ? 'Sidecar Zalo đang tắt'
                  : 'Gửi ảnh Báo cáo KPIs Tổng Quan ngay vào nhóm Zalo'
            }
          >
            <Send className="h-3.5 w-3.5" />
            Gửi ảnh lên Zalo ngay
          </Button>
        </div>
      </section>

      {/* KHUNG XEM TRƯỚC ẢNH PNG & CAPTION ZALO */}
      <section className="space-y-3 rounded-xl border border-border bg-card p-3.5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-foreground">
              Xem trước ảnh &amp; tin nhắn sẽ gửi vào Zalo
            </h4>
            {preview?.periodLabel && (
              <Badge variant="secondary" className="gap-1 text-[11px] font-bold">
                <Calendar className="h-3 w-3" />
                Kỳ: {preview.periodLabel}
              </Badge>
            )}
            {preview?.width && preview?.height && (
              <Badge variant="outline" className="text-[11px]">
                {preview.width}×{preview.height}px · {Math.round((preview.bytes || 0) / 1024)} KB
              </Badge>
            )}
          </div>

          {preview?.imageDataUrl && (
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="outline"
                className="h-7 gap-1 px-2.5 text-[11px] font-bold"
                onClick={() => setZoomOpen(true)}
              >
                <Maximize2 className="h-3 w-3" />
                Phóng to
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="h-7 gap-1 px-2.5 text-[11px] font-bold"
                onClick={handleDownloadPng}
              >
                <Download className="h-3 w-3" />
                Tải ảnh PNG
              </Button>
            </div>
          )}
        </div>

        {preview?.imageDataUrl ? (
          <div className="space-y-3">
            {preview.caption && (
              <div className="whitespace-pre-wrap rounded-lg border border-sky-200 bg-sky-50/70 p-2.5 text-xs text-foreground dark:border-sky-900/60 dark:bg-sky-950/30">
                {preview.hasAtAll ? (
                  <>
                    <span className="mr-1 rounded-sm bg-sky-600 px-1.5 py-0.5 text-[11px] font-extrabold text-white">
                      @All
                    </span>
                    {preview.caption.replace(/^@All\s*/, '')}
                  </>
                ) : (
                  preview.caption
                )}
              </div>
            )}

            <div
              className="cursor-zoom-in overflow-hidden rounded-lg border border-border bg-slate-100 p-1.5 dark:bg-slate-900"
              onClick={() => setZoomOpen(true)}
              title="Bấm để phóng to ảnh báo cáo"
            >
              <img
                src={preview.imageDataUrl}
                alt="BC KPIs Tổng Quan Preview"
                className="mx-auto max-h-[560px] w-full rounded-md object-contain shadow-xs"
              />
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-muted/20 py-10 text-center text-xs text-muted-foreground">
            <BarChart3 className="h-8 w-8 opacity-40" />
            <p>
              Chọn <strong>Đội Trưởng</strong> &amp; <strong>Khoảng thời gian</strong> mong muốn rồi bấm{' '}
              <strong>Tạo ảnh xem trước</strong> để kiểm tra ảnh Báo cáo KPIs Tổng Quan trước khi gửi lên Zalo.
            </p>
            <Button
              size="sm"
              variant="secondary"
              className="h-8 gap-1.5 text-xs font-bold"
              onClick={() => void handlePreview(false)}
              disabled={previewing}
            >
              <Eye className="h-3.5 w-3.5" />
              Tạo ảnh xem trước ngay
            </Button>
          </div>
        )}
      </section>

      {/* DIALOG PHÓNG TO ẢNH */}
      <Dialog open={zoomOpen} onOpenChange={setZoomOpen}>
        <DialogContent className="max-w-[95vw] p-3">
          <DialogHeader>
            <DialogTitle className="text-sm font-extrabold">
              Ảnh Báo Cáo KPIs Tổng Quan — {preview?.scopeLabel} ({preview?.periodLabel})
            </DialogTitle>
          </DialogHeader>
          {preview?.imageDataUrl && (
            <div className="max-h-[82vh] overflow-auto rounded-lg border border-border bg-slate-100 p-2">
              <img
                src={preview.imageDataUrl}
                alt="BC KPIs Tổng Quan Full"
                className="h-auto w-full rounded-sm"
              />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={handleDownloadPng}>
              <Download className="mr-1.5 h-3.5 w-3.5" />
              Tải ảnh PNG
            </Button>
            <Button onClick={() => setZoomOpen(false)}>Đóng</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* DIALOG XÁC NHẬN GỬI ZALO THẬT */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm font-extrabold">
              <Send className="h-4 w-4 text-emerald-600" />
              Xác nhận gửi ảnh Báo Cáo KPIs Tổng Quan lên Zalo
            </DialogTitle>
            <DialogDescription className="text-xs">
              Tin nhắn kèm ảnh Báo cáo KPIs Tổng Quan sẽ được gửi trực tiếp vào nhóm Zalo bên dưới.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Nhóm nhận:</span>
              <span className="text-right font-bold text-foreground">
                {cfg.group_name || DEFAULT_GROUP_NAME}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Khoảng thời gian:</span>
              <span className="font-bold text-indigo-600 dark:text-indigo-400">{effectivePeriodLabel}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Đội Trưởng:</span>
              <span className="text-right font-semibold text-foreground">
                {cfg.team_leads.length ? cfg.team_leads.join(', ') : 'Tất cả Đội Trưởng'}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Tag nhóm:</span>
              <span className="font-bold text-sky-600">
                {cfg.tag_all ? '@All (Tất cả thành viên)' : 'Không tag @All'}
              </span>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)} disabled={sending}>
              Hủy
            </Button>
            <Button
              className="bg-emerald-600 font-bold text-white hover:bg-emerald-700"
              onClick={() => void handleSendNow()}
              disabled={sending}
            >
              {sending ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  Đang gửi ảnh...
                </>
              ) : (
                <>
                  <Send className="mr-1.5 h-3.5 w-3.5" />
                  Xác nhận gửi ngay
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

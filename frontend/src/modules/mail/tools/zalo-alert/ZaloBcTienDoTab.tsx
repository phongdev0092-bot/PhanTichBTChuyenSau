import React, { useCallback, useEffect, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Eye,
  Loader2,
  RefreshCw,
  Save,
  Send,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { ZaloGroupItem } from './types'

interface BcTienDoConfig {
  branch: string
  doi_truong: string[]
  group_id: string
  group_name: string
  top_bottom_n: number
  skip_threshold_cases: number
  include_unregistered_as_ca1: boolean
  schedule_enabled: boolean
  daily_enabled: boolean
  daily_times: string[]
  finalize_slot_time: string
  custom_note: string
}

interface BcTienDoBottomItem {
  insideAccount: string
  hoTen: string
  block?: string
  slTk: number
  slBt: number
  tongHoanTat: number
  caTruc?: string
  zaloUid?: string
  zaloDisplayName?: string
}

interface BcTienDoConsecItem {
  insideAccount: string
  hoTen: string
  block?: string
  todayCount: number
  prevDate: string
  prevDateLabel: string
  prevCount: number
}

interface BcTienDoLogEntry {
  date: string
  dateLabel: string
  recordedAt: string
  slot: string
  skipThreshold: number
  topBottomN: number
  groupName: string
  bottomTop3: BcTienDoBottomItem[]
  consecutive2Days: BcTienDoConsecItem[]
}

interface Props {
  liveEnabled: boolean
  sidecarDown: boolean
  groups: ZaloGroupItem[]
  onLoadGroups: () => void
  onSent?: () => void
}

async function readJson<T>(res: Response, fallback: string): Promise<T> {
  const txt = await res.text()
  let parsed: unknown = {}
  try {
    parsed = txt ? JSON.parse(txt) : {}
  } catch {
    throw new Error(`${fallback} (HTTP ${res.status})`)
  }
  if (!res.ok) {
    const obj = parsed as { error?: string }
    throw new Error(obj.error || `${fallback} (HTTP ${res.status})`)
  }
  return parsed as T
}

export const ZaloBcTienDoTab: React.FC<Props> = ({
  liveEnabled,
  sidecarDown,
  groups,
  onLoadGroups,
  onSent,
}) => {
  const [cfg, setCfg] = useState<BcTienDoConfig>({
    branch: 'SG01',
    doi_truong: ['Nguyễn Hồng Phong'],
    group_id: '',
    group_name: '[Team Phong] Phước Long - Long Trường',
    top_bottom_n: 3,
    skip_threshold_cases: 5,
    include_unregistered_as_ca1: true,
    schedule_enabled: true,
    daily_enabled: true,
    daily_times: ['13:30', '17:30'],
    finalize_slot_time: '17:30',
    custom_note: '',
  })
  const [doiTruongInput, setDoiTruongInput] = useState('Nguyễn Hồng Phong')
  const [timesInput, setTimesInput] = useState('13:30, 17:30')
  const [nextRunAt, setNextRunAt] = useState<string>('')
  const [logs, setLogs] = useState<BcTienDoLogEntry[]>([])

  const [loadingCfg, setLoadingCfg] = useState(false)
  const [saving, setSaving] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [sending, setSending] = useState(false)
  const [recordLogOnManualSend, setRecordLogOnManualSend] = useState(false)

  const [previewImg, setPreviewImg] = useState<string>('')
  const [previewCaption, setPreviewCaption] = useState<string>('')
  const [previewBottom, setPreviewBottom] = useState<BcTienDoBottomItem[]>([])
  const [previewConsec, setPreviewConsec] = useState<BcTienDoConsecItem[]>([])

  const loadConfig = useCallback(async () => {
    setLoadingCfg(true)
    try {
      const res = await fetch('/api/mail/zalo/bc-tien-do/config', {
        credentials: 'include',
        cache: 'no-store',
      })
      const data = await readJson<{
        config: BcTienDoConfig
        next_run_at?: string
        logs?: BcTienDoLogEntry[]
      }>(res, 'Không tải được cấu hình BC Tiến Độ RealTime')
      if (data.config) {
        setCfg(data.config)
        setDoiTruongInput((data.config.doi_truong || []).join(', '))
        setTimesInput((data.config.daily_times || ['13:30', '17:30']).join(', '))
      }
      setNextRunAt(data.next_run_at || '')
      setLogs(Array.isArray(data.logs) ? data.logs : [])
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Lỗi tải cấu hình')
    } finally {
      setLoadingCfg(false)
    }
  }, [])

  useEffect(() => {
    void loadConfig()
  }, [loadConfig])

  const buildDraftPayload = (): BcTienDoConfig => {
    const parsedTimes = timesInput
      .split(/[,;\s]+/)
      .map((s) => s.trim())
      .filter((s) => /^\d{1,2}:\d{2}$/.test(s))
      .map((s) => {
        const [h, m] = s.split(':')
        return `${h.padStart(2, '0')}:${m.padStart(2, '0')}`
      })
    const parsedLeads = doiTruongInput
      .split(/[,;]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    return {
      ...cfg,
      doi_truong: parsedLeads,
      daily_times: parsedTimes.length > 0 ? parsedTimes : ['13:30', '17:30'],
    }
  }

  const handleSave = async () => {
    setSaving(true)
    try {
      const payload = buildDraftPayload()
      const res = await fetch('/api/mail/zalo/bc-tien-do/config', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await readJson<{
        config: BcTienDoConfig
        next_run_at?: string
        logs?: BcTienDoLogEntry[]
      }>(res, 'Lưu cấu hình thất bại')
      if (data.config) {
        setCfg(data.config)
        setTimesInput((data.config.daily_times || []).join(', '))
      }
      setNextRunAt(data.next_run_at || '')
      if (Array.isArray(data.logs)) setLogs(data.logs)
      toast.success('Đã lưu cấu hình gửi Zalo BC Tiến Độ RealTime!')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Lưu cấu hình thất bại')
    } finally {
      setSaving(false)
    }
  }

  const handlePreview = async () => {
    setPreviewing(true)
    try {
      const payload = buildDraftPayload()
      const res = await fetch('/api/mail/zalo/bc-tien-do/preview', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config: payload }),
      })
      const data = await readJson<{
        imageDataUrl: string
        caption: string
        report: {
          bottomTop3: BcTienDoBottomItem[]
          consecutive2Days: BcTienDoConsecItem[]
        }
        logs?: BcTienDoLogEntry[]
      }>(res, 'Không tạo được xem trước')
      setPreviewImg(data.imageDataUrl || '')
      setPreviewCaption(data.caption || '')
      setPreviewBottom(data.report?.bottomTop3 || [])
      setPreviewConsec(data.report?.consecutive2Days || [])
      if (Array.isArray(data.logs)) setLogs(data.logs)
      toast.success('Đã tạo ảnh xem trước & danh sách Tag CA1 Top 3 dưới')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Xem trước thất bại')
    } finally {
      setPreviewing(false)
    }
  }

  const handleSendNow = async () => {
    setSending(true)
    try {
      const payload = buildDraftPayload()
      const res = await fetch('/api/mail/zalo/bc-tien-do/send', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          confirm_send: true,
          save_config: true,
          record_finalize_log: recordLogOnManualSend,
          config: payload,
        }),
      })
      const data = await readJson<{
        message?: string
        logs?: BcTienDoLogEntry[]
      }>(res, 'Gửi Zalo thất bại')
      toast.success(data.message || 'Đã gửi Báo Cáo Tiến Độ RealTime lên Zalo!')
      if (Array.isArray(data.logs)) setLogs(data.logs)
      onSent?.()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gửi Zalo thất bại')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="space-y-4">
      {/* CẤU HÌNH GỬI ZALO ĐỊNH KỲ & NGƯỠNG SÀN */}
      <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-indigo-600" />
            <h3 className="text-sm font-extrabold text-foreground">
              Gửi Zalo Định Kỳ · Báo Cáo Tiến Độ RealTime (Tag CA1 Top 3 Dưới)
            </h3>
            {nextRunAt && cfg.schedule_enabled && (
              <Badge variant="outline" className="border-emerald-300 bg-emerald-50 text-[11px] font-bold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300">
                <CalendarClock className="mr-1 h-3 w-3" />
                Kế tiếp: {nextRunAt}
              </Badge>
            )}
          </div>
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => void loadConfig()} disabled={loadingCfg}>
            <RefreshCw className={cn('mr-1 h-3.5 w-3.5', loadingCfg && 'animate-spin')} />
            Tải lại
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-bold text-foreground">Nhóm Zalo đích</label>
            <div className="flex gap-1.5">
              <Input
                value={cfg.group_name}
                onChange={(e) => setCfg({ ...cfg, group_name: e.target.value, group_id: '' })}
                placeholder="[Team Phong] Phước Long - Long Trường"
                className="h-9 text-xs"
              />
              {groups.length > 0 ? (
                <select
                  value={cfg.group_id}
                  onChange={(e) => {
                    const g = groups.find((x) => x.id === e.target.value)
                    if (g) setCfg({ ...cfg, group_id: g.id, group_name: g.name })
                  }}
                  className="h-9 max-w-[140px] rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="">Chọn nhóm</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name}
                    </option>
                  ))}
                </select>
              ) : (
                <Button size="sm" variant="outline" className="h-9 shrink-0 text-xs" onClick={onLoadGroups}>
                  Tải nhóm
                </Button>
              )}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-foreground">Đội Trưởng lọc</label>
            <Input
              value={doiTruongInput}
              onChange={(e) => setDoiTruongInput(e.target.value)}
              placeholder="Nguyễn Hồng Phong"
              className="h-9 text-xs"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-foreground">
              Mức sàn bỏ qua (Nếu &gt; X ca thì bỏ qua)
            </label>
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={0}
                max={100}
                value={cfg.skip_threshold_cases}
                onChange={(e) =>
                  setCfg({ ...cfg, skip_threshold_cases: Math.max(0, Number(e.target.value) || 0) })
                }
                className="h-9 w-24 font-mono text-xs font-bold"
              />
              <span className="text-[11px] text-muted-foreground">
                ca · Top dưới:{' '}
                <Input
                  type="number"
                  min={1}
                  max={20}
                  value={cfg.top_bottom_n}
                  onChange={(e) =>
                    setCfg({ ...cfg, top_bottom_n: Math.max(1, Number(e.target.value) || 3) })
                  }
                  className="inline-flex h-8 w-16 font-mono text-xs font-bold"
                />{' '}
                NS
              </span>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-foreground">
              Mốc giờ gửi định kỳ (HH:MM, cách nhau dấu phẩy)
            </label>
            <Input
              value={timesInput}
              onChange={(e) => setTimesInput(e.target.value)}
              placeholder="13:30, 17:30"
              className="h-9 font-mono text-xs"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-bold text-foreground">
              Mốc chốt Log Top 3 dưới &amp; 2 ngày liên tục
            </label>
            <Input
              type="time"
              value={cfg.finalize_slot_time}
              onChange={(e) => setCfg({ ...cfg, finalize_slot_time: e.target.value || '17:30' })}
              className="h-9 w-36 font-mono text-xs"
            />
          </div>

          <div className="flex flex-col justify-center gap-1.5 pt-2 text-xs">
            <label className="flex cursor-pointer items-center gap-2 font-semibold">
              <input
                type="checkbox"
                checked={cfg.schedule_enabled}
                onChange={(e) => setCfg({ ...cfg, schedule_enabled: e.target.checked, daily_enabled: e.target.checked })}
                className="h-4 w-4 accent-indigo-600"
              />
              Bật gửi tự động định kỳ (13:30 &amp; 17:30)
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-muted-foreground">
              <input
                type="checkbox"
                checked={cfg.include_unregistered_as_ca1}
                onChange={(e) => setCfg({ ...cfg, include_unregistered_as_ca1: e.target.checked })}
                className="h-4 w-4 accent-indigo-600"
              />
              NS Active chưa ĐK lịch trực mặc định tính CA1
            </label>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={recordLogOnManualSend}
              onChange={(e) => setRecordLogOnManualSend(e.target.checked)}
              className="h-4 w-4 accent-amber-600"
            />
            Ghi vào Log chốt 17:30 khi bấm Gửi ngay thủ công
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" className="h-9 gap-1.5 text-xs font-bold" onClick={() => void handleSave()} disabled={saving}>
              {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Lưu cấu hình
            </Button>
            <Button size="sm" variant="outline" className="h-9 gap-1.5 text-xs font-bold text-sky-700 dark:text-sky-400" onClick={() => void handlePreview()} disabled={previewing}>
              {previewing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />}
              Xem trước ảnh &amp; Tag
            </Button>
            <Button
              size="sm"
              className="h-9 gap-1.5 bg-indigo-600 text-xs font-bold text-white hover:bg-indigo-700"
              onClick={() => void handleSendNow()}
              disabled={sending || !liveEnabled || sidecarDown}
            >
              {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
              Gửi Zalo ngay
            </Button>
          </div>
        </div>
      </div>

      {/* XEM TRƯỚC ẢNH & CAPTION TAG */}
      {previewImg && (
        <div className="grid grid-cols-1 gap-4 rounded-xl border border-border bg-card p-4 shadow-xs lg:grid-cols-12">
          <div className="space-y-2 lg:col-span-5">
            <div className="text-xs font-extrabold text-foreground">Nội dung Caption &amp; Tag @mention</div>
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-muted/30 p-3 font-sans text-xs leading-relaxed text-foreground">
              {previewCaption}
            </pre>
            {previewConsec.length > 0 && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs font-semibold text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                <AlertTriangle className="mr-1 inline h-3.5 w-3.5" />
                Phát hiện {previewConsec.length} NS nằm Top {cfg.top_bottom_n} dưới 2 ngày liên tục!
              </div>
            )}
            {previewBottom.length === 0 && (
              <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-2.5 text-xs font-semibold text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300">
                <CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />
                Tất cả NS trực CA1 đều vượt mức sàn (&gt; {cfg.skip_threshold_cases} ca)!
              </div>
            )}
          </div>
          <div className="lg:col-span-7">
            <div className="mb-1.5 text-xs font-extrabold text-foreground">Ảnh PNG gửi lên nhóm Zalo</div>
            <div className="max-h-[420px] overflow-auto rounded-lg border border-border bg-slate-100 p-2">
              <img src={previewImg} alt="Preview BC Tiến Độ RealTime" className="w-full rounded" />
            </div>
          </div>
        </div>
      )}

      {/* BẢNG LOG CHỐT 17:30 HẰNG NGÀY (TOP 3 DƯỚI & 2 NGÀY LIÊN TỤC) */}
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <div className="flex items-center justify-between border-b border-border bg-muted/30 px-4 py-2.5">
          <div className="flex items-center gap-2 text-xs font-extrabold text-foreground">
            <CalendarClock className="h-4 w-4 text-amber-600" />
            Log Chốt 17:30 Hằng Ngày · Top 3 Dưới &amp; Cảnh Báo 2 Ngày Liên Tục
          </div>
          <Badge variant="outline" className="text-[11px] font-bold">
            {logs.length} ngày đã ghi
          </Badge>
        </div>

        {logs.length === 0 ? (
          <div className="py-8 text-center text-xs text-muted-foreground">
            Chưa có bản ghi chốt 17:30 nào. Hệ thống sẽ tự ghi mỗi khi gửi mốc <strong>17:30</strong> hằng ngày.
          </div>
        ) : (
          <div className="max-h-80 overflow-auto">
            <table className="w-full border-collapse text-xs">
              <thead className="sticky top-0 bg-muted/90 text-[11px] font-bold text-foreground">
                <tr>
                  <th className="px-3 py-2 text-left">Ngày chốt</th>
                  <th className="px-3 py-2 text-center">Mức sàn</th>
                  <th className="px-3 py-2 text-left">Top 3 dưới (Trực CA1)</th>
                  <th className="px-3 py-2 text-left">Top 3 dưới 2 ngày liên tục</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {logs.map((entry) => (
                  <tr key={entry.date} className="hover:bg-muted/20">
                    <td className="px-3 py-2 align-top font-bold text-foreground">
                      <div>{entry.dateLabel || entry.date}</div>
                      <div className="text-[10px] font-normal text-muted-foreground">{entry.recordedAt}</div>
                    </td>
                    <td className="px-3 py-2 align-top text-center font-mono text-[11px]">
                      ≤ {entry.skipThreshold} ca
                    </td>
                    <td className="px-3 py-2 align-top">
                      {entry.bottomTop3?.length ? (
                        <div className="flex flex-wrap gap-1">
                          {entry.bottomTop3.map((b, i) => (
                            <Badge
                              key={`${entry.date}-${b.insideAccount}-${i}`}
                              variant="outline"
                              className="border-rose-200 bg-rose-50 text-[11px] font-semibold text-rose-700 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-300"
                            >
                              #{i + 1} {b.hoTen} ({b.tongHoanTat} ca)
                            </Badge>
                          ))}
                        </div>
                      ) : (
                        <span className="text-emerald-700 dark:text-emerald-400">Đạt sàn 100%</span>
                      )}
                    </td>
                    <td className="px-3 py-2 align-top">
                      {entry.consecutive2Days?.length ? (
                        <div className="flex flex-wrap gap-1">
                          {entry.consecutive2Days.map((c, i) => (
                            <Badge
                              key={`${entry.date}-c2-${c.insideAccount}-${i}`}
                              className="bg-amber-600 text-[11px] font-bold text-white hover:bg-amber-600"
                            >
                              {c.hoTen} ({c.prevCount}→{c.todayCount} ca)
                            </Badge>
                          ))}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">Không có</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  )
}

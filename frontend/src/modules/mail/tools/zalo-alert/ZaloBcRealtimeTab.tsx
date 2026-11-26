import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  AtSign,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  RefreshCw,
  Save,
  Send,
  Users,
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
  BcRealtimeConfig,
  BcRealtimeOptionsResponse,
  BcRealtimePreviewResponse,
  BcRealtimeStatusResponse,
  ZaloGroupItem,
} from './types'

const DEFAULT_GROUP_NAME = '[Team Phong - DVKH] Phước Long - Long Trường'

const DEFAULT_CFG: BcRealtimeConfig = {
  enabled: false,
  branch: 'SG01',
  doi_truong: [],
  blocks: [],
  group_id: '',
  group_name: DEFAULT_GROUP_NAME,
  tag_all: true,
  include_off_staff: true,
  custom_note: '',
}

interface ZaloBcRealtimeTabProps {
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
      second: '2-digit',
    })
  } catch {
    return iso
  }
}

export const ZaloBcRealtimeTab: React.FC<ZaloBcRealtimeTabProps> = ({
  liveEnabled,
  sidecarDown,
  groups,
  onLoadGroups,
  onSent,
}) => {
  const [cfg, setCfg] = useState<BcRealtimeConfig>(DEFAULT_CFG)
  const [savedCfg, setSavedCfg] = useState<BcRealtimeConfig | null>(null)
  const [statusMeta, setStatusMeta] = useState<BcRealtimeStatusResponse | null>(null)
  const [options, setOptions] = useState<BcRealtimeOptionsResponse | null>(null)
  const [loadingInit, setLoadingInit] = useState(true)
  const [loadingOptions, setLoadingOptions] = useState(false)
  const [saving, setSaving] = useState(false)

  const [previewing, setPreviewing] = useState(false)
  const [preview, setPreview] = useState<BcRealtimePreviewResponse | null>(null)
  const [zoomOpen, setZoomOpen] = useState(false)

  const [confirmOpen, setConfirmOpen] = useState(false)
  const [sending, setSending] = useState(false)

  const loadOptionsForBranch = useCallback(async (branch: string, force = false) => {
    setLoadingOptions(true)
    const res = await zaloAlertApi.getBcRealtimeOptions(branch, force)
    setLoadingOptions(false)
    if (res.ok) {
      setOptions(res)
    } else if (res.error) {
      toast.error(res.error)
    }
  }, [])

  const loadAll = useCallback(async () => {
    setLoadingInit(true)
    const cfgRes = await zaloAlertApi.getBcRealtimeConfig()
    if (cfgRes.ok && cfgRes.config) {
      setCfg(cfgRes.config)
      setSavedCfg(cfgRes.config)
      setStatusMeta(cfgRes)
      await loadOptionsForBranch(cfgRes.config.branch || 'SG01', false)
    } else {
      await loadOptionsForBranch('SG01', false)
    }
    setLoadingInit(false)
  }, [loadOptionsForBranch])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  // Nếu danh sách nhóm đã tải mà cfg chưa có group_id, tự khớp theo group_name mặc định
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

  // Danh sách Block khả dụng theo các Đội Trưởng đã chọn
  const availableBlocks = useMemo(() => {
    const allBlocks = options?.blocks || []
    const byLead = options?.blocksByLead || {}
    if (!cfg.doi_truong.length) return allBlocks
    const selectedNorm = new Set(cfg.doi_truong.map(normStr))
    const set = new Set<string>()
    Object.entries(byLead).forEach(([leadName, blks]) => {
      if (selectedNorm.has(normStr(leadName))) {
        blks.forEach((b) => set.add(b))
      }
    })
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'))
  }, [options, cfg.doi_truong])

  const toggleLead = (lead: string) => {
    const targetNorm = normStr(lead)
    setCfg((prev) => {
      const exists = prev.doi_truong.some((x) => normStr(x) === targetNorm)
      const nextLeads = exists
        ? prev.doi_truong.filter((x) => normStr(x) !== targetNorm)
        : [...prev.doi_truong, lead.normalize('NFC')]
      // Gỡ các Block không còn thuộc danh sách ĐT mới (nếu có lọc ĐT)
      const byLead = options?.blocksByLead || {}
      let nextBlocks = prev.blocks
      if (nextLeads.length > 0 && prev.blocks.length > 0) {
        const nextLeadSet = new Set(nextLeads.map(normStr))
        const validSet = new Set<string>()
        Object.entries(byLead).forEach(([l, blks]) => {
          if (nextLeadSet.has(normStr(l))) {
            blks.forEach((b) => validSet.add(normStr(b)))
          }
        })
        nextBlocks = prev.blocks.filter((b) => validSet.has(normStr(b)))
      }
      return { ...prev, doi_truong: nextLeads, blocks: nextBlocks }
    })
  }

  const toggleBlock = (blk: string) => {
    const targetNorm = normStr(blk)
    setCfg((prev) => {
      const exists = prev.blocks.some((x) => normStr(x) === targetNorm)
      return {
        ...prev,
        blocks: exists
          ? prev.blocks.filter((x) => normStr(x) !== targetNorm)
          : [...prev.blocks, blk.normalize('NFC')],
      }
    })
  }

  const handleBranchChange = (nextBranch: string) => {
    setCfg((prev) => ({
      ...prev,
      branch: nextBranch,
      doi_truong: [],
      blocks: [],
    }))
    void loadOptionsForBranch(nextBranch, false)
  }

  const handleSaveConfig = async () => {
    setSaving(true)
    const res = await zaloAlertApi.saveBcRealtimeConfig(cfg)
    setSaving(false)
    if (res.ok && res.config) {
      setCfg(res.config)
      setSavedCfg(res.config)
      setStatusMeta(res)
      toast.success(
        res.config.enabled
          ? 'Đã lưu cấu hình BC Tồn RealTime (tự động gửi sau mỗi lần Update data Lịch Trực)'
          : 'Đã lưu cấu hình BC Tồn RealTime (đang tắt tự động gửi)'
      )
    } else {
      toast.error(res.error || 'Lưu cấu hình BC Tồn RealTime thất bại')
    }
  }

  const handlePreview = async (force = false) => {
    setPreviewing(true)
    const res = await zaloAlertApi.previewBcRealtime({ config: cfg, force })
    setPreviewing(false)
    if (res.ok) {
      setPreview(res)
      toast.success(`Đã tạo ảnh báo cáo (${res.width}×${res.height}px · cập nhật ${res.updatedAt})`)
    } else {
      toast.error(res.error || 'Không tạo được ảnh xem trước')
    }
  }

  const handleSendNow = async () => {
    setSending(true)
    const res = await zaloAlertApi.sendBcRealtime({
      confirm_send: true,
      config: cfg,
      force: true,
    })
    setSending(false)
    setConfirmOpen(false)
    if (res.ok) {
      toast.success(
        `Đã gửi ảnh BC Tồn RealTime tới "${res.groupName || cfg.group_name}"${res.hasAtAll ? ' (kèm @All)' : ''}!`
      )
      const st = await zaloAlertApi.getBcRealtimeConfig()
      if (st.ok) {
        setStatusMeta(st)
        if (st.config) {
          setCfg(st.config)
          setSavedCfg(st.config)
        }
      }
      onSent()
    } else {
      toast.error(res.error || 'Gửi ảnh BC Tồn RealTime thất bại')
    }
  }

  const handleDownloadPng = () => {
    if (!preview?.imageDataUrl) return
    const link = document.createElement('a')
    link.href = preview.imageDataUrl
    link.download = `BC_Ton_RealTime_${cfg.branch}_${(preview.date0 || '').replace(/\//g, '-')}.png`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  const effectiveLive = liveEnabled && statusMeta?.liveSendAllowed !== false

  return (
    <div className="space-y-3">
      {/* HEADER TRẠNG THÁI & TỰ ĐỘNG GỬI */}
      <section className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-extrabold text-foreground">
                <ImageIcon className="h-4 w-4 text-sky-600" />
                BC Tồn RealTime (Ảnh Dashboard Lịch Trực → Zalo)
              </h3>
              <Badge
                variant="outline"
                className={cn(
                  'text-[11px] font-bold',
                  cfg.enabled
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : 'border-border bg-muted text-muted-foreground'
                )}
              >
                {cfg.enabled ? 'Tự gửi sau Update data: BẬT' : 'Tự gửi sau Update data: TẮT'}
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
              Sau mỗi lần <strong>Update tự động dữ liệu Lịch Trực</strong> hoàn tất, hệ thống tự chụp ảnh bảng tổng hợp theo Đội Trưởng / Block và gửi vào nhóm Zalo kèm thời gian cập nhật.
            </p>
            {savedCfg && (
              <p className="text-[11px] text-muted-foreground">
                Cấu hình đang lưu cho lịch tự động:{' '}
                <strong className="text-foreground">
                  {savedCfg.doi_truong.length
                    ? `Đội Trưởng: ${savedCfg.doi_truong.join(', ')}`
                    : `Toàn bộ chi nhánh ${savedCfg.branch}`}
                </strong>
                {' · '}
                <strong className="text-foreground">
                  {savedCfg.blocks.length ? `${savedCfg.blocks.length} Block đã chọn` : 'Tất cả Block thuộc phạm vi'}
                </strong>
              </p>
            )}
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
              onClick={() => void loadOptionsForBranch(cfg.branch, true)}
              disabled={loadingOptions || loadingInit}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loadingOptions && 'animate-spin')} />
              Tải lại bộ lọc
            </Button>
          </div>
        </div>

        {statusMeta?.last_error && statusMeta.last_status === 'error' && (
          <div className="mt-2.5 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
            Lần gửi gần nhất gặp lỗi: {statusMeta.last_error}
          </div>
        )}
      </section>

      {/* FORM CẤU HÌNH: NHÓM ZALO + ĐỘI TRƯỞNG + BLOCK + TÙY CHỌN */}
      <section className="rounded-xl border border-border bg-card p-3.5 shadow-xs space-y-4">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
          {/* Chi nhánh */}
          <div className="md:col-span-2">
            <label className="mb-1 block text-xs font-bold text-foreground">Chi nhánh</label>
            <select
              value={cfg.branch}
              onChange={(e) => handleBranchChange(e.target.value)}
              className="flex h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs font-semibold text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
            >
              {(options?.branches?.length ? options.branches : [cfg.branch || 'SG01']).map((br) => (
                <option key={br} value={br}>
                  {br}
                </option>
              ))}
            </select>
          </div>

          {/* Nhóm Zalo nhận báo cáo */}
          <div className="md:col-span-6">
            <div className="mb-1 flex items-center justify-between gap-2">
              <label className="text-xs font-bold text-foreground">Nhóm Zalo sẽ gửi</label>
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

          {/* Ghi chú thêm */}
          <div className="md:col-span-4">
            <label className="mb-1 block text-xs font-bold text-foreground">
              Ghi chú kèm theo (tuỳ chọn)
            </label>
            <Input
              value={cfg.custom_note}
              onChange={(e) => setCfg((prev) => ({ ...prev, custom_note: e.target.value }))}
              placeholder="VD: AE kiểm tra tồn nóng ưu tiên xử lý..."
              className="h-9 text-xs"
            />
          </div>
        </div>

        {/* Các công tắc bật/tắt */}
        <div className="flex flex-wrap items-center gap-5 rounded-lg border border-border bg-muted/30 px-3 py-2.5 text-xs">
          <label className="flex cursor-pointer items-center gap-2 font-bold text-foreground">
            <input
              type="checkbox"
              checked={cfg.enabled}
              onChange={(e) => setCfg((prev) => ({ ...prev, enabled: e.target.checked }))}
              className="h-4 w-4 accent-emerald-600"
            />
            Tự động gửi sau mỗi lần Update data Lịch Trực
          </label>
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
              checked={cfg.include_off_staff}
              onChange={(e) =>
                setCfg((prev) => ({ ...prev, include_off_staff: e.target.checked }))
              }
              className="h-4 w-4 accent-amber-600"
            />
            Kèm bảng Danh sách Nhân sự Nghỉ (Ca O)
          </label>
        </div>

        {/* Chọn Đội Trưởng */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-1.5 text-xs font-extrabold text-foreground">
              <Users className="h-3.5 w-3.5 text-sky-600" />
              Chọn Đội Trưởng ({cfg.doi_truong.length === 0 ? 'Tất cả' : `${cfg.doi_truong.length} đã chọn`})
            </label>
            {cfg.doi_truong.length > 0 && (
              <button
                type="button"
                onClick={() => setCfg((prev) => ({ ...prev, doi_truong: [], blocks: [] }))}
                className="text-[11px] font-semibold text-muted-foreground hover:text-foreground"
              >
                Chọn tất cả (bỏ lọc)
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setCfg((prev) => ({ ...prev, doi_truong: [], blocks: [] }))}
              className={cn(
                'rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors',
                cfg.doi_truong.length === 0
                  ? 'border-sky-600 bg-sky-600 text-white'
                  : 'border-border bg-background text-muted-foreground hover:bg-muted'
              )}
            >
              Tất cả Đội Trưởng
            </button>
            {(options?.teamLeads || []).map((lead) => {
              const active = cfg.doi_truong.some((x) => normStr(x) === normStr(lead))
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

        {/* Chọn Block */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-extrabold text-foreground">
              Chọn Block ({cfg.blocks.length === 0 ? `Tất cả (${availableBlocks.length})` : `${cfg.blocks.length}/${availableBlocks.length} đã chọn`})
            </label>
            {cfg.blocks.length > 0 && (
              <button
                type="button"
                onClick={() => setCfg((prev) => ({ ...prev, blocks: [] }))}
                className="text-[11px] font-semibold text-muted-foreground hover:text-foreground"
              >
                Chọn tất cả Block
              </button>
            )}
          </div>
          <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-border/70 bg-muted/20 p-2">
            <button
              type="button"
              onClick={() => setCfg((prev) => ({ ...prev, blocks: [] }))}
              className={cn(
                'rounded-md border px-2 py-0.5 text-[11px] font-semibold transition-colors',
                cfg.blocks.length === 0
                  ? 'border-emerald-600 bg-emerald-600 text-white'
                  : 'border-border bg-background text-muted-foreground hover:bg-muted'
              )}
            >
              Tất cả Block
            </button>
            {availableBlocks.map((blk) => {
              const active = cfg.blocks.some((x) => normStr(x) === normStr(blk))
              return (
                <button
                  key={blk}
                  type="button"
                  onClick={() => toggleBlock(blk)}
                  className={cn(
                    'rounded-md border px-2 py-0.5 text-[11px] font-semibold transition-colors',
                    active
                      ? 'border-emerald-600 bg-emerald-600 text-white'
                      : 'border-border bg-background text-foreground hover:bg-muted'
                  )}
                >
                  {blk}
                </button>
              )
            })}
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
              Nạp mới &amp; xem trước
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
                  : 'Gửi ảnh báo cáo ngay vào nhóm Zalo'
            }
          >
            <Send className="h-3.5 w-3.5" />
            Gửi ảnh lên Zalo ngay
          </Button>
        </div>
      </section>

      {/* KHUNG XEM TRƯỚC ẢNH PNG & CAPTION ZALO */}
      <section className="rounded-xl border border-border bg-card p-3.5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-xs font-extrabold uppercase tracking-wider text-foreground">
              Xem trước ảnh &amp; tin nhắn sẽ gửi vào Zalo
            </h4>
            {preview?.updatedAt && (
              <Badge variant="secondary" className="gap-1 text-[11px] font-bold">
                <Clock className="h-3 w-3" />
                Cập nhật: {preview.updatedAt}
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
            {/* Caption preview */}
            {preview.caption && (
              <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-2.5 text-xs whitespace-pre-wrap text-foreground dark:border-sky-900/60 dark:bg-sky-950/30">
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

            {/* Rendered PNG */}
            <div
              className="cursor-zoom-in overflow-hidden rounded-lg border border-border bg-slate-100 p-1.5 dark:bg-slate-900"
              onClick={() => setZoomOpen(true)}
              title="Bấm để phóng to ảnh báo cáo"
            >
              <img
                src={preview.imageDataUrl}
                alt="BC Tồn RealTime Preview"
                className="mx-auto max-h-[540px] w-full rounded-md object-contain shadow-xs"
              />
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border bg-muted/20 py-10 text-center text-xs text-muted-foreground">
            <ImageIcon className="h-8 w-8 opacity-40" />
            <p>
              Chọn Đội Trưởng / Block mong muốn rồi bấm <strong>Tạo ảnh xem trước</strong> để xem ảnh báo cáo chuẩn giống Dashboard Lịch Trực.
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
              Ảnh BC Tồn RealTime — {preview?.scopeLabel} ({preview?.updatedAt})
            </DialogTitle>
          </DialogHeader>
          {preview?.imageDataUrl && (
            <div className="max-h-[82vh] overflow-auto rounded-lg border border-border bg-slate-100 p-2">
              <img
                src={preview.imageDataUrl}
                alt="BC Tồn RealTime Full"
                className="w-full h-auto rounded-sm"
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
              Xác nhận gửi ảnh BC Tồn RealTime lên Zalo
            </DialogTitle>
            <DialogDescription className="text-xs">
              Tin nhắn kèm ảnh báo cáo sẽ được gửi trực tiếp vào nhóm Zalo bên dưới.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Nhóm nhận:</span>
              <span className="font-bold text-foreground text-right">
                {cfg.group_name || DEFAULT_GROUP_NAME}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Tag nhóm:</span>
              <span className="font-bold text-sky-600">
                {cfg.tag_all ? '@All (Tất cả thành viên)' : 'Không tag @All'}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Đội Trưởng:</span>
              <span className="font-semibold text-foreground text-right">
                {cfg.doi_truong.length ? cfg.doi_truong.join(', ') : 'Tất cả'}
              </span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Block:</span>
              <span className="font-semibold text-foreground text-right">
                {cfg.blocks.length ? `${cfg.blocks.length} Block đã chọn` : 'Tất cả Block'}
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

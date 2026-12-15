import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  BellRing,
  CheckCircle2,
  Eye,
  Filter,
  Loader2,
  MailCheck,
  MailSearch,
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
import { ZaloMessagePreview } from './ZaloMessagePreview'
import type {
  DirectMailAckSummary,
  DirectToMailConfig,
  DirectToMailScanResponse,
  ZaloGroupItem,
  ZaloPreviewItem,
} from './types'

interface ZaloDirectMailTabProps {
  liveEnabled: boolean
  sidecarDown: boolean
  groups: ZaloGroupItem[]
  onLoadGroups: () => void
  onSent: () => void
}

const DEFAULT_CFG: DirectToMailConfig = {
  enabled: true,
  toEmails: ['phuongnam.phongnh5@fpt.net'],
  includeCc: true,
  subjectKeywords: ['Long Trường', 'Phước Long'],
  excludeFromEmails: ['phuongnam.phongnh5@fpt.net'],
  skipAnswered: true,
  autoAckOnReply: true,
  sendAsImage: true,
  ackTrackingEnabled: true,
  ackDigestIntervalMinutes: 60,
  ackUserName: 'Phong Nguyễn',
  ackUserIds: [],
  groupId: '',
  groupName: 'Nhắc Mail To PhongNH5',
  excludeSubjectPrefixes: ['[Inside New V5]', '[SOC - SR]'],
  maxBodyChars: 1200,
  maxAgeMinutes: 60,
}

function formatRuleSummary(cfg: DirectToMailConfig): string {
  const parts: string[] = []
  if (cfg.toEmails.length > 0) {
    parts.push(`${cfg.includeCc ? 'To/CC' : 'To'}: ${cfg.toEmails.join(', ')}`)
  }
  if (cfg.subjectKeywords.length > 0) {
    parts.push(`Tiêu đề: ${cfg.subjectKeywords.join(' | ')}`)
  }
  return parts.join(' · ') || 'Nhắc Mail To'
}

function buildLiveSamplePreview(cfg: DirectToMailConfig): ZaloPreviewItem {
  const styles: ZaloPreviewItem['styles'] = []
  let msg = ''
  const append = (str: string, sts: string[] = []) => {
    const start = msg.length
    msg += str
    for (const st of sts) {
      if (str.length > 0) styles.push({ start, len: str.length, st })
    }
  }

  const nowStr = new Date().toLocaleString('vi-VN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  })

  const firstKw = cfg.subjectKeywords[0]
  const headerLabel =
    cfg.toEmails.length > 0
      ? firstKw
        ? `📩 [NHẮC MAIL MỚI — TO · TIÊU ĐỀ: ${firstKw}]`
        : '📩 [NHẮC MAIL MỚI — TO]'
      : `📩 [NHẮC MAIL MỚI — TIÊU ĐỀ: ${firstKw || 'Phước Long'}]`

  append(headerLabel, ['b', cfg.toEmails.length > 0 ? 'c_15a85f' : 'c_f27806'])
  append('\n')
  append('👤 Người gửi: ', ['b'])
  append('Nguyễn Văn Minh <minhnv@fpt.net>\n')
  append('📌 Tiêu đề: ', ['b'])
  append(`V/v Báo cáo chất lượng xử lý khu vực ${firstKw || 'Phước Long'}`, ['b'])
  append('\n')
  append(`🕒 Thời gian: ${nowStr}\n`)
  append('────────────────────\n')
  append('📝 Nội dung:\n', ['b'])
  append(
    'Chào anh Phong,\nNhờ anh kiểm tra giúp danh sách hợp đồng cần ưu tiên hỗ trợ trong sáng nay và phản hồi trước 11h00.\nTrân trọng cảm ơn!'
  )
  append('\n\n📎 Đính kèm (1): Danh_Sach_HD_Uu_Tien.xlsx')

  return {
    mailType: 'direct_to_mail',
    ruleName: formatRuleSummary(cfg),
    targetGroupName: cfg.groupName || 'Nhắc Mail To PhongNH5',
    date: new Date().toISOString(),
    msg,
    styles,
    mentions: [],
    urgency: 0,
    hasAtAll: false,
    caseCount: 1,
  }
}

export const ZaloDirectMailTab: React.FC<ZaloDirectMailTabProps> = ({
  liveEnabled,
  sidecarDown,
  groups,
  onLoadGroups,
  onSent,
}) => {
  const [cfg, setCfg] = useState<DirectToMailConfig>(DEFAULT_CFG)
  const [savedSnap, setSavedSnap] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [scanningDry, setScanningDry] = useState(false)
  const [scanningToday, setScanningToday] = useState(false)
  const [sendingLive, setSendingLive] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)

  const [newEmail, setNewEmail] = useState('')
  const [newKeyword, setNewKeyword] = useState('')
  const [newExclude, setNewExclude] = useState('')
  const [newExcludeFrom, setNewExcludeFrom] = useState('')
  const [scanRes, setScanRes] = useState<DirectToMailScanResponse | null>(null)
  const [viewMode, setViewMode] = useState<'sample' | 'scan'>('sample')

  const [ackSummary, setAckSummary] = useState<DirectMailAckSummary | null>(null)
  const [ackListenerActive, setAckListenerActive] = useState(false)
  const [ackImageUrl, setAckImageUrl] = useState('')
  const [loadingAck, setLoadingAck] = useState(false)
  const [sendingDigest, setSendingDigest] = useState(false)

  const isDirty = useMemo(() => {
    if (!savedSnap) return false
    return JSON.stringify(cfg) !== savedSnap
  }, [cfg, savedSnap])

  const samplePreview = useMemo(() => buildLiveSamplePreview(cfg), [cfg])

  const loadAckSummary = useCallback(async (withImage = false) => {
    setLoadingAck(true)
    const res = await zaloAlertApi.getDirectToAckSummary(withImage)
    setLoadingAck(false)
    if (res.ok && res.summary) {
      setAckSummary(res.summary)
      setAckListenerActive(Boolean(res.listenerActive))
      if (res.imageDataUrl) setAckImageUrl(res.imageDataUrl)
    }
  }, [])

  const loadConfig = useCallback(async () => {
    setLoading(true)
    const res = await zaloAlertApi.getDirectToConfig()
    setLoading(false)
    if (res.ok && res.config) {
      const merged: DirectToMailConfig = {
        ...DEFAULT_CFG,
        ...res.config,
        subjectKeywords: Array.isArray(res.config.subjectKeywords)
          ? res.config.subjectKeywords
          : DEFAULT_CFG.subjectKeywords,
        excludeFromEmails: Array.isArray(res.config.excludeFromEmails)
          ? res.config.excludeFromEmails
          : DEFAULT_CFG.excludeFromEmails,
      }
      setCfg(merged)
      setSavedSnap(JSON.stringify(merged))
    } else if (res.error) {
      toast.error(res.error)
    }
  }, [])

  useEffect(() => {
    void loadConfig()
    void loadAckSummary(false)
  }, [loadConfig, loadAckSummary])

  const handleSendAckDigest = async (dryRun: boolean) => {
    setSendingDigest(true)
    const res = await zaloAlertApi.sendDirectToAckDigest({
      dry_run: dryRun,
      confirm_send: !dryRun,
      only_if_has_items: false,
    })
    setSendingDigest(false)
    if (res.ok) {
      if (res.summary) setAckSummary(res.summary)
      if (res.imageDataUrl) setAckImageUrl(res.imageDataUrl)
      if (dryRun) {
        toast.success('Đã tạo ảnh xem trước tổng hợp xác nhận Like!')
      } else {
        toast.success(`Đã gửi tổng hợp xác nhận Like (${res.summary?.ackedCount ?? 0}/${res.summary?.total ?? 0}) lên nhóm Zalo!`)
        onSent()
      }
    } else {
      toast.error(res.error || 'Gửi tổng hợp xác nhận Like thất bại')
    }
  }

  const handleSave = async () => {
    if (cfg.toEmails.length === 0 && cfg.subjectKeywords.length === 0) {
      toast.warning('Vui lòng nhập ít nhất 1 địa chỉ email To/CC hoặc 1 từ khóa Tiêu đề cần quét')
      return
    }
    if (!cfg.groupName.trim() && !cfg.groupId.trim()) {
      toast.warning('Vui lòng nhập tên nhóm Zalo nhận tin (ví dụ: Nhắc Mail To PhongNH5)')
      return
    }
    setSaving(true)
    const res = await zaloAlertApi.saveDirectToConfig(cfg)
    setSaving(false)
    if (res.ok && res.config) {
      const merged: DirectToMailConfig = {
        ...DEFAULT_CFG,
        ...res.config,
        subjectKeywords: Array.isArray(res.config.subjectKeywords)
          ? res.config.subjectKeywords
          : cfg.subjectKeywords,
        excludeFromEmails: Array.isArray(res.config.excludeFromEmails)
          ? res.config.excludeFromEmails
          : cfg.excludeFromEmails,
      }
      setCfg(merged)
      setSavedSnap(JSON.stringify(merged))
      toast.success('Đã lưu cấu hình Nhắc Mail To & Tiêu đề!')
    } else {
      toast.error(res.error || 'Lưu cấu hình thất bại')
    }
  }

  const handleAddEmail = () => {
    const clean = newEmail.trim().toLowerCase()
    if (!clean) return
    if (!clean.includes('@')) {
      toast.warning('Địa chỉ email không hợp lệ (cần có ký tự @)')
      return
    }
    if (cfg.toEmails.includes(clean)) {
      toast.info(`Email ${clean} đã có trong danh sách`)
      setNewEmail('')
      return
    }
    setCfg((p) => ({ ...p, toEmails: [...p.toEmails, clean] }))
    setNewEmail('')
  }

  const handleRemoveEmail = (email: string) => {
    setCfg((p) => ({ ...p, toEmails: p.toEmails.filter((e) => e !== email) }))
  }

  const handleAddKeyword = () => {
    const clean = newKeyword.trim()
    if (!clean) return
    if (cfg.subjectKeywords.some((k) => k.toLowerCase() === clean.toLowerCase())) {
      toast.info(`Từ khóa "${clean}" đã có trong danh sách`)
      setNewKeyword('')
      return
    }
    setCfg((p) => ({ ...p, subjectKeywords: [...p.subjectKeywords, clean] }))
    setNewKeyword('')
  }

  const handleRemoveKeyword = (kw: string) => {
    setCfg((p) => ({ ...p, subjectKeywords: p.subjectKeywords.filter((k) => k !== kw) }))
  }

  const handleAddExclude = () => {
    const clean = newExclude.trim()
    if (!clean) return
    if (cfg.excludeSubjectPrefixes.includes(clean)) {
      setNewExclude('')
      return
    }
    setCfg((p) => ({ ...p, excludeSubjectPrefixes: [...p.excludeSubjectPrefixes, clean] }))
    setNewExclude('')
  }

  const handleRemoveExclude = (item: string) => {
    setCfg((p) => ({
      ...p,
      excludeSubjectPrefixes: p.excludeSubjectPrefixes.filter((x) => x !== item),
    }))
  }

  const handleAddExcludeFrom = () => {
    const clean = newExcludeFrom.trim().toLowerCase()
    if (!clean) return
    if (!clean.includes('@')) {
      toast.warning('Địa chỉ email không hợp lệ (cần có ký tự @)')
      return
    }
    const list = cfg.excludeFromEmails || []
    if (list.includes(clean)) {
      toast.info(`Email ${clean} đã có trong danh sách bỏ qua`)
      setNewExcludeFrom('')
      return
    }
    setCfg((p) => ({ ...p, excludeFromEmails: [...(p.excludeFromEmails || []), clean] }))
    setNewExcludeFrom('')
  }

  const handleRemoveExcludeFrom = (email: string) => {
    setCfg((p) => ({
      ...p,
      excludeFromEmails: (p.excludeFromEmails || []).filter((e) => e !== email),
    }))
  }

  const handleSelectGroup = (gid: string) => {
    if (!gid) {
      setCfg((p) => ({ ...p, groupId: '' }))
      return
    }
    const found = groups.find((g) => g.id === gid)
    setCfg((p) => ({
      ...p,
      groupId: gid,
      groupName: found?.name || p.groupName,
    }))
  }

  const handlePreviewScan = async (todayAll: boolean) => {
    if (todayAll) setScanningToday(true)
    else setScanningDry(true)

    const res = await zaloAlertApi.scanDirectToMail({
      dry_run: true,
      scan_today: todayAll,
      ignore_sent_cache: todayAll,
      config: cfg,
    })

    setScanningToday(false)
    setScanningDry(false)

    if (res.ok) {
      setScanRes(res)
      setViewMode('scan')
      if ((res.found ?? 0) > 0) {
        toast.success(`Tìm thấy ${res.found} email khớp (${formatRuleSummary(cfg)})`)
      } else {
        toast.info(
          todayAll
            ? 'Không có email phù hợp (To/CC hoặc Tiêu đề) nào trong hộp thư hôm nay.'
            : `Không có email phù hợp mới chưa gửi trong ${cfg.maxAgeMinutes} phút gần nhất.`
        )
      }
    } else {
      toast.error(res.error || 'Quét thử Nhắc Mail To thất bại')
    }
  }

  const handleConfirmLiveSend = async () => {
    setSendingLive(true)
    const res = await zaloAlertApi.scanDirectToMail({
      dry_run: false,
      scan_today: false,
      ignore_sent_cache: false,
      confirm_send: true,
      config: cfg,
    })
    setSendingLive(false)
    setConfirmOpen(false)

    if (res.ok) {
      setScanRes(res)
      setViewMode('scan')
      if ((res.sent ?? 0) > 0) {
        toast.success(`Đã gửi ${res.sent} tin Nhắc Mail vào nhóm "${cfg.groupName}"!`)
        void loadConfig()
        onSent()
      } else {
        toast.info(`Không có email mới cần gửi trong ${cfg.maxAgeMinutes} phút gần nhất.`)
      }
    } else {
      toast.error(res.error || 'Gửi Nhắc Mail To lên Zalo thất bại')
    }
  }

  return (
    <div className="space-y-3">
      {/* Thanh tiêu đề & trạng thái */}
      <section className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <MailCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
              <h3 className="text-sm font-bold text-foreground">
                Nhắc Mail Gửi Tới (To / CC / Tiêu đề khu vực)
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
                {cfg.enabled ? 'ĐANG BẬT · Quét 1 phút/lần' : 'ĐANG TẮT'}
              </Badge>
              {isDirty && (
                <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-[10.5px] text-amber-700 dark:text-amber-300">
                  Chưa lưu thay đổi
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Tự động canh hộp thư INBOX mỗi <strong>1 phút</strong>: hễ có email mới gửi tới{' '}
              <strong className="text-foreground">{cfg.toEmails.join(', ') || '(không lọc To/CC)'}</strong>
              {cfg.subjectKeywords.length > 0 && (
                <>
                  {' '}hoặc tiêu đề có chứa{' '}
                  <strong className="text-amber-700 dark:text-amber-300">
                    {cfg.subjectKeywords.join(', ')}
                  </strong>
                </>
              )}{' '}
              sẽ đẩy ngay <strong>Người gửi · Tiêu đề · Nội dung</strong> vào nhóm Zalo{' '}
              <strong className="text-foreground">{cfg.groupName}</strong> (chống gửi trùng bằng Message-ID).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-muted/40 px-2.5 py-1.5 text-xs font-semibold text-foreground">
              <input
                type="checkbox"
                checked={cfg.enabled}
                onChange={(e) => setCfg((p) => ({ ...p, enabled: e.target.checked }))}
                className="h-3.5 w-3.5 accent-emerald-600"
              />
              <span>Tự động quét &amp; gửi</span>
            </label>

            <Button size="sm" onClick={() => void handleSave()} disabled={saving || loading || sidecarDown}>
              {saving ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
              Lưu cấu hình
            </Button>
          </div>
        </div>
      </section>

      <div className="grid gap-3 lg:grid-cols-12">
        {/* Cột trái: Cấu hình chi tiết */}
        <section className="space-y-3 rounded-xl border border-border bg-card p-3.5 shadow-xs lg:col-span-7">
          {/* 1. Địa chỉ To/CC & Từ khóa Tiêu đề cần quét (OR) */}
          <div className="space-y-3 rounded-lg border border-border/80 bg-muted/20 p-3">
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-bold text-foreground">1A. Địa chỉ người nhận cần quét (Header To: / CC:)</p>
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={cfg.includeCc}
                    onChange={(e) => setCfg((p) => ({ ...p, includeCc: e.target.checked }))}
                    className="h-3.5 w-3.5 accent-primary"
                  />
                  <span>Quét cả khi nằm ở CC</span>
                </label>
              </div>

              <div className="flex gap-1.5">
                <Input
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      handleAddEmail()
                    }
                  }}
                  placeholder="VD: phuongnam.phongnh5@fpt.net"
                  className="h-8 text-xs"
                />
                <Button type="button" size="sm" variant="outline" className="h-8 gap-1 text-xs" onClick={handleAddEmail}>
                  <Plus className="h-3.5 w-3.5" />
                  Thêm
                </Button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {cfg.toEmails.map((em) => (
                  <span
                    key={em}
                    className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300"
                  >
                    {em}
                    {(cfg.toEmails.length > 1 || cfg.subjectKeywords.length > 0) && (
                      <button
                        type="button"
                        onClick={() => handleRemoveEmail(em)}
                        className="ml-0.5 rounded-full hover:text-destructive"
                        aria-label={`Xóa ${em}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </span>
                ))}
                {cfg.toEmails.length === 0 && (
                  <span className="text-[11px] italic text-muted-foreground">Không lọc theo To/CC (chỉ quét theo từ khóa tiêu đề bên dưới).</span>
                )}
              </div>
            </div>

            <div className="space-y-2 border-t border-border/70 pt-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-foreground">
                  1B. Từ khóa Tiêu đề cần nhận thêm (Điều kiện HOẶC — ngoài To/CC)
                </p>
                <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-[10.5px] text-amber-700 dark:text-amber-300">
                  Khớp cả có dấu &amp; không dấu
                </Badge>
              </div>

              <div className="flex gap-1.5">
                <Input
                  value={newKeyword}
                  onChange={(e) => setNewKeyword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault()
                      handleAddKeyword()
                    }
                  }}
                  placeholder="VD: Long Trường, Phước Long..."
                  className="h-8 text-xs"
                />
                <Button type="button" size="sm" variant="outline" className="h-8 gap-1 text-xs" onClick={handleAddKeyword}>
                  <Plus className="h-3.5 w-3.5" />
                  Thêm từ khóa
                </Button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {cfg.subjectKeywords.map((kw) => (
                  <span
                    key={kw}
                    className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-xs font-semibold text-amber-800 dark:text-amber-300"
                  >
                    {kw}
                    {(cfg.subjectKeywords.length > 1 || cfg.toEmails.length > 0) && (
                      <button
                        type="button"
                        onClick={() => handleRemoveKeyword(kw)}
                        className="ml-0.5 rounded-full hover:text-destructive"
                        aria-label={`Xóa ${kw}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </span>
                ))}
                {cfg.subjectKeywords.length === 0 && (
                  <span className="text-[11px] italic text-muted-foreground">
                    Chưa có từ khóa tiêu đề mở rộng (chỉ nhận mail theo To/CC ở mục 1A).
                  </span>
                )}
              </div>

              <p className="text-[11px] text-muted-foreground">
                Kể cả khi bạn không nằm trong To/CC, chỉ cần <strong>Tiêu đề Mail</strong> chứa bất kỳ cụm nào ở trên (VD: <em>Long Trường</em>, <em>Phước Long</em>) hệ thống vẫn sẽ tự động gửi vào nhóm Zalo.
              </p>
            </div>
          </div>

          {/* 2. Nhóm Zalo nhận tin */}
          <div className="space-y-2 rounded-lg border border-border/80 bg-muted/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-foreground">2. Nhóm Zalo nhận thông báo</p>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={onLoadGroups}
                disabled={sidecarDown}
                className="h-7 gap-1 px-2 text-[11px]"
              >
                <Users className="h-3 w-3" />
                Tải danh sách nhóm Zalo
              </Button>
            </div>

            <div className="grid gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-muted-foreground">Tên nhóm Zalo (tự tìm theo tên):</label>
                <Input
                  value={cfg.groupName}
                  onChange={(e) => setCfg((p) => ({ ...p, groupName: e.target.value }))}
                  placeholder="Nhắc Mail To PhongNH5"
                  className="h-8 text-xs font-semibold"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] font-medium text-muted-foreground">Chọn nhanh từ danh sách nhóm (tùy chọn):</label>
                <select
                  value={cfg.groupId}
                  onChange={(e) => handleSelectGroup(e.target.value)}
                  className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value="">
                    {cfg.groupId ? `Đang ghim ID: ${cfg.groupId}` : '— Tự động tìm theo Tên nhóm bên trái —'}
                  </option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name} ({g.totalMember ?? '?'} TV)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <p className="text-[11px] text-muted-foreground">
              {cfg.groupId ? (
                <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
                  <CheckCircle2 className="h-3 w-3" />
                  Đã ghim cố định Group ID: <strong>{cfg.groupId}</strong> ({cfg.groupName})
                </span>
              ) : (
                <span>
                  Khi gửi lần đầu, hệ thống tự động tìm đúng nhóm Zalo tên <strong>"{cfg.groupName}"</strong> và tự ghim Group ID (tuyệt đối không gửi nhầm sang nhóm Team).
                </span>
              )}
            </p>
          </div>

          {/* 3. Lọc bỏ mail hệ thống & Giới hạn hiển thị */}
          <div className="space-y-2 rounded-lg border border-border/80 bg-muted/20 p-3">
            <div className="flex items-center gap-1.5">
              <Filter className="h-3.5 w-3.5 text-muted-foreground" />
              <p className="text-xs font-bold text-foreground">
                3. Bỏ qua mail cảnh báo hệ thống (tránh gửi lặp với luồng Inside / SOC)
              </p>
            </div>

            <div className="flex gap-1.5">
              <Input
                value={newExclude}
                onChange={(e) => setNewExclude(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    handleAddExclude()
                  }
                }}
                placeholder="VD: [Inside New V5], [SOC - SR], OTP..."
                className="h-8 text-xs"
              />
              <Button type="button" size="sm" variant="outline" className="h-8 gap-1 text-xs" onClick={handleAddExclude}>
                <Plus className="h-3.5 w-3.5" />
                Thêm cụm bỏ qua
              </Button>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {cfg.excludeSubjectPrefixes.map((ex) => (
                <span
                  key={ex}
                  className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-0.5 text-[11.5px] font-medium text-foreground"
                >
                  {ex}
                  <button
                    type="button"
                    onClick={() => handleRemoveExclude(ex)}
                    className="ml-0.5 rounded-full text-muted-foreground hover:text-destructive"
                    aria-label={`Xóa ${ex}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              ))}
              {cfg.excludeSubjectPrefixes.length === 0 && (
                <span className="text-[11px] italic text-muted-foreground">Không bỏ qua tiêu đề nào (nhắc tất cả mail To:).</span>
              )}
            </div>

            <div className="space-y-2 border-t border-border/70 pt-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-foreground">
                  3B. Chống spam mail tự trả lời / mail đã xử lý (3 lớp — không sót phản hồi mới)
                </p>
                <Badge variant="outline" className="border-emerald-500/40 bg-emerald-500/10 text-[10.5px] text-emerald-700 dark:text-emerald-300">
                  Lọc theo từng Message-ID
                </Badge>
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                  <input
                    type="checkbox"
                    checked={cfg.skipAnswered !== false}
                    onChange={(e) => setCfg((p) => ({ ...p, skipAnswered: e.target.checked }))}
                    className="h-3.5 w-3.5 accent-emerald-600"
                  />
                  <span>Bỏ qua mail đã trả lời trên Outlook/Webmail (cờ IMAP \Answered &amp; thư mục Sent)</span>
                </label>

                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                  <input
                    type="checkbox"
                    checked={cfg.autoAckOnReply !== false}
                    onChange={(e) => setCfg((p) => ({ ...p, autoAckOnReply: e.target.checked }))}
                    className="h-3.5 w-3.5 accent-sky-600"
                  />
                  <span>Tự xác nhận trong báo cáo tổng hợp 60p nếu đã trả lời mail (không cần bấm Like Zalo)</span>
                </label>
              </div>

              <div className="space-y-1.5 pt-1">
                <p className="text-[11.5px] font-semibold text-muted-foreground">
                  Email người gửi bỏ qua (mặc định mail của mình + tài khoản IMAP đăng nhập — có thể thêm mail khác):
                </p>
                <div className="flex gap-1.5">
                  <Input
                    value={newExcludeFrom}
                    onChange={(e) => setNewExcludeFrom(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        handleAddExcludeFrom()
                      }
                    }}
                    placeholder="VD: phongnh5@fpt.com, alias khác..."
                    className="h-8 text-xs"
                  />
                  <Button type="button" size="sm" variant="outline" className="h-8 gap-1 text-xs" onClick={handleAddExcludeFrom}>
                    <Plus className="h-3.5 w-3.5" />
                    Thêm mail
                  </Button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {(cfg.excludeFromEmails || []).map((em) => (
                    <span
                      key={em}
                      className="inline-flex items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/10 px-2.5 py-0.5 text-[11.5px] font-semibold text-sky-800 dark:text-sky-300"
                    >
                      {em}
                      <button
                        type="button"
                        onClick={() => handleRemoveExcludeFrom(em)}
                        className="ml-0.5 rounded-full text-muted-foreground hover:text-destructive"
                        aria-label={`Xóa ${em}`}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                  {(cfg.excludeFromEmails || []).length === 0 && (
                    <span className="text-[11px] italic text-muted-foreground">
                      Vẫn tự chặn theo tài khoản IMAP đang đăng nhập; có thể thêm địa chỉ phụ tại đây.
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Nếu sau khi bạn trả lời có người khác phản hồi tiếp trong cùng chuỗi mail (<code>Re:...</code>), hệ thống vẫn nhắc bình thường để không sót.
                </p>
              </div>
            </div>

            <div className="space-y-2 border-t border-border/70 pt-2">
              <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-foreground">
                <input
                  type="checkbox"
                  checked={cfg.sendAsImage !== false}
                  onChange={(e) => setCfg((p) => ({ ...p, sendAsImage: e.target.checked }))}
                  className="h-3.5 w-3.5 accent-emerald-600"
                />
                <span>Gửi thành 1 ảnh nội dung gọn + caption ngắn (tránh tin nhắn quá dài)</span>
              </label>

              <div className="flex flex-wrap items-center gap-4 text-xs">
                <span className="inline-flex items-center gap-1.5">
                  <span className="text-muted-foreground">Độ dài nội dung tối đa:</span>
                  <Input
                    type="number"
                    min={200}
                    max={3000}
                    step={100}
                    value={cfg.maxBodyChars}
                    onChange={(e) =>
                      setCfg((p) => ({
                        ...p,
                        maxBodyChars: Math.max(200, Math.min(3000, Number(e.target.value) || 1200)),
                      }))
                    }
                    className="h-7 w-20 px-2 text-center text-xs font-semibold"
                  />
                  <span className="text-muted-foreground">ký tự</span>
                </span>

                <span className="inline-flex items-center gap-1.5">
                  <span className="text-muted-foreground">Cửa sổ quét mail mới:</span>
                  <Input
                    type="number"
                    min={5}
                    max={1440}
                    value={cfg.maxAgeMinutes}
                    onChange={(e) =>
                      setCfg((p) => ({
                        ...p,
                        maxAgeMinutes: Math.max(5, Math.min(1440, Number(e.target.value) || 60)),
                      }))
                    }
                    className="h-7 w-16 px-2 text-center text-xs font-semibold"
                  />
                  <span className="text-muted-foreground">phút</span>
                </span>
              </div>
            </div>
          </div>

          {/* 4. Theo dõi Like xác nhận (Phong Nguyễn) & Tổng hợp định kỳ 60 phút */}
          <div className="space-y-2.5 rounded-lg border border-sky-500/35 bg-sky-500/5 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-xs font-bold text-foreground">
                  4. Theo dõi Like xác nhận nhận thông tin &amp; Tổng hợp định kỳ
                </p>
                <Badge
                  variant="outline"
                  className={cn(
                    'text-[10.5px] font-semibold',
                    ackListenerActive
                      ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                      : 'border-border bg-muted text-muted-foreground'
                  )}
                >
                  {ackListenerActive ? 'Đang lắng nghe Like realtime' : 'Chờ kết nối Zalo'}
                </Badge>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-foreground">
                <input
                  type="checkbox"
                  checked={cfg.ackTrackingEnabled !== false}
                  onChange={(e) => setCfg((p) => ({ ...p, ackTrackingEnabled: e.target.checked }))}
                  className="h-3.5 w-3.5 accent-sky-600"
                />
                <span>Bật theo dõi Like</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="inline-flex items-center gap-1.5">
                <span className="text-muted-foreground">Người bấm Like:</span>
                <Input
                  value={cfg.ackUserName || 'Phong Nguyễn'}
                  onChange={(e) => setCfg((p) => ({ ...p, ackUserName: e.target.value }))}
                  className="h-7 w-36 px-2 text-xs font-semibold"
                />
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="text-muted-foreground">Tổng hợp mỗi:</span>
                <Input
                  type="number"
                  min={10}
                  max={360}
                  step={10}
                  value={cfg.ackDigestIntervalMinutes ?? 60}
                  onChange={(e) =>
                    setCfg((p) => ({
                      ...p,
                      ackDigestIntervalMinutes: Math.max(10, Math.min(360, Number(e.target.value) || 60)),
                    }))
                  }
                  className="h-7 w-16 px-2 text-center text-xs font-semibold"
                />
                <span className="text-muted-foreground">phút</span>
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/80 bg-background/80 px-2.5 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-muted-foreground">Hôm nay:</span>
                <Badge variant="secondary" className="font-bold">
                  Tổng: {ackSummary?.total ?? 0}
                </Badge>
                <Badge variant="outline" className="border-emerald-500/40 bg-emerald-500/10 font-bold text-emerald-700 dark:text-emerald-300">
                  👍 Đã like: {ackSummary?.ackedCount ?? 0}
                </Badge>
                <Badge variant="outline" className="border-red-500/40 bg-red-500/10 font-bold text-red-700 dark:text-red-300">
                  ⏳ Chưa like: {ackSummary?.unackedCount ?? 0}
                </Badge>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-[11px]"
                  disabled={loadingAck || sidecarDown}
                  onClick={() => void loadAckSummary(true)}
                >
                  <RefreshCw className={cn('mr-1 h-3 w-3', loadingAck && 'animate-spin')} />
                  Cập nhật &amp; Xem ảnh
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-[11px]"
                  disabled={!liveEnabled || sendingDigest || sidecarDown}
                  onClick={() => void handleSendAckDigest(false)}
                >
                  {sendingDigest ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : <Send className="mr-1 h-3 w-3" />}
                  Gửi tổng hợp ngay
                </Button>
              </div>
            </div>

            {(ackSummary?.unackedItems?.length ?? 0) > 0 && (
              <div className="space-y-1 rounded-md border border-red-500/25 bg-red-500/5 px-2.5 py-2 text-[11.5px]">
                <p className="font-bold text-red-700 dark:text-red-300">
                  Mail chưa like hôm nay ({ackSummary!.unackedItems.length}):
                </p>
                <ul className="max-h-28 space-y-0.5 overflow-auto text-foreground">
                  {ackSummary!.unackedItems.map((it, idx) => (
                    <li key={it.id} className="truncate">
                      {idx + 1}. <span className="font-mono text-[10.5px] text-muted-foreground">[{it.sentTime}]</span> {it.subject}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {ackImageUrl && (
              <div className="overflow-hidden rounded-lg border border-border bg-white shadow-xs">
                <img src={ackImageUrl} alt="Ảnh tổng hợp xác nhận Like mail" className="block h-auto w-full object-contain" />
              </div>
            )}
          </div>

          {/* Thanh nút Quét thử & Gửi thật */}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={scanningDry || scanningToday || sendingLive || sidecarDown}
              onClick={() => void handlePreviewScan(false)}
            >
              {scanningDry ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
              Quét thử ({cfg.maxAgeMinutes}p gần nhất)
            </Button>

            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={scanningDry || scanningToday || sendingLive || sidecarDown}
              onClick={() => void handlePreviewScan(true)}
            >
              {scanningToday ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <MailSearch className="mr-1.5 h-3.5 w-3.5" />}
              Xem thử toàn bộ mail khớp hôm nay
            </Button>

            <Button
              type="button"
              size="sm"
              disabled={!liveEnabled || scanningDry || scanningToday || sendingLive || sidecarDown}
              onClick={() => setConfirmOpen(true)}
              className="bg-emerald-600 text-white hover:bg-emerald-700"
            >
              {sendingLive ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1.5 h-3.5 w-3.5" />}
              Quét &amp; Gửi Zalo ngay
            </Button>
          </div>
        </section>

        {/* Cột phải: Xem trước trực quan */}
        <section className="space-y-3 rounded-xl border border-border bg-card p-3.5 shadow-xs lg:col-span-5">
          <div className="flex items-center justify-between border-b border-border pb-2">
            <div className="flex gap-1.5">
              <button
                type="button"
                onClick={() => setViewMode('sample')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors',
                  viewMode === 'sample' ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:text-foreground'
                )}
              >
                <Eye className="h-3 w-3" />
                Mẫu định dạng
              </button>
              <button
                type="button"
                onClick={() => setViewMode('scan')}
                className={cn(
                  'inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs font-semibold transition-colors',
                  viewMode === 'scan' ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:text-foreground'
                )}
              >
                <MailSearch className="h-3 w-3" />
                Kết quả quét thực tế ({scanRes?.previews?.length ?? 0})
              </button>
            </div>
          </div>

          {viewMode === 'sample' ? (
            <div className="space-y-2">
              <p className="text-[11.5px] text-muted-foreground">
                Bố cục tin nhắn gửi vào nhóm <strong className="text-foreground">{cfg.groupName}</strong>:
              </p>
              <ZaloMessagePreview item={samplePreview} />
            </div>
          ) : (scanRes?.previews?.length ?? 0) > 0 ? (
            <div className="max-h-[520px] space-y-2.5 overflow-auto pr-1">
              {scanRes!.previews!.map((item, idx) => (
                <ZaloMessagePreview key={idx} item={item} />
              ))}
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
              Chưa có kết quả quét. Bấm <strong>"Xem thử toàn bộ mail khớp hôm nay"</strong> ở bên trái để xem trước các email thật trong hộp thư của bạn.
            </div>
          )}
        </section>
      </div>

      {/* Hộp thoại xác nhận gửi thật */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <BellRing className="h-4 w-4 text-emerald-600" />
              Xác nhận quét &amp; gửi Nhắc Mail lên Zalo
            </DialogTitle>
            <DialogDescription className="text-xs">
              Hệ thống sẽ quét các email mới chưa gửi trong <strong>{cfg.maxAgeMinutes} phút</strong> gần nhất và đẩy vào nhóm Zalo đã chọn.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5 rounded-lg border border-border bg-muted/30 p-3 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Người nhận ({cfg.includeCc ? 'To / CC' : 'To'}):</span>
              <strong className="text-right text-foreground">{cfg.toEmails.join(', ') || '(Không lọc)'}</strong>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Tiêu đề chứa (OR):</span>
              <strong className="text-right text-amber-700 dark:text-amber-300">
                {cfg.subjectKeywords.join(', ') || '(Không lọc)'}
              </strong>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Nhóm Zalo nhận tin:</span>
              <strong className="text-right text-foreground">{cfg.groupName}</strong>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Nội dung gửi:</span>
              <strong className="text-right text-foreground">Người gửi · Tiêu đề · Nội dung</strong>
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setConfirmOpen(false)} disabled={sendingLive}>
              Hủy
            </Button>
            <Button
              size="sm"
              onClick={() => void handleConfirmLiveSend()}
              disabled={sendingLive}
              className="bg-emerald-600 text-white hover:bg-emerald-700"
            >
              {sendingLive ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1.5 h-3.5 w-3.5" />}
              Quét &amp; Gửi ngay
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  BarChart3,
  CalendarClock,
  CheckCircle2,
  Clock,
  Database,
  Eye,
  FileSpreadsheet,
  Image as ImageIcon,
  Link2Off,
  Loader2,
  MailCheck,
  MailSearch,
  MessageSquarePlus,
  Play,
  QrCode,
  RefreshCw,
  Search,
  Send,
  Settings2,
  ShieldAlert,
  Sparkles,
  Trash2,
  Users,
  WifiOff,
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
import { Skeleton } from '@/components/ui/skeleton'
import { useLanguage } from '@/contexts/LanguageContext'
import { cn } from '@/lib/utils'
import { zaloAlertApi } from './api'
import { ZaloBcKpisTab } from './ZaloBcKpisTab'
import { ZaloBcTienDoTab } from './ZaloBcTienDoTab'
import { ZaloBcRealtimeTab } from './ZaloBcRealtimeTab'
import { ZaloDirectMailTab } from './ZaloDirectMailTab'
import { ZaloMessagePreview } from './ZaloMessagePreview'
import { ZaloQuickSendTab } from './ZaloQuickSendTab'
import { ZaloRulesTab } from './ZaloRulesTab'
import { ZaloTonBaoTriTab } from './ZaloTonBaoTriTab'
import type {
  ZaloCurrentGroupResponse,
  ZaloGroupItem,
  ZaloLogItem,
  ZaloMatcherTestResponse,
  ZaloMemberItem,
  ZaloQrStatusResponse,
  ZaloRulesConfig,
  ZaloSampleItem,
  ZaloScanResponse,
  ZaloStatusResponse,
} from './types'

type SubTabId =
  | 'control'
  | 'direct_to_mail'
  | 'ton_bao_tri'
  | 'bc_realtime'
  | 'bc_kpis'
  | 'bc_tien_do'
  | 'rules'
  | 'quick_send'
  | 'setup'
  | 'logs'

const PanelCard: React.FC<{ className?: string; children: React.ReactNode }> = ({ className, children }) => (
  <section className={cn('rounded-xl border border-border bg-card p-3.5 shadow-xs', className)}>{children}</section>
)

function fmtTime(iso?: string | null): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString('vi-VN', {
      hour12: false,
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
  } catch {
    return iso
  }
}

function getTodayYmdVn(): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}

function getZaloSendStatusMeta(row: ZaloLogItem) {
  const st = row.zaloSendStatus || (row.sent > 0 ? 'sent' : row.mode === 'dry_run' ? 'dry_run' : 'no_mail')
  if (st === 'sent') {
    return {
      label: `Đã gửi Zalo (${row.sent})`,
      cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
    }
  }
  if (st === 'dry_run') {
    return {
      label: 'Chỉ quét thử',
      cls: 'border-slate-400/40 bg-slate-500/10 text-slate-700 dark:text-slate-300',
    }
  }
  if (st === 'fallback_dry_run') {
    return {
      label: `Chuyển thử${row.errorCode ? ` (${row.errorCode})` : ''}`,
      cls: 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
    }
  }
  if (st === 'busy') {
    return {
      label: 'Bỏ qua (đang quét)',
      cls: 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300',
    }
  }
  if (st === 'error') {
    return {
      label: `Gửi lỗi${row.errorCode ? ` (${row.errorCode})` : ''}`,
      cls: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300',
    }
  }
  return {
    label: 'Không có mail mới',
    cls: 'border-border bg-muted text-muted-foreground',
  }
}

function fmtMailTypeLabel(mailType: string): string {
  if (mailType === 'inside_v5') return 'Inside New V5'
  if (mailType === 'soc_sr') return 'SOC - SR'
  if (mailType === 'direct_to_mail') return 'Nhắc Mail To'
  if (mailType === 'ton_bao_tri') return 'Tồn Bảo Trì (MYBAE)'
  if (mailType === 'bc_ton_realtime') return 'BC Tồn RealTime'
  if (mailType === 'bc_kpis_tong_quan') return 'BC KPIs Tổng Quan'
  if (mailType === 'bc_tien_do_realtime') return 'BC Tiến Độ RealTime'
  if (mailType === 'custom') return 'Luồng tùy chỉnh'
  if (mailType === 'quick_send') return 'Gửi nhanh'
  if (mailType === 'mixed') return 'Nhiều loại'
  return 'Không có'
}

export const ZaloAlertTool: React.FC = () => {
  const { lang } = useLanguage()
  const isEn = lang === 'en'

  const [activeTab, setActiveTab] = useState<SubTabId>('control')
  const [status, setStatus] = useState<ZaloStatusResponse | null>(null)
  const [statusLoading, setStatusLoading] = useState(true)
  const [statusError, setStatusError] = useState('')

  // Quy tắc & Mẫu minh họa (nạp sớm để người mới thấy ngay)
  const [rules, setRules] = useState<ZaloRulesConfig | null>(null)
  const [rulesLoading, setRulesLoading] = useState(false)
  const [samples, setSamples] = useState<ZaloSampleItem[]>([])
  const [selectedSampleId, setSelectedSampleId] = useState<string>('inside_v5')
  const [previewPane, setPreviewPane] = useState<'sample' | 'scan'>('sample')

  // Tab 1: Điều khiển & Quét thử
  const [scanningDry, setScanningDry] = useState(false)
  const [scanningToday, setScanningToday] = useState(false)
  const [scanningLive, setScanningLive] = useState(false)
  const [togglingSchedule, setTogglingSchedule] = useState(false)
  const [scanResult, setScanResult] = useState<ZaloScanResponse | null>(null)
  const [liveConfirmOpen, setLiveConfirmOpen] = useState(false)
  const [confirmSentIdsRecovery, setConfirmSentIdsRecovery] = useState(false)
  const [liveGroupInfo, setLiveGroupInfo] = useState<ZaloCurrentGroupResponse | null>(null)

  // Tab Kết nối & Ánh xạ KTV
  const [qrStatus, setQrStatus] = useState<ZaloQrStatusResponse | null>(null)
  const [qrCountdown, setQrCountdown] = useState(0)
  const [startingQr, setStartingQr] = useState(false)
  const [disconnectOpen, setDisconnectOpen] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const [groups, setGroups] = useState<ZaloGroupItem[]>([])
  const [loadingGroups, setLoadingGroups] = useState(false)
  const [selectedGroupId, setSelectedGroupId] = useState('')
  const [savingGroup, setSavingGroup] = useState(false)
  const [syncingMembers, setSyncingMembers] = useState(false)
  const [syncingSheet, setSyncingSheet] = useState(false)
  const qrPollRef = useRef<number | null>(null)

  const [manualMap, setManualMap] = useState<Record<string, string>>({})
  const [members, setMembers] = useState<ZaloMemberItem[]>([])
  const [loadingMap, setLoadingMap] = useState(false)
  const [savingMap, setSavingMap] = useState(false)
  const [newKtvName, setNewKtvName] = useState('')
  const [newKtvUid, setNewKtvUid] = useState('')
  const [memberFilter, setMemberFilter] = useState('')
  const [testKtvInput, setTestKtvInput] = useState('')
  const [testingMatcher, setTestingMatcher] = useState(false)
  const [matcherResult, setMatcherResult] = useState<ZaloMatcherTestResponse | null>(null)

  // Tab Nhật ký quét (mặc định lọc ngày hôm nay)
  const [logs, setLogs] = useState<ZaloLogItem[]>([])
  const [logsTotal, setLogsTotal] = useState(0)
  const [logsPage, setLogsPage] = useState(1)
  const [logsDate, setLogsDate] = useState<string>(() => getTodayYmdVn())
  const [loadingLogs, setLoadingLogs] = useState(false)
  const [detailLog, setDetailLog] = useState<ZaloLogItem | null>(null)

  const loadRulesAndSamples = useCallback(async () => {
    setRulesLoading(true)
    const [rRes, sRes] = await Promise.all([zaloAlertApi.getRules(), zaloAlertApi.getSamples()])
    if (rRes.ok && rRes.rules) setRules(rRes.rules)
    if (sRes.ok && sRes.samples) {
      setSamples(sRes.samples)
      setSelectedSampleId((prev) =>
        sRes.samples!.some((s) => s.id === prev) ? prev : sRes.samples![0]?.id || 'inside_v5'
      )
    }
    setRulesLoading(false)
  }, [])

  const loadStatus = useCallback(async (silent = false) => {
    if (!silent) setStatusLoading(true)
    const res = await zaloAlertApi.getStatus()
    if (!res.ok) {
      setStatusError(res.error || 'Không thể tải trạng thái Zalo Alert')
      setStatus(res)
    } else {
      setStatusError('')
      setStatus(res)
      if (res.config?.groupId) {
        setSelectedGroupId((prev) => prev || res.config?.groupId || '')
      }
    }
    setStatusLoading(false)
  }, [])

  const loadKtvMap = useCallback(async () => {
    setLoadingMap(true)
    const res = await zaloAlertApi.getKtvMap()
    if (res.ok) {
      setManualMap(res.manualMap || {})
      setMembers(res.members || [])
    } else {
      toast.error(res.error || 'Không tải được ánh xạ KTV')
    }
    setLoadingMap(false)
  }, [])

  const loadLogs = useCallback(async (page = 1, date = '') => {
    setLoadingLogs(true)
    const res = await zaloAlertApi.getLogs({ page, pageSize: 15, date })
    if (res.ok) {
      setLogs(res.items || [])
      setLogsTotal(res.total || 0)
      setLogsPage(res.page || page)
    } else {
      toast.error(res.error || 'Không tải được nhật ký quét')
    }
    setLoadingLogs(false)
  }, [])

  useEffect(() => {
    void loadStatus()
    void loadRulesAndSamples()
    void loadKtvMap()
  }, [loadStatus, loadRulesAndSamples, loadKtvMap])

  useEffect(() => {
    return () => {
      if (qrPollRef.current) window.clearInterval(qrPollRef.current)
    }
  }, [])

  useEffect(() => {
    if (qrStatus?.state !== 'qr_ready' || !qrStatus.expiresAt) {
      setQrCountdown(0)
      return
    }
    const tick = () => {
      const rem = Math.max(0, Math.ceil((new Date(qrStatus.expiresAt!).getTime() - Date.now()) / 1000))
      setQrCountdown(rem)
    }
    tick()
    const id = window.setInterval(tick, 1000)
    return () => window.clearInterval(id)
  }, [qrStatus?.state, qrStatus?.expiresAt])

  useEffect(() => {
    if (activeTab === 'logs') void loadLogs(1, logsDate)
  }, [activeTab, loadLogs, logsDate])

  const handleToggleSchedule = async () => {
    const next = !status?.schedule?.enabled
    setTogglingSchedule(true)
    const res = await zaloAlertApi.toggleSchedule(next)
    setTogglingSchedule(false)
    if (res.ok) {
      toast.success(next ? 'Đã bật lịch quét tự động (mỗi 5 phút)' : 'Đã tắt lịch quét tự động')
      void loadStatus(true)
    } else {
      toast.error(res.error || 'Không thay đổi được lịch quét')
    }
  }

  const handleDryRun = async (todayAll = false) => {
    if (todayAll) setScanningToday(true)
    else setScanningDry(true)
    const res = await zaloAlertApi.runDryRun(
      todayAll ? { ignoreSentCache: true, maxAgeMinutes: 0 } : {}
    )
    setScanningDry(false)
    setScanningToday(false)
    setScanResult(res)
    setPreviewPane('scan')
    if (!res.ok) {
      toast.error(res.error || 'Quét thử thất bại')
    } else {
      toast.success(
        todayAll
          ? `Đã quét mail hôm nay: tìm thấy ${res.found ?? 0} email phù hợp (chỉ xem trước, chưa gửi Zalo)`
          : `Quét thử xong: tìm thấy ${res.found ?? 0} email mới trong ${status?.config?.maxAgeMinutes ?? 60} phút gần nhất`
      )
      void loadStatus(true)
    }
  }

  const handleOpenLiveConfirm = async () => {
    setScanningDry(true)
    const dry = await zaloAlertApi.runDryRun({})
    setScanningDry(false)
    setScanResult(dry)
    if (!dry.ok) {
      toast.error(dry.error || 'Không thể kiểm tra trước khi gửi thật')
      return
    }
    const grp = await zaloAlertApi.getCurrentGroup()
    setLiveGroupInfo(grp)
    setConfirmSentIdsRecovery(false)
    setLiveConfirmOpen(true)
  }

  const handleConfirmLiveSend = async () => {
    setScanningLive(true)
    const res = await zaloAlertApi.runLive(confirmSentIdsRecovery)
    setScanningLive(false)
    setLiveConfirmOpen(false)
    setScanResult(res)
    setPreviewPane('scan')
    if (res.ok) {
      if (res.forcedDryRunReason) {
        toast.warning(`Server đã chuyển về chế độ THỬ (${res.forcedDryRunReason})`)
      } else {
        toast.success(`Đã gửi thành công ${res.sent ?? 0} tin nhắn lên nhóm Zalo`)
      }
      void loadStatus(true)
    } else {
      toast.error(res.error || 'Gửi thật thất bại')
    }
  }

  const handleStartQr = async () => {
    setStartingQr(true)
    const res = await zaloAlertApi.startQr()
    setStartingQr(false)
    if (!res.ok) {
      toast.error(res.error || 'Không khởi tạo được mã QR')
      return
    }
    if (qrPollRef.current) window.clearInterval(qrPollRef.current)
    const poll = async () => {
      const q = await zaloAlertApi.getQrStatus()
      setQrStatus(q)
      if (q.state === 'connected' || q.state === 'expired' || q.state === 'declined' || q.state === 'error') {
        if (qrPollRef.current) {
          window.clearInterval(qrPollRef.current)
          qrPollRef.current = null
        }
        if (q.state === 'connected') {
          toast.success('Đã kết nối tài khoản Zalo thành công!')
          void loadStatus(true)
        }
      }
    }
    await poll()
    qrPollRef.current = window.setInterval(() => void poll(), 2000)
  }

  const handleDisconnect = async () => {
    setDisconnecting(true)
    const res = await zaloAlertApi.disconnect()
    setDisconnecting(false)
    setDisconnectOpen(false)
    if (res.ok) {
      setQrStatus(null)
      toast.success('Đã ngắt kết nối và xóa phiên Zalo')
      void loadStatus(true)
    } else {
      toast.error(res.error || 'Ngắt kết nối thất bại')
    }
  }

  const handleFetchGroups = async () => {
    setLoadingGroups(true)
    const res = await zaloAlertApi.getGroups()
    setLoadingGroups(false)
    if (res.ok) {
      setGroups(res.groups || [])
      toast.success(`Đã tải ${(res.groups || []).length} nhóm Zalo`)
    } else {
      toast.error(res.error || 'Không tải được danh sách nhóm')
    }
  }

  const handleSelectGroup = async (groupId: string, groupName: string) => {
    setSavingGroup(true)
    const res = await zaloAlertApi.selectGroup(groupId, groupName)
    setSavingGroup(false)
    if (res.ok) {
      setSelectedGroupId(groupId)
      toast.success(`Đã chọn nhóm nhận: ${groupName || groupId}`)
      void loadStatus(true)
    } else {
      toast.error(res.error || 'Không lưu được nhóm nhận')
    }
  }

  const handleSyncMembers = async () => {
    setSyncingMembers(true)
    const res = await zaloAlertApi.syncMembers()
    setSyncingMembers(false)
    if (res.ok) {
      toast.success(`Đã đồng bộ ${res.total ?? 0} thành viên nhóm`)
      void loadStatus(true)
      void loadKtvMap()
    } else {
      toast.error(res.error || 'Đồng bộ thành viên thất bại')
    }
  }

  const handleSyncSheet = async () => {
    setSyncingSheet(true)
    const res = await zaloAlertApi.syncSheet()
    setSyncingSheet(false)
    if (res.ok) {
      toast.success(`Đã đồng bộ ${res.total ?? 0} hợp đồng từ Google Sheet`)
      void loadStatus(true)
    } else {
      toast.error(res.error || 'Đồng bộ Sheet thất bại')
    }
  }

  const handleAddKtvMapping = async () => {
    const name = newKtvName.trim()
    const uid = newKtvUid.trim()
    if (!name || name.length > 80) {
      toast.warning('Tên KTV phải từ 1 đến 80 ký tự')
      return
    }
    if (!/^\d{5,30}$/.test(uid)) {
      toast.warning('UID Zalo phải là chuỗi số 5–30 chữ số')
      return
    }
    const nextMap = { ...manualMap, [name]: uid }
    setSavingMap(true)
    const res = await zaloAlertApi.saveKtvMap(nextMap)
    setSavingMap(false)
    if (res.ok) {
      setManualMap(nextMap)
      setNewKtvName('')
      setNewKtvUid('')
      toast.success('Đã lưu ánh xạ KTV')
      void loadStatus(true)
    } else {
      toast.error(res.error || 'Lưu ánh xạ KTV thất bại')
    }
  }

  const handleDeleteKtvMapping = async (name: string) => {
    const nextMap = { ...manualMap }
    delete nextMap[name]
    setSavingMap(true)
    const res = await zaloAlertApi.saveKtvMap(nextMap)
    setSavingMap(false)
    if (res.ok) {
      setManualMap(nextMap)
      toast.success(`Đã xóa "${name}"`)
      void loadStatus(true)
    } else {
      toast.error(res.error || 'Xóa thất bại')
    }
  }

  const handleTestMatcher = async () => {
    const q = testKtvInput.trim()
    if (!q) return
    setTestingMatcher(true)
    const res = await zaloAlertApi.testMatcher(q)
    setTestingMatcher(false)
    setMatcherResult(res)
    if (!res.ok) toast.error(res.error || 'Kiểm tra khớp thất bại')
  }

  const filteredMembers = useMemo(() => {
    const q = memberFilter.trim().toLowerCase()
    if (!q) return members
    return members.filter(
      (m) =>
        m.displayName.toLowerCase().includes(q) ||
        m.zaloName.toLowerCase().includes(q) ||
        m.id.includes(q)
    )
  }, [members, memberFilter])

  const liveEnabled = Boolean(status?.mode?.liveSendAllowed)
  const effectiveDry = status?.mode?.effectiveMode !== 'live_ready'
  const zaloConnected = Boolean(status?.zalo?.connected)
  const scheduleOn = Boolean(status?.schedule?.enabled)
  const sidecarDown = Boolean(statusError) || status?.sidecarRunning === false
  const selectedSample = samples.find((s) => s.id === selectedSampleId) || samples[0]

  const subTabs: { id: SubTabId; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'control', label: isEn ? 'Overview & Preview' : 'Tổng quan & Quét thử', icon: Eye },
    { id: 'direct_to_mail', label: isEn ? 'Direct Mail (To:)' : 'Nhắc Mail To', icon: MailCheck },
    { id: 'ton_bao_tri', label: isEn ? 'Backlog (MYBAE)' : 'Tồn Bảo Trì (MYBAE)', icon: Database },
    { id: 'bc_realtime', label: isEn ? 'Realtime Backlog Img' : 'BC Tồn RealTime', icon: ImageIcon },
    { id: 'bc_kpis', label: isEn ? 'KPIs Overview Img' : 'BC KPIs Tổng Quan', icon: BarChart3 },
    { id: 'bc_tien_do', label: isEn ? 'Realtime Progress' : 'BC Tiến Độ RealTime', icon: Activity },
    { id: 'rules', label: isEn ? 'Rules & New Flows' : 'Quy tắc & Luồng mới', icon: Settings2 },
    { id: 'quick_send', label: isEn ? 'Quick Send' : 'Gửi tin nhanh', icon: MessageSquarePlus },
    { id: 'setup', label: isEn ? 'Zalo QR & KTV Map' : 'Kết nối Zalo & Ánh xạ KTV', icon: QrCode },
    { id: 'logs', label: isEn ? 'Scan Logs' : 'Nhật ký quét', icon: CalendarClock },
  ]

  return (
    <div className="space-y-3">
      {/* Thanh trạng thái trên cùng — luôn hiển thị */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2 shadow-xs">
        <div className="flex flex-wrap items-center gap-2">
          <Badge
            variant="outline"
            className={cn(
              'inline-flex items-center gap-1.5 text-xs',
              zaloConnected
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : qrStatus?.state === 'qr_ready'
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                  : 'border-border bg-muted text-muted-foreground'
            )}
          >
            {zaloConnected ? <CheckCircle2 className="h-3.5 w-3.5" /> : <QrCode className="h-3.5 w-3.5" />}
            <span>
              Zalo:{' '}
              {zaloConnected
                ? isEn ? 'Connected' : 'Đã kết nối'
                : qrStatus?.state === 'qr_ready'
                  ? isEn ? 'Waiting QR' : 'Chờ quét QR'
                  : isEn ? 'Not signed in' : 'Chưa đăng nhập'}
            </span>
          </Badge>

          <Badge
            variant="outline"
            className={cn(
              'inline-flex items-center gap-1.5 text-xs',
              scheduleOn
                ? 'border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300'
                : 'border-border bg-muted text-muted-foreground'
            )}
          >
            <CalendarClock className="h-3.5 w-3.5" />
            <span>
              {isEn ? 'Schedule' : 'Lịch 1p'}: {scheduleOn ? (isEn ? 'ON' : 'Bật') : isEn ? 'OFF' : 'Tắt'}
            </span>
            <span className="hidden text-[11px] opacity-80 sm:inline">
              · {isEn ? 'Last' : 'Gần nhất'}: {fmtTime(status?.schedule?.lastScanAt)}
              {scheduleOn && ` · ${isEn ? 'Next' : 'Kế tiếp'}: ${fmtTime(status?.schedule?.nextScanAt)}`}
            </span>
          </Badge>

          <Badge
            variant="outline"
            className={cn(
              'inline-flex items-center gap-1 text-xs font-bold',
              !effectiveDry
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                : 'border-slate-400/40 bg-slate-500/10 text-slate-700 dark:text-slate-300'
            )}
          >
            {!effectiveDry ? <AlertTriangle className="h-3.5 w-3.5" /> : <Sparkles className="h-3.5 w-3.5" />}
            <span>{!effectiveDry ? (isEn ? 'LIVE SEND' : 'GỬI THẬT') : isEn ? 'DRY-RUN' : 'THỬ'}</span>
          </Badge>

          {status?.mode?.hourlyLimitReached && (
            <Badge variant="outline" className="border-red-500/40 bg-red-500/10 text-xs text-red-700 dark:text-red-300">
              Chạm trần giờ ({status.mode.sentLastHour}/{status.mode.maxSendPerHour})
            </Badge>
          )}
        </div>

        <Button
          size="sm"
          variant="ghost"
          className="h-7 px-2 text-xs"
          onClick={() => {
            void loadStatus()
            void loadRulesAndSamples()
          }}
          disabled={statusLoading}
        >
          <RefreshCw className={cn('mr-1 h-3.5 w-3.5', statusLoading && 'animate-spin')} />
          {isEn ? 'Refresh' : 'Làm mới'}
        </Button>
      </div>

      {/* Banner lỗi Node.js / Sidecar / sent-ids */}
      {sidecarDown && (
        <div className="flex items-start gap-2.5 rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
          <WifiOff className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-0.5">
            <p className="font-semibold">
              {status?.code === 'NODE_NOT_FOUND'
                ? 'Chưa cài đặt Node.js trên máy chạy'
                : status?.code === 'NODE_MODULES_MISSING'
                  ? 'Chưa cài thư viện Node cho Zalo Alert'
                  : 'Sidecar Zalo đang không chạy'}
            </p>
            <p>{statusError}</p>
          </div>
        </div>
      )}

      {status?.mode && !status.mode.sentIdsIntegrityOk && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300">
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">Phát hiện mất hoặc hỏng tệp sent-ids.json ({status.mode.sentIdsIntegrityReason})</p>
            <p>Hệ thống tự động khóa về chế độ THỬ để tránh gửi lặp hàng loạt cho tới khi Admin xác nhận ở hộp thoại gửi thật.</p>
          </div>
        </div>
      )}

      {/* Tab cấp 2 */}
      <div className="flex flex-wrap gap-1.5 border-b border-border pb-2">
        {subTabs.map((tab) => {
          const Icon = tab.icon
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors',
                activeTab === tab.id
                  ? 'border-primary/40 bg-primary text-primary-foreground'
                  : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground'
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{tab.label}</span>
            </button>
          )
        })}
      </div>

      {/* TAB 1: TỔNG QUAN & QUÉT THỬ (rõ ràng cho người mới) */}
      {activeTab === 'control' && (
        <div className="space-y-3">
          {/* 1. Tóm tắt trực quan: Hệ thống đang tự động canh & gửi gì? */}
          <PanelCard className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-foreground">Hệ thống đang tự động canh &amp; gửi gì?</h3>
                <p className="text-xs text-muted-foreground">
                  Nhóm nhận chính:{' '}
                  <strong className="text-foreground">
                    {status?.config?.groupName || status?.config?.groupId || 'Chưa chọn nhóm'}
                  </strong>
                  {' · '}Quét mỗi 1 phút, chỉ lấy mail trong{' '}
                  <strong>{rules?.maxAgeMinutes ?? status?.config?.maxAgeMinutes ?? 30} phút</strong> gần nhất, chống gửi trùng.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setActiveTab('direct_to_mail')}>
                  <MailCheck className="mr-1 h-3.5 w-3.5" />
                  Nhắc Mail To
                </Button>
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setActiveTab('rules')}>
                  <Settings2 className="mr-1 h-3.5 w-3.5" />
                  Chỉnh quy tắc / Thêm luồng mới
                </Button>
                <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => setActiveTab('quick_send')}>
                  <MessageSquarePlus className="mr-1 h-3.5 w-3.5" />
                  Soạn gửi ngay
                </Button>
              </div>
            </div>

            <div className="grid gap-2.5 md:grid-cols-2 lg:grid-cols-4">
              {/* Luồng 1: Inside New V5 */}
              <div className="rounded-lg border border-border bg-muted/20 p-2.5 text-xs">
                <div className="mb-1 flex items-center justify-between gap-1">
                  <span className="font-bold text-foreground">1. Email [Inside New V5]</span>
                  <Badge variant={rules?.insideV5Enabled !== false ? 'default' : 'secondary'} className="h-4 px-1.5 text-[10px]">
                    {rules?.insideV5Enabled !== false ? 'Đang bật' : 'Tắt'}
                  </Badge>
                </div>
                <p className="text-[11.5px] text-muted-foreground">
                  <strong>Canh tiêu đề:</strong> {(rules?.subjectPatterns ?? status?.config?.subjectPatterns ?? []).join(' · ')}
                </p>
                <p className="mt-1 text-[11.5px] text-muted-foreground">
                  <strong>Gửi gì:</strong> Tách danh sách Số HĐ + KTV → tự động <strong>@tag từng KTV</strong> (không khớp thì @All).
                </p>
              </div>

              {/* Luồng 2: SOC - SR */}
              <div className="rounded-lg border border-border bg-muted/20 p-2.5 text-xs">
                <div className="mb-1 flex items-center justify-between gap-1">
                  <span className="font-bold text-foreground">2. Email [SOC - SR]</span>
                  <Badge variant={rules?.socSrEnabled !== false ? 'default' : 'secondary'} className="h-4 px-1.5 text-[10px]">
                    {rules?.socSrEnabled !== false ? 'Đang bật' : 'Tắt'}
                  </Badge>
                </div>
                <p className="text-[11.5px] text-muted-foreground">
                  <strong>Canh:</strong> Từ <strong>Lần &gt;= {rules?.socSrMinCount ?? status?.config?.socSrMinCount ?? 2}</strong> + khớp{' '}
                  {rules?.assigneeKeywords.length ?? status?.config?.assigneeKeywordsCount ?? 0} từ khóa phụ trách.
                </p>
                <p className="mt-1 text-[11.5px] text-muted-foreground">
                  <strong>Gửi gì:</strong> Tra Số HĐ trên Sheet ({status?.counts?.sheetContracts ?? 0} HĐ) → gắn mức{' '}
                  <strong>BÌNH THƯỜNG / CAO / KHẨN CẤP</strong> &amp; @tag người phụ trách.
                </p>
              </div>

              {/* Luồng 3: Nhắc Mail To PhongNH5 */}
              <div className="rounded-lg border border-emerald-500/35 bg-emerald-500/5 p-2.5 text-xs">
                <div className="mb-1 flex items-center justify-between gap-1">
                  <span className="font-bold text-foreground">3. Nhắc Mail To</span>
                  <Badge variant={status?.config?.directToMailEnabled !== false ? 'default' : 'secondary'} className="h-4 px-1.5 text-[10px]">
                    {status?.config?.directToMailEnabled !== false ? 'Đang bật' : 'Tắt'}
                  </Badge>
                </div>
                <p className="text-[11.5px] text-muted-foreground">
                  <strong>Canh To &amp; CC:</strong>{' '}
                  {(status?.config?.directToEmails ?? ['phuongnam.phongnh5@fpt.net']).join(', ') || '—'}
                </p>
                {(status?.config?.directSubjectKeywords ?? ['Long Trường', 'Phước Long']).length > 0 && (
                  <p className="mt-0.5 text-[11.5px] text-muted-foreground">
                    <strong>Hoặc Tiêu đề:</strong>{' '}
                    {(status?.config?.directSubjectKeywords ?? ['Long Trường', 'Phước Long']).join(' · ')}
                  </p>
                )}
                <p className="mt-1 text-[11.5px] text-muted-foreground">
                  <strong>Gửi nhóm:</strong>{' '}
                  <strong className="text-foreground">{status?.config?.directToMailGroupName || 'Nhắc Mail To PhongNH5'}</strong>{' '}
                  (Người gửi · Tiêu đề · Nội dung).
                </p>
              </div>

              {/* Luồng 4: Tùy chỉnh */}
              <div className="rounded-lg border border-dashed border-primary/30 bg-primary/5 p-2.5 text-xs">
                <div className="mb-1 flex items-center justify-between gap-1">
                  <span className="font-bold text-foreground">4. Luồng bạn tự tạo thêm</span>
                  <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                    {(rules?.customRules ?? []).filter((r) => r.enabled).length}/{(rules?.customRules ?? []).length} bật
                  </Badge>
                </div>
                {(rules?.customRules ?? []).length === 0 ? (
                  <p className="text-[11.5px] text-muted-foreground">
                    Chưa có luồng tùy chỉnh. Khi cần canh thêm loại mail mới, bấm{' '}
                    <button
                      type="button"
                      onClick={() => setActiveTab('rules')}
                      className="font-semibold text-primary underline"
                    >
                      Quy tắc &amp; Luồng mới
                    </button>{' '}
                    để tạo trực tiếp.
                  </p>
                ) : (
                  <ul className="space-y-0.5 text-[11.5px] text-muted-foreground">
                    {(rules?.customRules ?? []).slice(0, 3).map((r) => (
                      <li key={r.id} className="truncate">
                        • <strong className="text-foreground">{r.name}</strong> (tiêu đề: {r.subjectContains})
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </PanelCard>

          {/* 2. Thanh điều khiển quét */}
          <PanelCard className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant={scheduleOn ? 'destructive' : 'outline'}
                onClick={() => void handleToggleSchedule()}
                disabled={togglingSchedule || sidecarDown}
              >
                {togglingSchedule ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Clock className="mr-1.5 h-3.5 w-3.5" />}
                {scheduleOn ? 'Tắt lịch 1 phút' : 'Bật lịch 1 phút'}
              </Button>

              <Button
                size="sm"
                variant="secondary"
                onClick={() => void handleDryRun(false)}
                disabled={scanningDry || scanningToday || scanningLive || sidecarDown}
              >
                {scanningDry ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Play className="mr-1.5 h-3.5 w-3.5" />}
                Quét thử ({rules?.maxAgeMinutes ?? 60}p gần nhất)
              </Button>

              <Button
                size="sm"
                variant="outline"
                onClick={() => void handleDryRun(true)}
                disabled={scanningDry || scanningToday || scanningLive || sidecarDown}
                title="Đọc toàn bộ mail phù hợp trong hôm nay (kể cả đã đọc) để xem trước tin nhắn, KHÔNG gửi Zalo"
              >
                {scanningToday ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <MailSearch className="mr-1.5 h-3.5 w-3.5" />}
                Xem thử mail hôm nay
              </Button>

              <Button
                size="sm"
                className={cn(liveEnabled && 'bg-amber-600 text-white hover:bg-amber-700')}
                onClick={() => void handleOpenLiveConfirm()}
                disabled={!liveEnabled || scanningLive || scanningDry || scanningToday || sidecarDown}
                title={!liveEnabled ? 'Server đang khóa ZALO_LIVE_SEND=false' : 'Quét và gửi thật lên nhóm Zalo'}
              >
                {scanningLive ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1.5 h-3.5 w-3.5" />}
                Quét &amp; Gửi thật
              </Button>
            </div>

            <span className="text-[11.5px] text-muted-foreground">
              Trần an toàn: {status?.mode?.maxSendPerScan ?? 20} tin/lần · {status?.mode?.sentLastHour ?? 0}/{status?.mode?.maxSendPerHour ?? 60} tin/giờ
            </span>
          </PanelCard>

          {/* 3. Khu Xem trước: Chuyển qua lại giữa Mẫu minh họa & Kết quả quét thực tế */}
          <PanelCard className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setPreviewPane('sample')}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-xs font-semibold',
                    previewPane === 'sample'
                      ? 'bg-primary/10 text-primary ring-1 ring-primary/30'
                      : 'text-muted-foreground hover:bg-muted'
                  )}
                >
                  Mẫu tin nhắn Zalo sẽ gửi ({samples.length})
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewPane('scan')}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-xs font-semibold',
                    previewPane === 'scan'
                      ? 'bg-primary/10 text-primary ring-1 ring-primary/30'
                      : 'text-muted-foreground hover:bg-muted'
                  )}
                >
                  Kết quả quét thực tế
                  {scanResult?.ok ? ` (${scanResult.found ?? 0} mail)` : ''}
                </button>
              </div>

              {previewPane === 'sample' && samples.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {samples.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => setSelectedSampleId(s.id)}
                      className={cn(
                        'rounded border px-2 py-0.5 text-[11px] font-medium',
                        selectedSample?.id === s.id
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border bg-muted/50 text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {previewPane === 'sample' ? (
              selectedSample ? (
                <div className="space-y-2">
                  <ZaloMessagePreview item={selectedSample} isDemo />
                  <p className="text-[11.5px] text-muted-foreground">
                    Đây là hình thức tin nhắn thật sẽ gửi lên nhóm Zalo (gồm màu chữ, in đậm, chip <strong>@tag KTV</strong> và mức khẩn cấp). Bấm{' '}
                    <button
                      type="button"
                      onClick={() => void handleDryRun(true)}
                      className="font-semibold text-primary underline"
                    >
                      Xem thử mail hôm nay
                    </button>{' '}
                    để xem tin nhắn sinh ra từ các email thực tế trong hòm thư hôm nay.
                  </p>
                </div>
              ) : (
                <Skeleton className="h-36 w-full" />
              )
            ) : scanningDry || scanningToday ? (
              <div className="space-y-2">
                <Skeleton className="h-28 w-full rounded-xl" />
                <Skeleton className="h-28 w-full rounded-xl" />
              </div>
            ) : scanResult ? (
              scanResult.ok ? (
                (scanResult.previews || []).length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/20 p-6 text-center text-xs text-muted-foreground">
                    <p>Không có email cảnh báo mới phù hợp trong khoảng thời gian quét vừa rồi.</p>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="outline" className="h-7 text-xs" onClick={() => void handleDryRun(true)}>
                        <MailSearch className="mr-1 h-3.5 w-3.5" />
                        Xem thử toàn bộ mail hôm nay
                      </Button>
                      <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setPreviewPane('sample')}>
                        Xem mẫu tin nhắn minh họa
                      </Button>
                    </div>
                  </div>
                ) : (
                  <div className="grid gap-2.5 md:grid-cols-2">
                    {(scanResult.previews || []).map((item, idx) => (
                      <ZaloMessagePreview key={idx} item={item} index={idx} />
                    ))}
                  </div>
                )
              ) : (
                <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
                  {scanResult.error || 'Quét email thất bại'}
                </div>
              )
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-muted/20 p-6 text-center text-xs text-muted-foreground">
                <p>Chưa chạy lượt quét nào trong phiên này.</p>
                <Button size="sm" variant="secondary" className="h-7 text-xs" onClick={() => void handleDryRun(true)}>
                  <MailSearch className="mr-1 h-3.5 w-3.5" />
                  Xem thử mail hôm nay (không gửi Zalo)
                </Button>
              </div>
            )}
          </PanelCard>
        </div>
      )}

      {/* TAB NHẮC MAIL TO (To: phuongnam.phongnh5@fpt.net -> Nhắc Mail To PhongNH5) */}
      {activeTab === 'direct_to_mail' && (
        <ZaloDirectMailTab
          liveEnabled={liveEnabled}
          sidecarDown={sidecarDown}
          groups={groups}
          onLoadGroups={() => void handleFetchGroups()}
          onSent={() => {
            void loadStatus(true)
            void loadLogs()
          }}
        />
      )}

      {/* TAB TỒN BẢO TRÌ (MYBAE) */}
      {activeTab === 'ton_bao_tri' && (
        <ZaloTonBaoTriTab
          liveEnabled={liveEnabled}
          sidecarDown={sidecarDown}
          defaultGroupId={status?.config?.groupId || ''}
          defaultGroupName={status?.config?.groupName || ''}
          groups={groups}
          onLoadGroups={() => void handleFetchGroups()}
          onSent={() => {
            void loadStatus(true)
            void loadLogs()
          }}
        />
      )}

      {/* TAB BC TỒN REALTIME */}
      {activeTab === 'bc_realtime' && (
        <ZaloBcRealtimeTab
          liveEnabled={liveEnabled}
          sidecarDown={sidecarDown}
          groups={groups}
          onLoadGroups={() => void handleFetchGroups()}
          onSent={() => {
            void loadStatus(true)
            void loadLogs()
          }}
        />
      )}

      {/* TAB BC KPIS TỔNG QUAN (ẢNH DASHBOARD KPIS TỔNG QUAN -> ZALO) */}
      {activeTab === 'bc_kpis' && (
        <ZaloBcKpisTab
          liveEnabled={liveEnabled}
          sidecarDown={sidecarDown}
          groups={groups}
          onLoadGroups={() => void handleFetchGroups()}
          onSent={() => {
            void loadStatus(true)
            void loadLogs()
          }}
        />
      )}

      {/* TAB BC TIẾN ĐỘ REALTIME (13:30 & 17:30 + TAG CA1 TOP 3 DƯỚI + LOG 2 NGÀY) */}
      {activeTab === 'bc_tien_do' && (
        <ZaloBcTienDoTab
          liveEnabled={liveEnabled}
          sidecarDown={sidecarDown}
          groups={groups}
          onLoadGroups={() => void handleFetchGroups()}
          onSent={() => {
            void loadStatus(true)
            void loadLogs()
          }}
        />
      )}

      {/* TAB 2: QUY TẮC & LUỒNG MỚI */}
      {activeTab === 'rules' && (
        <ZaloRulesTab
          rules={rules}
          loading={rulesLoading}
          members={members}
          groups={groups}
          defaultGroupName={status?.config?.groupName || ''}
          sidecarDown={sidecarDown}
          onRulesSaved={(updated) => {
            setRules(updated)
            void loadStatus(true)
            void loadRulesAndSamples()
          }}
          onLoadGroups={() => void handleFetchGroups()}
        />
      )}

      {/* TAB 3: GỬI TIN NHANH */}
      {activeTab === 'quick_send' && (
        <ZaloQuickSendTab
          liveEnabled={liveEnabled}
          sidecarDown={sidecarDown}
          defaultGroupId={status?.config?.groupId || ''}
          defaultGroupName={status?.config?.groupName || ''}
          groups={groups}
          members={members}
          onLoadGroups={() => void handleFetchGroups()}
          onSent={() => void loadStatus(true)}
        />
      )}

      {/* TAB 4: KẾT NỐI ZALO & ÁNH XẠ KTV */}
      {activeTab === 'setup' && (
        <div className="space-y-3">
          <div className="grid gap-3 md:grid-cols-2">
            <PanelCard className="space-y-3">
              <div>
                <h3 className="text-sm font-bold text-foreground">Đăng nhập Zalo bằng mã QR</h3>
                <p className="text-xs text-muted-foreground">
                  Chỉ Admin thao tác. Ảnh QR tự động hết hạn và bị xóa sau 60 giây hoặc ngay khi quét xong.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onClick={() => void handleStartQr()} disabled={startingQr || sidecarDown}>
                  {startingQr ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <QrCode className="mr-1.5 h-3.5 w-3.5" />}
                  Tạo mã QR mới
                </Button>
                <Button
                  size="sm"
                  variant="destructive"
                  onClick={() => setDisconnectOpen(true)}
                  disabled={!zaloConnected || sidecarDown}
                >
                  <Link2Off className="mr-1.5 h-3.5 w-3.5" />
                  Ngắt kết nối
                </Button>
              </div>

              {qrStatus?.state === 'qr_ready' && qrStatus.qrImage ? (
                <div className="flex flex-col items-center rounded-lg border border-border bg-muted/30 p-3">
                  <img src={qrStatus.qrImage} alt="Zalo QR Login" className="h-48 w-48 rounded border bg-white p-1" />
                  <p className="mt-2 text-xs font-semibold text-amber-600 dark:text-amber-400">
                    Quét mã trên điện thoại trong {qrCountdown}s...
                  </p>
                </div>
              ) : qrStatus?.state === 'scanned' ? (
                <div className="rounded-lg border border-sky-500/30 bg-sky-500/10 p-3 text-xs text-sky-700 dark:text-sky-300">
                  Đã quét QR bởi <strong>{qrStatus.displayName || 'tài khoản Zalo'}</strong>. Vui lòng bấm Xác nhận trên điện thoại.
                </div>
              ) : qrStatus?.error ? (
                <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
                  {qrStatus.error}
                </div>
              ) : null}
            </PanelCard>

            <PanelCard className="space-y-3">
              <div>
                <h3 className="text-sm font-bold text-foreground">Nhóm nhận cảnh báo chính &amp; Đồng bộ dữ liệu</h3>
                <p className="text-xs text-muted-foreground">
                  Thành viên đã lưu: {status?.counts?.members ?? 0} · Hợp đồng Sheet: {status?.counts?.sheetContracts ?? 0}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => void handleFetchGroups()} disabled={loadingGroups || sidecarDown}>
                  {loadingGroups ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Users className="mr-1.5 h-3.5 w-3.5" />}
                  Tải danh sách nhóm
                </Button>
                <Button size="sm" variant="outline" onClick={() => void handleSyncMembers()} disabled={syncingMembers || sidecarDown}>
                  {syncingMembers ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
                  Đồng bộ thành viên
                </Button>
                <Button size="sm" variant="outline" onClick={() => void handleSyncSheet()} disabled={syncingSheet || sidecarDown}>
                  {syncingSheet ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <FileSpreadsheet className="mr-1.5 h-3.5 w-3.5" />}
                  Đồng bộ Sheet HĐ
                </Button>
              </div>

              {groups.length > 0 && (
                <div className="max-h-52 space-y-1 overflow-y-auto rounded-lg border border-border p-2">
                  {groups.map((g) => (
                    <div
                      key={g.id}
                      className={cn(
                        'flex items-center justify-between gap-2 rounded px-2 py-1.5 text-xs',
                        selectedGroupId === g.id ? 'bg-primary/10 font-semibold text-primary' : 'hover:bg-muted'
                      )}
                    >
                      <span className="truncate">
                        {g.name} <span className="text-[11px] text-muted-foreground">({g.totalMember ?? 0} TV)</span>
                      </span>
                      <Button
                        size="sm"
                        variant={selectedGroupId === g.id ? 'default' : 'outline'}
                        className="h-6 px-2 text-[11px]"
                        disabled={savingGroup}
                        onClick={() => void handleSelectGroup(g.id, g.name)}
                      >
                        {selectedGroupId === g.id ? 'Đang chọn' : 'Chọn'}
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </PanelCard>
          </div>

          <div className="grid gap-3 lg:grid-cols-3">
            <PanelCard className="space-y-3 lg:col-span-2">
              <div>
                <h3 className="text-sm font-bold text-foreground">Ánh xạ thủ công KTV → UID Zalo (ktv-map.json)</h3>
                <p className="text-xs text-muted-foreground">
                  Ưu tiên Bậc 1 trước khi dò tự động theo tên trong nhóm ({Object.keys(manualMap).length} mục).
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Input
                  placeholder="Tên KTV trong mail Inside..."
                  value={newKtvName}
                  onChange={(e) => setNewKtvName(e.target.value)}
                  className="h-8 flex-1 text-xs"
                />
                <Input
                  placeholder="UID Zalo (chỉ số)"
                  value={newKtvUid}
                  onChange={(e) => setNewKtvUid(e.target.value)}
                  className="h-8 w-44 font-mono text-xs"
                />
                <Button size="sm" className="h-8" onClick={() => void handleAddKtvMapping()} disabled={savingMap}>
                  Thêm / Cập nhật
                </Button>
              </div>

              {loadingMap ? (
                <Skeleton className="h-28 w-full" />
              ) : Object.keys(manualMap).length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                  Chưa có ánh xạ thủ công nào.
                </div>
              ) : (
                <div className="max-h-56 overflow-y-auto rounded-lg border border-border">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 bg-muted/80 text-left">
                      <tr>
                        <th className="px-2.5 py-1.5 font-semibold">Tên KTV</th>
                        <th className="px-2.5 py-1.5 font-semibold">UID Zalo</th>
                        <th className="w-12 px-2 py-1.5 text-right">Xóa</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {Object.entries(manualMap).map(([name, uid]) => (
                        <tr key={name} className="hover:bg-muted/40">
                          <td className="px-2.5 py-1.5 font-medium">{name}</td>
                          <td className="px-2.5 py-1.5 font-mono text-muted-foreground">{uid}</td>
                          <td className="px-2 py-1.5 text-right">
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-6 w-6 p-0 text-destructive"
                              onClick={() => void handleDeleteKtvMapping(name)}
                              disabled={savingMap}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="rounded-lg border border-border bg-muted/20 p-2.5">
                <p className="mb-1.5 text-xs font-semibold">Kiểm tra thử thuật toán khớp 5 bậc</p>
                <div className="flex gap-2">
                  <Input
                    placeholder="Nhập tên KTV để kiểm tra..."
                    value={testKtvInput}
                    onChange={(e) => setTestKtvInput(e.target.value)}
                    className="h-8 text-xs"
                  />
                  <Button size="sm" className="h-8" variant="secondary" onClick={() => void handleTestMatcher()} disabled={testingMatcher}>
                    <Search className="mr-1 h-3.5 w-3.5" />
                    Kiểm tra
                  </Button>
                </div>
                {matcherResult?.ok && (
                  <p className="mt-2 text-xs">
                    Kết quả: <span className="font-semibold text-primary">{matcherResult.tierLabel}</span>
                    {matcherResult.matched && (
                      <span className="ml-1.5 text-muted-foreground">
                        → {matcherResult.matched.displayName} (<code className="font-mono">{matcherResult.matched.id}</code>)
                      </span>
                    )}
                  </p>
                )}
              </div>
            </PanelCard>

            <PanelCard className="space-y-2">
              <h3 className="text-sm font-bold text-foreground">Thành viên đã đồng bộ ({members.length})</h3>
              <Input
                placeholder="Tìm tên hoặc UID..."
                value={memberFilter}
                onChange={(e) => setMemberFilter(e.target.value)}
                className="h-7 text-xs"
              />
              <div className="max-h-72 space-y-1 overflow-y-auto text-xs">
                {filteredMembers.length === 0 ? (
                  <p className="py-3 text-center text-muted-foreground">Không có dữ liệu</p>
                ) : (
                  filteredMembers.map((m) => (
                    <div key={m.id} className="flex items-center justify-between rounded px-1.5 py-1 hover:bg-muted">
                      <span className="truncate">{m.displayName || m.zaloName}</span>
                      <code className="font-mono text-[10.5px] text-muted-foreground">{m.id}</code>
                    </div>
                  ))
                )}
              </div>
            </PanelCard>
          </div>
        </div>
      )}

      {/* TAB 5: NHẬT KÝ QUÉT */}
      {activeTab === 'logs' && (
        <PanelCard className="space-y-3">
          <div className="flex flex-row flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-foreground">Nhật ký quét &amp; đối soát gửi Zalo</h3>
              <p className="text-xs text-muted-foreground">
                Tổng {logsTotal} lượt {logsDate ? `trong ngày ${logsDate}` : '(tất cả ngày)'} — bấm &quot;Xem chi tiết&quot; để đối soát tin nhắn đã gửi.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant={logsDate === getTodayYmdVn() ? 'default' : 'outline'}
                className="h-8 px-2.5 text-xs"
                onClick={() => setLogsDate(getTodayYmdVn())}
              >
                Hôm nay
              </Button>
              <Button
                size="sm"
                variant={!logsDate ? 'default' : 'outline'}
                className="h-8 px-2.5 text-xs"
                onClick={() => setLogsDate('')}
              >
                Tất cả
              </Button>
              <Input
                type="date"
                value={logsDate}
                onChange={(e) => setLogsDate(e.target.value)}
                className="h-8 w-36 text-xs"
              />
              <Button
                size="sm"
                variant="ghost"
                className="h-8 px-2 text-xs"
                onClick={() => void loadLogs(logsPage, logsDate)}
                disabled={loadingLogs}
              >
                <RefreshCw className={cn('h-3.5 w-3.5', loadingLogs && 'animate-spin')} />
              </Button>
            </div>
          </div>

          {loadingLogs ? (
            <Skeleton className="h-40 w-full" />
          ) : logs.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
              Không có nhật ký quét nào {logsDate ? `trong ngày ${logsDate}` : ''}.
            </div>
          ) : (
            <div className="space-y-2">
              <div className="overflow-x-auto rounded-lg border border-border">
                <table className="w-full text-xs">
                  <thead className="bg-muted/60 text-left">
                    <tr>
                      <th className="px-2.5 py-1.5 font-semibold">Thời gian quét</th>
                      <th className="px-2.5 py-1.5 font-semibold">Loại</th>
                      <th className="px-2.5 py-1.5 font-semibold">Email / Ca vụ</th>
                      <th className="px-2.5 py-1.5 font-semibold">Trạng thái gửi Zalo</th>
                      <th className="px-2.5 py-1.5 font-semibold">Thời gian gửi Zalo thật</th>
                      <th className="px-2.5 py-1.5 text-right font-semibold">Đối soát</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {logs.map((row) => {
                      const sendMeta = getZaloSendStatusMeta(row)
                      const detailCount = (row.details || []).length
                      return (
                        <tr key={row.id} className="hover:bg-muted/30">
                          <td className="px-2.5 py-1.5 whitespace-nowrap">
                            <div>{fmtTime(row.timestamp)}</div>
                            <div className="text-[10.5px] text-muted-foreground">
                              {row.trigger === 'cron' ? 'Tự động (5p)' : row.trigger === 'quick_send' ? 'Gửi nhanh' : 'Thủ công'}
                            </div>
                          </td>
                          <td className="px-2.5 py-1.5 whitespace-nowrap">{fmtMailTypeLabel(row.mailType)}</td>
                          <td className="px-2.5 py-1.5 whitespace-nowrap">
                            {row.found} mail · {row.caseCount} ca
                          </td>
                          <td className="px-2.5 py-1.5 whitespace-nowrap">
                            <Badge variant="outline" className={cn('text-[10.5px]', sendMeta.cls)}>
                              {sendMeta.label}
                            </Badge>
                          </td>
                          <td className="px-2.5 py-1.5 whitespace-nowrap font-mono text-[11.5px]">
                            {row.zaloSentAt ? (
                              <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                                {fmtTime(row.zaloSentAt)}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                          <td className="px-2.5 py-1.5 text-right whitespace-nowrap">
                            {detailCount > 0 ? (
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-6 px-2 text-[11px]"
                                onClick={() => setDetailLog(row)}
                              >
                                <Eye className="mr-1 h-3 w-3" />
                                Xem chi tiết ({detailCount})
                              </Button>
                            ) : (
                              <span className="text-[11px] text-muted-foreground">—</span>
                            )}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Trang {logsPage}</span>
                <div className="flex gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    disabled={logsPage <= 1}
                    onClick={() => void loadLogs(logsPage - 1, logsDate)}
                  >
                    Trang trước
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-xs"
                    disabled={logsPage * 15 >= logsTotal}
                    onClick={() => void loadLogs(logsPage + 1, logsDate)}
                  >
                    Trang sau
                  </Button>
                </div>
              </div>
            </div>
          )}
        </PanelCard>
      )}

      {/* Hộp thoại Chi tiết tin gửi Zalo đối soát */}
      <Dialog open={Boolean(detailLog)} onOpenChange={(open) => !open && setDetailLog(null)}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Chi tiết tin Zalo đối soát</DialogTitle>
            <DialogDescription>
              Lượt quét lúc {fmtTime(detailLog?.timestamp)} ·{' '}
              {detailLog?.zaloSentAt
                ? `Đã gửi Zalo thật lúc ${fmtTime(detailLog.zaloSentAt)}`
                : 'Chưa gửi tin thật (chế độ thử)'}
            </DialogDescription>
          </DialogHeader>
          {detailLog && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2 rounded-lg border border-border bg-muted/30 p-2.5 text-xs sm:grid-cols-4">
                <div>
                  <span className="text-muted-foreground">Loại:</span>{' '}
                  <strong>{fmtMailTypeLabel(detailLog.mailType)}</strong>
                </div>
                <div>
                  <span className="text-muted-foreground">Email / Ca:</span>{' '}
                  <strong>{detailLog.found} / {detailLog.caseCount}</strong>
                </div>
                <div>
                  <span className="text-muted-foreground">Đã gửi Zalo:</span>{' '}
                  <strong>{detailLog.sent} tin</strong>
                </div>
                <div>
                  <span className="text-muted-foreground">Nhóm nhận:</span>{' '}
                  <strong>{detailLog.targetGroupName || '—'}</strong>
                </div>
              </div>

              <div className="space-y-2.5">
                {(detailLog.details || []).map((item, idx) => (
                  <div key={idx} className="space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-muted-foreground">
                      <span>
                        Tin #{idx + 1} · Thời điểm email: {fmtTime(item.date)}
                      </span>
                      {item.sent && item.sentAt ? (
                        <Badge
                          variant="outline"
                          className="border-emerald-500/40 bg-emerald-500/10 text-[10.5px] text-emerald-700 dark:text-emerald-300"
                        >
                          Đã gửi Zalo thật lúc {fmtTime(item.sentAt)}
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="text-[10.5px]">
                          Chỉ quét thử (chưa gửi)
                        </Badge>
                      )}
                    </div>
                    <ZaloMessagePreview item={item} index={idx} />
                  </div>
                ))}
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDetailLog(null)}>Đóng</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Hộp xác nhận Gửi thật */}
      <Dialog open={liveConfirmOpen} onOpenChange={setLiveConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Xác nhận Quét &amp; Gửi thật lên Zalo</DialogTitle>
            <DialogDescription>
              Hành động này sẽ gửi tin nhắn thật vào nhóm Zalo đã chọn và đánh dấu đã đọc (\Seen) các email tương ứng.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 rounded-lg border border-border bg-muted/40 p-3 text-xs">
            {liveGroupInfo?.ok ? (
              <p>
                Nhóm nhận (phiên Zalo): <strong>{liveGroupInfo.liveGroupName || liveGroupInfo.groupId}</strong>{' '}
                <span className="text-muted-foreground">({liveGroupInfo.memberCount ?? 0} thành viên)</span>
              </p>
            ) : (
              <p>
                Nhóm nhận: <strong>{status?.config?.groupName || status?.config?.groupId || 'Chưa chọn'}</strong>
                {liveGroupInfo?.error ? (
                  <span className="ml-1 text-amber-600 dark:text-amber-400">({liveGroupInfo.error})</span>
                ) : null}
              </p>
            )}
            <p>Số tin dự kiến gửi: <strong>{scanResult?.processed ?? scanResult?.found ?? 0}</strong></p>
            {scanResult?.hasAtAll && (
              <p className="font-semibold text-red-600 dark:text-red-400">
                Cảnh báo: Có tin nhắn chứa @All (sẽ thông báo toàn bộ thành viên nhóm)!
              </p>
            )}
            {status?.mode && !status.mode.sentIdsIntegrityOk && (
              <label className="mt-2 flex cursor-pointer items-start gap-2 text-amber-700 dark:text-amber-300">
                <input
                  type="checkbox"
                  checked={confirmSentIdsRecovery}
                  onChange={(e) => setConfirmSentIdsRecovery(e.target.checked)}
                  className="mt-0.5 h-3.5 w-3.5"
                />
                <span>Tôi xác nhận đã kiểm tra và cho phép tiếp tục gửi dù sent-ids.json vừa bị mất/hỏng.</span>
              </label>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setLiveConfirmOpen(false)}>Hủy</Button>
            <Button
              variant="destructive"
              onClick={() => void handleConfirmLiveSend()}
              disabled={
                scanningLive ||
                (Boolean(status?.mode && !status.mode.sentIdsIntegrityOk) && !confirmSentIdsRecovery)
              }
            >
              {scanningLive ? 'Đang gửi...' : 'Xác nhận gửi thật'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Hộp xác nhận Ngắt kết nối Zalo */}
      <Dialog open={disconnectOpen} onOpenChange={setDisconnectOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Ngắt kết nối phiên Zalo?</DialogTitle>
            <DialogDescription>
              Thao tác này sẽ tắt lịch quét 5 phút, đóng phiên hiện tại và xóa tệp zalo-session.json. Lần sau dùng sẽ cần quét lại mã QR.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDisconnectOpen(false)}>Hủy</Button>
            <Button variant="destructive" onClick={() => void handleDisconnect()} disabled={disconnecting}>
              {disconnecting ? 'Đang ngắt...' : 'Xác nhận ngắt kết nối'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export default ZaloAlertTool

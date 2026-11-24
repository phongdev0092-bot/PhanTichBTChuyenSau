import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  Link2Off,
  Loader2,
  Play,
  QrCode,
  RefreshCw,
  Search,
  Send,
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

const PanelCard: React.FC<{ className?: string; children: React.ReactNode }> = ({ className, children }) => (
  <section className={cn('rounded-xl border border-border bg-card p-3.5 shadow-xs', className)}>{children}</section>
)
import { useLanguage } from '@/contexts/LanguageContext'
import { cn } from '@/lib/utils'
import { zaloAlertApi } from './api'
import { ZaloMessagePreview } from './ZaloMessagePreview'
import type {
  ZaloCurrentGroupResponse,
  ZaloGroupItem,
  ZaloLogItem,
  ZaloMatcherTestResponse,
  ZaloMemberItem,
  ZaloQrStatusResponse,
  ZaloScanResponse,
  ZaloStatusResponse,
} from './types'

type SubTabId = 'control' | 'connect' | 'matcher' | 'logs'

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

export const ZaloAlertTool: React.FC = () => {
  const { lang } = useLanguage()
  const isEn = lang === 'en'

  const [activeTab, setActiveTab] = useState<SubTabId>('control')
  const [status, setStatus] = useState<ZaloStatusResponse | null>(null)
  const [statusLoading, setStatusLoading] = useState(true)
  const [statusError, setStatusError] = useState('')

  // Tab 1: Điều khiển & Quét thử
  const [scanningDry, setScanningDry] = useState(false)
  const [scanningLive, setScanningLive] = useState(false)
  const [togglingSchedule, setTogglingSchedule] = useState(false)
  const [ignoreSentCache, setIgnoreSentCache] = useState(false)
  const [scanResult, setScanResult] = useState<ZaloScanResponse | null>(null)
  const [liveConfirmOpen, setLiveConfirmOpen] = useState(false)
  const [confirmSentIdsRecovery, setConfirmSentIdsRecovery] = useState(false)
  const [liveGroupInfo, setLiveGroupInfo] = useState<ZaloCurrentGroupResponse | null>(null)

  // Tab 2: Kết nối Zalo & Nhóm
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

  // Tab 3: Ánh xạ KTV & Quy tắc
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

  // Tab 4: Nhật ký quét
  const [logs, setLogs] = useState<ZaloLogItem[]>([])
  const [logsTotal, setLogsTotal] = useState(0)
  const [logsPage, setLogsPage] = useState(1)
  const [logsDate, setLogsDate] = useState('')
  const [loadingLogs, setLoadingLogs] = useState(false)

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

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  // Dừng poll QR khi unmount
  useEffect(() => {
    return () => {
      if (qrPollRef.current) window.clearInterval(qrPollRef.current)
    }
  }, [])

  // Đếm ngược QR 60s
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
    if (activeTab === 'matcher') void loadKtvMap()
    if (activeTab === 'logs') void loadLogs(1, logsDate)
  }, [activeTab, loadKtvMap, loadLogs, logsDate])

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

  const handleDryRun = async () => {
    setScanningDry(true)
    const res = await zaloAlertApi.runDryRun({
      ignoreSentCache,
      maxAgeMinutes: ignoreSentCache ? 0 : 60,
    })
    setScanningDry(false)
    setScanResult(res)
    if (!res.ok) {
      toast.error(res.error || 'Quét thử thất bại')
    } else {
      toast.success(`Quét thử xong: tìm thấy ${res.found ?? 0} email cảnh báo`)
      void loadStatus(true)
    }
  }

  const handleOpenLiveConfirm = async () => {
    // Luôn chạy dry-run trước nếu chưa có kết quả để hiển thị chính xác số tin & @All
    if (!scanResult?.ok) {
      setScanningDry(true)
      const dry = await zaloAlertApi.runDryRun({})
      setScanningDry(false)
      setScanResult(dry)
      if (!dry.ok) {
        toast.error(dry.error || 'Không thể kiểm tra trước khi gửi thật')
        return
      }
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
      if (
        q.state === 'connected' ||
        q.state === 'expired' ||
        q.state === 'declined' ||
        q.state === 'error'
      ) {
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

  const subTabs: { id: SubTabId; label: string }[] = [
    { id: 'control', label: isEn ? 'Control & Dry-Run' : 'Điều khiển & Quét thử' },
    { id: 'connect', label: isEn ? 'Zalo QR & Group' : 'Kết nối Zalo & Nhóm' },
    { id: 'matcher', label: isEn ? 'KTV Mapping & Rules' : 'Ánh xạ KTV & Quy tắc' },
    { id: 'logs', label: isEn ? 'Scan Logs' : 'Nhật ký quét' },
  ]

  return (
    <div className="space-y-3">
      {/* Thanh trạng thái trên cùng — luôn hiển thị */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2 shadow-xs">
        <div className="flex flex-wrap items-center gap-2">
          {/* Chip phiên Zalo */}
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
                ? isEn
                  ? 'Connected'
                  : 'Đã kết nối'
                : qrStatus?.state === 'qr_ready'
                  ? isEn
                    ? 'Waiting QR scan'
                    : 'Chờ quét QR'
                  : isEn
                    ? 'Not signed in'
                    : 'Chưa đăng nhập'}
            </span>
          </Badge>

          {/* Chip lịch quét */}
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
              {isEn ? 'Schedule' : 'Lịch 5p'}: {scheduleOn ? (isEn ? 'ON' : 'Bật') : isEn ? 'OFF' : 'Tắt'}
            </span>
            <span className="hidden text-[11px] opacity-80 sm:inline">
              · {isEn ? 'Last' : 'Gần nhất'}: {fmtTime(status?.schedule?.lastScanAt)}
              {scheduleOn && ` · ${isEn ? 'Next' : 'Kế tiếp'}: ${fmtTime(status?.schedule?.nextScanAt)}`}
            </span>
          </Badge>

          {/* Badge chế độ THỬ / GỬI THẬT */}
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
          onClick={() => void loadStatus()}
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
        {subTabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={cn(
              'rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors',
              activeTab === tab.id
                ? 'border-primary/40 bg-primary text-primary-foreground'
                : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground'
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* KHU 1: ĐIỀU KHIỂN & QUÉT THỬ */}
      {activeTab === 'control' && (
        <div className="space-y-3">
          <PanelCard className="space-y-2.5">
            <div>
              <h3 className="text-sm font-bold text-foreground">Điều khiển quét hòm thư &amp; gửi cảnh báo</h3>
              <p className="text-xs text-muted-foreground">
                Nhóm nhận hiện tại:{' '}
                <span className="font-semibold text-foreground">
                  {status?.config?.groupName || status?.config?.groupId || 'Chưa chọn nhóm'}
                </span>
                {' · '}Trần an toàn: {status?.mode?.maxSendPerScan ?? 20} tin/lần ·{' '}
                {status?.mode?.sentLastHour ?? 0}/{status?.mode?.maxSendPerHour ?? 60} tin/giờ
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant={scheduleOn ? 'destructive' : 'outline'}
                onClick={() => void handleToggleSchedule()}
                disabled={togglingSchedule || sidecarDown}
              >
                {togglingSchedule ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Clock className="mr-1.5 h-3.5 w-3.5" />}
                {scheduleOn ? 'Tắt lịch 5 phút' : 'Bật lịch 5 phút'}
              </Button>

              <Button
                size="sm"
                variant="secondary"
                onClick={() => void handleDryRun()}
                disabled={scanningDry || scanningLive || sidecarDown}
              >
                {scanningDry ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Play className="mr-1.5 h-3.5 w-3.5" />}
                Quét thử (Dry-run)
              </Button>

              <Button
                size="sm"
                variant="default"
                className={cn(liveEnabled && 'bg-amber-600 hover:bg-amber-700 text-white')}
                onClick={() => void handleOpenLiveConfirm()}
                disabled={!liveEnabled || scanningLive || scanningDry || sidecarDown}
                title={!liveEnabled ? 'Server đang khóa ZALO_LIVE_SEND=false' : 'Quét và gửi thật lên nhóm Zalo'}
              >
                {scanningLive ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1.5 h-3.5 w-3.5" />}
                Quét &amp; Gửi thật
              </Button>

              <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  checked={ignoreSentCache}
                  onChange={(e) => setIgnoreSentCache(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-border"
                />
                Quét lại cả mail đã đọc hôm nay (chỉ dùng cho Quét thử)
              </label>
            </div>
          </PanelCard>

          {!liveEnabled && (
            <p className="text-[11.5px] text-muted-foreground">
              Chế độ gửi thật đang bị khóa ở máy chủ (<code className="rounded bg-muted px-1">ZALO_LIVE_SEND=false</code>). Bạn chỉ có thể chạy Quét thử để đối chiếu tin nhắn.
            </p>
          )}

          {/* Xem trước tin nhắn */}
          {scanningDry ? (
            <div className="space-y-2">
              <Skeleton className="h-28 w-full rounded-xl" />
              <Skeleton className="h-28 w-full rounded-xl" />
            </div>
          ) : scanResult ? (
            scanResult.ok ? (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-foreground">
                    Kết quả {scanResult.dryRun ? 'Quét thử' : 'Gửi thật'}: phát hiện {scanResult.found ?? 0} email
                    {scanResult.limited ? ` (giới hạn xử lý ${scanResult.processed} tin/lần)` : ''}
                  </span>
                </div>
                {(scanResult.previews || []).length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border bg-card p-6 text-center text-xs text-muted-foreground">
                    Không có email cảnh báo mới phù hợp trong khoảng thời gian quét.
                  </div>
                ) : (
                  <div className="grid gap-2.5 md:grid-cols-2">
                    {(scanResult.previews || []).map((item, idx) => (
                      <ZaloMessagePreview key={idx} item={item} index={idx} />
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
                {scanResult.error || 'Quét email thất bại'}
              </div>
            )
          ) : (
            <div className="rounded-xl border border-dashed border-border bg-card/50 p-6 text-center text-xs text-muted-foreground">
              Bấm <strong>Quét thử (Dry-run)</strong> để xem trước chính xác định dạng tin nhắn Zalo và danh sách ca vụ mà không gửi tin thật.
            </div>
          )}
        </div>
      )}

      {/* KHU 2: KẾT NỐI ZALO & NHÓM */}
      {activeTab === 'connect' && (
        <div className="grid gap-3 md:grid-cols-2">
          <PanelCard className="space-y-3">
            <div>
              <h3 className="text-sm font-bold text-foreground">Đăng nhập Zalo bằng mã QR</h3>
              <p className="text-xs text-muted-foreground">
                Chỉ Admin thao tác. Ảnh QR tự động hết hạn và bị xóa sau 60 giây hoặc ngay khi quét xong.
              </p>
            </div>
            <div className="space-y-3">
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
            </div>
          </PanelCard>

          <PanelCard className="space-y-3">
            <div>
              <h3 className="text-sm font-bold text-foreground">Nhóm nhận cảnh báo &amp; Đồng bộ dữ liệu</h3>
              <p className="text-xs text-muted-foreground">
                Thành viên đã lưu: {status?.counts?.members ?? 0} · Hợp đồng Sheet: {status?.counts?.sheetContracts ?? 0}
              </p>
            </div>
            <div className="space-y-3">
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
                <div className="max-h-56 space-y-1 overflow-y-auto rounded-lg border border-border p-2">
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
            </div>
          </PanelCard>
        </div>
      )}

      {/* KHU 3: ÁNH XẠ KTV & QUY TẮC */}
      {activeTab === 'matcher' && (
        <div className="grid gap-3 lg:grid-cols-3">
          <PanelCard className="space-y-3 lg:col-span-2">
            <div>
              <h3 className="text-sm font-bold text-foreground">Ánh xạ thủ công KTV → UID Zalo (ktv-map.json)</h3>
              <p className="text-xs text-muted-foreground">
                Ưu tiên Bậc 1 trước khi dò tự động theo tên trong nhóm ({Object.keys(manualMap).length} mục).
              </p>
            </div>
            <div className="space-y-3">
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
                <Skeleton className="h-32 w-full" />
              ) : Object.keys(manualMap).length === 0 ? (
                <div className="rounded-lg border border-dashed border-border p-4 text-center text-xs text-muted-foreground">
                  Chưa có ánh xạ thủ công nào.
                </div>
              ) : (
                <div className="max-h-64 overflow-y-auto rounded-lg border border-border">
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

              {/* Kiểm tra thử khớp 1 tên KTV */}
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
                    Kết quả:{' '}
                    <span className="font-semibold text-primary">{matcherResult.tierLabel}</span>
                    {matcherResult.matched && (
                      <span className="ml-1.5 text-muted-foreground">
                        → {matcherResult.matched.displayName} (<code className="font-mono">{matcherResult.matched.id}</code>)
                      </span>
                    )}
                  </p>
                )}
              </div>
            </div>
          </PanelCard>

          <div className="space-y-3">
            <PanelCard className="space-y-2">
              <h3 className="text-sm font-bold text-foreground">Ngưỡng lọc (Chỉ đọc)</h3>
              <div className="space-y-1.5 text-xs text-muted-foreground">
                <p>Tiền tố Inside: <strong className="text-foreground">{status?.config?.subjectPrefix || '[Inside New V5]'}</strong></p>
                <p>SOC-SR tối thiểu: <strong className="text-foreground">Lần &gt;= {status?.config?.socSrMinCount ?? 2}</strong></p>
                <p>Từ khóa phụ trách: <strong className="text-foreground">{status?.config?.assigneeKeywordsCount ?? 0} mục</strong></p>
                <p>Trần gửi/lần: <strong className="text-foreground">{status?.mode?.maxSendPerScan ?? 20}</strong></p>
                <p>Trần gửi/giờ: <strong className="text-foreground">{status?.mode?.maxSendPerHour ?? 60}</strong></p>
              </div>
            </PanelCard>

            <PanelCard className="space-y-2">
              <h3 className="text-sm font-bold text-foreground">Thành viên đã đồng bộ ({members.length})</h3>
              <div className="space-y-2">
                <Input
                  placeholder="Tìm tên hoặc UID..."
                  value={memberFilter}
                  onChange={(e) => setMemberFilter(e.target.value)}
                  className="h-7 text-xs"
                />
                <div className="max-h-52 space-y-1 overflow-y-auto text-xs">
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
              </div>
            </PanelCard>
          </div>
        </div>
      )}

      {/* KHU 4: NHẬT KÝ QUÉT (METADATA) */}
      {activeTab === 'logs' && (
        <PanelCard className="space-y-3">
          <div className="flex flex-row flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-foreground">Nhật ký quét (chỉ lưu metadata)</h3>
              <p className="text-xs text-muted-foreground">Tổng {logsTotal} bản ghi — không lưu nội dung mail hay tên khách hàng.</p>
            </div>
            <div className="flex items-center gap-2">
              <Input
                type="date"
                value={logsDate}
                onChange={(e) => setLogsDate(e.target.value)}
                className="h-8 w-40 text-xs"
              />
              {logsDate && (
                <Button size="sm" variant="ghost" className="h-8 text-xs" onClick={() => setLogsDate('')}>
                  Xóa lọc
                </Button>
              )}
            </div>
          </div>
          <div>
            {loadingLogs ? (
              <Skeleton className="h-40 w-full" />
            ) : logs.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                Chưa có nhật ký quét nào.
              </div>
            ) : (
              <div className="space-y-2">
                <div className="overflow-x-auto rounded-lg border border-border">
                  <table className="w-full text-xs">
                    <thead className="bg-muted/60 text-left">
                      <tr>
                        <th className="px-2.5 py-1.5 font-semibold">Thời gian</th>
                        <th className="px-2.5 py-1.5 font-semibold">Loại mail</th>
                        <th className="px-2.5 py-1.5 font-semibold">Chế độ</th>
                        <th className="px-2.5 py-1.5 font-semibold">Email</th>
                        <th className="px-2.5 py-1.5 font-semibold">Số ca</th>
                        <th className="px-2.5 py-1.5 font-semibold">Đã gửi</th>
                        <th className="px-2.5 py-1.5 font-semibold">Trạng thái</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {logs.map((row) => (
                        <tr key={row.id} className="hover:bg-muted/30">
                          <td className="px-2.5 py-1.5 whitespace-nowrap">{fmtTime(row.timestamp)}</td>
                          <td className="px-2.5 py-1.5">{row.mailType}</td>
                          <td className="px-2.5 py-1.5">{row.mode === 'live' ? 'Gửi thật' : 'Quét thử'}</td>
                          <td className="px-2.5 py-1.5">{row.found}</td>
                          <td className="px-2.5 py-1.5">{row.caseCount}</td>
                          <td className="px-2.5 py-1.5">{row.sent}</td>
                          <td className="px-2.5 py-1.5">
                            <Badge variant={row.status === 'ok' ? 'secondary' : 'destructive'} className="text-[10.5px]">
                              {row.status}{row.errorCode ? ` (${row.errorCode})` : ''}
                            </Badge>
                          </td>
                        </tr>
                      ))}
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
          </div>
        </PanelCard>
      )}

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

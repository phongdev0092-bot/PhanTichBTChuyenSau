import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  BellRing,
  Building2,
  CheckCircle2,
  Clock,
  Database,
  Download,
  Eye,
  Filter,
  Image as ImageIcon,
  ListChecks,
  Loader2,
  Maximize2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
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
  TonAlertConfig,
  TonAlertStatusResponse,
  TonClassifiedCase,
  TonGroupMembersResponse,
  TonOptionsResponse,
  TonPreviewResponse,
  ZaloGroupItem,
  ZaloMemberItem,
} from './types'

interface ZaloTonBaoTriTabProps {
  liveEnabled: boolean
  sidecarDown: boolean
  defaultGroupId: string
  defaultGroupName: string
  groups: ZaloGroupItem[]
  onLoadGroups: () => void
  onSent: () => void
}

const DEFAULT_TON_CONFIG: TonAlertConfig = {
  branch: 'SG01',
  partners: [],
  blocks: [],
  only_group_members: false,
  group_id: '',
  group_name: '',
  fallback_zalo_id: '',
  fallback_zalo_name: '',
  th1_enabled: true,
  th1_warn_minutes: 60,
  th2_enabled: true,
  th3_enabled: true,
  th4_enabled: true,
  th4_bt_hours: 24,
  th4_tk_hours: 72,
  th4_send_as_image: true,
  th4_send_on_first_update: true,
  th4_interval_enabled: false,
  th4_interval_minutes: 120,
  th4_daily_enabled: true,
  th4_daily_times: ['17:15'],
  th4_daily_time: '17:15',
  th5_enabled: true,
  th5_bt_hours: 12,
  th5_tk_hours: 24,
  th5_daily_times: ['09:00', '14:00', '17:00'],
  th5_auto_pull_before_send: true,
  sla_minutes: 120,
  sla_warn_remaining_minutes: 30,
  overdue_repeat_minutes: 60,
  stale_data_minutes: 120,
  max_cases_per_message: 15,
  auto_on_import: false,
  schedule_enabled: false,
  schedule_interval_minutes: 15,
  dry_run_mode: true,
}

function fmtShortTime(iso?: string | null): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString('vi-VN', {
      hour12: false,
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

function fmtAge(minutes?: number | null): string {
  if (minutes === null || minutes === undefined) return '—'
  if (minutes < 60) return `${minutes} phút trước`
  if (minutes < 24 * 60) {
    const h = Math.floor(minutes / 60)
    const m = minutes % 60
    return m > 0 ? `${h}h${String(m).padStart(2, '0')}p trước` : `${h} giờ trước`
  }
  const d = Math.floor(minutes / (24 * 60))
  return `${d} ngày trước`
}

function getStageBadge(stage: TonClassifiedCase['stage']) {
  if (stage === 'overdue') {
    return {
      label: 'Quá hẹn',
      cls: 'border-red-500/40 bg-red-500/15 text-red-700 dark:text-red-300',
    }
  }
  if (stage === 'warn') {
    return {
      label: 'Sắp quá hẹn',
      cls: 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300',
    }
  }
  if (stage === 'on_time') {
    return {
      label: 'Đúng hẹn (<120p)',
      cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
    }
  }
  if (stage === 'upcoming') {
    return {
      label: 'Chưa tới giờ nhắc',
      cls: 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300',
    }
  }
  return {
    label: 'Bỏ qua',
    cls: 'border-border bg-muted text-muted-foreground',
  }
}

function getCaseTypeBadge(caseType: TonClassifiedCase['case_type'], isTh4b?: boolean) {
  if (caseType === 'TH1') {
    return {
      label: isTh4b ? 'TH 1 (Hẹn Đỏ*)' : 'TH 1 · Hẹn Đỏ',
      cls: 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300',
    }
  }
  if (caseType === 'TH2') {
    return {
      label: 'TH 2 · Trống 4 cột',
      cls: 'border-orange-500/40 bg-orange-500/15 text-orange-700 dark:text-orange-300',
    }
  }
  if (caseType === 'TH3') {
    return {
      label: 'TH 3 · SLA 120p',
      cls: 'border-indigo-500/40 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300',
    }
  }
  return {
    label: 'TH 4a · Không nhắc',
    cls: 'border-border bg-muted text-muted-foreground',
  }
}

export const ZaloTonBaoTriTab: React.FC<ZaloTonBaoTriTabProps> = ({
  liveEnabled,
  sidecarDown,
  defaultGroupId,
  defaultGroupName,
  groups,
  onLoadGroups,
  onSent,
}) => {
  const [statusData, setStatusData] = useState<TonAlertStatusResponse | null>(null)
  const [cfg, setCfg] = useState<TonAlertConfig>(DEFAULT_TON_CONFIG)
  const [savedSnapshot, setSavedSnapshot] = useState<string>('')
  const [options, setOptions] = useState<TonOptionsResponse | null>(null)
  const [groupMembersInfo, setGroupMembersInfo] = useState<TonGroupMembersResponse | null>(null)

  const [loadingInit, setLoadingInit] = useState(true)
  const [loadingOptions, setLoadingOptions] = useState(false)
  const [loadingMembers, setLoadingMembers] = useState(false)
  const [savingCfg, setSavingCfg] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [sending, setSending] = useState(false)
  const [resettingState, setResettingState] = useState(false)

  const [ignoreDedupPreview, setIgnoreDedupPreview] = useState(true)
  const [preview, setPreview] = useState<TonPreviewResponse | null>(null)
  const [resultTab, setResultTab] = useState<'messages' | 'cases' | 'th4'>('messages')
  const [caseTypeFilter, setCaseTypeFilter] = useState<'ALL' | 'TH1' | 'TH2' | 'TH3' | 'IGNORED'>('ALL')
  const [stageFilter, setStageFilter] = useState<'ALL' | 'overdue' | 'warn' | 'on_time' | 'upcoming'>('ALL')
  const [caseSearch, setCaseSearch] = useState('')
  const [blockSearch, setBlockSearch] = useState('')
  const [showBlockPicker, setShowBlockPicker] = useState(true)

  const [confirmOpen, setConfirmOpen] = useState(false)
  const [confirmMode, setConfirmMode] = useState<'th13' | 'th4' | 'th5'>('th13')
  const [confirmIgnoreDedup, setConfirmIgnoreDedup] = useState(false)
  const [newTh4Time, setNewTh4Time] = useState('17:15')
  const [newTh5Time, setNewTh5Time] = useState('09:00')
  const [th4ZoomOpen, setTh4ZoomOpen] = useState(false)

  const handleDownloadTh4Png = useCallback(() => {
    const dataUrl = preview?.th4?.imagePreview?.imageDataUrl
    if (!dataUrl) return
    const link = document.createElement('a')
    link.href = dataUrl
    link.download = `th4_ton_qua_han_${cfg.branch || 'SG01'}.png`
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }, [preview?.th4?.imagePreview?.imageDataUrl, cfg.branch])

  const handleAddTh4Time = () => {
    const clean = newTh4Time.trim()
    const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(clean)
    if (!m) {
      toast.error('Định dạng giờ không hợp lệ (HH:MM).')
      return
    }
    const norm = `${String(Number(m[1])).padStart(2, '0')}:${String(Number(m[2])).padStart(2, '0')}`
    setCfg((prev) => {
      const cur = prev.th4_daily_times || []
      if (cur.includes(norm)) {
        toast.info(`Mốc giờ ${norm} đã có trong danh sách.`)
        return prev
      }
      if (cur.length >= 12) {
        toast.error('Tối đa 12 mốc giờ trong ngày.')
        return prev
      }
      const next = [...cur, norm].sort()
      return {
        ...prev,
        th4_daily_enabled: true,
        th4_daily_times: next,
        th4_daily_time: next[0] || '',
      }
    })
  }

  const handleRemoveTh4Time = (t: string) => {
    setCfg((prev) => {
      const next = (prev.th4_daily_times || []).filter((x) => x !== t)
      return {
        ...prev,
        th4_daily_times: next,
        th4_daily_time: prev.th4_daily_enabled && next.length > 0 ? next[0] : '',
      }
    })
  }

  const handleAddTh5Time = () => {
    const clean = newTh5Time.trim()
    const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(clean)
    if (!m) {
      toast.error('Định dạng giờ không hợp lệ (HH:MM).')
      return
    }
    const norm = `${String(Number(m[1])).padStart(2, '0')}:${String(Number(m[2])).padStart(2, '0')}`
    setCfg((prev) => {
      const cur = prev.th5_daily_times || []
      if (cur.includes(norm)) {
        toast.info(`Mốc giờ ${norm} đã có trong danh sách TH 5.`)
        return prev
      }
      if (cur.length >= 12) {
        toast.error('Tối đa 12 mốc giờ trong ngày.')
        return prev
      }
      return {
        ...prev,
        th5_enabled: true,
        th5_daily_times: [...cur, norm].sort(),
      }
    })
  }

  const handleRemoveTh5Time = (t: string) => {
    setCfg((prev) => ({
      ...prev,
      th5_daily_times: (prev.th5_daily_times || []).filter((x) => x !== t),
    }))
  }

  const isDirty = useMemo(() => {
    if (!savedSnapshot) return false
    return JSON.stringify(cfg) !== savedSnapshot
  }, [cfg, savedSnapshot])

  const loadGroupMembers = useCallback(async (gid: string, refresh = false) => {
    setLoadingMembers(true)
    const res = await zaloAlertApi.getTonGroupMembers(gid || undefined, refresh)
    setLoadingMembers(false)
    if (res.ok) {
      setGroupMembersInfo(res)
      if (refresh) {
        if (res.syncError) {
          toast.warning(res.syncError)
        } else {
          toast.success(
            `Đã đồng bộ ${res.members?.length ?? 0} thành viên nhóm Zalo & ${res.sheetAccountsCount ?? 0} KTV từ Sheet`
          )
        }
      }
    } else if (refresh) {
      toast.error(res.error || 'Không tải được danh sách thành viên nhóm')
    }
  }, [])

  const loadOptions = useCallback(async (branch?: string) => {
    setLoadingOptions(true)
    const res = await zaloAlertApi.getTonOptions(branch)
    setLoadingOptions(false)
    if (res.ok) {
      setOptions(res)
    } else {
      toast.error(res.error || 'Không tải được bộ lọc Chi nhánh / Block từ Supabase')
    }
  }, [])

  const runPreview = useCallback(
    async (overrideCfg?: TonAlertConfig, ignoreDedupVal?: boolean) => {
      setPreviewing(true)
      const res = await zaloAlertApi.previewTonAlerts({
        config: overrideCfg ?? cfg,
        ignore_dedup: ignoreDedupVal ?? ignoreDedupPreview,
      })
      setPreviewing(false)
      if (res.ok) {
        setPreview(res)
      } else {
        toast.error(res.error || 'Quét thử Tồn Bảo Trì thất bại')
      }
    },
    [cfg, ignoreDedupPreview]
  )

  useEffect(() => {
    let active = true
    const init = async () => {
      setLoadingInit(true)
      const cfgRes = await zaloAlertApi.getTonConfig()
      if (!active) return
      const loadedCfg = cfgRes.ok && cfgRes.config ? { ...DEFAULT_TON_CONFIG, ...cfgRes.config } : DEFAULT_TON_CONFIG
      setStatusData(cfgRes)
      setCfg(loadedCfg)
      setSavedSnapshot(JSON.stringify(loadedCfg))
      setLoadingInit(false)

      await Promise.all([
        loadOptions(loadedCfg.branch),
        loadGroupMembers(loadedCfg.group_id, false),
      ])
      if (!active) return
      await runPreview(loadedCfg, true)
    }
    void init()
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleBranchChange = async (newBranch: string) => {
    const nextCfg: TonAlertConfig = {
      ...cfg,
      branch: newBranch,
      partners: [],
      blocks: [],
    }
    setCfg(nextCfg)
    await loadOptions(newBranch)
    await runPreview(nextCfg, ignoreDedupPreview)
  }

  const handleGroupChange = async (newGroupId: string) => {
    const found = groups.find((g) => g.id === newGroupId)
    const nextCfg: TonAlertConfig = {
      ...cfg,
      group_id: newGroupId,
      group_name: newGroupId ? found?.name || '' : '',
      fallback_zalo_id: '',
      fallback_zalo_name: '',
    }
    setCfg(nextCfg)
    await loadGroupMembers(newGroupId, false)
  }

  const handleFallbackChange = (uid: string) => {
    const mem = (groupMembersInfo?.members || []).find((m) => m.id === uid)
    setCfg((prev) => ({
      ...prev,
      fallback_zalo_id: uid,
      fallback_zalo_name: mem ? mem.displayName || mem.zaloName || '' : '',
    }))
  }

  const togglePartner = (name: string) => {
    const exists = cfg.partners.includes(name)
    const nextCfg: TonAlertConfig = {
      ...cfg,
      partners: exists ? cfg.partners.filter((x) => x !== name) : [...cfg.partners, name],
    }
    setCfg(nextCfg)
    void runPreview(nextCfg, ignoreDedupPreview)
  }

  const toggleBlock = (name: string) => {
    const exists = cfg.blocks.includes(name)
    const nextCfg: TonAlertConfig = {
      ...cfg,
      blocks: exists ? cfg.blocks.filter((x) => x !== name) : [...cfg.blocks, name],
    }
    setCfg(nextCfg)
    void runPreview(nextCfg, ignoreDedupPreview)
  }

  const handleSaveConfig = async () => {
    setSavingCfg(true)
    const res = await zaloAlertApi.saveTonConfig(cfg)
    setSavingCfg(false)
    if (res.ok && res.config) {
      const saved = { ...DEFAULT_TON_CONFIG, ...res.config }
      setStatusData(res)
      setCfg(saved)
      setSavedSnapshot(JSON.stringify(saved))
      toast.success('Đã lưu cấu hình cảnh báo Tồn Bảo Trì')
      await runPreview(saved, ignoreDedupPreview)
    } else {
      toast.error(res.error || 'Lưu cấu hình thất bại')
    }
  }

  const handleResetState = async () => {
    setResettingState(true)
    const res = await zaloAlertApi.resetTonState()
    setResettingState(false)
    if (res.ok) {
      toast.success(`Đã xóa ${res.cleared ?? 0} bản ghi nhớ chống trùng`)
      const st = await zaloAlertApi.getTonConfig()
      if (st.ok) setStatusData(st)
      await runPreview(cfg, ignoreDedupPreview)
    } else {
      toast.error(res.error || 'Không xóa được trạng thái chống trùng')
    }
  }

  const openSendDialog = async (mode: 'th13' | 'th4' | 'th5' = 'th13') => {
    setConfirmMode(mode)
    setConfirmIgnoreDedup(false)
    if (mode !== 'th5') {
      // Quét lại bản thực (tôn trọng chống trùng) để người dùng thấy chính xác số tin sẽ gửi
      await runPreview(cfg, false)
      setIgnoreDedupPreview(false)
    }
    setConfirmOpen(true)
  }

  const handleConfirmSend = async () => {
    setSending(true)
    if (confirmMode === 'th5') {
      const res = await zaloAlertApi.sendTonTh5Alerts({
        confirm_send: true,
        dry_run: false,
        pull_data: cfg.th5_auto_pull_before_send,
        config: cfg,
      })
      setSending(false)
      setConfirmOpen(false)
      if (res.ok) {
        if ((res.sent ?? 0) > 0) {
          toast.success(
            `Đã gửi thành công ${res.sent} ảnh/tin nhắc sớm TH 5 (BT ≥${cfg.th5_bt_hours}H & TK ≥${cfg.th5_tk_hours}H) lên nhóm Zalo!`
          )
        } else {
          toast.info(res.message || `Không có ca Tồn BT ≥${cfg.th5_bt_hours}H / TK ≥${cfg.th5_tk_hours}H cần gửi.`)
        }
        const st = await zaloAlertApi.getTonConfig()
        if (st.ok) setStatusData(st)
        onSent()
      } else {
        toast.error(res.error || 'Gửi cảnh báo nhắc sớm TH 5 lên Zalo thất bại')
      }
      return
    }
    if (confirmMode === 'th4') {
      const res = await zaloAlertApi.sendTonTh4Alerts({
        confirm_send: true,
        dry_run: false,
        config: cfg,
      })
      setSending(false)
      setConfirmOpen(false)
      if (res.ok) {
        if (res.th4) {
          setPreview((prev) => (prev ? { ...prev, th4: res.th4 } : prev))
        }
        if ((res.sent ?? 0) > 0) {
          const unit = res.sendMode === 'image' || cfg.th4_send_as_image ? 'ảnh bảng Tồn' : 'tin'
          toast.success(
            `Đã gửi thành công ${res.sent} ${unit} TH 4 (BT >${cfg.th4_bt_hours}H & TK >${cfg.th4_tk_hours}H) lên nhóm Zalo!`
          )
        } else {
          toast.info(res.message || 'Không có ca Tồn BT >24H / TK >72H cần gửi.')
        }
        const st = await zaloAlertApi.getTonConfig()
        if (st.ok) setStatusData(st)
        onSent()
      } else {
        toast.error(res.error || 'Gửi cảnh báo TH 4 lên Zalo thất bại')
      }
      return
    }

    const res = await zaloAlertApi.sendTonAlerts({
      confirm_send: true,
      ignore_dedup: confirmIgnoreDedup,
      config: cfg,
    })
    setSending(false)
    setConfirmOpen(false)
    if (res.ok) {
      setPreview(res)
      if ((res.sent ?? 0) > 0) {
        toast.success(`Đã gửi thành công ${res.sent} tin cảnh báo Tồn Bảo Trì lên nhóm Zalo!`)
      } else {
        toast.info(res.message || 'Không có ca mới cần gửi ở lượt này.')
      }
      const st = await zaloAlertApi.getTonConfig()
      if (st.ok) setStatusData(st)
      onSent()
    } else {
      toast.error(res.error || 'Gửi cảnh báo Zalo thất bại')
    }
  }

  const selectedBranchOpt = useMemo(
    () => (options?.branches || []).find((b) => b.name.toLowerCase() === cfg.branch.toLowerCase()),
    [options, cfg.branch]
  )

  const filteredBlocks = useMemo(() => {
    const list = options?.blocks || []
    const q = blockSearch.trim().toLowerCase()
    if (!q) return list
    return list.filter((b) => b.name.toLowerCase().includes(q))
  }, [options, blockSearch])

  const filteredCases = useMemo(() => {
    const list = preview?.cases || []
    const q = caseSearch.trim().toLowerCase()
    return list.filter((c) => {
      if (caseTypeFilter !== 'ALL' && c.case_type !== caseTypeFilter) return false
      if (stageFilter !== 'ALL' && c.stage !== stageFilter) return false
      if (q) {
        const hay = `${c.so_hd} ${c.staff_display_name || ''} ${c.nhan_su} ${c.block} ${c.nguon_tao} ${c.mention?.displayName || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [preview, caseTypeFilter, stageFilter, caseSearch])

  const membersList: ZaloMemberItem[] = groupMembersInfo?.members || []
  const effectiveGroupLabel =
    cfg.group_id
      ? cfg.group_name || groupMembersInfo?.groupName || cfg.group_id
      : defaultGroupName || defaultGroupId || 'Chưa chọn nhóm'

  const summary = preview?.summary
  const meta = preview?.meta

  if (loadingInit) {
    return (
      <div className="flex items-center justify-center rounded-xl border border-border bg-card p-8 text-xs text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        Đang tải cấu hình Tồn Bảo Trì (MYBAE)...
      </div>
    )
  }

  return (
    <div className="space-y-3">
      {/* KHỐI 1: BỘ LỌC ĐA CHI NHÁNH & NHÓM ZALO NHẬN */}
      <section className="space-y-3 rounded-xl border border-border bg-card p-3.5 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-bold text-foreground">
              <Database className="h-4 w-4 text-primary" />
              Cảnh báo Tồn Bảo Trì (MYBAE → Supabase → Zalo)
            </h3>
            <p className="text-xs text-muted-foreground">
              Chọn đúng <strong>Chi nhánh</strong>, <strong>Đối tác / Block</strong> và <strong>Nhóm Zalo nhận</strong> — dùng được cho nhiều chi nhánh mà không cần sửa code.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {isDirty && (
              <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-[11px] text-amber-700 dark:text-amber-300">
                Có thay đổi chưa lưu
              </Badge>
            )}
            <Button size="sm" onClick={() => void handleSaveConfig()} disabled={savingCfg} className="h-8 text-xs">
              {savingCfg ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Save className="mr-1.5 h-3.5 w-3.5" />}
              Lưu cấu hình
            </Button>
          </div>
        </div>

        {/* Hàng 1: Chi nhánh + Nhóm Zalo + Người dự phòng */}
        <div className="grid gap-3 md:grid-cols-3">
          {/* Chọn Chi nhánh */}
          <div className="space-y-1">
            <label className="flex items-center justify-between text-xs font-semibold text-foreground">
              <span className="inline-flex items-center gap-1">
                <Building2 className="h-3.5 w-3.5 text-primary" />
                Chi nhánh dữ liệu (bắt buộc)
              </span>
              <button
                type="button"
                onClick={() => void loadOptions(cfg.branch)}
                className="text-[11px] font-normal text-primary hover:underline"
                disabled={loadingOptions}
              >
                {loadingOptions ? 'Đang tải...' : 'Tải lại'}
              </button>
            </label>
            <select
              value={cfg.branch}
              onChange={(e) => void handleBranchChange(e.target.value)}
              className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
            >
              {(options?.branches || [{ name: cfg.branch, count: 0, latestUpdatedAt: null, ageMinutes: null, isStale: false }]).map((b) => (
                <option key={b.name} value={b.name}>
                  {b.name} — {b.count} ca
                  {b.latestUpdatedAt ? ` (${fmtShortTime(b.latestUpdatedAt)})` : ' (chưa có data)'}
                  {b.isStale ? ' ⚠ Cũ' : ''}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-muted-foreground">
              {selectedBranchOpt?.latestUpdatedAt
                ? `Đổ gần nhất: ${fmtShortTime(selectedBranchOpt.latestUpdatedAt)} (${fmtAge(selectedBranchOpt.ageMinutes)})`
                : 'Chọn chi nhánh đang được QA/QS đổ dữ liệu mỗi 30 phút.'}
            </p>
          </div>

          {/* Chọn Nhóm Zalo nhận cảnh báo */}
          <div className="space-y-1">
            <label className="flex items-center justify-between text-xs font-semibold text-foreground">
              <span className="inline-flex items-center gap-1">
                <Users className="h-3.5 w-3.5 text-sky-600" />
                Nhóm Zalo nhận Tồn Bảo Trì
              </span>
              <button
                type="button"
                onClick={() => {
                  onLoadGroups()
                  void loadGroupMembers(cfg.group_id, true)
                }}
                className="text-[11px] font-normal text-primary hover:underline"
                disabled={loadingMembers || sidecarDown}
              >
                {loadingMembers ? 'Đang đồng bộ...' : 'Tải nhóm & thành viên'}
              </button>
            </label>
            <select
              value={cfg.group_id}
              onChange={(e) => void handleGroupChange(e.target.value)}
              className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
            >
              <option value="">
                Dùng chung nhóm Zalo hiện tại ({defaultGroupName || defaultGroupId || 'Chưa chọn'})
              </option>
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.name || g.id}
                </option>
              ))}
              {cfg.group_id && !groups.some((g) => g.id === cfg.group_id) && (
                <option value={cfg.group_id}>{cfg.group_name || cfg.group_id}</option>
              )}
            </select>
            <p className="text-[11px] text-muted-foreground">
              Nhóm nhận: <strong className="text-foreground">{effectiveGroupLabel}</strong> ·{' '}
              {membersList.length} thành viên · Sheet KTV:{' '}
              <strong className="text-foreground">
                {groupMembersInfo?.sheetAccountsCount ?? meta?.sheetAccountsCount ?? 0}
              </strong>{' '}
              account.
            </p>
          </div>

          {/* Chọn Người nhận dự phòng (Fallback) */}
          <div className="space-y-1">
            <label className="text-xs font-semibold text-foreground">
              Người nhận dự phòng (khi không khớp tên KTV)
            </label>
            <select
              value={cfg.fallback_zalo_id}
              onChange={(e) => handleFallbackChange(e.target.value)}
              className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
            >
              <option value="">
                Mặc định hệ thống ({groupMembersInfo?.fallbackName || 'Phong Nguyễn'})
              </option>
              {membersList.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.displayName || m.zaloName || m.id}
                </option>
              ))}
            </select>
            <p className="text-[11px] text-muted-foreground">
              Chi nhánh khác triển khai tự chọn Trưởng nhóm/Quản lý của chi nhánh mình tại đây.
            </p>
          </div>
        </div>

        {/* Cảnh báo dữ liệu chi nhánh bị cũ */}
        {(selectedBranchOpt?.isStale || meta?.isStale) && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <strong>Dữ liệu chi nhánh {cfg.branch} đã cũ</strong> (cập nhật gần nhất:{' '}
              {fmtShortTime(meta?.latestUpdatedAt || selectedBranchOpt?.latestUpdatedAt)} —{' '}
              {fmtAge(meta?.dataAgeMinutes ?? selectedBranchOpt?.ageMinutes)}). Chế độ gửi tự động sẽ{' '}
              <strong>tạm bỏ qua</strong> cho tới khi QA/QS đổ đợt dữ liệu mới để tránh gửi cảnh báo nhầm.
            </div>
          </div>
        )}

        {/* Hàng 2: Lọc Đối tác, Block & công tắc Chỉ KTV trong nhóm Zalo */}
        <div className="grid gap-3 rounded-lg border border-border bg-muted/20 p-3 md:grid-cols-2">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-foreground">
                <Filter className="h-3.5 w-3.5 text-primary" />
                Lọc Đối tác &amp; Block ({cfg.branch})
              </span>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-6 px-2 text-[11px]"
                  onClick={() => setShowBlockPicker((v) => !v)}
                >
                  {showBlockPicker ? 'Thu gọn Block' : `Chọn Block (${cfg.blocks.length === 0 ? 'Tất cả' : cfg.blocks.length})`}
                </Button>
                {(cfg.partners.length > 0 || cfg.blocks.length > 0) && (
                  <button
                    type="button"
                    className="text-[11px] text-muted-foreground hover:text-foreground hover:underline"
                    onClick={() => {
                      const nextCfg = { ...cfg, partners: [], blocks: [] }
                      setCfg(nextCfg)
                      void runPreview(nextCfg, ignoreDedupPreview)
                    }}
                  >
                    Bỏ lọc
                  </button>
                )}
              </div>
            </div>

            {cfg.blocks.length === 0 && (
              <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
                ⚠ <strong>Chưa chọn Block nào</strong> — hiện đang lấy <strong>toàn bộ chi nhánh ({cfg.branch})</strong>. Hãy tick chọn đúng các Block của team bạn trước khi gửi Zalo.
              </div>
            )}

            {/* Đối tác chips */}
            {(options?.partners || []).length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-muted-foreground">Đối tác:</span>
                <button
                  type="button"
                  onClick={() => {
                    const nextCfg = { ...cfg, partners: [] }
                    setCfg(nextCfg)
                    void runPreview(nextCfg, ignoreDedupPreview)
                  }}
                  className={cn(
                    'rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors',
                    cfg.partners.length === 0
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-border bg-card text-muted-foreground hover:bg-muted'
                  )}
                >
                  Tất cả
                </button>
                {(options?.partners || []).map((pt) => {
                  const active = cfg.partners.includes(pt.name)
                  return (
                    <button
                      key={pt.name}
                      type="button"
                      onClick={() => togglePartner(pt.name)}
                      className={cn(
                        'rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors',
                        active
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border bg-card text-muted-foreground hover:bg-muted'
                      )}
                    >
                      {pt.name} ({pt.count})
                    </button>
                  )
                })}
              </div>
            )}

            {/* Selected Block summary chips */}
            {cfg.blocks.length > 0 && !showBlockPicker && (
              <div className="flex flex-wrap gap-1">
                {cfg.blocks.slice(0, 8).map((bk) => (
                  <Badge
                    key={bk}
                    variant="secondary"
                    className="cursor-pointer text-[10.5px]"
                    onClick={() => toggleBlock(bk)}
                  >
                    {bk} ×
                  </Badge>
                ))}
                {cfg.blocks.length > 8 && (
                  <Badge variant="outline" className="text-[10.5px]">
                    +{cfg.blocks.length - 8} Block khác
                  </Badge>
                )}
              </div>
            )}

            {/* Block multi-select picker */}
            {showBlockPicker && (
              <div className="space-y-2 rounded-md border border-border bg-background p-2">
                <div className="flex items-center gap-1.5">
                  <Input
                    value={blockSearch}
                    onChange={(e) => setBlockSearch(e.target.value)}
                    placeholder="Tìm tên Block..."
                    className="h-7 text-xs"
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2 text-[11px]"
                    onClick={() => {
                      const nextCfg = { ...cfg, blocks: [] }
                      setCfg(nextCfg)
                      void runPreview(nextCfg, ignoreDedupPreview)
                    }}
                  >
                    Tất cả
                  </Button>
                </div>
                <div className="flex max-h-36 flex-wrap gap-1 overflow-y-auto">
                  {filteredBlocks.map((bk) => {
                    const active = cfg.blocks.includes(bk.name)
                    return (
                      <button
                        key={bk.name}
                        type="button"
                        onClick={() => toggleBlock(bk.name)}
                        className={cn(
                          'rounded border px-1.5 py-0.5 text-[11px] transition-colors',
                          active
                            ? 'border-primary bg-primary/15 font-semibold text-primary'
                            : 'border-border bg-card text-muted-foreground hover:bg-muted'
                        )}
                      >
                        {bk.name} ({bk.count})
                      </button>
                    )
                  })}
                  {filteredBlocks.length === 0 && (
                    <span className="text-[11px] text-muted-foreground">Không có Block phù hợp.</span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Công tắc lọc theo thành viên nhóm Zalo */}
          <div className="flex flex-col justify-between gap-2">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-background p-2.5">
              <input
                type="checkbox"
                checked={cfg.only_group_members}
                onChange={(e) => {
                  const nextCfg = { ...cfg, only_group_members: e.target.checked }
                  setCfg(nextCfg)
                  void runPreview(nextCfg, ignoreDedupPreview)
                }}
                className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
              />
              <div className="space-y-0.5">
                <span className="block text-xs font-semibold text-foreground">
                  Chỉ lấy ca của KTV thuộc nhóm Zalo (+ giữ ca chưa phân công trong Block đã chọn)
                </span>
                <span className="block text-[11px] text-muted-foreground">
                  <strong>Đã phân công (cột S có giá trị):</strong> đối chiếu Sheet <code>ID_ZALO</code> &amp; {membersList.length} thành viên nhóm <strong>{effectiveGroupLabel}</strong> để tag đúng KTV.{' '}
                  <strong>Chưa phân công (cột S trống)</strong> trong Block đã chọn: luôn giữ lại &amp; tag người dự phòng.
                </span>
              </div>
            </label>
            {cfg.only_group_members && membersList.length === 0 && (
              <p className="text-[11px] text-amber-700 dark:text-amber-300">
                ⚠ Nhóm nhận chưa đồng bộ thành viên — bấm <strong>“Tải nhóm &amp; thành viên”</strong> ở trên để lọc chính xác.
              </p>
            )}
          </div>
        </div>

        {/* Hàng 3: Quy tắc SLA (TH1 / TH2 / TH3) & Lịch tự động */}
        <div className="grid gap-3 lg:grid-cols-2">
          {/* Quy tắc nghiệp vụ */}
          <div className="space-y-2 rounded-lg border border-border bg-background p-3">
            <p className="text-xs font-bold text-foreground">Quy tắc 4 trường hợp cảnh báo (đã chốt)</p>
            <div className="grid gap-2 text-xs">
              <label className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/70 px-2.5 py-1.5">
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={cfg.th1_enabled}
                    onChange={(e) => setCfg((p) => ({ ...p, th1_enabled: e.target.checked }))}
                    className="h-3.5 w-3.5 accent-primary"
                  />
                  <span>
                    <strong className="text-red-700 dark:text-red-400">TH 1 (Hẹn Đỏ):</strong> Có Ngày + Múi hẹn đỏ (gồm cả ca trống Hẹn Xanh) · tính theo <strong>giờ kết thúc múi</strong>
                  </span>
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                  Nhắc trước
                  <Input
                    type="number"
                    min={5}
                    max={720}
                    value={cfg.th1_warn_minutes}
                    onChange={(e) => setCfg((p) => ({ ...p, th1_warn_minutes: Number(e.target.value) || 60 }))}
                    className="h-6 w-16 px-1.5 text-center text-xs"
                  />
                  phút
                </span>
              </label>

              <label className="flex items-center gap-2 rounded border border-border/70 px-2.5 py-1.5">
                <input
                  type="checkbox"
                  checked={cfg.th2_enabled}
                  onChange={(e) => setCfg((p) => ({ ...p, th2_enabled: e.target.checked }))}
                  className="h-3.5 w-3.5 accent-primary"
                />
                <span>
                  <strong className="text-orange-700 dark:text-orange-400">TH 2 (Trống 4 cột hẹn):</strong> Cảnh báo ngay từng HĐ · SLA <strong>{cfg.sla_minutes}p</strong> từ Thời gian tạo (báo còn bao lâu quá hẹn)
                </span>
              </label>

              <label className="flex items-center gap-2 rounded border border-border/70 px-2.5 py-1.5">
                <input
                  type="checkbox"
                  checked={cfg.th3_enabled}
                  onChange={(e) => setCfg((p) => ({ ...p, th3_enabled: e.target.checked }))}
                  className="h-3.5 w-3.5 accent-primary"
                />
                <span>
                  <strong className="text-indigo-700 dark:text-indigo-400">TH 3 (Hẹn Xanh + 3 nguồn):</strong> HiFPT / Auto CL nhánh 2 / CPELAB · <strong>Số lần hẹn = 0 hoặc 1</strong> (cột O, bỏ qua &gt;1) · SLA <strong>{cfg.sla_minutes}p</strong> từ Thời gian tạo (gom tin)
                </span>
              </label>

              <div className="space-y-2 rounded border border-rose-500/35 bg-rose-500/5 px-2.5 py-2">
                <label className="flex cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={cfg.th4_enabled}
                    onChange={(e) => setCfg((p) => ({ ...p, th4_enabled: e.target.checked }))}
                    className="h-3.5 w-3.5 accent-rose-600"
                  />
                  <span>
                    <strong className="text-rose-700 dark:text-rose-400">
                      TH 4 (Tồn BT &gt;{cfg.th4_bt_hours}H &amp; Tồn TK &gt;{cfg.th4_tk_hours}H):
                    </strong>{' '}
                    Tổng hợp gom theo nhân sự xử lý (tag KTV 1 lần · bỏ qua nếu 0 ca)
                  </span>
                </label>

                {/* Lịch linh hoạt & hình thức gửi cho TH 4 */}
                <div className={cn('space-y-2 pl-5 text-[11px]', !cfg.th4_enabled && 'opacity-55')}>
                  {/* Tùy chọn hình thức gửi ảnh bảng Tồn */}
                  <div className="flex flex-wrap items-center gap-2 rounded border border-rose-500/25 bg-background/80 px-2 py-1">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 font-semibold text-rose-700 dark:text-rose-300">
                      <input
                        type="checkbox"
                        checked={cfg.th4_send_as_image}
                        onChange={(e) => {
                          const nextCfg = { ...cfg, th4_send_as_image: e.target.checked }
                          setCfg(nextCfg)
                          void runPreview(nextCfg, ignoreDedupPreview)
                        }}
                        className="h-3.5 w-3.5 accent-rose-600"
                      />
                      <ImageIcon className="h-3.5 w-3.5" />
                      <span>Gửi dạng ảnh bảng Tồn (bỏ cột Xem Chi Tiết · kèm caption @tag KTV)</span>
                    </label>
                  </div>

                  {/* Tùy chọn 1: Sau lần update đầu ngày */}
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-foreground">
                      <input
                        type="checkbox"
                        checked={cfg.th4_send_on_first_update}
                        onChange={(e) => setCfg((p) => ({ ...p, th4_send_on_first_update: e.target.checked }))}
                        className="h-3.5 w-3.5 accent-rose-600"
                      />
                      <span>Sau lần update đầu ngày</span>
                    </label>
                    <span className="text-[10.5px] text-muted-foreground">
                      (
                      {statusData?.th4State?.first_update_sent_at
                        ? `Đã gửi ${fmtShortTime(statusData.th4State.first_update_sent_at)}`
                        : 'Chưa gửi hôm nay'}
                      )
                    </span>
                  </div>

                  {/* Tùy chọn 2: Lịch định kỳ theo chu kỳ N phút (không cố định giờ) */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-foreground">
                      <input
                        type="checkbox"
                        checked={cfg.th4_interval_enabled}
                        onChange={(e) => setCfg((p) => ({ ...p, th4_interval_enabled: e.target.checked }))}
                        className="h-3.5 w-3.5 accent-rose-600"
                      />
                      <span>Định kỳ mỗi</span>
                    </label>
                    <Input
                      type="number"
                      min={15}
                      max={720}
                      step={15}
                      value={cfg.th4_interval_minutes}
                      onChange={(e) =>
                        setCfg((p) => ({
                          ...p,
                          th4_interval_minutes: Math.max(15, Math.min(720, Number(e.target.value) || 120)),
                        }))
                      }
                      className="h-6 w-16 px-1.5 text-center text-xs font-semibold"
                    />
                    <span className="text-muted-foreground">phút</span>
                    <div className="flex flex-wrap items-center gap-1">
                      {[
                        { m: 30, label: '30p' },
                        { m: 60, label: '1h' },
                        { m: 120, label: '2h' },
                        { m: 180, label: '3h' },
                      ].map((preset) => (
                        <button
                          key={preset.m}
                          type="button"
                          onClick={() =>
                            setCfg((p) => ({
                              ...p,
                              th4_interval_enabled: true,
                              th4_interval_minutes: preset.m,
                            }))
                          }
                          className={cn(
                            'rounded border px-1.5 py-0.5 text-[10.5px] font-semibold transition-colors',
                            cfg.th4_interval_enabled && cfg.th4_interval_minutes === preset.m
                              ? 'border-rose-600 bg-rose-600 text-white'
                              : 'border-border bg-background text-muted-foreground hover:bg-muted'
                          )}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Tùy chọn 3: Nhiều mốc giờ tùy chỉnh trong ngày */}
                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-foreground">
                        <input
                          type="checkbox"
                          checked={cfg.th4_daily_enabled}
                          onChange={(e) => {
                            const checked = e.target.checked
                            setCfg((p) => ({
                              ...p,
                              th4_daily_enabled: checked,
                              th4_daily_time: checked && (p.th4_daily_times || []).length > 0 ? p.th4_daily_times[0] : '',
                            }))
                          }}
                          className="h-3.5 w-3.5 accent-rose-600"
                        />
                        <span>Theo mốc giờ trong ngày:</span>
                      </label>
                      <Input
                        type="time"
                        value={newTh4Time}
                        onChange={(e) => setNewTh4Time(e.target.value)}
                        className="h-7 w-32 px-2 text-xs font-semibold"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={handleAddTh4Time}
                        className="h-7 gap-1 px-2 text-[11px] font-semibold"
                      >
                        <Plus className="h-3 w-3" />
                        Thêm mốc
                      </Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(cfg.th4_daily_times || []).map((t) => (
                        <span
                          key={t}
                          className={cn(
                            'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-bold',
                            cfg.th4_daily_enabled
                              ? 'border-rose-300 bg-rose-100/80 text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300'
                              : 'border-border bg-muted text-muted-foreground line-through'
                          )}
                        >
                          <Clock className="h-2.5 w-2.5" />
                          {t}
                          <button
                            type="button"
                            onClick={() => handleRemoveTh4Time(t)}
                            className="ml-0.5 rounded-full hover:text-destructive"
                            aria-label={`Xóa mốc ${t}`}
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </span>
                      ))}
                      {(cfg.th4_daily_times || []).length === 0 && (
                        <span className="text-[10.5px] italic text-muted-foreground">
                          Chưa đặt mốc giờ cố định nào.
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Trạng thái lịch chạy kế tiếp */}
                  <div className="flex flex-wrap items-center gap-2 border-t border-rose-500/20 pt-1 text-[10.5px] text-muted-foreground">
                    <span>
                      Kế tiếp:{' '}
                      <strong className="text-foreground">
                        {statusData?.th4_next_run_at || statusData?.th4_next_daily_at
                          ? `${fmtShortTime(statusData.th4_next_run_at || statusData.th4_next_daily_at)}${
                              statusData.th4_next_run_reason ? ` (${statusData.th4_next_run_reason})` : ''
                            }`
                          : cfg.th4_interval_enabled || (cfg.th4_daily_enabled && (cfg.th4_daily_times?.length || 0) > 0)
                            ? 'Bấm Lưu cấu hình để áp dụng'
                            : 'Đang tắt lịch định kỳ'}
                      </strong>
                    </span>
                    {statusData?.th4_last_run_at && (
                      <>
                        <span>·</span>
                        <span>
                          Chạy gần nhất:{' '}
                          <strong className="text-foreground">{fmtShortTime(statusData.th4_last_run_at)}</strong>
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>

              {/* TH 5: Nhắc sớm 3 mốc/ngày (09:00, 14:00, 17:00) cho BT >=12H & TK >=24H + Tự đổ data trước khi gửi */}
              <div className="space-y-2 rounded border border-amber-500/40 bg-amber-500/5 px-2.5 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex cursor-pointer items-center gap-2">
                    <input
                      type="checkbox"
                      checked={cfg.th5_enabled}
                      onChange={(e) => setCfg((p) => ({ ...p, th5_enabled: e.target.checked }))}
                      className="h-3.5 w-3.5 accent-amber-600"
                    />
                    <span>
                      <strong className="text-amber-700 dark:text-amber-400">
                        TH 5 · Nhắc sớm (Tồn BT ≥{cfg.th5_bt_hours}H &amp; Tồn TK ≥{cfg.th5_tk_hours}H):
                      </strong>{' '}
                      Nhắc 3 mốc/ngày theo giờ thực (09:00 · 14:00 · 17:00)
                    </span>
                  </label>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!liveEnabled || sidecarDown || sending}
                    onClick={() => void openSendDialog('th5')}
                    className="h-7 gap-1 border-amber-500/50 bg-amber-500/10 px-2.5 text-[11px] font-semibold text-amber-800 hover:bg-amber-500/20 dark:text-amber-300"
                  >
                    <Send className="h-3 w-3" />
                    Gửi TH 5 ngay
                  </Button>
                </div>

                <div className={cn('space-y-2 pl-5 text-[11px]', !cfg.th5_enabled && 'opacity-55')}>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="inline-flex items-center gap-1">
                      Bảo Trì ≥
                      <Input
                        type="number"
                        min={1}
                        max={240}
                        value={cfg.th5_bt_hours}
                        onChange={(e) =>
                          setCfg((p) => ({ ...p, th5_bt_hours: Math.max(1, Number(e.target.value) || 12) }))
                        }
                        className="h-6 w-14 px-1 text-center text-xs font-semibold"
                      />
                      H
                    </span>
                    <span className="inline-flex items-center gap-1">
                      Triển Khai ≥
                      <Input
                        type="number"
                        min={1}
                        max={240}
                        value={cfg.th5_tk_hours}
                        onChange={(e) =>
                          setCfg((p) => ({ ...p, th5_tk_hours: Math.max(1, Number(e.target.value) || 24) }))
                        }
                        className="h-6 w-14 px-1 text-center text-xs font-semibold"
                      />
                      H
                    </span>
                    <label className="inline-flex cursor-pointer items-center gap-1.5 font-medium text-foreground">
                      <input
                        type="checkbox"
                        checked={cfg.th5_auto_pull_before_send}
                        onChange={(e) => setCfg((p) => ({ ...p, th5_auto_pull_before_send: e.target.checked }))}
                        className="h-3.5 w-3.5 accent-amber-600"
                      />
                      <span>Tự đổ data Tồn BT &amp; TK mới nhất trước khi gửi</span>
                    </label>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-foreground">Các mốc giờ gửi trong ngày:</span>
                      <Input
                        type="time"
                        value={newTh5Time}
                        onChange={(e) => setNewTh5Time(e.target.value)}
                        className="h-7 w-32 px-2 text-xs font-semibold"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={handleAddTh5Time}
                        className="h-7 gap-1 px-2 text-[11px] font-semibold"
                      >
                        <Plus className="h-3 w-3" />
                        Thêm mốc
                      </Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(cfg.th5_daily_times || []).map((t) => (
                        <span
                          key={t}
                          className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-100/80 px-2 py-0.5 text-[11px] font-bold text-amber-900 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                        >
                          <Clock className="h-2.5 w-2.5" />
                          {t}
                          <button
                            type="button"
                            onClick={() => handleRemoveTh5Time(t)}
                            className="ml-0.5 rounded-full hover:text-destructive"
                            aria-label={`Xóa mốc TH5 ${t}`}
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </span>
                      ))}
                      {(cfg.th5_daily_times || []).length === 0 && (
                        <span className="text-[10.5px] italic text-muted-foreground">
                          Chưa đặt mốc giờ nào cho TH 5.
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                Nhắc mốc sắp quá hẹn ≤
                <Input
                  type="number"
                  min={5}
                  max={115}
                  value={cfg.sla_warn_remaining_minutes}
                  onChange={(e) => setCfg((p) => ({ ...p, sla_warn_remaining_minutes: Number(e.target.value) || 30 }))}
                  className="h-6 w-14 px-1 text-center text-xs"
                />
                p
              </span>
              <span className="inline-flex items-center gap-1">
                Nhắc lại quá hẹn mỗi
                <Input
                  type="number"
                  min={15}
                  max={720}
                  value={cfg.overdue_repeat_minutes}
                  onChange={(e) => setCfg((p) => ({ ...p, overdue_repeat_minutes: Number(e.target.value) || 60 }))}
                  className="h-6 w-14 px-1 text-center text-xs"
                />
                p
              </span>
              <span className="inline-flex items-center gap-1">
                Tối đa HĐ/tin gom:
                <Input
                  type="number"
                  min={5}
                  max={30}
                  value={cfg.max_cases_per_message}
                  onChange={(e) => setCfg((p) => ({ ...p, max_cases_per_message: Number(e.target.value) || 15 }))}
                  className="h-6 w-14 px-1 text-center text-xs"
                />
              </span>
            </div>
          </div>

          {/* Tự động hóa */}
          <div className="space-y-2 rounded-lg border border-border bg-background p-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold text-foreground">Tự động quét &amp; Chế độ an toàn</p>
              <Badge
                variant="outline"
                className={cn(
                  'text-[10.5px]',
                  !cfg.dry_run_mode && liveEnabled
                    ? 'border-amber-500/50 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                    : 'border-slate-400/40 bg-slate-500/10 text-slate-700 dark:text-slate-300'
                )}
              >
                {!cfg.dry_run_mode && liveEnabled ? 'Tự động: GỬI THẬT' : 'Tự động: CHỈ THỬ'}
              </Badge>
            </div>

            <div className="grid gap-2 text-xs">
              <label className="flex items-center gap-2 rounded border border-border/70 px-2.5 py-1.5">
                <input
                  type="checkbox"
                  checked={cfg.auto_on_import}
                  onChange={(e) => setCfg((p) => ({ ...p, auto_on_import: e.target.checked }))}
                  className="h-3.5 w-3.5 accent-primary"
                />
                <span>
                  Tự động quét ngay sau mỗi đợt <strong>QA/QS đổ data Tồn Bảo Trì (30p/lần)</strong> của chi nhánh{' '}
                  <strong>{cfg.branch}</strong>
                </span>
              </label>

              <label className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/70 px-2.5 py-1.5">
                <span className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={cfg.schedule_enabled}
                    onChange={(e) => setCfg((p) => ({ ...p, schedule_enabled: e.target.checked }))}
                    className="h-3.5 w-3.5 accent-primary"
                  />
                  <span>Quét nhắc lại định kỳ để bắt mốc ≤{cfg.sla_warn_remaining_minutes}p &amp; Quá hẹn</span>
                </span>
                <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                  Mỗi
                  <Input
                    type="number"
                    min={5}
                    max={120}
                    value={cfg.schedule_interval_minutes}
                    onChange={(e) => setCfg((p) => ({ ...p, schedule_interval_minutes: Number(e.target.value) || 15 }))}
                    className="h-6 w-14 px-1 text-center text-xs"
                  />
                  phút
                </span>
              </label>

              <label className="flex items-center gap-2 rounded border border-border/70 px-2.5 py-1.5">
                <input
                  type="checkbox"
                  checked={!cfg.dry_run_mode}
                  disabled={!liveEnabled}
                  onChange={(e) => setCfg((p) => ({ ...p, dry_run_mode: !e.target.checked }))}
                  className="h-3.5 w-3.5 accent-amber-600"
                />
                <span>
                  Cho phép <strong>chạy tự động GỬI THẬT lên nhóm Zalo</strong>{' '}
                  {!liveEnabled && <em className="text-muted-foreground">(đang khóa ZALO_LIVE_SEND=false)</em>}
                </span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-1 text-[11px] text-muted-foreground">
              <span>Đang nhớ chống trùng: <strong className="text-foreground">{statusData?.dedupTrackedCount ?? 0}</strong> ca</span>
              {statusData?.last_run_at && (
                <span>
                  Lần chạy gần nhất: <strong className="text-foreground">{fmtShortTime(statusData.last_run_at)}</strong> ({statusData.last_mode || '—'}, gửi {statusData.last_sent ?? 0} tin)
                </span>
              )}
              {statusData?.next_schedule_at && (
                <span>Kế tiếp: <strong className="text-foreground">{fmtShortTime(statusData.next_schedule_at)}</strong></span>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* KHỐI 2: THỐNG KÊ NHANH & NÚT QUÉT / GỬI */}
      <section className="space-y-3 rounded-xl border border-border bg-card p-3.5 shadow-xs">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
          <button
            type="button"
            onClick={() => {
              setCaseTypeFilter('TH1')
              setResultTab('cases')
            }}
            className={cn(
              'rounded-lg border p-2.5 text-left transition-colors hover:bg-muted/40',
              caseTypeFilter === 'TH1' ? 'border-red-500/60 bg-red-500/5' : 'border-border'
            )}
          >
            <div className="flex items-center justify-between text-[11px] font-semibold text-red-700 dark:text-red-400">
              <span>TH 1 · Hẹn Đỏ</span>
              <Badge variant="outline" className="h-4 border-red-500/30 px-1.5 text-[10px]">
                Cần báo: {summary?.th1.due ?? 0}
              </Badge>
            </div>
            <p className="mt-1 text-xl font-bold text-foreground">{summary?.th1.total ?? 0}</p>
            <p className="text-[11px] text-muted-foreground">
              Quá hẹn: <strong className="text-red-600">{summary?.th1.overdue ?? 0}</strong> · Sắp hạn:{' '}
              <strong className="text-amber-600">{summary?.th1.warn ?? 0}</strong> · Chưa tới: {summary?.th1.upcoming ?? 0}
            </p>
          </button>

          <button
            type="button"
            onClick={() => {
              setCaseTypeFilter('TH2')
              setResultTab('cases')
            }}
            className={cn(
              'rounded-lg border p-2.5 text-left transition-colors hover:bg-muted/40',
              caseTypeFilter === 'TH2' ? 'border-orange-500/60 bg-orange-500/5' : 'border-border'
            )}
          >
            <div className="flex items-center justify-between text-[11px] font-semibold text-orange-700 dark:text-orange-400">
              <span>TH 2 · Trống 4 cột (Báo ngay)</span>
              <Badge variant="outline" className="h-4 border-orange-500/30 px-1.5 text-[10px]">
                Cần báo: {summary?.th2.due ?? 0}
              </Badge>
            </div>
            <p className="mt-1 text-xl font-bold text-foreground">{summary?.th2.total ?? 0}</p>
            <p className="text-[11px] text-muted-foreground">
              Quá 120p: <strong className="text-red-600">{summary?.th2.overdue ?? 0}</strong> · Sắp quá:{' '}
              <strong className="text-amber-600">{summary?.th2.warn ?? 0}</strong> · Đúng hẹn:{' '}
              <strong className="text-emerald-600">{summary?.th2.on_time ?? 0}</strong>
            </p>
          </button>

          <button
            type="button"
            onClick={() => {
              setCaseTypeFilter('TH3')
              setResultTab('cases')
            }}
            className={cn(
              'rounded-lg border p-2.5 text-left transition-colors hover:bg-muted/40',
              caseTypeFilter === 'TH3' ? 'border-indigo-500/60 bg-indigo-500/5' : 'border-border'
            )}
          >
            <div className="flex items-center justify-between text-[11px] font-semibold text-indigo-700 dark:text-indigo-400">
              <span>TH 3 · Hẹn Xanh 3 nguồn</span>
              <Badge variant="outline" className="h-4 border-indigo-500/30 px-1.5 text-[10px]">
                Cần báo: {summary?.th3.due ?? 0}
              </Badge>
            </div>
            <p className="mt-1 text-xl font-bold text-foreground">{summary?.th3.total ?? 0}</p>
            <p className="text-[11px] text-muted-foreground">
              Quá 120p: <strong className="text-red-600">{summary?.th3.overdue ?? 0}</strong> · Sắp quá:{' '}
              <strong className="text-amber-600">{summary?.th3.warn ?? 0}</strong> · Đúng hẹn:{' '}
              <strong className="text-emerald-600">{summary?.th3.on_time ?? 0}</strong>
            </p>
          </button>

          <button
            type="button"
            onClick={() => {
              setResultTab('th4')
            }}
            className={cn(
              'rounded-lg border p-2.5 text-left transition-colors hover:bg-muted/40',
              resultTab === 'th4' ? 'border-rose-500/60 bg-rose-500/5' : 'border-border'
            )}
          >
            <div className="flex items-center justify-between text-[11px] font-semibold text-rose-700 dark:text-rose-400">
              <span>TH 4 · BT &gt;{cfg.th4_bt_hours}H &amp; TK &gt;{cfg.th4_tk_hours}H</span>
              <Badge variant="outline" className="h-4 border-rose-500/30 px-1.5 text-[10px]">
                {preview?.th4?.summary.staff_count ?? 0} KTV
              </Badge>
            </div>
            <p className="mt-1 text-xl font-bold text-foreground">{preview?.th4?.summary.total ?? 0}</p>
            <p className="text-[11px] text-muted-foreground">
              BT &gt;{cfg.th4_bt_hours}H: <strong className="text-red-600">{preview?.th4?.summary.bt_over_24h ?? 0}</strong> · TK &gt;{cfg.th4_tk_hours}H:{' '}
              <strong className="text-amber-600">{preview?.th4?.summary.tk_over_72h ?? 0}</strong>
            </p>
          </button>

          <button
            type="button"
            onClick={() => {
              setCaseTypeFilter('IGNORED')
              setResultTab('cases')
            }}
            className={cn(
              'rounded-lg border p-2.5 text-left transition-colors hover:bg-muted/40',
              caseTypeFilter === 'IGNORED' ? 'border-primary/60 bg-muted/40' : 'border-border'
            )}
          >
            <div className="flex items-center justify-between text-[11px] font-semibold text-muted-foreground">
              <span>TH 4a · Không nhắc</span>
              <span className="text-[10px]">Tổng {cfg.branch}: {summary?.totalInBranch ?? 0}</span>
            </div>
            <p className="mt-1 text-xl font-bold text-muted-foreground">{summary?.ignored ?? 0}</p>
            <p className="text-[11px] text-muted-foreground">
              Sau lọc phạm vi: <strong className="text-foreground">{summary?.afterScopeFilter ?? 0}</strong> ca
              {(summary?.excludedByGroupMembers ?? 0) > 0 && ` · Lọc nhóm: -${summary?.excludedByGroupMembers}`}
            </p>
          </button>
        </div>

        {/* Thanh nút thao tác */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => void runPreview(cfg, ignoreDedupPreview)}
              disabled={previewing}
              className="h-8 text-xs"
            >
              {previewing ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              )}
              Quét thử &amp; Xem trước
            </Button>

            <Button
              size="sm"
              onClick={() => void openSendDialog('th13')}
              disabled={sending || sidecarDown || !liveEnabled}
              className="h-8 bg-amber-600 text-xs text-white hover:bg-amber-700"
            >
              {sending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1.5 h-3.5 w-3.5" />}
              Gửi TH 1–3 lên Zalo
            </Button>

            <Button
              size="sm"
              onClick={() => void openSendDialog('th4')}
              disabled={sending || sidecarDown || !liveEnabled || (preview?.th4?.summary.total ?? 0) === 0}
              className="h-8 bg-rose-600 text-xs text-white hover:bg-rose-700"
            >
              {sending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1.5 h-3.5 w-3.5" />}
              Gửi TH 4 ngay ({preview?.th4?.summary.total ?? 0} ca)
            </Button>

            <Button
              size="sm"
              variant="ghost"
              onClick={() => void handleResetState()}
              disabled={resettingState || (statusData?.dedupTrackedCount ?? 0) === 0}
              className="h-8 text-xs text-muted-foreground"
            >
              {resettingState ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
              )}
              Xóa nhớ chống trùng
            </Button>
          </div>

          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={ignoreDedupPreview}
              onChange={(e) => {
                const val = e.target.checked
                setIgnoreDedupPreview(val)
                void runPreview(cfg, val)
              }}
              className="h-3.5 w-3.5 accent-primary"
            />
            <span>Xem toàn bộ ca đủ điều kiện (bỏ qua chống trùng khi xem thử)</span>
          </label>
        </div>
      </section>

      {/* KHỐI 3: KẾT QUẢ XEM TRƯỚC TIN ZALO & BẢNG CHI TIẾT CA TỒN */}
      <section className="space-y-3 rounded-xl border border-border bg-card p-3.5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setResultTab('messages')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-xs font-semibold transition-colors',
                resultTab === 'messages'
                  ? 'border-primary/40 bg-primary text-primary-foreground'
                  : 'border-border bg-card text-muted-foreground hover:bg-muted'
              )}
            >
              <Eye className="h-3.5 w-3.5" />
              Xem trước tin Zalo ({preview?.messages?.length ?? 0} tin · {summary?.totalDueCases ?? 0} ca)
            </button>
            <button
              type="button"
              onClick={() => setResultTab('cases')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-xs font-semibold transition-colors',
                resultTab === 'cases'
                  ? 'border-primary/40 bg-primary text-primary-foreground'
                  : 'border-border bg-card text-muted-foreground hover:bg-muted'
              )}
            >
              <ListChecks className="h-3.5 w-3.5" />
              Danh sách ca tồn ({preview?.cases?.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setResultTab('th4')}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-xs font-semibold transition-colors',
                resultTab === 'th4'
                  ? 'border-rose-500/40 bg-rose-600 text-white'
                  : 'border-border bg-card text-muted-foreground hover:bg-muted'
              )}
            >
              <BellRing className="h-3.5 w-3.5" />
              TH 4 · BT &gt;{cfg.th4_bt_hours}H &amp; TK &gt;{cfg.th4_tk_hours}H (
              {cfg.th4_send_as_image
                ? `${preview?.th4?.imagePreview?.pagesCount ?? preview?.th4?.summary.messages_count ?? 0} ảnh`
                : `${preview?.th4?.messages.length ?? 0} tin`}{' '}
              · {preview?.th4?.summary.total ?? 0} ca)
            </button>
          </div>

          {meta && (
            <span className="text-[11px] text-muted-foreground">
              Quét lúc {fmtShortTime(meta.evaluatedAt)} · Nhóm nhận: <strong className="text-foreground">{meta.targetGroupName || 'Chưa chọn'}</strong>
            </span>
          )}
        </div>

        {resultTab === 'th4' ? (
          <div className="space-y-3">
            {(preview?.th4?.cases || []).length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
                <CheckCircle2 className="mb-2 h-6 w-6 text-emerald-500" />
                <p className="font-semibold text-foreground">
                  Không có ca Tồn Bảo Trì &gt;{cfg.th4_bt_hours}H hoặc Tồn Triển Khai &gt;{cfg.th4_tk_hours}H trong phạm vi lọc.
                </p>
                <p className="mt-1">Hệ thống sẽ tự động bỏ qua, không gửi tin vào nhóm Zalo khi 0 ca.</p>
              </div>
            ) : (
              <>
                {cfg.th4_send_as_image && preview?.th4?.imagePreview?.imageDataUrl ? (
                  <div className="space-y-2.5 rounded-lg border border-rose-500/30 bg-rose-500/[0.03] p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-bold text-rose-700 dark:text-rose-300">
                          <ImageIcon className="h-4 w-4" />
                          Ảnh bảng Tồn gửi Zalo (bỏ cột Xem Chi Tiết)
                        </span>
                        <Badge variant="outline" className="border-rose-500/30 bg-background text-[10.5px]">
                          {preview.th4.imagePreview.width}×{preview.th4.imagePreview.height}px ·{' '}
                          {Math.max(1, Math.round(preview.th4.imagePreview.bytes / 1024))} KB
                        </Badge>
                        {preview.th4.imagePreview.pagesCount > 1 && (
                          <Badge variant="outline" className="border-amber-500/40 bg-amber-500/10 text-[10.5px] text-amber-700 dark:text-amber-300">
                            Xem trang 1/{preview.th4.imagePreview.pagesCount} ảnh (tự chia 60 dòng/ảnh)
                          </Badge>
                        )}
                        <Badge variant="outline" className="border-sky-500/30 bg-sky-500/10 text-[10.5px] text-sky-700 dark:text-sky-300">
                          @tag {preview.th4.imagePreview.mentions.length} KTV
                        </Badge>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={() => setTh4ZoomOpen(true)}
                          className="h-7 gap-1 px-2.5 text-[11px]"
                        >
                          <Maximize2 className="h-3 w-3" />
                          Phóng to
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          onClick={handleDownloadTh4Png}
                          className="h-7 gap-1 px-2.5 text-[11px]"
                        >
                          <Download className="h-3 w-3" />
                          Tải ảnh PNG
                        </Button>
                      </div>
                    </div>

                    {preview.th4.imagePreview.caption && (
                      <div className="rounded-md border border-border bg-background/90 px-3 py-2 text-[11.5px] leading-relaxed text-foreground whitespace-pre-wrap">
                        {preview.th4.imagePreview.caption}
                      </div>
                    )}

                    <div
                      onClick={() => setTh4ZoomOpen(true)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') setTh4ZoomOpen(true)
                      }}
                      title="Bấm để phóng to ảnh bảng Tồn TH 4"
                      className="group relative cursor-zoom-in overflow-hidden rounded-lg border border-border bg-white shadow-xs"
                    >
                      <img
                        src={preview.th4.imagePreview.imageDataUrl}
                        alt="Xem trước ảnh bảng Tồn TH 4 gửi Zalo"
                        className="h-auto w-full object-contain"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {(preview?.th4?.messages || []).map((msg, idx) => (
                      <ZaloMessagePreview key={`th4-${idx}`} item={msg} index={idx} />
                    ))}
                  </div>
                )}

                <div className="max-h-[340px] overflow-auto rounded-lg border border-border">
                  <table className="w-full text-left text-xs">
                    <thead className="sticky top-0 bg-slate-100 text-[11px] text-muted-foreground dark:bg-slate-800">
                      <tr>
                        <th className="px-2.5 py-2 font-semibold">Loại</th>
                        <th className="px-2.5 py-2 font-semibold">Số HĐ</th>
                        <th className="px-2.5 py-2 font-semibold">Tên Khách Hàng</th>
                        <th className="px-2.5 py-2 font-semibold">Block / Đội Trưởng</th>
                        <th className="px-2.5 py-2 font-semibold">Loại GD / Tình Trạng</th>
                        <th className="px-2.5 py-2 font-semibold">Thời Gian Tồn</th>
                        <th className="px-2.5 py-2 font-semibold">Trạng Thái Ghi Chú</th>
                        <th className="px-2.5 py-2 font-semibold">Tag Zalo</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {(preview?.th4?.cases || []).map((c) => (
                        <tr key={c.case_key} className="hover:bg-muted/30">
                          <td className="px-2.5 py-1.5 whitespace-nowrap">
                            <Badge
                              variant="outline"
                              className={cn(
                                'text-[10.5px] font-bold',
                                c.ticket_kind === 'BT'
                                  ? 'border-orange-500/40 bg-orange-500/10 text-orange-700 dark:text-orange-300'
                                  : 'border-blue-500/40 bg-blue-500/10 text-blue-700 dark:text-blue-300'
                              )}
                            >
                              {c.ticket_kind === 'BT' ? 'Bảo Trì' : 'Triển Khai'}
                            </Badge>
                          </td>
                          <td className="px-2.5 py-1.5 font-mono font-bold text-blue-600 dark:text-blue-400 whitespace-nowrap">
                            {c.so_hd}
                          </td>
                          <td className="px-2.5 py-1.5 font-medium text-foreground">{c.ten_kh || '—'}</td>
                          <td className="px-2.5 py-1.5 text-[11px]">
                            <div className="font-semibold text-foreground">{c.block || '—'}</div>
                            <div className="text-[10.5px] text-muted-foreground">
                              {c.doi_truong && c.nhan_su
                                ? `${c.doi_truong} (${c.nhan_su})`
                                : c.doi_truong || c.nhan_su || 'Chưa phân công'}
                            </div>
                          </td>
                          <td className="px-2.5 py-1.5 text-[11px] text-muted-foreground">{c.loai_gd || '—'}</td>
                          <td className="px-2.5 py-1.5 whitespace-nowrap">
                            <span className="inline-block rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-600 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300">
                              {c.ton_hours.toFixed(1)} Giờ
                            </span>
                          </td>
                          <td className="px-2.5 py-1.5 whitespace-nowrap text-[11px]">
                            <span
                              className={cn(
                                'inline-block rounded-md border px-2 py-0.5 text-[10.5px] font-semibold',
                                c.has_note
                                  ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300'
                                  : 'border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300'
                              )}
                            >
                              {c.note_status || c.note_label}
                            </span>
                          </td>
                          <td className="px-2.5 py-1.5 text-[11px] whitespace-nowrap">
                            {c.mention ? (
                              <span
                                className={cn(
                                  'inline-block rounded px-1.5 py-0.5 text-[10.5px] font-semibold',
                                  c.mention.isFallback
                                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                    : 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                )}
                              >
                                @{c.mention.displayName}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </div>
        ) : resultTab === 'messages' ? (
          <div className="space-y-2.5">
            {(preview?.messages || []).length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
                <CheckCircle2 className="mb-2 h-6 w-6 text-emerald-500" />
                <p className="font-semibold text-foreground">Không có tin nhắn nào cần gửi theo bộ lọc hiện tại.</p>
                <p className="mt-1">
                  Thử bật tùy chọn “Xem toàn bộ ca đủ điều kiện” hoặc kiểm tra lại bộ lọc Chi nhánh / Block / Thành viên nhóm.
                </p>
              </div>
            ) : (
              (preview?.messages || []).map((msg, idx) => (
                <ZaloMessagePreview key={`${msg.ruleName || 'ton'}-${idx}`} item={msg} index={idx} />
              ))
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
                <Input
                  value={caseSearch}
                  onChange={(e) => setCaseSearch(e.target.value)}
                  placeholder="Tìm Số HĐ, tên KTV, Block, Nguồn tạo..."
                  className="h-8 pl-8 text-xs"
                />
              </div>

              <select
                value={caseTypeFilter}
                onChange={(e) => setCaseTypeFilter(e.target.value as typeof caseTypeFilter)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="ALL">Tất cả loại TH</option>
                <option value="TH1">TH 1 · Hẹn Đỏ</option>
                <option value="TH2">TH 2 · Trống 4 cột</option>
                <option value="TH3">TH 3 · SLA 120p</option>
                <option value="IGNORED">TH 4a · Không nhắc</option>
              </select>

              <select
                value={stageFilter}
                onChange={(e) => setStageFilter(e.target.value as typeof stageFilter)}
                className="h-8 rounded-md border border-input bg-background px-2 text-xs"
              >
                <option value="ALL">Tất cả trạng thái SLA</option>
                <option value="overdue">Quá hẹn</option>
                <option value="warn">Sắp quá hẹn</option>
                <option value="on_time">Đúng hẹn (&lt;120p)</option>
                <option value="upcoming">Chưa tới giờ nhắc</option>
              </select>
            </div>

            <div className="max-h-[420px] overflow-auto rounded-lg border border-border">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-muted/90 text-[11px] text-muted-foreground backdrop-blur">
                  <tr>
                    <th className="px-2.5 py-2 font-semibold">Số HĐ</th>
                    <th className="px-2.5 py-2 font-semibold">Phân loại</th>
                    <th className="px-2.5 py-2 font-semibold">Lịch hẹn / Tạo lúc</th>
                    <th className="px-2.5 py-2 font-semibold">Trạng thái SLA</th>
                    <th className="px-2.5 py-2 font-semibold">Nhân sự → Tag Zalo</th>
                    <th className="px-2.5 py-2 font-semibold">Block / Nguồn</th>
                    <th className="px-2.5 py-2 font-semibold">Phát tin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredCases.slice(0, 200).map((c) => {
                    const typeMeta = getCaseTypeBadge(c.case_type, c.is_th4b_merged)
                    const stageMeta = getStageBadge(c.stage)
                    return (
                      <tr key={c.case_key} className="hover:bg-muted/30">
                        <td className="whitespace-nowrap px-2.5 py-2 font-mono font-semibold text-foreground">
                          {c.so_hd}
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2">
                          <Badge variant="outline" className={cn('text-[10.5px]', typeMeta.cls)}>
                            {typeMeta.label}
                          </Badge>
                        </td>
                        <td className="px-2.5 py-2 text-[11px] text-muted-foreground">
                          {c.case_type === 'TH1' ? (
                            <div>
                              <span className="font-semibold text-foreground">{c.ngay_hen_do}</span> · {c.mui_hen_do}
                            </div>
                          ) : (
                            <div>Tạo: {c.tg_tao || '—'}</div>
                          )}
                        </td>
                        <td className="px-2.5 py-2">
                          <div className="flex flex-col gap-0.5">
                            <Badge variant="outline" className={cn('w-fit text-[10.5px]', stageMeta.cls)}>
                              {stageMeta.label}
                            </Badge>
                            <span className="text-[11px] text-muted-foreground">{c.status_label}</span>
                          </div>
                        </td>
                        <td className="px-2.5 py-2 text-[11px]">
                          {c.is_unassigned ? (
                            <div className="font-medium text-amber-700 dark:text-amber-300">
                              Chưa phân công (cột S trống)
                            </div>
                          ) : (
                            <div>
                              <div className="font-medium text-foreground">
                                {c.staff_display_name || c.nhan_su || '—'}
                              </div>
                              {c.nhan_su && c.staff_display_name && c.staff_display_name !== c.nhan_su && (
                                <div className="font-mono text-[10px] text-muted-foreground">{c.nhan_su}</div>
                              )}
                            </div>
                          )}
                          {c.mention && (
                            <span
                              className={cn(
                                'mt-0.5 inline-block rounded px-1 py-0.5 text-[10.5px] font-semibold',
                                c.mention.isFallback
                                  ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                  : 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                              )}
                            >
                              @{c.mention.displayName}
                              {c.mention.isUnassigned
                                ? ' (chưa phân công)'
                                : c.mention.isFallback
                                  ? ' (dự phòng)'
                                  : c.mention.matchSource?.startsWith('sheet_uid')
                                    ? ' · Sheet'
                                    : ''}
                            </span>
                          )}
                        </td>
                        <td className="px-2.5 py-2 text-[11px] text-muted-foreground">
                          <div className="font-medium text-foreground">{c.block || '—'}</div>
                          <div className="max-w-[180px] truncate" title={c.nguon_tao}>
                            {c.nguon_tao || '—'}
                          </div>
                        </td>
                        <td className="whitespace-nowrap px-2.5 py-2 text-[11px]">
                          {c.should_send ? (
                            <Badge variant="outline" className="border-emerald-500/40 bg-emerald-500/10 text-[10.5px] text-emerald-700 dark:text-emerald-300">
                              Sẽ gửi
                            </Badge>
                          ) : (
                            <span className="text-muted-foreground">{c.dedup_reason === 'not_eligible' ? '—' : 'Đã nhắc'}</span>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                  {filteredCases.length === 0 && (
                    <tr>
                      <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                        Không có ca nào khớp bộ lọc.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {filteredCases.length > 200 && (
              <p className="text-[11px] text-muted-foreground">
                Đang hiển thị 200/{filteredCases.length} ca — dùng ô tìm kiếm hoặc bộ lọc phía trên để thu hẹp.
              </p>
            )}
          </div>
        )}
      </section>

      {/* DIALOG XÁC NHẬN GỬI CẢNH BÁO THẬT */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-base">
              <BellRing className="h-4 w-4 text-amber-600" />
              {confirmMode === 'th5'
                ? `Xác nhận gửi nhắc sớm TH 5 (BT ≥${cfg.th5_bt_hours}H & TK ≥${cfg.th5_tk_hours}H) lên Zalo`
                : confirmMode === 'th4'
                  ? `Xác nhận gửi TH 4 (BT >${cfg.th4_bt_hours}H & TK >${cfg.th4_tk_hours}H) lên Zalo`
                  : 'Xác nhận gửi cảnh báo Tồn Bảo Trì (TH 1–3) lên Zalo'}
            </DialogTitle>
            <DialogDescription className="text-xs">
              Tin nhắn sẽ được gửi thật qua phiên Zalo đang kết nối và ghi đầy đủ vào tab <strong>Nhật ký quét → Đối soát</strong>.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-2 rounded-lg border border-border bg-muted/30 p-3 text-xs">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Chi nhánh dữ liệu:</span>
              <strong className="text-foreground">{cfg.branch}</strong>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Nhóm Zalo nhận tin:</span>
              <strong className="text-foreground">{effectiveGroupLabel}</strong>
            </div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Phạm vi Block:</span>
              <strong className="text-foreground">
                {cfg.blocks.length > 0 ? `${cfg.blocks.length} Block đã chọn` : `Tất cả Block (${cfg.branch})`}
              </strong>
            </div>
            {confirmMode === 'th5' && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Đổ data trước khi gửi:</span>
                <strong className="text-foreground">
                  {cfg.th5_auto_pull_before_send ? 'Có (tự kéo Tồn BT & TK mới nhất)' : 'Không (dùng data hiện tại)'}
                </strong>
              </div>
            )}
            {confirmMode === 'th4' && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Hình thức gửi TH 4:</span>
                <strong className="text-foreground">
                  {cfg.th4_send_as_image
                    ? 'Ảnh PNG bảng Tồn (bỏ cột Xem Chi Tiết) + @tag KTV'
                    : 'Tin nhắn văn bản (gom theo KTV)'}
                </strong>
              </div>
            )}
            {confirmMode !== 'th5' && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">
                  {confirmMode === 'th4'
                    ? 'Số ca / gói TH 4 dự kiến:'
                    : 'Số ca / tin dự kiến (tôn trọng chống trùng):'}
                </span>
                <strong className="text-foreground">
                  {confirmMode === 'th4'
                    ? `${preview?.th4?.summary.total ?? 0} ca (${preview?.th4?.summary.bt_over_24h ?? 0} BT · ${preview?.th4?.summary.tk_over_72h ?? 0} TK) → ${
                        cfg.th4_send_as_image
                          ? `${preview?.th4?.imagePreview?.pagesCount ?? preview?.th4?.summary.messages_count ?? 1} ảnh PNG`
                          : `${preview?.th4?.messages.length ?? 0} tin`
                      }`
                    : `${summary?.totalDueCases ?? 0} ca → ${preview?.messages?.length ?? 0} tin`}
                </strong>
              </div>
            )}
            {cfg.blocks.length === 0 && (
              <div className="flex items-start gap-1.5 rounded border border-red-500/40 bg-red-500/10 p-2 text-[11px] text-red-700 dark:text-red-300">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>Bạn đang để <strong>Tất cả Block</strong> của {cfg.branch}! Nếu chỉ muốn gửi cho khu vực của team mình, hãy bấm Hủy và chọn đúng Block trước.</span>
              </div>
            )}
            {meta?.isStale && (
              <div className="flex items-start gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-800 dark:text-amber-300">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>Dữ liệu chi nhánh {cfg.branch} đã cũ ({fmtAge(meta.dataAgeMinutes)}). Hãy chắc chắn bạn muốn gửi thủ công.</span>
              </div>
            )}
            {confirmMode === 'th13' && (
              <label className="flex cursor-pointer items-center gap-2 pt-1 text-[11.5px] text-muted-foreground">
                <input
                  type="checkbox"
                  checked={confirmIgnoreDedup}
                  onChange={(e) => setConfirmIgnoreDedup(e.target.checked)}
                  className="h-3.5 w-3.5 accent-amber-600"
                />
                <span>Bỏ qua nhớ chống trùng (gửi lại cả các ca đã nhắc ở mốc này)</span>
              </label>
            )}
          </div>

          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setConfirmOpen(false)} disabled={sending}>
              Hủy
            </Button>
            <Button
              size="sm"
              className="bg-amber-600 text-white hover:bg-amber-700"
              onClick={() => void handleConfirmSend()}
              disabled={sending}
            >
              {sending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Send className="mr-1.5 h-3.5 w-3.5" />}
              Gửi ngay lên Zalo
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* DIALOG PHÓNG TO ẢNH BẢNG TỒN TH 4 */}
      <Dialog open={th4ZoomOpen} onOpenChange={setTh4ZoomOpen}>
        <DialogContent className="max-h-[92vh] overflow-auto sm:max-w-[92vw]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-sm">
              <ImageIcon className="h-4 w-4 text-rose-600" />
              Xem toàn màn hình ảnh bảng Tồn TH 4 (BT &gt;{cfg.th4_bt_hours}H &amp; TK &gt;{cfg.th4_tk_hours}H)
            </DialogTitle>
            <DialogDescription className="text-xs">
              Ảnh PNG sắc nét 8 cột giống bảng Tồn TK - BT (đã bỏ cột Xem Chi Tiết) kèm caption @tag KTV gửi lên nhóm Zalo.
            </DialogDescription>
          </DialogHeader>
          {preview?.th4?.imagePreview?.imageDataUrl && (
            <div className="overflow-auto rounded-lg border border-border bg-white p-1">
              <img
                src={preview.th4.imagePreview.imageDataUrl}
                alt="Ảnh bảng Tồn TH 4 phóng to"
                className="mx-auto h-auto max-w-none w-full"
              />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={handleDownloadTh4Png} className="gap-1.5">
              <Download className="h-3.5 w-3.5" />
              Tải ảnh PNG
            </Button>
            <Button size="sm" onClick={() => setTh4ZoomOpen(false)}>
              Đóng
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Building2,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  Clock,
  Download,
  Filter,
  Globe,
  Grid3x3,
  Info,
  Loader2,
  Percent,
  RefreshCw,
  RotateCcw,
  Search,
  TrendingDown,
  TrendingUp,
  Trophy,
  Users,
  Wallet,
  Wrench,
  X,
  Zap,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { AutoCenterBadge } from '@/components/common/AutoCenterBadge'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import {
  fetchKpiAutoImportStatus,
  fetchKpiClpn7nTkList,
  fetchKpiEmployeeDetails,
  fetchKpiOptions,
  fetchKpiReport,
  getKpiExportUrl,
  refreshKpiDichVu,
} from './api'
import { KpiAutoImportModal, type KpiImportModalTab } from './KpiAutoImportModal'
import { computeKpiScoresAndRanks, formatScoreBreakdownTooltip } from './kpiScoring'
import type {
  KpiAutoImportConfig,
  KpiAutoImportHistoryItem,
  KpiAutoImportState,
  KpiClpn7nItem,
  KpiEmployeeDetailsResponse,
  KpiEmployeeRow,
  KpiOptionsResponse,
  KpiReportResponse,
} from './types'

type DatePreset = 'month_to_yesterday' | 'all' | 'today' | 'yesterday' | 'week' | 'custom'
type SortKey =
  | 'account'
  | 'team_lead'
  | 'dv_ti_le_da_tt'
  | 'dv_roi_mang_kh'
  | 'dv_roi_mang_du_kien'
  | 'dv_pct_rm_hien_tai'
  | 'tk_kpi_volume'
  | 'bt_volume'
  | 'tk_swap_volume'
  | 'rt_tk_hours'
  | 'rt_bt_hours'
  | 'cll30n_pct'
  | 'clps7n_pct'
  | 'clpn7n_tk_pct'
  | 'total_dung_hen_pct'
  | 'tk_dung_hen_pct'
  | 'bt_dung_hen_pct'
  | 'kpi_score'

const nf = new Intl.NumberFormat('vi-VN')

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function toIsoDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

function computePresetDates(preset: DatePreset): { start: string; end: string } {
  const now = new Date()
  if (preset === 'all') return { start: '', end: '' }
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
  if (preset === 'week') {
    const start = new Date(now)
    start.setDate(start.getDate() - 6)
    return { start: toIsoDate(start), end: toIsoDate(now) }
  }
  // Mặc định: đầu tháng -> hôm qua (nếu ngày 1 thì lấy ngày 1)
  const y = new Date(now)
  if (now.getDate() > 1) {
    y.setDate(now.getDate() - 1)
  }
  const first = new Date(now.getFullYear(), now.getMonth(), 1)
  return { start: toIsoDate(first), end: toIsoDate(y) }
}

function blockToPhuong(blk: string): string {
  return blk.trim().replace(/-\d+$/, '')
}

// ── Multi-select dropdown gọn nhẹ dùng chung cho Đội Trưởng / Vùng / Phường / Block ──
interface MultiSelectDropdownProps {
  label: string
  icon: React.ReactNode
  options: string[]
  value: string[]
  onChange: (next: string[]) => void
  placeholder: string
  unit: string
}

const MultiSelectDropdown: React.FC<MultiSelectDropdownProps> = ({
  label,
  icon,
  options,
  value,
  onChange,
  placeholder,
  unit,
}) => {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const ref = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!open) return
    const handleClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [open])

  const filtered = useMemo(() => {
    const k = q.trim().toLowerCase()
    if (!k) return options
    return options.filter((o) => o.toLowerCase().includes(k))
  }, [options, q])

  const toggleItem = (item: string) => {
    if (value.includes(item)) {
      onChange(value.filter((x) => x !== item))
    } else {
      onChange([...value, item])
    }
  }

  const displayText =
    value.length === 0
      ? placeholder
      : value.length === 1
        ? value[0]
        : `Đã chọn ${value.length} ${unit}`

  return (
    <div className="relative" ref={ref}>
      <label className="mb-1 flex items-center gap-1.5 text-xs font-bold text-foreground">
        <span className="text-primary">{icon}</span>
        <span>{label}</span>
      </label>
      <button
        type="button"
        onClick={() => setOpen((p) => !p)}
        className={cn(
          'flex h-9 w-full items-center justify-between gap-2 rounded-lg border bg-background px-2.5 text-left text-xs font-medium transition-colors',
          value.length > 0
            ? 'border-primary text-foreground'
            : 'border-input text-muted-foreground hover:border-primary/60'
        )}
      >
        <span className="truncate">{displayText}</span>
        <div className="flex shrink-0 items-center gap-1">
          {value.length > 0 && (
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation()
                onChange([])
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.stopPropagation()
                  onChange([])
                }
              }}
              className="rounded-sm p-0.5 text-muted-foreground hover:bg-muted hover:text-destructive"
              title="Xóa bộ lọc"
            >
              <X className="h-3 w-3" />
            </span>
          )}
          <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-180')} />
        </div>
      </button>

      {open && (
        <div className="absolute left-0 right-0 z-40 mt-1 rounded-xl border border-border bg-popover p-2 shadow-lg">
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={`Tìm ${unit}...`}
            className="mb-1.5 h-8 text-xs"
            autoFocus
          />
          <div className="mb-1 flex items-center justify-between px-1 text-[11px]">
            <button
              type="button"
              className="font-semibold text-primary hover:underline"
              onClick={() => onChange(filtered)}
            >
              Chọn tất cả ({filtered.length})
            </button>
            <button
              type="button"
              className="font-semibold text-muted-foreground hover:text-destructive"
              onClick={() => onChange([])}
            >
              Bỏ chọn
            </button>
          </div>
          <div className="max-h-52 space-y-0.5 overflow-y-auto pr-0.5">
            {filtered.length === 0 ? (
              <p className="py-3 text-center text-xs text-muted-foreground">Không có kết quả</p>
            ) : (
              filtered.map((opt) => {
                const checked = value.includes(opt)
                return (
                  <label
                    key={opt}
                    className={cn(
                      'flex cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs transition-colors hover:bg-muted',
                      checked && 'bg-primary/10 font-semibold text-foreground'
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleItem(opt)}
                      className="h-3.5 w-3.5 accent-primary"
                    />
                    <span className="truncate">{opt}</span>
                  </label>
                )
              })
            )}
          </div>
        </div>
      )}
    </div>
  )
}

const KpisTongQuanTab: React.FC = () => {
  const initialDates = useMemo(() => computePresetDates('month_to_yesterday'), [])
  const [datePreset, setDatePreset] = useState<DatePreset>('month_to_yesterday')
  const [startDate, setStartDate] = useState<string>(initialDates.start)
  const [endDate, setEndDate] = useState<string>(initialDates.end)

  const [selectedTeamLead, setSelectedTeamLead] = useState<string[]>([])
  const [selectedRegion, setSelectedRegion] = useState<string[]>([])
  const [selectedPhuong, setSelectedPhuong] = useState<string[]>([])
  const [selectedBlock, setSelectedBlock] = useState<string[]>([])
  const [searchInput, setSearchInput] = useState<string>('')
  const [debouncedSearch, setDebouncedSearch] = useState<string>('')

  const [options, setOptions] = useState<KpiOptionsResponse | null>(null)
  const [report, setReport] = useState<KpiReportResponse | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [refreshingDb, setRefreshingDb] = useState<boolean>(false)
  const [refreshingDv, setRefreshingDv] = useState<boolean>(false)
  const [error, setError] = useState<string>('')

  const [orderBy, setOrderBy] = useState<SortKey>('total_dung_hen_pct')
  const [order, setOrder] = useState<'asc' | 'desc'>('asc')
  const [visibleCount, setVisibleCount] = useState<number>(50)

  // Modals chi tiết
  const [txModalOpen, setTxModalOpen] = useState(false)
  const [btModalOpen, setBtModalOpen] = useState(false)
  const [clpsModalOpen, setClpsModalOpen] = useState(false)
  const [clpnModalOpen, setClpnModalOpen] = useState(false)
  const [clpnLoading, setClpnLoading] = useState(false)
  const [clpnItems, setClpnItems] = useState<KpiClpn7nItem[]>([])
  const [clpnSearch, setClpnSearch] = useState('')

  // Drawer / Modal chi tiết Nhân viên (5 tab)
  const [selectedEmp, setSelectedEmp] = useState<KpiEmployeeRow | null>(null)
  const [empTab, setEmpTab] = useState<'tk' | 'bt' | 'cll' | 'clps' | 'clpn'>('tk')
  const [empLoading, setEmpLoading] = useState(false)
  const [empDetails, setEmpDetails] = useState<KpiEmployeeDetailsResponse | null>(null)

  // Auto Đổ Data KPIs & Lịch định kỳ (chỉ hiển thị nếu Chức danh trên Sheet hợp lệ)
  const [importModalOpen, setImportModalOpen] = useState(false)
  const [importModalTab, setImportModalTab] = useState<KpiImportModalTab>('auto')
  const [autoImportConfig, setAutoImportConfig] = useState<KpiAutoImportConfig | null>(null)
  const [autoImportState, setAutoImportState] = useState<KpiAutoImportState | null>(null)
  const [autoImportHistory, setAutoImportHistory] = useState<KpiAutoImportHistoryItem[]>([])
  const lastCompletedTsRef = useRef<number>(0)

  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(searchInput.trim()), 280)
    return () => window.clearTimeout(t)
  }, [searchInput])

  const loadOptions = useCallback(async (force = false) => {
    try {
      const opts = await fetchKpiOptions(force)
      setOptions(opts)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Lỗi tải bộ lọc KPIs')
    }
  }, [])

  useEffect(() => {
    void loadOptions(false)
  }, [loadOptions])

  const canImportKpi = Boolean(options?.can_import)

  const loadAutoImportStatus = useCallback(async () => {
    if (!canImportKpi) return
    try {
      const res = await fetchKpiAutoImportStatus()
      if (res.config) setAutoImportConfig(res.config)
      if (res.state) setAutoImportState(res.state)
      if (Array.isArray(res.history)) setAutoImportHistory(res.history)
    } catch {
      // Im lặng khi poll nền
    }
  }, [canImportKpi])

  useEffect(() => {
    if (canImportKpi) {
      void loadAutoImportStatus()
    }
  }, [canImportKpi, loadAutoImportStatus])

  const openImportModal = (tab: KpiImportModalTab) => {
    setImportModalTab(tab)
    setImportModalOpen(true)
    void loadAutoImportStatus()
  }

  const currentFilters = useMemo(
    () => ({
      start_date: startDate || undefined,
      end_date: endDate || undefined,
      team_lead: selectedTeamLead.length ? selectedTeamLead.join('|') : undefined,
      region: selectedRegion.length ? selectedRegion.join('|') : undefined,
      phuong: selectedPhuong.length ? selectedPhuong.join('|') : undefined,
      block: selectedBlock.length ? selectedBlock.join('|') : undefined,
      search: debouncedSearch || undefined,
    }),
    [startDate, endDate, selectedTeamLead, selectedRegion, selectedPhuong, selectedBlock, debouncedSearch]
  )

  const loadReport = useCallback(
    async (force = false) => {
      abortRef.current?.abort()
      const ctrl = new AbortController()
      abortRef.current = ctrl
      setLoading(true)
      setError('')
      try {
        const data = await fetchKpiReport({ ...currentFilters, force }, ctrl.signal)
        if (!ctrl.signal.aborted) {
          setReport(data)
          setVisibleCount(50)
        }
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return
        const msg = err instanceof Error ? err.message : 'Lỗi tải báo cáo KPIs Tổng Quan'
        setError(msg)
        toast.error(msg)
      } finally {
        if (!ctrl.signal.aborted) {
          setLoading(false)
        }
      }
    },
    [currentFilters]
  )

  useEffect(() => {
    void loadReport(false)
    return () => abortRef.current?.abort()
  }, [loadReport])

  // Poll trạng thái Auto Đổ Data KPI khi đang chạy hoặc đang mở modal; tự tải lại báo cáo khi đổ xong
  useEffect(() => {
    if (!canImportKpi) return
    const isRunning = Boolean(autoImportState?.running)
    if (!isRunning && !importModalOpen) return
    const ms = isRunning ? 2500 : 12000
    const timer = window.setInterval(() => {
      void loadAutoImportStatus()
    }, ms)
    return () => window.clearInterval(timer)
  }, [canImportKpi, autoImportState?.running, importModalOpen, loadAutoImportStatus])

  useEffect(() => {
    const ts = autoImportState?.lastCompletedTs || 0
    if (ts > 0 && lastCompletedTsRef.current > 0 && ts > lastCompletedTsRef.current) {
      void loadOptions(false)
      void loadReport(false)
      if (autoImportState?.lastStatus === 'done') {
        toast.success(autoImportState.message || 'Auto Đổ Data KPI hoàn tất!')
      }
    }
    if (ts > 0) {
      lastCompletedTsRef.current = ts
    }
  }, [autoImportState?.lastCompletedTs, autoImportState?.lastStatus, autoImportState?.message, loadOptions, loadReport])

  // Cascading Phường & Block theo Đội Trưởng đã chọn
  const filteredBlocksByLead = useMemo(() => {
    if (!options) return []
    if (!selectedTeamLead.length) return options.blocks || []
    const set = new Set<string>()
    selectedTeamLead.forEach((tl) => {
      ;(options.blocks_by_teamlead?.[tl] || []).forEach((b) => set.add(b))
    })
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'))
  }, [options, selectedTeamLead])

  const filteredPhuongs = useMemo(() => {
    if (!options) return []
    if (!selectedTeamLead.length) return options.phuongs || []
    return Array.from(new Set(filteredBlocksByLead.map(blockToPhuong).filter(Boolean))).sort((a, b) =>
      a.localeCompare(b, 'vi')
    )
  }, [options, selectedTeamLead, filteredBlocksByLead])

  const filteredBlocks = useMemo(() => {
    if (!selectedPhuong.length) return filteredBlocksByLead
    const phSet = new Set(selectedPhuong)
    return filteredBlocksByLead.filter((b) => phSet.has(blockToPhuong(b)))
  }, [filteredBlocksByLead, selectedPhuong])

  const handleDatePreset = (preset: DatePreset) => {
    setDatePreset(preset)
    const { start, end } = computePresetDates(preset)
    setStartDate(start)
    setEndDate(end)
  }

  const handleResetAllFilters = () => {
    handleDatePreset('month_to_yesterday')
    setSelectedTeamLead([])
    setSelectedRegion([])
    setSelectedPhuong([])
    setSelectedBlock([])
    setSearchInput('')
  }

  const handleForceRefreshDb = async () => {
    setRefreshingDb(true)
    try {
      await loadOptions(true)
      await loadReport(true)
      toast.success('Đã làm mới dữ liệu KPIs Tổng Quan từ PostgreSQL & Sheet Dịch Vụ')
    } finally {
      setRefreshingDb(false)
    }
  }

  const handleRefreshDichVu = async () => {
    setRefreshingDv(true)
    try {
      await refreshKpiDichVu()
      await loadReport(false)
      toast.success('Đã cập nhật dữ liệu KPI Dịch Vụ (CSKH)')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Cập nhật KPI Dịch Vụ thất bại')
    } finally {
      setRefreshingDv(false)
    }
  }

  const handleOpenClpnModal = async () => {
    setClpnModalOpen(true)
    setClpnLoading(true)
    setClpnSearch('')
    try {
      const res = await fetchKpiClpn7nTkList(
        startDate || undefined,
        endDate || undefined,
        selectedTeamLead.length ? selectedTeamLead.join('|') : undefined
      )
      setClpnItems(res.items || [])
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Không tải được danh sách CLPN 7N TK')
    } finally {
      setClpnLoading(false)
    }
  }

  const handleOpenEmployee = async (emp: KpiEmployeeRow) => {
    setSelectedEmp(emp)
    setEmpTab('tk')
    setEmpLoading(true)
    setEmpDetails(null)
    try {
      const res = await fetchKpiEmployeeDetails(
        emp.account,
        startDate || undefined,
        endDate || undefined
      )
      setEmpDetails(res)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Không tải được chi tiết nhân viên')
    } finally {
      setEmpLoading(false)
    }
  }

  const handleRequestSort = (col: SortKey) => {
    if (orderBy === col) {
      setOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))
    } else {
      setOrderBy(col)
      setOrder(col === 'account' || col === 'team_lead' ? 'asc' : 'desc')
    }
  }

  const renderSortIcon = (col: SortKey) => {
    if (orderBy !== col) return <ArrowUpDown className="ml-0.5 inline h-3 w-3 opacity-40" />
    return order === 'asc' ? (
      <ArrowUp className="ml-0.5 inline h-3 w-3 text-primary" />
    ) : (
      <ArrowDown className="ml-0.5 inline h-3 w-3 text-primary" />
    )
  }

  const ranking = useMemo(
    () => computeKpiScoresAndRanks(report?.employees || []),
    [report?.employees]
  )

  const sortedEmployees = useMemo(() => {
    const rows = report?.employees || []
    const dir = order === 'asc' ? 1 : -1
    return [...rows].sort((a, b) => {
      if (orderBy === 'kpi_score') {
        const sa = ranking.byAccount[a.account]
        const sb = ranking.byAccount[b.account]
        const eligA = Boolean(sa?.eligible && sa.totalScore !== null)
        const eligB = Boolean(sb?.eligible && sb.totalScore !== null)
        // Luôn đẩy nhân sự không xét (<1 KL) xuống cuối bảng
        if (eligA !== eligB) return eligA ? -1 : 1
        if (!eligA && !eligB) return a.account.localeCompare(b.account, 'vi')
        const va = sa?.totalScore ?? 0
        const vb = sb?.totalScore ?? 0
        if (va === vb) {
          const dha = Number(a.total_dung_hen_pct) || 0
          const dhb = Number(b.total_dung_hen_pct) || 0
          if (dha !== dhb) return (dha - dhb) * dir
          return a.account.localeCompare(b.account, 'vi')
        }
        return (va - vb) * dir
      }
      if (orderBy === 'account' || orderBy === 'team_lead') {
        const va = String(a[orderBy] || '')
        const vb = String(b[orderBy] || '')
        return va.localeCompare(vb, 'vi') * dir
      }
      const rawA = a[orderBy]
      const rawB = b[orderBy]
      const na = typeof rawA === 'number' && Number.isFinite(rawA) ? rawA : -1e9
      const nb = typeof rawB === 'number' && Number.isFinite(rawB) ? rawB : -1e9
      if (na === nb) return a.account.localeCompare(b.account, 'vi')
      return (na - nb) * dir
    })
  }, [report?.employees, ranking, orderBy, order])

  const filteredClpnItems = useMemo(() => {
    const q = clpnSearch.trim().toLowerCase()
    if (!q) return clpnItems
    return clpnItems.filter(
      (t) =>
        (t.so_hd || '').toLowerCase().includes(q) ||
        (t.khach_hang || '').toLowerCase().includes(q) ||
        (t.nv_trien_khai || '').toLowerCase().includes(q) ||
        (t.ten_nv_tk || '').toLowerCase().includes(q) ||
        (t.nv_bao_tri || '').toLowerCase().includes(q)
    )
  }, [clpnItems, clpnSearch])

  const activeFilterCount =
    selectedTeamLead.length +
    selectedRegion.length +
    selectedPhuong.length +
    selectedBlock.length +
    (debouncedSearch ? 1 : 0) +
    (datePreset !== 'month_to_yesterday' ? 1 : 0)

  const summary = report?.overall_summary
  const dvSummary = report?.dich_vu?.summary

  return (
    <div className="space-y-4">
      {/* ── HÀNG 1: 8 THẺ KPI KỸ THUẬT TỔNG QUAN ── */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-8">
        {/* 1. Triển khai */}
        <div className="rounded-xl border border-blue-200 border-l-4 border-l-blue-600 bg-card p-3 shadow-xs dark:border-blue-900/60 dark:border-l-blue-500">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-blue-600 dark:text-blue-400">
              TRIỂN KHAI (TK)
            </span>
            <ClipboardList className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          </div>
          <p className="mt-1 text-2xl font-extrabold tabular-nums text-blue-600 dark:text-blue-400">
            {nf.format(summary?.tk_total_volume || 0)}
          </p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            Tính KPI: <strong className="text-foreground">{nf.format(summary?.tk_volume_kpi || 0)}</strong> (✅{' '}
            {summary?.tk_dung_hen_1 || 0} | ❌ {summary?.tk_dung_hen_0 || 0})
          </p>
          <div className="mt-1.5 flex flex-wrap gap-1">
            <Badge
              className={cn(
                'h-5 px-1.5 text-[10px] font-extrabold',
                (summary?.tk_gt_72h || 0) > 0
                  ? 'bg-red-600 text-white hover:bg-red-600'
                  : 'bg-muted text-muted-foreground hover:bg-muted'
              )}
            >
              &gt;72H: {summary?.tk_gt_72h || 0}
            </Badge>
            {(summary?.tk_swap_volume || 0) > 0 && (
              <Badge className="h-5 border border-purple-300 bg-purple-100 px-1.5 text-[10px] font-bold text-purple-700 hover:bg-purple-100 dark:border-purple-800 dark:bg-purple-950 dark:text-purple-300">
                Swap: {summary?.tk_swap_volume}
              </Badge>
            )}
          </div>
          <p className="mt-1.5 text-[11px] font-bold text-blue-600 dark:text-blue-400">
            Đúng hẹn TK: {summary?.tk_dung_hen_pct ?? 0}%
          </p>
          <button
            type="button"
            onClick={() => setTxModalOpen(true)}
            className="mt-1 inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 hover:underline dark:text-blue-400"
          >
            <Info className="h-3 w-3" />
            Chi tiết loại GD
          </button>
        </div>

        {/* 2. Bảo trì */}
        <div className="rounded-xl border border-teal-200 border-l-4 border-l-teal-600 bg-card p-3 shadow-xs dark:border-teal-900/60 dark:border-l-teal-500">
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-teal-700 dark:text-teal-400">
              BẢO TRÌ (BT)
            </span>
            <Wrench className="h-4 w-4 text-teal-600 dark:text-teal-400" />
          </div>
          <p className="mt-1 text-2xl font-extrabold tabular-nums text-teal-700 dark:text-teal-400">
            {nf.format(summary?.bt_volume || 0)}
          </p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            ✅ Đúng: <strong className="text-foreground">{summary?.bt_dung_hen_1 || 0}</strong> | ❌ Trễ:{' '}
            <strong className="text-foreground">{summary?.bt_dung_hen_0 || 0}</strong>
          </p>
          <div className="mt-1.5">
            <Badge
              className={cn(
                'h-5 px-1.5 text-[10px] font-extrabold',
                (summary?.bt_gt_24h || 0) > 0
                  ? 'bg-red-600 text-white hover:bg-red-600'
                  : 'bg-muted text-muted-foreground hover:bg-muted'
              )}
            >
              &gt;24H: {summary?.bt_gt_24h || 0} phiếu
            </Badge>
          </div>
          <p className="mt-1.5 text-[11px] font-bold text-teal-700 dark:text-teal-400">
            Đúng hẹn BT: {summary?.bt_dung_hen_pct ?? 0}%
          </p>
          <button
            type="button"
            onClick={() => setBtModalOpen(true)}
            className="mt-1 inline-flex items-center gap-1 text-[11px] font-bold text-teal-700 hover:underline dark:text-teal-400"
          >
            <Info className="h-3 w-3" />
            Chi tiết phiếu BT
          </button>
        </div>

        {/* 3. RT-TK */}
        <div
          className={cn(
            'rounded-xl border border-l-4 bg-card p-3 shadow-xs',
            summary?.rt_tk_status === 'FAIL'
              ? 'border-red-200 border-l-red-600 dark:border-red-900/60'
              : 'border-blue-200 border-l-emerald-600 dark:border-blue-900/60'
          )}
        >
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-blue-700 dark:text-blue-400">
              RT-TK (&le; 18H)
            </span>
            <Clock
              className={cn(
                'h-4 w-4',
                summary?.rt_tk_status === 'FAIL' ? 'text-red-600' : 'text-emerald-600'
              )}
            />
          </div>
          <p
            className={cn(
              'mt-1 text-2xl font-extrabold tabular-nums',
              summary?.rt_tk_status === 'FAIL'
                ? 'text-red-600 dark:text-red-400'
                : 'text-emerald-700 dark:text-emerald-400'
            )}
          >
            {summary?.rt_tk_fmt || '-'}
          </p>
          <div className="mt-2">
            <Badge
              className={cn(
                'h-5 px-1.5 text-[10px] font-extrabold text-white',
                summary?.rt_tk_status === 'FAIL'
                  ? 'bg-red-600 hover:bg-red-600'
                  : 'bg-emerald-600 hover:bg-emerald-600'
              )}
            >
              {summary?.rt_tk_status === 'FAIL' ? 'KHÔNG ĐẠT (> 18H)' : 'ĐẠT (<= 18H)'}
            </Badge>
          </div>
        </div>

        {/* 4. RT-BT */}
        <div
          className={cn(
            'rounded-xl border border-l-4 bg-card p-3 shadow-xs',
            summary?.rt_bt_status === 'FAIL'
              ? 'border-red-200 border-l-red-600 dark:border-red-900/60'
              : 'border-orange-200 border-l-emerald-600 dark:border-orange-900/60'
          )}
        >
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-orange-600 dark:text-orange-400">
              RT-BT (&le; 8H)
            </span>
            <Clock
              className={cn(
                'h-4 w-4',
                summary?.rt_bt_status === 'FAIL' ? 'text-red-600' : 'text-emerald-600'
              )}
            />
          </div>
          <p
            className={cn(
              'mt-1 text-2xl font-extrabold tabular-nums',
              summary?.rt_bt_status === 'FAIL'
                ? 'text-red-600 dark:text-red-400'
                : 'text-emerald-700 dark:text-emerald-400'
            )}
          >
            {summary?.rt_bt_fmt || '-'}
          </p>
          <div className="mt-2">
            <Badge
              className={cn(
                'h-5 px-1.5 text-[10px] font-extrabold text-white',
                summary?.rt_bt_status === 'FAIL'
                  ? 'bg-red-600 hover:bg-red-600'
                  : 'bg-emerald-600 hover:bg-emerald-600'
              )}
            >
              {summary?.rt_bt_status === 'FAIL' ? 'KHÔNG ĐẠT (> 8H)' : 'ĐẠT (<= 8H)'}
            </Badge>
          </div>
        </div>

        {/* 5. CLL30N */}
        <div
          className={cn(
            'rounded-xl border border-l-4 bg-card p-3 shadow-xs',
            summary?.cll30n_status === 'FAIL'
              ? 'border-red-200 border-l-red-600 dark:border-red-900/60'
              : 'border-purple-200 border-l-purple-600 dark:border-purple-900/60'
          )}
        >
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-purple-700 dark:text-purple-400">
              CLL30N (&le; 7%)
            </span>
            <TrendingUp
              className={cn(
                'h-4 w-4',
                summary?.cll30n_status === 'FAIL' ? 'text-red-600' : 'text-purple-600'
              )}
            />
          </div>
          <p
            className={cn(
              'mt-1 text-2xl font-extrabold tabular-nums',
              summary?.cll30n_status === 'FAIL'
                ? 'text-red-600 dark:text-red-400'
                : 'text-purple-700 dark:text-purple-400'
            )}
          >
            {summary?.cll30n_pct ?? 0}%
          </p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            HĐ: {summary?.cll30n_count || 0} / {summary?.kh_cls_count || summary?.cll30n_count || 0}
          </p>
          <div className="mt-1.5">
            <Badge
              className={cn(
                'h-5 px-1.5 text-[10px] font-extrabold text-white',
                summary?.cll30n_status === 'FAIL'
                  ? 'bg-red-600 hover:bg-red-600'
                  : 'bg-emerald-600 hover:bg-emerald-600'
              )}
            >
              {summary?.cll30n_status === 'FAIL' ? 'KHÔNG ĐẠT (> 7%)' : 'ĐẠT (<= 7%)'}
            </Badge>
          </div>
        </div>

        {/* 6. CLPS 7N BT */}
        <div
          className={cn(
            'rounded-xl border border-l-4 bg-card p-3 shadow-xs',
            summary?.clps7n_status === 'FAIL'
              ? 'border-red-200 border-l-red-600 dark:border-red-900/60'
              : 'border-purple-200 border-l-purple-600 dark:border-purple-900/60'
          )}
        >
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-purple-700 dark:text-purple-400">
              PS7N BT (&le; 3%)
            </span>
            <TrendingUp
              className={cn(
                'h-4 w-4',
                summary?.clps7n_status === 'FAIL' ? 'text-red-600' : 'text-purple-600'
              )}
            />
          </div>
          <p
            className={cn(
              'mt-1 text-2xl font-extrabold tabular-nums',
              summary?.clps7n_status === 'FAIL'
                ? 'text-red-600 dark:text-red-400'
                : 'text-purple-700 dark:text-purple-400'
            )}
          >
            {summary?.clps7n_pct ?? 0}%
          </p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            HĐ: {summary?.clps7n_count || 0} / {summary?.kh_cls_count || summary?.cll30n_count || 0}
          </p>
          <div className="mt-1.5 flex items-center justify-between gap-1">
            <Badge
              className={cn(
                'h-5 px-1.5 text-[10px] font-extrabold text-white',
                summary?.clps7n_status === 'FAIL'
                  ? 'bg-red-600 hover:bg-red-600'
                  : 'bg-emerald-600 hover:bg-emerald-600'
              )}
            >
              {summary?.clps7n_status === 'FAIL' ? 'KHÔNG ĐẠT' : 'ĐẠT'}
            </Badge>
            <button
              type="button"
              onClick={() => setClpsModalOpen(true)}
              className="inline-flex items-center gap-0.5 text-[11px] font-bold text-purple-700 hover:underline dark:text-purple-400"
            >
              <Info className="h-3 w-3" />
              Chi tiết
            </button>
          </div>
        </div>

        {/* 7. CLPN 7N TK */}
        <div
          className={cn(
            'rounded-xl border border-l-4 bg-card p-3 shadow-xs',
            summary?.clpn7n_tk_status === 'FAIL'
              ? 'border-red-200 border-l-red-600 dark:border-red-900/60'
              : 'border-purple-200 border-l-purple-600 dark:border-purple-900/60'
          )}
        >
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-purple-700 dark:text-purple-400">
              PS7N TK (&le; 3%)
            </span>
            <TrendingUp
              className={cn(
                'h-4 w-4',
                summary?.clpn7n_tk_status === 'FAIL' ? 'text-red-600' : 'text-purple-600'
              )}
            />
          </div>
          <p
            className={cn(
              'mt-1 text-2xl font-extrabold tabular-nums',
              summary?.clpn7n_tk_status === 'FAIL'
                ? 'text-red-600 dark:text-red-400'
                : 'text-purple-700 dark:text-purple-400'
            )}
          >
            {summary?.clpn7n_tk_pct ?? 0}%
          </p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            HĐ: {summary?.clpn7n_tk_count || 0} / {summary?.tk_volume_kpi || 0}
          </p>
          <div className="mt-1.5 flex items-center justify-between gap-1">
            <Badge
              className={cn(
                'h-5 px-1.5 text-[10px] font-extrabold text-white',
                summary?.clpn7n_tk_status === 'FAIL'
                  ? 'bg-red-600 hover:bg-red-600'
                  : 'bg-emerald-600 hover:bg-emerald-600'
              )}
            >
              {summary?.clpn7n_tk_status === 'FAIL' ? 'KHÔNG ĐẠT' : 'ĐẠT'}
            </Badge>
            <button
              type="button"
              onClick={() => void handleOpenClpnModal()}
              className="inline-flex items-center gap-0.5 text-[11px] font-bold text-purple-700 hover:underline dark:text-purple-400"
            >
              <Info className="h-3 w-3" />
              Chi tiết
            </button>
          </div>
        </div>

        {/* 8. Tổng Đúng Hẹn */}
        <div
          className={cn(
            'rounded-xl border border-l-4 bg-card p-3 shadow-xs',
            summary?.dung_hen_status === 'FAIL'
              ? 'border-red-200 border-l-red-600 dark:border-red-900/60'
              : 'border-emerald-200 border-l-emerald-600 dark:border-emerald-900/60'
          )}
        >
          <div className="flex items-center justify-between">
            <span className="text-[10px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-400">
              TỔNG ĐÚNG HẸN
            </span>
            <CheckCircle2
              className={cn(
                'h-4 w-4',
                summary?.dung_hen_status === 'FAIL' ? 'text-red-600' : 'text-emerald-600'
              )}
            />
          </div>
          <p
            className={cn(
              'mt-1 text-2xl font-extrabold tabular-nums',
              summary?.dung_hen_status === 'FAIL'
                ? 'text-red-600 dark:text-red-400'
                : 'text-emerald-700 dark:text-emerald-400'
            )}
          >
            {summary?.total_dung_hen_pct ?? 0}%
          </p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            Tổng KL: <strong className="text-foreground">{nf.format(summary?.total_work_volume || 0)}</strong> phiếu
          </p>
          <p className="text-[10.5px] text-muted-foreground">
            TK &gt;72H: <strong className={cn((summary?.tk_gt_72h || 0) > 0 && 'text-red-600')}>{summary?.tk_gt_72h || 0}</strong> | BT &gt;24H:{' '}
            <strong className={cn((summary?.bt_gt_24h || 0) > 0 && 'text-red-600')}>{summary?.bt_gt_24h || 0}</strong>
          </p>
          <div className="mt-1.5">
            <Badge
              className={cn(
                'h-5 px-1.5 text-[10px] font-extrabold text-white',
                summary?.dung_hen_status === 'FAIL'
                  ? 'bg-red-600 hover:bg-red-600'
                  : 'bg-emerald-600 hover:bg-emerald-600'
              )}
            >
              {summary?.dung_hen_status === 'FAIL' ? 'KHÔNG ĐẠT (< 97.2%)' : 'ĐẠT (>= 97.2%)'}
            </Badge>
          </div>
        </div>
      </div>

      {/* ── HÀNG 2: CHĂM SÓC KHÁCH HÀNG (4 THẺ KPI DỊCH VỤ) ── */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="h-5 w-1.5 rounded-full bg-sky-600" />
            <h3 className="text-xs font-extrabold uppercase tracking-wider text-sky-700 dark:text-sky-400">
              CHĂM SÓC KHÁCH HÀNG (CÔNG NỢ &amp; RỜI MẠNG)
            </h3>
            <span className="text-[11px] text-muted-foreground">
              {report?.dich_vu?.scoped
                ? `(Đang tổng hợp theo ${dvSummary?.count || 0} NV đang lọc)`
                : '(Sheet KPI Dịch Vụ — toàn đơn vị)'}
            </span>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-7 gap-1 px-2.5 text-xs font-bold text-sky-700 dark:text-sky-400"
            onClick={() => void handleRefreshDichVu()}
            disabled={refreshingDv}
          >
            <RefreshCw className={cn('h-3 w-3', refreshingDv && 'animate-spin')} />
            Cập nhật CSKH
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {/* % Công nợ */}
          <div
            className={cn(
              'rounded-xl border border-l-4 bg-card p-3 shadow-xs',
              dvSummary?.avg_ti_le_da_tt !== null &&
                dvSummary?.avg_ti_le_da_tt !== undefined &&
                dvSummary.avg_ti_le_da_tt >= 95
                ? 'border-emerald-200 border-l-emerald-600 dark:border-emerald-900/60'
                : 'border-orange-200 border-l-orange-600 dark:border-orange-900/60'
            )}
          >
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-sky-700 dark:text-sky-400">
                % CÔNG NỢ (J)
              </span>
              <Wallet className="h-4 w-4 text-sky-600" />
            </div>
            <p
              className={cn(
                'mt-1 text-2xl font-extrabold tabular-nums',
                dvSummary?.avg_ti_le_da_tt !== null &&
                  dvSummary?.avg_ti_le_da_tt !== undefined &&
                  dvSummary.avg_ti_le_da_tt >= 95
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-orange-700 dark:text-orange-400'
              )}
            >
              {dvSummary?.avg_ti_le_da_tt !== null && dvSummary?.avg_ti_le_da_tt !== undefined
                ? `${dvSummary.avg_ti_le_da_tt.toFixed(2)}%`
                : '—'}
            </p>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground">TB % công nợ</span>
              <Badge
                className={cn(
                  'h-5 px-1.5 text-[10px] font-extrabold text-white',
                  dvSummary?.avg_ti_le_da_tt !== null &&
                    dvSummary?.avg_ti_le_da_tt !== undefined &&
                    dvSummary.avg_ti_le_da_tt >= 95
                    ? 'bg-emerald-600 hover:bg-emerald-600'
                    : 'bg-red-600 hover:bg-red-600'
                )}
              >
                {dvSummary?.avg_ti_le_da_tt !== null && dvSummary?.avg_ti_le_da_tt !== undefined
                  ? dvSummary.avg_ti_le_da_tt >= 95
                    ? 'ĐẠT (>= 95%)'
                    : 'CHƯA ĐẠT (< 95%)'
                  : 'Chưa có'}
              </Badge>
            </div>
          </div>

          {/* RM Kế Hoạch Tháng */}
          <div className="rounded-xl border border-amber-200 border-l-4 border-l-amber-500 bg-card p-3 shadow-xs dark:border-amber-900/60">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-amber-700 dark:text-amber-400">
                RM KẾ HOẠCH THÁNG (M)
              </span>
              <TrendingDown className="h-4 w-4 text-amber-600" />
            </div>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-amber-700 dark:text-amber-400">
              {dvSummary && dvSummary.count > 0 ? nf.format(dvSummary.total_roi_mang_kh) : '—'}
            </p>
            <p className="mt-1.5 text-[11px] text-muted-foreground">Tổng RM kế hoạch tháng</p>
          </div>

          {/* Rời Mạng Dự Kiến */}
          <div className="rounded-xl border border-pink-200 border-l-4 border-l-red-600 bg-card p-3 shadow-xs dark:border-pink-900/60">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-red-700 dark:text-red-400">
                RỜI MẠNG DỰ KIẾN (T)
              </span>
              <TrendingDown className="h-4 w-4 text-red-600" />
            </div>
            <p className="mt-1 text-2xl font-extrabold tabular-nums text-red-700 dark:text-red-400">
              {dvSummary && dvSummary.count > 0 ? nf.format(dvSummary.total_roi_mang_du_kien) : '—'}
            </p>
            <p className="mt-1.5 text-[11px] font-semibold">
              {dvSummary && dvSummary.count > 0 && dvSummary.total_roi_mang_kh > 0 ? (
                dvSummary.total_roi_mang_du_kien > dvSummary.total_roi_mang_kh ? (
                  <span className="text-red-600 dark:text-red-400">
                    ⬆ Vượt KH: +{nf.format(dvSummary.total_roi_mang_du_kien - dvSummary.total_roi_mang_kh)}
                  </span>
                ) : (
                  <span className="text-emerald-700 dark:text-emerald-400">
                    ✅ Trong KH: còn {nf.format(dvSummary.total_roi_mang_kh - dvSummary.total_roi_mang_du_kien)} buffer
                  </span>
                )
              ) : (
                <span className="text-muted-foreground">Tổng rời mạng dự kiến</span>
              )}
            </p>
          </div>

          {/* % RM Hiện Tại */}
          <div
            className={cn(
              'rounded-xl border border-l-4 bg-card p-3 shadow-xs',
              dvSummary?.avg_pct_rm_hien_tai !== null &&
                dvSummary?.avg_pct_rm_hien_tai !== undefined &&
                dvSummary.avg_pct_rm_hien_tai <= 1.5
                ? 'border-emerald-200 border-l-emerald-600 dark:border-emerald-900/60'
                : 'border-red-200 border-l-red-600 dark:border-red-900/60'
            )}
          >
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-extrabold uppercase tracking-wider text-sky-700 dark:text-sky-400">
                % RM HIỆN TẠI (U)
              </span>
              <Percent className="h-4 w-4 text-sky-600" />
            </div>
            <p
              className={cn(
                'mt-1 text-2xl font-extrabold tabular-nums',
                dvSummary?.avg_pct_rm_hien_tai !== null &&
                  dvSummary?.avg_pct_rm_hien_tai !== undefined &&
                  dvSummary.avg_pct_rm_hien_tai <= 1.5
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-red-700 dark:text-red-400'
              )}
            >
              {dvSummary?.avg_pct_rm_hien_tai !== null && dvSummary?.avg_pct_rm_hien_tai !== undefined
                ? `${dvSummary.avg_pct_rm_hien_tai.toFixed(2)}%`
                : '—'}
            </p>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="text-[11px] text-muted-foreground">TB % RM hiện tại</span>
              <Badge
                className={cn(
                  'h-5 px-1.5 text-[10px] font-extrabold text-white',
                  dvSummary?.avg_pct_rm_hien_tai !== null &&
                    dvSummary?.avg_pct_rm_hien_tai !== undefined &&
                    dvSummary.avg_pct_rm_hien_tai <= 1.5
                    ? 'bg-emerald-600 hover:bg-emerald-600'
                    : 'bg-red-600 hover:bg-red-600'
                )}
              >
                {dvSummary?.avg_pct_rm_hien_tai !== null && dvSummary?.avg_pct_rm_hien_tai !== undefined
                  ? dvSummary.avg_pct_rm_hien_tai <= 1.5
                    ? 'ĐẠT (<= 1.5%)'
                    : 'CHƯA ĐẠT (> 1.5%)'
                  : 'Chưa có'}
              </Badge>
            </div>
          </div>
        </div>
      </div>

      {/* ── HÀNG 3: THANH BỘ LỌC 2 TẦNG ── */}
      <div className="space-y-3 rounded-xl border border-border bg-card p-3.5 shadow-xs">
        {/* Top bar: Lọc nhanh + nút hành động */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 inline-flex items-center gap-1 text-xs font-extrabold text-foreground">
              <Filter className="h-3.5 w-3.5 text-primary" />
              Lọc Nhanh:
            </span>
            {(
              [
                { key: 'month_to_yesterday', label: 'Đầu tháng → Hôm qua (Mặc định)' },
                { key: 'all', label: 'Tất cả' },
                { key: 'today', label: 'Hôm nay' },
                { key: 'yesterday', label: 'Hôm qua' },
                { key: 'week', label: '7 Ngày qua' },
              ] as const
            ).map((btn) => (
              <Button
                key={btn.key}
                size="sm"
                variant={datePreset === btn.key ? 'default' : 'outline'}
                className="h-7 rounded-full px-3 text-[11px] font-bold"
                onClick={() => handleDatePreset(btn.key)}
              >
                {btn.label}
              </Button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {activeFilterCount > 0 && (
              <Badge variant="outline" className="h-7 border-primary/40 text-[11px] font-bold text-primary">
                Đang lọc: {activeFilterCount} mục
              </Badge>
            )}
            <Button
              size="sm"
              variant="ghost"
              className="h-7 gap-1 px-2 text-xs font-bold text-muted-foreground hover:text-destructive"
              onClick={handleResetAllFilters}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Đặt lại
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2.5 text-xs font-bold text-sky-700 dark:text-sky-400"
              onClick={() => void handleForceRefreshDb()}
              disabled={refreshingDb || loading}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', refreshingDb && 'animate-spin')} />
              Làm mới DB
            </Button>
            {canImportKpi && (
              <AutoCenterBadge
                running={Boolean(autoImportState?.running)}
                percent={autoImportState?.percent || 0}
                active={Boolean(autoImportConfig?.intervalEnabled || autoImportConfig?.dailyEnabled)}
                label={
                  autoImportConfig?.dailyEnabled && autoImportConfig?.dailyTimes?.length
                    ? `Auto Center · ${autoImportConfig.dailyTimes.join(', ')}`
                    : 'Auto Center'
                }
                className="h-7 px-2.5"
              />
            )}
          </div>
        </div>

        {/* Tầng 1: Từ ngày / Đến ngày / Tìm kiếm */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-12">
          <div className="lg:col-span-3">
            <label className="mb-1 block text-xs font-bold text-foreground">Từ Ngày (TG Hoàn tất)</label>
            <Input
              type="date"
              value={startDate}
              onChange={(e) => {
                setStartDate(e.target.value)
                setDatePreset('custom')
              }}
              className="h-9 text-xs font-semibold"
            />
          </div>
          <div className="lg:col-span-3">
            <label className="mb-1 block text-xs font-bold text-foreground">Đến Ngày (TG Hoàn tất)</label>
            <Input
              type="date"
              value={endDate}
              onChange={(e) => {
                setEndDate(e.target.value)
                setDatePreset('custom')
              }}
              className="h-9 text-xs font-semibold"
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-6">
            <label className="mb-1 block text-xs font-bold text-foreground">
              Tìm Kiếm Nhân Viên / Mã NV / Inside Acc
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Nhập tên nhân viên, mã NV hoặc Inside Account..."
                className="h-9 pl-8 pr-8 text-xs"
              />
              {searchInput && (
                <button
                  type="button"
                  onClick={() => setSearchInput('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-destructive"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Tầng 2: 4 Multi-select liên kết cấp bậc */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <MultiSelectDropdown
            label="Lọc Theo Đội Trưởng"
            icon={<Users className="h-3.5 w-3.5" />}
            options={options?.team_leads || []}
            value={selectedTeamLead}
            onChange={(next) => {
              setSelectedTeamLead(next)
              setSelectedPhuong([])
              setSelectedBlock([])
            }}
            placeholder="-- Tất cả Đội Trưởng --"
            unit="đội trưởng"
          />
          <MultiSelectDropdown
            label="Lọc Theo Vùng"
            icon={<Globe className="h-3.5 w-3.5" />}
            options={options?.regions || []}
            value={selectedRegion}
            onChange={setSelectedRegion}
            placeholder="-- Tất cả Vùng --"
            unit="vùng"
          />
          <MultiSelectDropdown
            label="Lọc Theo Phường"
            icon={<Building2 className="h-3.5 w-3.5" />}
            options={filteredPhuongs}
            value={selectedPhuong}
            onChange={(next) => {
              setSelectedPhuong(next)
              setSelectedBlock([])
            }}
            placeholder={`-- Tất cả Phường${selectedTeamLead.length ? ` (${filteredPhuongs.length})` : ''} --`}
            unit="phường"
          />
          <MultiSelectDropdown
            label="Lọc Theo Block"
            icon={<Grid3x3 className="h-3.5 w-3.5" />}
            options={filteredBlocks}
            value={selectedBlock}
            onChange={setSelectedBlock}
            placeholder={`-- Tất cả Block${selectedTeamLead.length || selectedPhuong.length ? ` (${filteredBlocks.length})` : ''} --`}
            unit="block"
          />
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-destructive">
          {error}
        </div>
      )}

      {/* ── HÀNG 4: BẢNG KPI CHI TIẾT THEO NHÂN VIÊN (20 CỘT) ── */}
      <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-extrabold tracking-tight text-foreground">
              BẢNG KPI CHI TIẾT THEO NHÂN VIÊN
            </h2>
            <Badge className="bg-primary text-xs font-bold text-primary-foreground">
              {sortedEmployees.length} Nhân viên
            </Badge>
            {ranking.eligibleCount > 0 && (
              <Badge
                variant="outline"
                className="border-amber-300 bg-amber-50 text-[11px] font-bold text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                title="Xét điểm cho nhân sự có Tổng KL (TK KPI + Bảo Trì + Swap) ≥ 1 trên 6 chỉ số: RT-TK, RT-BT, CLL30N, PS7N BT, PS7N TK (càng nhỏ càng cao điểm) và Tổng ĐH (càng cao càng cao điểm)."
              >
                Xếp hạng: {ranking.eligibleCount} NS (tối đa {ranking.maxScore}đ)
              </Badge>
            )}
            {report?.metadata?.last_sync_time && (
              <span className="text-[11px] text-muted-foreground">
                · Dữ liệu lúc: {report.metadata.last_sync_time} ({report.metadata.execution_time_ms}ms)
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <a
              href={getKpiExportUrl('all', currentFilters)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 text-xs font-bold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
            >
              <Download className="h-3.5 w-3.5" />
              Xuất Excel
            </a>
            <a
              href={getKpiExportUrl('phuong', currentFilters)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-xs font-bold text-foreground hover:bg-muted"
            >
              <Download className="h-3.5 w-3.5" />
              Xuất theo Phường
            </a>
          </div>
        </div>

        {/* Dải vinh danh Top 3 nhân sự xuất sắc theo bộ lọc hiện tại */}
        {ranking.top3.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-amber-200/80 bg-gradient-to-r from-amber-50/90 via-yellow-50/70 to-emerald-50/70 px-4 py-2 dark:border-amber-900/50 dark:from-amber-950/30 dark:via-yellow-950/20 dark:to-emerald-950/25">
            <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-amber-800 dark:text-amber-300">
              <Trophy className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
              TOP 3 XUẤT SẮC:
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {ranking.top3.map(({ employee, score }, i) => {
                const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : '🥉'
                return (
                  <button
                    key={employee.account}
                    type="button"
                    onClick={() => void handleOpenEmployee(employee)}
                    title={formatScoreBreakdownTooltip(score)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold transition-transform hover:scale-[1.02]',
                      i === 0
                        ? 'border-amber-400 bg-amber-100/90 text-amber-950 dark:border-amber-700 dark:bg-amber-900/50 dark:text-amber-100'
                        : i === 1
                          ? 'border-slate-300 bg-slate-100/90 text-slate-900 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-100'
                          : 'border-orange-300 bg-orange-100/80 text-orange-950 dark:border-orange-800 dark:bg-orange-950/50 dark:text-orange-100'
                    )}
                  >
                    <span>{medal} #{score.rank}</span>
                    <span>{employee.name || employee.account}</span>
                    <span className="rounded-full bg-white/80 px-1.5 py-0.2 text-[10px] font-extrabold text-emerald-700 dark:bg-black/30 dark:text-emerald-300">
                      {score.totalScore}/{score.maxScore}đ
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        <div className="relative">
          {loading && sortedEmployees.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-14 text-xs text-muted-foreground">
              <Loader2 className="h-5 w-5 animate-spin text-primary" />
              Đang nạp dữ liệu KPIs Tổng Quan từ PostgreSQL...
            </div>
          ) : (
            <div className={cn('max-h-[680px] overflow-auto bg-card', loading && 'opacity-60')}>
              <table className="w-full min-w-[1780px] border-separate border-spacing-0 text-xs">
                <thead className="sticky top-0 z-20 bg-white shadow-[0_1px_0_0_hsl(var(--border)),0_2px_6px_-2px_rgba(15,23,42,0.08)] dark:bg-slate-950">
                  {/* Nhóm Header Tầng 1 — 100% nền đặc (solid), không trong suốt khi cuộn */}
                  <tr className="h-9 bg-white text-[11px] font-extrabold uppercase dark:bg-slate-950">
                    <th
                      rowSpan={2}
                      className="w-11 border-b border-r border-border bg-slate-100 px-2 text-center align-middle text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                    >
                      STT
                    </th>
                    <th
                      rowSpan={2}
                      onClick={() => handleRequestSort('account')}
                      className="min-w-[190px] cursor-pointer border-b border-r border-border bg-slate-100 px-2.5 text-left align-middle text-slate-800 dark:bg-slate-800 dark:text-slate-100"
                    >
                      Nhân Viên (Inside Acc) {renderSortIcon('account')}
                    </th>
                    <th
                      rowSpan={2}
                      onClick={() => handleRequestSort('team_lead')}
                      className="min-w-[175px] cursor-pointer border-b border-r border-border bg-slate-100 px-2.5 text-left align-middle text-slate-800 dark:bg-slate-800 dark:text-slate-100"
                    >
                      Đội Trưởng / Vùng / Block {renderSortIcon('team_lead')}
                    </th>
                    <th
                      colSpan={4}
                      className="border-b border-r border-pink-200 bg-pink-100 px-2 text-center text-pink-800 dark:border-pink-900 dark:bg-[#3a1624] dark:text-pink-200"
                    >
                      CHĂM SÓC KHÁCH HÀNG
                    </th>
                    <th
                      colSpan={3}
                      className="border-b border-r border-blue-200 bg-blue-100 px-2 text-center text-blue-800 dark:border-blue-900 dark:bg-[#132540] dark:text-blue-200"
                    >
                      KHỐI LƯỢNG CÔNG VIỆC
                    </th>
                    <th
                      colSpan={2}
                      className="border-b border-r border-orange-200 bg-orange-100 px-2 text-center text-orange-800 dark:border-orange-900 dark:bg-[#382112] dark:text-orange-200"
                    >
                      TIẾN ĐỘ (RT)
                    </th>
                    <th
                      colSpan={3}
                      className="border-b border-r border-purple-200 bg-purple-100 px-2 text-center text-purple-800 dark:border-purple-900 dark:bg-[#2a183b] dark:text-purple-200"
                    >
                      CHẤT LƯỢNG (CLL)
                    </th>
                    <th
                      colSpan={3}
                      className="border-b border-r border-emerald-200 bg-emerald-100 px-2 text-center text-emerald-800 dark:border-emerald-900 dark:bg-[#102d20] dark:text-emerald-200"
                    >
                      CAM KẾT TIẾN ĐỘ
                    </th>
                    <th
                      rowSpan={2}
                      onClick={() => handleRequestSort('kpi_score')}
                      title="Tính điểm 6 chỉ số (RT-TK, RT-BT, CLL30N, PS7N BT, PS7N TK càng nhỏ càng cao; Tổng ĐH càng cao càng tốt) cho nhân sự có Tổng KL ≥ 1"
                      className="min-w-[126px] cursor-pointer whitespace-nowrap border-b border-r border-amber-200 bg-amber-100 px-2 text-center align-middle text-amber-900 dark:border-amber-900 dark:bg-[#3a2809] dark:text-amber-200"
                    >
                      ĐIỂM &amp; XẾP HẠNG {renderSortIcon('kpi_score')}
                    </th>
                    <th
                      rowSpan={2}
                      className="w-24 border-b border-border bg-slate-100 px-2 text-center align-middle text-slate-800 dark:bg-slate-800 dark:text-slate-100"
                    >
                      Thao Tác
                    </th>
                  </tr>

                  {/* Nhóm Header Tầng 2 — nền đặc 100%, liền khối với Tầng 1 */}
                  <tr className="h-10 bg-white text-[11px] font-bold dark:bg-slate-950">
                    <th
                      onClick={() => handleRequestSort('dv_ti_le_da_tt')}
                      className="min-w-[78px] cursor-pointer whitespace-nowrap border-b border-pink-200 bg-pink-50 px-2 text-center text-pink-800 dark:border-pink-900 dark:bg-[#2b121c] dark:text-pink-200"
                    >
                      % Công Nợ {renderSortIcon('dv_ti_le_da_tt')}
                    </th>
                    <th
                      onClick={() => handleRequestSort('dv_roi_mang_kh')}
                      className="min-w-[68px] cursor-pointer whitespace-nowrap border-b border-pink-200 bg-pink-50 px-2 text-center text-pink-800 dark:border-pink-900 dark:bg-[#2b121c] dark:text-pink-200"
                    >
                      RM KH {renderSortIcon('dv_roi_mang_kh')}
                    </th>
                    <th
                      onClick={() => handleRequestSort('dv_roi_mang_du_kien')}
                      className="min-w-[82px] cursor-pointer whitespace-nowrap border-b border-pink-200 bg-pink-50 px-2 text-center text-pink-800 dark:border-pink-900 dark:bg-[#2b121c] dark:text-pink-200"
                    >
                      RM Dự Kiến {renderSortIcon('dv_roi_mang_du_kien')}
                    </th>
                    <th
                      onClick={() => handleRequestSort('dv_pct_rm_hien_tai')}
                      className="min-w-[76px] cursor-pointer whitespace-nowrap border-b border-r border-pink-200 bg-pink-50 px-2 text-center text-pink-800 dark:border-pink-900 dark:bg-[#2b121c] dark:text-pink-200"
                    >
                      % RM HT {renderSortIcon('dv_pct_rm_hien_tai')}
                    </th>
                    <th
                      onClick={() => handleRequestSort('tk_kpi_volume')}
                      className="min-w-[88px] cursor-pointer whitespace-nowrap border-b border-blue-200 bg-blue-50 px-2 text-center text-blue-800 dark:border-blue-900 dark:bg-[#0f1c30] dark:text-blue-200"
                    >
                      TK (KPI) {renderSortIcon('tk_kpi_volume')}
                    </th>
                    <th
                      onClick={() => handleRequestSort('bt_volume')}
                      className="min-w-[88px] cursor-pointer whitespace-nowrap border-b border-blue-200 bg-blue-50 px-2 text-center text-blue-800 dark:border-blue-900 dark:bg-[#0f1c30] dark:text-blue-200"
                    >
                      Bảo Trì {renderSortIcon('bt_volume')}
                    </th>
                    <th
                      onClick={() => handleRequestSort('tk_swap_volume')}
                      className="min-w-[60px] cursor-pointer whitespace-nowrap border-b border-r border-blue-200 bg-blue-50 px-2 text-center text-blue-800 dark:border-blue-900 dark:bg-[#0f1c30] dark:text-blue-200"
                    >
                      Swap {renderSortIcon('tk_swap_volume')}
                    </th>
                    <th
                      onClick={() => handleRequestSort('rt_tk_hours')}
                      className="min-w-[92px] cursor-pointer whitespace-nowrap border-b border-orange-200 bg-orange-50 px-2 text-center text-orange-800 dark:border-orange-900 dark:bg-[#2b1a0e] dark:text-orange-200"
                    >
                      RT-TK (&le;18H) {renderSortIcon('rt_tk_hours')}
                    </th>
                    <th
                      onClick={() => handleRequestSort('rt_bt_hours')}
                      className="min-w-[88px] cursor-pointer whitespace-nowrap border-b border-r border-orange-200 bg-orange-50 px-2 text-center text-orange-800 dark:border-orange-900 dark:bg-[#2b1a0e] dark:text-orange-200"
                    >
                      RT-BT (&le;8H) {renderSortIcon('rt_bt_hours')}
                    </th>
                    <th
                      onClick={() => handleRequestSort('cll30n_pct')}
                      className="min-w-[92px] cursor-pointer whitespace-nowrap border-b border-r border-purple-200 bg-purple-50 px-2 text-center text-purple-800 dark:border-purple-900 dark:bg-[#20132e] dark:text-purple-200"
                    >
                      CLL30N (&le;7%) {renderSortIcon('cll30n_pct')}
                    </th>
                    <th
                      onClick={() => handleRequestSort('clps7n_pct')}
                      title="Phát sinh lặp lại 7 ngày từ dữ liệu Bảo Trì / CLL (CLPS 7N BT)"
                      className="min-w-[92px] cursor-pointer whitespace-nowrap border-b border-r border-purple-200 bg-purple-50 px-2 text-center text-purple-800 dark:border-purple-900 dark:bg-[#20132e] dark:text-purple-200"
                    >
                      PS7N BT (&le;3%) {renderSortIcon('clps7n_pct')}
                    </th>
                    <th
                      onClick={() => handleRequestSort('clpn7n_tk_pct')}
                      title="Triển Khai phát sinh Bảo Trì trong 7 ngày từ dữ liệu Triển Khai (CLPN 7N TK)"
                      className="min-w-[92px] cursor-pointer whitespace-nowrap border-b border-r border-purple-200 bg-purple-50 px-2 text-center text-purple-800 dark:border-purple-900 dark:bg-[#20132e] dark:text-purple-200"
                    >
                      PS7N TK (&le;3%) {renderSortIcon('clpn7n_tk_pct')}
                    </th>
                    <th
                      onClick={() => handleRequestSort('total_dung_hen_pct')}
                      className="min-w-[122px] cursor-pointer whitespace-nowrap border-b border-emerald-200 bg-emerald-50 px-2 text-center text-emerald-800 dark:border-emerald-900 dark:bg-[#0d2419] dark:text-emerald-200"
                    >
                      TỔNG ĐH (&ge;97.2%) {renderSortIcon('total_dung_hen_pct')}
                    </th>
                    <th
                      onClick={() => handleRequestSort('tk_dung_hen_pct')}
                      className="min-w-[74px] cursor-pointer whitespace-nowrap border-b border-emerald-200 bg-emerald-50 px-2 text-center text-emerald-800 dark:border-emerald-900 dark:bg-[#0d2419] dark:text-emerald-200"
                    >
                      ĐH TK (%) {renderSortIcon('tk_dung_hen_pct')}
                    </th>
                    <th
                      onClick={() => handleRequestSort('bt_dung_hen_pct')}
                      className="min-w-[74px] cursor-pointer whitespace-nowrap border-b border-r border-emerald-200 bg-emerald-50 px-2 text-center text-emerald-800 dark:border-emerald-900 dark:bg-[#0d2419] dark:text-emerald-200"
                    >
                      ĐH BT (%) {renderSortIcon('bt_dung_hen_pct')}
                    </th>
                  </tr>
                </thead>

                <tbody className="[&>tr>td]:border-b [&>tr>td]:border-border">
                  {sortedEmployees.length === 0 ? (
                    <tr>
                      <td colSpan={20} className="py-10 text-center text-muted-foreground">
                        Không có nhân viên nào khớp bộ lọc trong khoảng thời gian đã chọn.
                      </td>
                    </tr>
                  ) : (
                    sortedEmployees.slice(0, visibleCount).map((emp, idx) => {
                      const empScore = ranking.byAccount[emp.account]
                      return (
                      <tr key={emp.account} className="hover:bg-muted/40">
                        <td className="border-r border-border/60 px-2 py-2 text-center text-muted-foreground">
                          {idx + 1}
                        </td>
                        <td className="border-r border-border/60 px-2.5 py-2">
                          <div className="font-bold text-foreground">{emp.name}</div>
                          <div className="text-[11px]">
                            <span className="font-semibold text-blue-600 dark:text-blue-400">
                              {emp.account}
                            </span>
                            {emp.code && emp.code !== '-' && (
                              <span className="ml-1 text-muted-foreground">({emp.code})</span>
                            )}
                          </div>
                        </td>
                        <td className="border-r border-border/60 px-2.5 py-2">
                          {emp.team_lead === 'Chưa xác nhận' ? (
                            <span className="inline-flex items-center whitespace-nowrap rounded-full border border-amber-300 bg-amber-100 px-2 py-0.5 text-[10px] font-extrabold leading-none text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300">
                              ⚠️ Chưa xác nhận
                            </span>
                          ) : (
                            <div className="font-semibold text-foreground">{emp.team_lead}</div>
                          )}
                          <div className="mt-0.5 flex flex-wrap gap-1">
                            {emp.region && emp.region !== '-' && (
                              <span className="rounded-sm bg-blue-100 px-1 py-0.5 text-[10px] font-semibold text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                                {emp.region}
                              </span>
                            )}
                            {emp.block && emp.block !== '-' && (
                              <span className="rounded-sm bg-muted px-1 py-0.5 text-[10px] font-medium text-muted-foreground">
                                {emp.block}
                              </span>
                            )}
                          </div>
                        </td>

                        {/* 4 cột CSKH */}
                        <td className="bg-pink-50/30 px-1.5 py-2 text-center dark:bg-pink-950/10">
                          {emp.dv_ti_le_da_tt !== null ? (
                            <span
                              className={cn(
                                'font-extrabold',
                                emp.dv_ti_le_da_tt >= 95
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-600 dark:text-red-400'
                              )}
                            >
                              {emp.dv_ti_le_da_tt.toFixed(2)}%
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="bg-pink-50/30 px-1.5 py-2 text-center font-bold text-orange-700 dark:bg-pink-950/10 dark:text-orange-400">
                          {emp.dv_roi_mang_kh !== null ? nf.format(emp.dv_roi_mang_kh) : '—'}
                        </td>
                        <td className="bg-pink-50/30 px-1.5 py-2 text-center font-bold text-red-700 dark:bg-pink-950/10 dark:text-red-400">
                          {emp.dv_roi_mang_du_kien !== null ? nf.format(emp.dv_roi_mang_du_kien) : '—'}
                        </td>
                        <td className="border-r border-pink-200/70 bg-pink-50/30 px-1.5 py-2 text-center dark:border-pink-900/50 dark:bg-pink-950/10">
                          {emp.dv_pct_rm_hien_tai !== null ? (
                            <span
                              className={cn(
                                'font-extrabold',
                                emp.dv_pct_rm_hien_tai <= 1.5
                                  ? 'text-emerald-700 dark:text-emerald-400'
                                  : 'text-red-600 dark:text-red-400'
                              )}
                            >
                              {emp.dv_pct_rm_hien_tai.toFixed(2)}%
                            </span>
                          ) : (
                            <span className="text-muted-foreground">—</span>
                          )}
                        </td>

                        {/* 3 cột Khối lượng */}
                        <td className="whitespace-nowrap px-2 py-2 text-center">
                          <div className="font-extrabold tabular-nums text-blue-600 dark:text-blue-400">
                            {emp.tk_kpi_volume}
                          </div>
                          {emp.tk_gt_72h > 0 ? (
                            <span className="mt-1 inline-flex items-center whitespace-nowrap rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-extrabold leading-none text-white">
                              &gt;72H: {emp.tk_gt_72h}
                            </span>
                          ) : (
                            <div className="mt-0.5 whitespace-nowrap text-[10px] text-muted-foreground">
                              &gt;72H: 0
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-center">
                          <div className="font-extrabold tabular-nums text-teal-700 dark:text-teal-400">
                            {emp.bt_volume}
                          </div>
                          {emp.bt_gt_24h > 0 ? (
                            <span className="mt-1 inline-flex items-center whitespace-nowrap rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-extrabold leading-none text-white">
                              &gt;24H: {emp.bt_gt_24h}
                            </span>
                          ) : (
                            <div className="mt-0.5 whitespace-nowrap text-[10px] text-muted-foreground">
                              &gt;24H: 0
                            </div>
                          )}
                        </td>
                        <td className="border-r border-blue-200/70 px-1.5 py-2 text-center font-semibold tabular-nums text-muted-foreground dark:border-blue-900/50">
                          {emp.tk_swap_volume}
                        </td>

                        {/* 2 cột RT */}
                        <td className="whitespace-nowrap px-2 py-2 text-center">
                          {emp.rt_tk_hours !== null && emp.rt_tk_hours > 72.0 ? (
                            <span className="inline-flex items-center whitespace-nowrap rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-extrabold leading-none text-white">
                              {emp.rt_tk_fmt}
                            </span>
                          ) : (
                            <span
                              className={cn(
                                'font-extrabold tabular-nums',
                                emp.rt_tk_hours === null
                                  ? 'text-muted-foreground'
                                  : emp.rt_tk_hours <= 18.0
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-red-600 dark:text-red-400'
                              )}
                            >
                              {emp.rt_tk_fmt}
                            </span>
                          )}
                        </td>
                        <td className="whitespace-nowrap border-r border-orange-200/70 px-2 py-2 text-center dark:border-orange-900/50">
                          {emp.rt_bt_hours !== null && emp.rt_bt_hours > 24.0 ? (
                            <span className="inline-flex items-center whitespace-nowrap rounded-full bg-red-600 px-2 py-0.5 text-[11px] font-extrabold leading-none text-white">
                              {emp.rt_bt_fmt}
                            </span>
                          ) : (
                            <span
                              className={cn(
                                'font-extrabold tabular-nums',
                                emp.rt_bt_hours === null
                                  ? 'text-muted-foreground'
                                  : emp.rt_bt_hours <= 8.0
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : 'text-red-600 dark:text-red-400'
                              )}
                            >
                              {emp.rt_bt_fmt}
                            </span>
                          )}
                        </td>

                        {/* 3 cột CLL */}
                        <td className="border-r border-purple-200/60 bg-purple-50/30 px-1.5 py-2 text-center dark:border-purple-900/50 dark:bg-purple-950/10">
                          <div
                            className={cn(
                              'font-extrabold',
                              emp.cll30n_status === 'PASS'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            )}
                          >
                            {emp.cll30n_pct}%
                          </div>
                          <div className="text-[10px] text-muted-foreground">
                            {emp.kh_cls_count > 0
                              ? `(${emp.cll30n_count}/${emp.kh_cls_count})`
                              : `(${emp.cll30n_count})`}
                          </div>
                        </td>
                        <td className="border-r border-purple-200/60 bg-purple-50/30 px-1.5 py-2 text-center dark:border-purple-900/50 dark:bg-purple-950/10">
                          <div
                            className={cn(
                              'font-extrabold',
                              emp.clps7n_status === 'PASS'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            )}
                          >
                            {emp.clps7n_pct}%
                          </div>
                          <div className="text-[10px] text-muted-foreground">
                            {emp.kh_cls_count > 0
                              ? `(${emp.clps7n_count}/${emp.kh_cls_count})`
                              : `(${emp.clps7n_count})`}
                          </div>
                        </td>
                        <td className="border-r border-purple-200/60 bg-purple-50/30 px-1.5 py-2 text-center dark:border-purple-900/50 dark:bg-purple-950/10">
                          <div
                            className={cn(
                              'font-extrabold',
                              emp.clpn7n_tk_status === 'PASS'
                                ? 'text-emerald-700 dark:text-emerald-400'
                                : 'text-red-600 dark:text-red-400'
                            )}
                          >
                            {emp.clpn7n_tk_pct}%
                          </div>
                          <div className="text-[10px] text-muted-foreground">
                            {emp.tk_kpi_volume > 0
                              ? `(${emp.clpn7n_tk_count}/${emp.tk_kpi_volume})`
                              : `(${emp.clpn7n_tk_count})`}
                          </div>
                        </td>

                        {/* 3 cột Đúng Hẹn */}
                        <td className="whitespace-nowrap bg-emerald-50/30 px-2 py-2 text-center dark:bg-emerald-950/10">
                          <span
                            className={cn(
                              'inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-1 text-[10.5px] font-extrabold leading-none text-white',
                              emp.total_dung_hen_pct >= 97.2 ? 'bg-emerald-600' : 'bg-red-600'
                            )}
                          >
                            {emp.total_dung_hen_pct}%{' '}
                            {emp.total_dung_hen_pct >= 97.2 ? 'Đạt' : 'Chưa đạt'}
                          </span>
                        </td>
                        <td
                          className={cn(
                            'px-1.5 py-2 text-center font-extrabold',
                            emp.tk_dung_hen_pct >= 97.2
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-600 dark:text-red-400'
                          )}
                        >
                          {emp.tk_dung_hen_pct}%
                        </td>
                        <td
                          className={cn(
                            'border-r border-emerald-200/70 px-1.5 py-2 text-center font-extrabold dark:border-emerald-900/50',
                            emp.bt_dung_hen_pct >= 97.2
                              ? 'text-emerald-700 dark:text-emerald-400'
                              : 'text-red-600 dark:text-red-400'
                          )}
                        >
                          {emp.bt_dung_hen_pct}%
                        </td>

                        {/* Điểm & Xếp Hạng */}
                        <td
                          title={empScore ? formatScoreBreakdownTooltip(empScore) : undefined}
                          className="whitespace-nowrap border-r border-amber-200/70 bg-amber-50/35 px-2 py-2 text-center dark:border-amber-900/50 dark:bg-amber-950/15"
                        >
                          {empScore?.eligible && empScore.totalScore !== null ? (
                            <div className="flex flex-col items-center gap-0.5">
                              <span
                                className={cn(
                                  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-extrabold leading-none',
                                  empScore.rank === 1
                                    ? 'bg-amber-400 text-amber-950 shadow-xs'
                                    : empScore.rank === 2
                                      ? 'bg-slate-300 text-slate-900 dark:bg-slate-600 dark:text-white'
                                      : empScore.rank === 3
                                        ? 'bg-orange-300 text-orange-950 dark:bg-orange-700 dark:text-white'
                                        : 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200'
                                )}
                              >
                                {empScore.rank === 1
                                  ? '🥇'
                                  : empScore.rank === 2
                                    ? '🥈'
                                    : empScore.rank === 3
                                      ? '🥉'
                                      : ''}{' '}
                                #{empScore.rank}
                              </span>
                              <div className="text-[11px] font-extrabold tabular-nums text-foreground">
                                {empScore.totalScore}
                                <span className="text-[10px] font-medium text-muted-foreground">
                                  /{empScore.maxScore}đ
                                </span>
                              </div>
                            </div>
                          ) : (
                            <div className="flex flex-col items-center">
                              <span className="font-bold text-muted-foreground">—</span>
                              <span className="text-[9.5px] text-muted-foreground">Chưa xét</span>
                            </div>
                          )}
                        </td>

                        {/* Thao tác */}
                        <td className="px-2 py-2 text-center">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 rounded-lg px-2 text-[11px] font-bold"
                            onClick={() => void handleOpenEmployee(emp)}
                          >
                            Chi Tiết
                          </Button>
                        </td>
                      </tr>
                    )})
                  )}
                </tbody>
              </table>
            </div>
          )}

          {visibleCount < sortedEmployees.length && (
            <div className="border-t border-border py-2.5 text-center">
              <Button
                size="sm"
                variant="outline"
                className="text-xs font-bold"
                onClick={() => setVisibleCount((c) => c + 100)}
              >
                Xem thêm ({sortedEmployees.length - visibleCount} nhân viên)
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* ── MODAL 1: CHI TIẾT LOẠI GIAO DỊCH TRIỂN KHAI ── */}
      <Dialog open={txModalOpen} onOpenChange={setTxModalOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="text-sm font-extrabold">
              CHI TIẾT KHỐI LƯỢNG TỪNG LOẠI GIAO DỊCH TRIỂN KHAI
            </DialogTitle>
          </DialogHeader>
          <div className="max-h-[420px] overflow-auto rounded-lg border border-border bg-card">
            <table className="w-full border-separate border-spacing-0 text-xs">
              <thead className="sticky top-0 z-20 bg-slate-100 shadow-[0_1px_0_0_hsl(var(--border))] dark:bg-slate-800">
                <tr className="bg-slate-100 dark:bg-slate-800">
                  <th className="w-12 border-b border-border bg-slate-100 px-2.5 py-2 text-center font-bold dark:bg-slate-800">STT</th>
                  <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-bold dark:bg-slate-800">Phân Loại Giao Dịch</th>
                  <th className="w-24 border-b border-border bg-slate-100 px-2.5 py-2 text-center font-bold dark:bg-slate-800">Số Lượng</th>
                  <th className="w-24 border-b border-border bg-slate-100 px-2.5 py-2 text-center font-bold dark:bg-slate-800">Tỷ Lệ</th>
                </tr>
              </thead>
              <tbody className="[&>tr>td]:border-b [&>tr>td]:border-border">
                {(() => {
                  const entries = Object.entries(summary?.all_tx_type_counts || {}).sort(
                    (a, b) => b[1] - a[1]
                  )
                  const total = entries.reduce((acc, [, v]) => acc + v, 0)
                  if (!entries.length) {
                    return (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-muted-foreground">
                          Không có dữ liệu giao dịch trong kỳ đang lọc.
                        </td>
                      </tr>
                    )
                  }
                  return entries.map(([name, cnt], idx) => (
                    <tr key={name} className="hover:bg-muted/40">
                      <td className="px-2.5 py-2 text-center text-muted-foreground">{idx + 1}</td>
                      <td className="px-2.5 py-2 font-semibold">
                        {name}
                        {name.toLowerCase().includes('swap') && (
                          <span className="ml-2 inline-flex items-center whitespace-nowrap rounded-full bg-amber-500 px-2 py-0.5 text-[10px] font-bold leading-none text-white">
                            Swap
                          </span>
                        )}
                      </td>
                      <td className="px-2.5 py-2 text-center font-bold">{nf.format(cnt)}</td>
                      <td className="px-2.5 py-2 text-center">
                        <Badge variant="secondary" className="font-bold">
                          {total > 0 ? ((cnt / total) * 100).toFixed(1) : '0.0'}%
                        </Badge>
                      </td>
                    </tr>
                  ))
                })()}
              </tbody>
            </table>
          </div>
          <DialogFooter>
            <Button onClick={() => setTxModalOpen(false)}>Đóng</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── MODAL 2: CHI TIẾT LOẠI PHIẾU BẢO TRÌ ── */}
      <Dialog open={btModalOpen} onOpenChange={setBtModalOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="text-sm font-extrabold">
              CHI TIẾT KHỐI LƯỢNG TỪNG LOẠI PHIẾU BẢO TRÌ
            </DialogTitle>
          </DialogHeader>
          <div className="max-h-[420px] overflow-auto rounded-lg border border-border bg-card">
            <table className="w-full border-separate border-spacing-0 text-xs">
              <thead className="sticky top-0 z-20 bg-slate-100 shadow-[0_1px_0_0_hsl(var(--border))] dark:bg-slate-800">
                <tr className="bg-slate-100 dark:bg-slate-800">
                  <th className="w-12 border-b border-border bg-slate-100 px-2.5 py-2 text-center font-bold dark:bg-slate-800">STT</th>
                  <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-bold dark:bg-slate-800">Tình Trạng Lên Phiếu Bảo Trì</th>
                  <th className="w-24 border-b border-border bg-slate-100 px-2.5 py-2 text-center font-bold dark:bg-slate-800">Số Lượng</th>
                  <th className="w-24 border-b border-border bg-slate-100 px-2.5 py-2 text-center font-bold dark:bg-slate-800">Tỷ Lệ</th>
                </tr>
              </thead>
              <tbody className="[&>tr>td]:border-b [&>tr>td]:border-border">
                {(() => {
                  const entries = Object.entries(summary?.all_bt_type_counts || {}).sort(
                    (a, b) => b[1] - a[1]
                  )
                  const total = entries.reduce((acc, [, v]) => acc + v, 0)
                  if (!entries.length) {
                    return (
                      <tr>
                        <td colSpan={4} className="py-6 text-center text-muted-foreground">
                          Không có dữ liệu phiếu bảo trì trong kỳ đang lọc.
                        </td>
                      </tr>
                    )
                  }
                  return entries.map(([name, cnt], idx) => (
                    <tr key={name} className="hover:bg-muted/40">
                      <td className="px-2.5 py-2 text-center text-muted-foreground">{idx + 1}</td>
                      <td className="px-2.5 py-2 font-semibold">{name}</td>
                      <td className="px-2.5 py-2 text-center font-bold text-teal-700 dark:text-teal-400">
                        {nf.format(cnt)}
                      </td>
                      <td className="px-2.5 py-2 text-center">
                        <Badge variant="secondary" className="font-bold">
                          {total > 0 ? ((cnt / total) * 100).toFixed(1) : '0.0'}%
                        </Badge>
                      </td>
                    </tr>
                  ))
                })()}
              </tbody>
            </table>
          </div>
          <DialogFooter>
            <Button onClick={() => setBtModalOpen(false)}>Đóng</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── MODAL 3: CHI TIẾT CLPS 7N BT ── */}
      <Dialog open={clpsModalOpen} onOpenChange={setClpsModalOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-sm font-extrabold text-purple-700 dark:text-purple-400">
              CHI TIẾT CLPS 7N BT (CA LẶP PHÁT SINH &le; 7 NGÀY)
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between rounded-lg border border-border bg-muted/40 p-3">
              <span className="font-bold">
                Tỉ lệ CLPS 7N BT:{' '}
                <strong
                  className={cn(
                    'text-base',
                    summary?.clps7n_status === 'FAIL' ? 'text-red-600' : 'text-emerald-700'
                  )}
                >
                  {summary?.clps7n_pct ?? 0}%
                </strong>{' '}
                (Chuẩn &le; 3%)
              </span>
              <Badge
                className={cn(
                  'font-extrabold text-white',
                  summary?.clps7n_status === 'FAIL' ? 'bg-red-600' : 'bg-emerald-600'
                )}
              >
                {summary?.clps7n_status === 'FAIL' ? 'KHÔNG ĐẠT' : 'ĐẠT'}
              </Badge>
            </div>
            <p className="text-muted-foreground">
              Phiếu CLPS 7N BT là ca lặp có khoảng cách giữa <strong>TG Hoàn Tất</strong> và{' '}
              <strong>TG Hoàn Tất / Tạo CLPS</strong> &le; 7 ngày. Tổng số:{' '}
              <strong className="text-foreground">{summary?.clps7n_count || 0} HĐ</strong> trên tổng{' '}
              <strong className="text-foreground">{summary?.kh_cls_count || 0} HĐ KH Có Cls</strong>.
              Để xem danh sách từng HĐ cụ thể của nhân sự, bấm nút <strong>Chi Tiết</strong> ở dòng nhân viên tương ứng.
            </p>
          </div>
          <DialogFooter>
            <Button onClick={() => setClpsModalOpen(false)}>Đóng</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── MODAL 4: DANH SÁCH CLPN 7N TK ── */}
      <Dialog open={clpnModalOpen} onOpenChange={setClpnModalOpen}>
        <DialogContent className="max-w-5xl">
          <DialogHeader>
            <DialogTitle className="text-sm font-extrabold text-purple-700 dark:text-purple-400">
              DANH SÁCH CLPN 7N TK (BẢO TRÌ PHÁT SINH TRONG 7 NGÀY SAU TRIỂN KHAI)
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-bold">
                  Tỉ lệ: {summary?.clpn7n_tk_pct ?? 0}% (Chuẩn &le; 3%)
                </span>
                <Badge variant="outline" className="font-bold">
                  {filteredClpnItems.length} phiếu
                </Badge>
              </div>
              <Input
                value={clpnSearch}
                onChange={(e) => setClpnSearch(e.target.value)}
                placeholder="Tìm Số HĐ, KTV, Khách hàng..."
                className="h-8 w-64 text-xs"
              />
            </div>

            {clpnLoading ? (
              <div className="flex justify-center py-10">
                <Loader2 className="h-5 w-5 animate-spin text-primary" />
              </div>
            ) : (
              <div className="max-h-[460px] overflow-auto rounded-lg border border-border bg-card">
                <table className="w-full border-separate border-spacing-0 text-xs">
                  <thead className="sticky top-0 z-20 bg-slate-100 shadow-[0_1px_0_0_hsl(var(--border))] dark:bg-slate-800">
                    <tr className="bg-slate-100 dark:bg-slate-800">
                      <th className="w-10 border-b border-border bg-slate-100 px-2 py-2 text-center font-bold dark:bg-slate-800">STT</th>
                      <th className="border-b border-border bg-slate-100 px-2 py-2 text-left font-bold dark:bg-slate-800">Số HĐ</th>
                      <th className="border-b border-border bg-slate-100 px-2 py-2 text-left font-bold dark:bg-slate-800">Khách Hàng</th>
                      <th className="border-b border-border bg-slate-100 px-2 py-2 text-left font-bold dark:bg-slate-800">KTV Triển Khai</th>
                      <th className="border-b border-border bg-slate-100 px-2 py-2 text-left font-bold dark:bg-slate-800">Đội Trưởng</th>
                      <th className="border-b border-border bg-slate-100 px-2 py-2 text-left font-bold dark:bg-slate-800">Hoàn Tất TK</th>
                      <th className="border-b border-border bg-slate-100 px-2 py-2 text-left font-bold dark:bg-slate-800">TG Tạo BT</th>
                      <th className="border-b border-border bg-slate-100 px-2 py-2 text-center font-bold dark:bg-slate-800">Cách</th>
                      <th className="border-b border-border bg-slate-100 px-2 py-2 text-left font-bold dark:bg-slate-800">KTV Bảo Trì</th>
                      <th className="border-b border-border bg-slate-100 px-2 py-2 text-left font-bold dark:bg-slate-800">Lý Do / Nguyên Nhân</th>
                    </tr>
                  </thead>
                  <tbody className="[&>tr>td]:border-b [&>tr>td]:border-border">
                    {filteredClpnItems.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="py-8 text-center text-muted-foreground">
                          Không có phiếu CLPN 7N TK phù hợp.
                        </td>
                      </tr>
                    ) : (
                      filteredClpnItems.map((t, idx) => (
                        <tr key={`${t.so_hd}-${idx}`} className="hover:bg-muted/40">
                          <td className="px-2 py-1.5 text-center text-muted-foreground">{idx + 1}</td>
                          <td className="px-2 py-1.5 font-bold text-blue-600 dark:text-blue-400">
                            {t.so_hd}
                          </td>
                          <td className="px-2 py-1.5">{t.khach_hang || '-'}</td>
                          <td className="px-2 py-1.5">
                            <div className="font-bold text-purple-700 dark:text-purple-400">
                              {t.nv_trien_khai}
                            </div>
                            {t.ten_nv_tk && t.ten_nv_tk !== t.nv_trien_khai && (
                              <div className="text-[10.5px] text-muted-foreground">{t.ten_nv_tk}</div>
                            )}
                          </td>
                          <td className="px-2 py-1.5 text-muted-foreground">{t.team_lead || '-'}</td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-[11px]">{t.tk_hoan_tat || '-'}</td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-[11px]">{t.tg_tao_bt || '-'}</td>
                          <td className="whitespace-nowrap px-2 py-1.5 text-center">
                            <span className="inline-flex items-center whitespace-nowrap rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-extrabold leading-none text-red-700 dark:bg-red-950 dark:text-red-300">
                              {t.so_ngay !== null ? `${t.so_ngay} ngày` : '-'}
                            </span>
                          </td>
                          <td className="px-2 py-1.5 font-semibold text-teal-700 dark:text-teal-400">
                            {t.nv_bao_tri || '-'}
                          </td>
                          <td className="px-2 py-1.5">{t.ly_do || t.mo_ta || t.tinh_trang || '-'}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button onClick={() => setClpnModalOpen(false)}>Đóng</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* ── MODAL / DRAWER CHI TIẾT NHÂN VIÊN (5 TAB) ── */}
      <Dialog open={Boolean(selectedEmp)} onOpenChange={(o) => !o && setSelectedEmp(null)}>
        <DialogContent className="max-w-5xl">
          {selectedEmp && (
            <>
              <DialogHeader className="border-b border-border pb-2.5">
                <DialogTitle className="text-base font-extrabold">{selectedEmp.name}</DialogTitle>
                <p className="text-xs text-muted-foreground">
                  Account: <strong className="text-foreground">{selectedEmp.account}</strong> · Mã NV:{' '}
                  <strong className="text-foreground">{selectedEmp.code || '-'}</strong> · Đội Trưởng:{' '}
                  <strong className="text-foreground">{selectedEmp.team_lead}</strong> · Block:{' '}
                  <strong className="text-foreground">{selectedEmp.block}</strong>
                </p>
              </DialogHeader>

              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'tk', label: `Triển Khai (${empDetails?.tk_tickets?.length ?? 0})` },
                    { id: 'bt', label: `Bảo Trì (${empDetails?.bt_tickets?.length ?? 0})` },
                    { id: 'cll', label: `CLL30N (${empDetails?.cll_tickets?.length ?? 0})` },
                    { id: 'clps', label: `CLPS 7N BT (${empDetails?.clps7n_tickets?.length ?? 0})` },
                    { id: 'clpn', label: `CLPN 7N TK (${empDetails?.clpn7n_tickets?.length ?? 0})` },
                  ] as const
                ).map((t) => (
                  <Button
                    key={t.id}
                    size="sm"
                    variant={empTab === t.id ? 'default' : 'outline'}
                    className="h-7 px-2.5 text-xs font-bold"
                    onClick={() => setEmpTab(t.id)}
                  >
                    {t.label}
                  </Button>
                ))}
              </div>

              {empLoading ? (
                <div className="flex justify-center py-12">
                  <Loader2 className="h-5 w-5 animate-spin text-primary" />
                </div>
              ) : (
                <div className="max-h-[460px] overflow-auto rounded-lg border border-border bg-card">
                  {empTab === 'tk' && (
                    <table className="w-full border-separate border-spacing-0 text-xs">
                      <thead className="sticky top-0 z-20 bg-slate-100 shadow-[0_1px_0_0_hsl(var(--border))] dark:bg-slate-800">
                        <tr className="bg-slate-100 dark:bg-slate-800">
                          <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-bold dark:bg-slate-800">Số HĐ</th>
                          <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-bold dark:bg-slate-800">Gói / Loại GD</th>
                          <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-bold dark:bg-slate-800">TG Tạo / Hoàn Tất</th>
                          <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-center font-bold dark:bg-slate-800">RT</th>
                          <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-center font-bold dark:bg-slate-800">Đúng Hẹn</th>
                        </tr>
                      </thead>
                      <tbody className="[&>tr>td]:border-b [&>tr>td]:border-border">
                        {(empDetails?.tk_tickets || []).map((t, idx) => (
                          <tr key={idx} className="hover:bg-muted/40">
                            <td className="px-2.5 py-1.5 font-bold">
                              {t.contract_no}
                              {t.is_gsafe && (
                                <span className="ml-1.5 inline-flex items-center whitespace-nowrap rounded-full bg-red-600 px-1.5 py-0.5 text-[9.5px] font-bold leading-none text-white">
                                  Gsafe
                                </span>
                              )}
                              {t.is_swap && (
                                <span className="ml-1.5 inline-flex items-center whitespace-nowrap rounded-full bg-amber-500 px-1.5 py-0.5 text-[9.5px] font-bold leading-none text-white">
                                  Swap
                                </span>
                              )}
                            </td>
                            <td className="px-2.5 py-1.5">
                              <div>{t.service_package || '-'}</div>
                              <div className="text-[11px] text-muted-foreground">{t.tx_type}</div>
                            </td>
                            <td className="px-2.5 py-1.5 text-[11px]">
                              <div>Tạo: {t.dt_created || '-'}</div>
                              <div className="font-semibold">Xong: {t.dt_complete || '-'}</div>
                            </td>
                            <td className="whitespace-nowrap px-2.5 py-1.5 text-center font-extrabold">
                              <span
                                className={cn(
                                  t.rt_hours !== null && t.rt_hours > 72
                                    ? 'inline-flex items-center whitespace-nowrap rounded-full bg-red-600 px-2 py-0.5 leading-none text-white'
                                    : t.rt_hours !== null && t.rt_hours > 18
                                      ? 'text-red-600'
                                      : 'text-blue-600'
                                )}
                              >
                                {t.rt_fmt}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-2.5 py-1.5 text-center">
                              <span
                                className={cn(
                                  'inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold leading-none text-white',
                                  t.dung_hen === 1 ? 'bg-emerald-600' : 'bg-red-600'
                                )}
                              >
                                {t.dung_hen === 1 ? 'Đúng' : 'Trễ'}
                              </span>
                            </td>
                          </tr>
                        ))}
                        {!empDetails?.tk_tickets?.length && (
                          <tr>
                            <td colSpan={5} className="py-6 text-center text-muted-foreground">
                              Không có phiếu Triển Khai trong kỳ này.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  )}

                  {empTab === 'bt' && (
                    <table className="w-full border-separate border-spacing-0 text-xs">
                      <thead className="sticky top-0 z-20 bg-slate-100 shadow-[0_1px_0_0_hsl(var(--border))] dark:bg-slate-800">
                        <tr className="bg-slate-100 dark:bg-slate-800">
                          <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-bold dark:bg-slate-800">Số HĐ</th>
                          <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-bold dark:bg-slate-800">Khách Hàng / Loại Phiếu</th>
                          <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-bold dark:bg-slate-800">TG Tạo / Hoàn Tất</th>
                          <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-center font-bold dark:bg-slate-800">RT</th>
                          <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-center font-bold dark:bg-slate-800">Đúng Hẹn</th>
                        </tr>
                      </thead>
                      <tbody className="[&>tr>td]:border-b [&>tr>td]:border-border">
                        {(empDetails?.bt_tickets || []).map((t, idx) => (
                          <tr key={idx} className="hover:bg-muted/40">
                            <td className="px-2.5 py-1.5 font-bold">{t.contract_no}</td>
                            <td className="px-2.5 py-1.5">
                              <div>{t.customer_name || '-'}</div>
                              <div className="text-[11px] text-teal-700 dark:text-teal-400">
                                {t.tx_type}
                              </div>
                            </td>
                            <td className="px-2.5 py-1.5 text-[11px]">
                              <div>Tạo: {t.dt_created || '-'}</div>
                              <div className="font-semibold">Xong: {t.dt_complete || '-'}</div>
                            </td>
                            <td className="whitespace-nowrap px-2.5 py-1.5 text-center font-extrabold">
                              <span
                                className={cn(
                                  t.rt_hours !== null && t.rt_hours > 24
                                    ? 'inline-flex items-center whitespace-nowrap rounded-full bg-red-600 px-2 py-0.5 leading-none text-white'
                                    : t.rt_hours !== null && t.rt_hours > 8
                                      ? 'text-red-600'
                                      : 'text-teal-700'
                                )}
                              >
                                {t.rt_fmt}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-2.5 py-1.5 text-center">
                              <span
                                className={cn(
                                  'inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold leading-none text-white',
                                  t.dung_hen === 1 ? 'bg-emerald-600' : 'bg-red-600'
                                )}
                              >
                                {t.dung_hen === 1 ? 'Đúng' : 'Trễ'}
                              </span>
                            </td>
                          </tr>
                        ))}
                        {!empDetails?.bt_tickets?.length && (
                          <tr>
                            <td colSpan={5} className="py-6 text-center text-muted-foreground">
                              Không có phiếu Bảo Trì trong kỳ này.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  )}

                  {(empTab === 'cll' || empTab === 'clps') && (
                    <table className="w-full border-separate border-spacing-0 text-xs">
                      <thead className="sticky top-0 z-20 bg-slate-100 shadow-[0_1px_0_0_hsl(var(--border))] dark:bg-slate-800">
                        <tr className="bg-slate-100 dark:bg-slate-800">
                          <th className="w-10 border-b border-border bg-slate-100 px-2 py-2 text-center font-bold dark:bg-slate-800">STT</th>
                          <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-bold dark:bg-slate-800">Số HĐ</th>
                          <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-bold dark:bg-slate-800">Khách Hàng</th>
                          <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-bold dark:bg-slate-800">TG Hoàn Tất CLPS</th>
                          <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-bold dark:bg-slate-800">Tình Trạng Đầu Vào</th>
                          <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-bold dark:bg-slate-800">Hướng Xử Lý</th>
                        </tr>
                      </thead>
                      <tbody className="[&>tr>td]:border-b [&>tr>td]:border-border">
                        {((empTab === 'cll'
                          ? empDetails?.cll_tickets
                          : empDetails?.clps7n_tickets) || []
                        ).map((t, idx) => (
                          <tr key={idx} className="hover:bg-muted/40">
                            <td className="px-2 py-1.5 text-center text-muted-foreground">{idx + 1}</td>
                            <td className="px-2.5 py-1.5 font-bold">
                              {t.contract_no}
                              {t.is_clps_7n_bt && (
                                <span className="ml-1.5 inline-flex items-center whitespace-nowrap rounded-full bg-purple-100 px-2 py-0.5 text-[9.5px] font-bold leading-none text-purple-700 dark:bg-purple-950 dark:text-purple-300">
                                  CLPS 7N
                                </span>
                              )}
                            </td>
                            <td className="px-2.5 py-1.5">{t.customer_name || '-'}</td>
                            <td className="whitespace-nowrap px-2.5 py-1.5">{t.dt_complete || '-'}</td>
                            <td className="px-2.5 py-1.5">{t.tinh_trang_dau_vao || '-'}</td>
                            <td className="px-2.5 py-1.5 text-blue-700 dark:text-blue-400">
                              {t.huong_xu_ly || '-'}
                            </td>
                          </tr>
                        ))}
                        {!(empTab === 'cll'
                          ? empDetails?.cll_tickets?.length
                          : empDetails?.clps7n_tickets?.length) && (
                          <tr>
                            <td colSpan={6} className="py-6 text-center text-muted-foreground">
                              Không có ca lặp trong khoảng thời gian này.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  )}

                  {empTab === 'clpn' && (
                    <table className="w-full border-separate border-spacing-0 text-xs">
                      <thead className="sticky top-0 z-20 bg-slate-100 shadow-[0_1px_0_0_hsl(var(--border))] dark:bg-slate-800">
                        <tr className="bg-slate-100 dark:bg-slate-800">
                          <th className="w-10 border-b border-border bg-slate-100 px-2 py-2 text-center font-bold dark:bg-slate-800">STT</th>
                          <th className="border-b border-border bg-slate-100 px-2 py-2 text-left font-bold dark:bg-slate-800">Số HĐ</th>
                          <th className="border-b border-border bg-slate-100 px-2 py-2 text-left font-bold dark:bg-slate-800">Khách Hàng</th>
                          <th className="border-b border-border bg-slate-100 px-2 py-2 text-left font-bold dark:bg-slate-800">Hoàn Tất TK</th>
                          <th className="border-b border-border bg-slate-100 px-2 py-2 text-left font-bold dark:bg-slate-800">TG Tạo BT</th>
                          <th className="border-b border-border bg-slate-100 px-2 py-2 text-center font-bold dark:bg-slate-800">Cách</th>
                          <th className="border-b border-border bg-slate-100 px-2 py-2 text-left font-bold dark:bg-slate-800">KTV Bảo Trì</th>
                          <th className="border-b border-border bg-slate-100 px-2 py-2 text-left font-bold dark:bg-slate-800">Lý Do</th>
                        </tr>
                      </thead>
                      <tbody className="[&>tr>td]:border-b [&>tr>td]:border-border">
                        {(empDetails?.clpn7n_tickets || []).map((t, idx) => (
                          <tr key={idx} className="hover:bg-muted/40">
                            <td className="px-2 py-1.5 text-center text-muted-foreground">{idx + 1}</td>
                            <td className="px-2 py-1.5 font-bold">{t.so_hd}</td>
                            <td className="px-2 py-1.5">{t.khach_hang || '-'}</td>
                            <td className="whitespace-nowrap px-2 py-1.5">{t.tk_hoan_tat || '-'}</td>
                            <td className="whitespace-nowrap px-2 py-1.5">{t.tg_tao_bt || '-'}</td>
                            <td className="whitespace-nowrap px-2 py-1.5 text-center">
                              <span className="inline-flex items-center whitespace-nowrap rounded-full bg-red-100 px-2 py-0.5 text-[10px] font-bold leading-none text-red-700 dark:bg-red-950 dark:text-red-300">
                                {t.so_ngay !== null ? `${t.so_ngay} ngày` : '-'}
                              </span>
                            </td>
                            <td className="px-2 py-1.5 font-semibold text-teal-700">
                              {t.nv_bao_tri || '-'}
                            </td>
                            <td className="px-2 py-1.5">{t.ly_do || t.mo_ta || t.tinh_trang || '-'}</td>
                          </tr>
                        ))}
                        {!empDetails?.clpn7n_tickets?.length && (
                          <tr>
                            <td colSpan={8} className="py-6 text-center text-muted-foreground">
                              Không có phiếu CLPN 7N TK trong khoảng thời gian này.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  )}
                </div>
              )}

              <DialogFooter>
                <Button onClick={() => setSelectedEmp(null)}>Đóng</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* ── MODAL AUTO ĐỔ DATA KPIs (INSIDE) & LỊCH ĐỊNH KỲ ── */}
      {canImportKpi && (
        <KpiAutoImportModal
          open={importModalOpen}
          initialTab={importModalTab}
          onOpenChange={setImportModalOpen}
          config={autoImportConfig}
          state={autoImportState}
          history={autoImportHistory}
          counts={options?.counts}
          userChucDanh={options?.user_chuc_danh}
          onRefreshStatus={loadAutoImportStatus}
          onAfterManualUpload={async () => {
            await loadOptions(false)
            await loadReport(false)
          }}
        />
      )}
    </div>
  )
}

export default KpisTongQuanTab

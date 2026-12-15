import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  Award,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  Filter,
  Loader2,
  RefreshCw,
  Search,
  TrendingUp,
  Users,
  XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { downloadHoTroTrienKhaiCsv, fetchHoTroTrienKhaiReport } from './api'
import type {
  HoTroDailyPoint,
  HoTroTaskKey,
  HoTroTaskRow,
  HoTroTrienKhaiReportResponse,
} from './types'

type DatePreset = 'today' | '7d' | '30d' | 'month' | 'all' | 'custom'

const TYPE_META: Record<
  HoTroTaskKey,
  { label: string; color: string; bgSoft: string; border: string; text: string }
> = {
  bypass: {
    label: 'Bypass',
    color: '#2563EB',
    bgSoft: 'bg-blue-500/10',
    border: 'border-blue-500/30',
    text: 'text-blue-700 dark:text-blue-300',
  },
  port: {
    label: 'Cập Nhật Port',
    color: '#0D9488',
    bgSoft: 'bg-teal-500/10',
    border: 'border-teal-500/30',
    text: 'text-teal-700 dark:text-teal-300',
  },
  manual: {
    label: 'Phân Công Tay',
    color: '#D97706',
    bgSoft: 'bg-amber-500/10',
    border: 'border-amber-500/30',
    text: 'text-amber-700 dark:text-amber-300',
  },
  spam: {
    label: 'SpamPool',
    color: '#9333EA',
    bgSoft: 'bg-purple-500/10',
    border: 'border-purple-500/30',
    text: 'text-purple-700 dark:text-purple-300',
  },
}

const ALL_KEYS: HoTroTaskKey[] = ['bypass', 'port', 'manual', 'spam']

function fmtYmd(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function getPresetRange(preset: Exclude<DatePreset, 'custom'>): { from: string; to: string } {
  const now = new Date()
  const today = fmtYmd(now)
  if (preset === 'today') return { from: today, to: today }
  if (preset === '7d') {
    const start = new Date(now)
    start.setDate(start.getDate() - 6)
    return { from: fmtYmd(start), to: today }
  }
  if (preset === '30d') {
    const start = new Date(now)
    start.setDate(start.getDate() - 29)
    return { from: fmtYmd(start), to: today }
  }
  if (preset === 'month') {
    const start = new Date(now.getFullYear(), now.getMonth(), 1)
    return { from: fmtYmd(start), to: today }
  }
  return { from: '', to: '' }
}

function statusBadgeClass(status: string): string {
  if (status === 'Đã xử lý') {
    return 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
  }
  if (status === 'Thao tác không thành công') {
    return 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300'
  }
  if (status === 'Hủy') {
    return 'border-slate-400/40 bg-slate-500/10 text-slate-600 dark:text-slate-300'
  }
  return 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
}

const DailyTrendChart: React.FC<{
  data: HoTroDailyPoint[]
  visibleKeys: Record<HoTroTaskKey, boolean>
  onToggleKey: (k: HoTroTaskKey) => void
}> = ({ data, visibleKeys, onToggleKey }) => {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  const recentData = useMemo(() => (data.length > 31 ? data.slice(-31) : data), [data])
  const W = 720
  const H = 230
  const PL = 38
  const PR = 18
  const PT = 16
  const PB = 34
  const plotW = W - PL - PR
  const plotH = H - PT - PB

  const activeKeys = ALL_KEYS.filter((k) => visibleKeys[k])

  const maxY = useMemo(() => {
    let m = 1
    for (const d of recentData) {
      for (const k of activeKeys) {
        if (d[k] > m) m = d[k]
      }
    }
    return Math.max(4, Math.ceil(m * 1.15))
  }, [recentData, activeKeys])

  const xOf = (idx: number) => {
    if (recentData.length <= 1) return PL + plotW / 2
    return PL + (idx / (recentData.length - 1)) * plotW
  }
  const yOf = (val: number) => PT + plotH - (val / maxY) * plotH

  const gridTicks = [0, 0.25, 0.5, 0.75, 1].map((r) => Math.round(maxY * r))
  const hovered = hoverIdx !== null ? recentData[hoverIdx] : null

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <TrendingUp className="h-4 w-4 text-primary" />
          <h4 className="text-xs font-bold text-foreground">Xu hướng tác vụ theo ngày</h4>
          {data.length > 31 && (
            <span className="text-[11px] text-muted-foreground">(31 ngày gần nhất)</span>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {ALL_KEYS.map((k) => {
            const on = visibleKeys[k]
            return (
              <button
                key={k}
                type="button"
                onClick={() => onToggleKey(k)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold transition-opacity',
                  on ? 'border-border bg-card text-foreground' : 'border-border/50 bg-muted/40 text-muted-foreground opacity-50'
                )}
              >
                <span className="h-2 w-2 rounded-full" style={{ backgroundColor: TYPE_META[k].color }} />
                {TYPE_META[k].label}
              </button>
            )
          })}
        </div>
      </div>

      {recentData.length === 0 ? (
        <div className="flex h-[220px] items-center justify-center rounded-lg border border-dashed border-border text-xs text-muted-foreground">
          Chưa có dữ liệu theo ngày trong khoảng thời gian đã chọn.
        </div>
      ) : (
        <div className="relative">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="h-[230px] w-full select-none overflow-visible"
            onMouseLeave={() => setHoverIdx(null)}
          >
            {/* Grid ngang */}
            {gridTicks.map((t, i) => {
              const y = yOf(t)
              return (
                <g key={i}>
                  <line
                    x1={PL}
                    y1={y}
                    x2={W - PR}
                    y2={y}
                    stroke="currentColor"
                    className="text-border"
                    strokeDasharray="3 3"
                    strokeWidth={1}
                  />
                  <text
                    x={PL - 8}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-muted-foreground text-[10px]"
                  >
                    {t}
                  </text>
                </g>
              )
            })}

            {/* Các đường dữ liệu */}
            {activeKeys.map((k) => {
              const pts = recentData.map((d, i) => `${xOf(i)},${yOf(d[k])}`).join(' ')
              return (
                <g key={k}>
                  <polyline
                    fill="none"
                    stroke={TYPE_META[k].color}
                    strokeWidth={2.2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    points={pts}
                  />
                  {recentData.map((d, i) => (
                    <circle
                      key={i}
                      cx={xOf(i)}
                      cy={yOf(d[k])}
                      r={hoverIdx === i ? 4.5 : 2.8}
                      fill={TYPE_META[k].color}
                      stroke="#ffffff"
                      strokeWidth={1}
                    />
                  ))}
                </g>
              )
            })}

            {/* Nhãn trục X & vùng bắt chuột */}
            {recentData.map((d, i) => {
              const step = Math.max(1, Math.ceil(recentData.length / 10))
              const showLbl = i === 0 || i === recentData.length - 1 || i % step === 0
              const cx = xOf(i)
              const slotW = recentData.length > 1 ? plotW / (recentData.length - 1) : plotW
              return (
                <g key={d.dateIso}>
                  {hoverIdx === i && (
                    <line
                      x1={cx}
                      y1={PT}
                      x2={cx}
                      y2={PT + plotH}
                      stroke="currentColor"
                      className="text-primary/40"
                      strokeWidth={1.2}
                    />
                  )}
                  {showLbl && (
                    <text
                      x={cx}
                      y={H - 10}
                      textAnchor="middle"
                      className="fill-muted-foreground text-[10px]"
                    >
                      {d.shortLabel}
                    </text>
                  )}
                  <rect
                    x={Math.max(PL, cx - slotW / 2)}
                    y={PT}
                    width={slotW}
                    height={plotH}
                    fill="transparent"
                    onMouseEnter={() => setHoverIdx(i)}
                  />
                </g>
              )
            })}
          </svg>

          {hovered && (
            <div className="pointer-events-none absolute right-2 top-2 rounded-lg border border-border bg-popover/95 px-2.5 py-2 text-[11px] shadow-md">
              <div className="mb-1 font-bold text-foreground">
                Ngày {hovered.dateLabel} · Tổng: {hovered.total}
              </div>
              <div className="grid grid-cols-2 gap-x-3 gap-y-0.5">
                {ALL_KEYS.map((k) => (
                  <div key={k} className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 text-muted-foreground">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: TYPE_META[k].color }} />
                      {TYPE_META[k].label}:
                    </span>
                    <strong className="text-foreground">{hovered[k]}</strong>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

const HoTroTrienKhaiTab: React.FC = () => {
  const initRange = useMemo(() => getPresetRange('month'), [])
  const [preset, setPreset] = useState<DatePreset>('month')
  const [dateFrom, setDateFrom] = useState(initRange.from)
  const [dateTo, setDateTo] = useState(initRange.to)
  const [taskType, setTaskType] = useState<'' | HoTroTaskKey>('')
  const [statusFilter, setStatusFilter] = useState('')
  const [doiTruong, setDoiTruong] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [searchQuery, setSearchQuery] = useState('')

  const [data, setData] = useState<HoTroTrienKhaiReportResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')

  const [visibleLines, setVisibleLines] = useState<Record<HoTroTaskKey, boolean>>({
    bypass: true,
    port: true,
    manual: true,
    spam: true,
  })
  const [topTab, setTopTab] = useState<'all' | HoTroTaskKey>('all')
  const [insightTab, setInsightTab] = useState<'bypass' | 'leader'>('leader')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)

  const loadData = useCallback(
    async (force = false) => {
      if (force) setRefreshing(true)
      else setLoading(true)
      setError('')
      try {
        const res = await fetchHoTroTrienKhaiReport({
          dateFrom,
          dateTo,
          taskType,
          status: statusFilter,
          doiTruong,
          search: searchQuery,
          force,
        })
        setData(res)
        setPage(1)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Không tải được Báo Cáo Hỗ Trợ Triển Khai'
        setError(msg)
        toast.error(msg)
      } finally {
        setLoading(false)
        setRefreshing(false)
      }
    },
    [dateFrom, dateTo, taskType, statusFilter, doiTruong, searchQuery]
  )

  useEffect(() => {
    void loadData(false)
  }, [loadData])

  const handleSelectPreset = (next: Exclude<DatePreset, 'custom'>) => {
    setPreset(next)
    const r = getPresetRange(next)
    setDateFrom(r.from)
    setDateTo(r.to)
  }

  const handleExport = async () => {
    setExporting(true)
    try {
      const fn = await downloadHoTroTrienKhaiCsv({
        dateFrom,
        dateTo,
        taskType,
        status: statusFilter,
        doiTruong,
        search: searchQuery,
      })
      toast.success(`Đã xuất file ${fn}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Xuất CSV thất bại')
    } finally {
      setExporting(false)
    }
  }

  const rows = data?.rows ?? []
  const totalPages = Math.max(1, Math.ceil(rows.length / pageSize))
  const safePage = Math.min(page, totalPages)
  const pagedRows = useMemo(
    () => rows.slice((safePage - 1) * pageSize, safePage * pageSize),
    [rows, safePage, pageSize]
  )

  const statusCounts = data?.summary.statusCounts ?? {}
  const pendingCount = statusCounts['Chưa xử lý'] ?? 0
  const doneCount = statusCounts['Đã xử lý'] ?? 0
  const failedCount = statusCounts['Thao tác không thành công'] ?? 0
  const cancelCount = statusCounts['Hủy'] ?? 0

  const topList = data?.topEmployees?.[topTab] ?? []
  const topMax = Math.max(1, ...topList.map((x) => x.count))

  const renderDetailCell = (r: HoTroTaskRow) => {
    if (r.taskKey === 'bypass') {
      return (
        <div className="space-y-0.5 text-[11.5px]">
          <div className="font-medium text-foreground">{r.nguyenNhan1 || '—'}</div>
          {r.nguyenNhan2 && <div className="text-muted-foreground">{r.nguyenNhan2}</div>}
        </div>
      )
    }
    if (r.taskKey === 'port') {
      return (
        <div className="text-[11.5px]">
          <span className="font-medium text-foreground">{r.tapDiem || '—'}</span>
          {r.port && (
            <Badge variant="outline" className="ml-1.5 px-1.5 py-0 text-[10.5px]">
              Port {r.port}
            </Badge>
          )}
        </div>
      )
    }
    if (r.taskKey === 'manual') {
      return (
        <div className="space-y-0.5 text-[11.5px]">
          <div>
            {r.loaiTacVu && (
              <Badge variant="secondary" className="mr-1 px-1.5 py-0 text-[10px]">
                {r.loaiTacVu}
              </Badge>
            )}
            <span className="font-medium text-foreground">{r.nhanVienDen || r.blockDen || '—'}</span>
          </div>
          {(r.doiTacDen || r.blockDen) && (
            <div className="text-muted-foreground">
              {[r.doiTacDen, r.blockDen].filter(Boolean).join(' · ')}
            </div>
          )}
        </div>
      )
    }
    return <span className="text-[11.5px] text-muted-foreground">{r.tacVu || 'SpamPool'}</span>
  }

  return (
    <div className="space-y-3">
      {/* TẦNG 1: Thanh bộ lọc & hành động */}
      <section className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 text-xs font-bold text-foreground">
              <Filter className="h-3.5 w-3.5 text-primary" />
              Thời gian:
            </span>
            {(
              [
                ['today', 'Hôm nay'],
                ['7d', '7 ngày'],
                ['30d', '30 ngày'],
                ['month', 'Tháng này'],
                ['all', 'Tất cả'],
              ] as const
            ).map(([id, lbl]) => (
              <button
                key={id}
                type="button"
                onClick={() => handleSelectPreset(id)}
                className={cn(
                  'rounded-md border px-2 py-1 text-[11.5px] font-semibold transition-colors',
                  preset === id
                    ? 'border-primary/40 bg-primary text-primary-foreground'
                    : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                {lbl}
              </button>
            ))}

            <div className="flex items-center gap-1 pl-1">
              <Input
                type="date"
                value={dateFrom}
                onChange={(e) => {
                  setPreset('custom')
                  setDateFrom(e.target.value)
                }}
                className="h-7 w-[132px] px-2 text-xs"
              />
              <span className="text-xs text-muted-foreground">→</span>
              <Input
                type="date"
                value={dateTo}
                onChange={(e) => {
                  setPreset('custom')
                  setDateTo(e.target.value)
                }}
                className="h-7 w-[132px] px-2 text-xs"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {data?.meta.fetchedAt && (
              <span className="text-[11px] text-muted-foreground">
                Cập nhật: <strong>{data.meta.fetchedAt}</strong>
              </span>
            )}
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2.5 text-xs"
              disabled={refreshing || loading}
              onClick={() => void loadData(true)}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', refreshing && 'animate-spin')} />
              Làm mới
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="h-7 gap-1 px-2.5 text-xs"
              disabled={exporting || loading}
              onClick={() => void handleExport()}
            >
              {exporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
              Xuất Excel (CSV)
            </Button>
            <a
              href={data?.meta.sheetUrl || 'https://docs.google.com/spreadsheets/d/1Sw-qSbLzvVdcW4rj7ywEZBEzKI6w5M82EQeYJUpdx7M/edit#gid=0'}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-7 items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Mở Sheet
            </a>
          </div>
        </div>

        <div className="grid gap-2 border-t border-border/70 pt-2.5 sm:grid-cols-2 lg:grid-cols-12">
          <select
            value={doiTruong}
            onChange={(e) => setDoiTruong(e.target.value)}
            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs lg:col-span-3"
          >
            <option value="">Tất cả Đội Trưởng</option>
            {(data?.meta.doiTruongOptions ?? []).map((ld) => (
              <option key={ld} value={ld}>
                Đội Trưởng: {ld}
              </option>
            ))}
          </select>

          <select
            value={taskType}
            onChange={(e) => setTaskType(e.target.value as '' | HoTroTaskKey)}
            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs lg:col-span-2"
          >
            <option value="">Tất cả loại tác vụ</option>
            {ALL_KEYS.map((k) => (
              <option key={k} value={k}>
                {TYPE_META[k].label}
              </option>
            ))}
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="h-8 rounded-md border border-input bg-background px-2.5 text-xs lg:col-span-3"
          >
            <option value="">Tất cả trạng thái (Thao Tác)</option>
            {(data?.meta.statusOptions ?? ['Chưa xử lý', 'Đã xử lý', 'Hủy', 'Thao tác không thành công']).map((st) => (
              <option key={st} value={st}>
                {st}
              </option>
            ))}
          </select>

          <div className="flex gap-1.5 lg:col-span-4">
            <div className="relative flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') setSearchQuery(searchInput.trim())
                }}
                placeholder="Tìm Số HĐ, MSNV, Account, Tập Điểm, Nguyên nhân..."
                className="h-8 pl-8 text-xs"
              />
            </div>
            <Button
              type="button"
              size="sm"
              className="h-8 px-3 text-xs"
              onClick={() => setSearchQuery(searchInput.trim())}
            >
              Lọc
            </Button>
            {(taskType || statusFilter || doiTruong || searchQuery) && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-8 px-2 text-xs text-muted-foreground"
                onClick={() => {
                  setTaskType('')
                  setStatusFilter('')
                  setDoiTruong('')
                  setSearchInput('')
                  setSearchQuery('')
                }}
              >
                Xóa lọc
              </Button>
            )}
          </div>
        </div>
      </section>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
          {error}
        </div>
      )}

      {data && Object.keys(data.meta.sheetErrors || {}).length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-300">
          Cảnh báo tải một phần sheet: {Object.entries(data.meta.sheetErrors).map(([k, v]) => `${k} (${v})`).join(' · ')}
        </div>
      )}

      {loading && !data ? (
        <div className="space-y-3">
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} className="h-24 rounded-xl" />
            ))}
          </div>
          <Skeleton className="h-64 rounded-xl" />
        </div>
      ) : (
        <>
          {/* TẦNG 2: 5 Thẻ KPI Trạng Thái (Click để lọc nhanh) */}
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            <button
              type="button"
              onClick={() => setStatusFilter('')}
              className={cn(
                'rounded-xl border bg-card p-3.5 text-left shadow-xs transition-all hover:border-primary/40',
                statusFilter === '' ? 'border-primary/50 ring-1 ring-primary/20' : 'border-border'
              )}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                <span>Tổng Tác Vụ</span>
                <Badge variant="secondary" className="text-[10.5px]">
                  +{data?.summary.todayTotal ?? 0} hôm nay
                </Badge>
              </div>
              <div className="mt-1.5 text-2xl font-extrabold text-foreground">
                {(data?.summary.total ?? 0).toLocaleString('vi-VN')}
              </div>
              <div className="mt-1 text-[11px] text-muted-foreground">
                Tổng gốc trên Sheet: {(data?.meta.totalRaw ?? 0).toLocaleString('vi-VN')}
              </div>
            </button>

            <button
              type="button"
              onClick={() => setStatusFilter(statusFilter === 'Chưa xử lý' ? '' : 'Chưa xử lý')}
              className={cn(
                'rounded-xl border bg-card p-3.5 text-left shadow-xs transition-all hover:border-amber-500/50',
                statusFilter === 'Chưa xử lý'
                  ? 'border-amber-500 ring-1 ring-amber-500/30'
                  : 'border-amber-500/30'
              )}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-amber-700 dark:text-amber-300">
                <span>Chưa Xử Lý</span>
                <Clock className="h-4 w-4" />
              </div>
              <div className="mt-1.5 text-2xl font-extrabold text-amber-700 dark:text-amber-300">
                {pendingCount.toLocaleString('vi-VN')}
              </div>
              <div className="mt-1 text-[11px] text-muted-foreground">
                {data?.summary.total ? ((pendingCount * 100) / data.summary.total).toFixed(1) : '0.0'}% cần theo dõi
              </div>
            </button>

            <button
              type="button"
              onClick={() => setStatusFilter(statusFilter === 'Đã xử lý' ? '' : 'Đã xử lý')}
              className={cn(
                'rounded-xl border bg-card p-3.5 text-left shadow-xs transition-all hover:border-emerald-500/50',
                statusFilter === 'Đã xử lý'
                  ? 'border-emerald-500 ring-1 ring-emerald-500/30'
                  : 'border-emerald-500/30'
              )}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                <span>Đã Xử Lý</span>
                <CheckCircle2 className="h-4 w-4" />
              </div>
              <div className="mt-1.5 text-2xl font-extrabold text-emerald-700 dark:text-emerald-300">
                {doneCount.toLocaleString('vi-VN')}
              </div>
              <div className="mt-1 text-[11px] text-muted-foreground">
                Tỷ lệ hoàn thành: <strong>{data?.summary.doneRate ?? 0}%</strong>
              </div>
            </button>

            <button
              type="button"
              onClick={() =>
                setStatusFilter(
                  statusFilter === 'Thao tác không thành công' ? '' : 'Thao tác không thành công'
                )
              }
              className={cn(
                'rounded-xl border bg-card p-3.5 text-left shadow-xs transition-all hover:border-red-500/50',
                statusFilter === 'Thao tác không thành công'
                  ? 'border-red-500 ring-1 ring-red-500/30'
                  : 'border-red-500/30'
              )}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-red-700 dark:text-red-300">
                <span>Không Thành Công</span>
                <AlertTriangle className="h-4 w-4" />
              </div>
              <div className="mt-1.5 text-2xl font-extrabold text-red-700 dark:text-red-300">
                {failedCount.toLocaleString('vi-VN')}
              </div>
              <div className="mt-1 text-[11px] text-muted-foreground">
                Tỷ lệ lỗi: <strong>{data?.summary.errorRate ?? 0}%</strong>
              </div>
            </button>

            <button
              type="button"
              onClick={() => setStatusFilter(statusFilter === 'Hủy' ? '' : 'Hủy')}
              className={cn(
                'rounded-xl border bg-card p-3.5 text-left shadow-xs transition-all hover:border-slate-400',
                statusFilter === 'Hủy' ? 'border-slate-500 ring-1 ring-slate-400/40' : 'border-border'
              )}
            >
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                <span>Đã Hủy</span>
                <XCircle className="h-4 w-4" />
              </div>
              <div className="mt-1.5 text-2xl font-extrabold text-slate-600 dark:text-slate-300">
                {cancelCount.toLocaleString('vi-VN')}
              </div>
              <div className="mt-1 text-[11px] text-muted-foreground">
                {data?.summary.total ? ((cancelCount * 100) / data.summary.total).toFixed(1) : '0.0'}% tổng tác vụ
              </div>
            </button>
          </div>

          {/* TẦNG 3: 4 Thẻ theo Loại Tác Vụ */}
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {(data?.byType ?? []).map((bt) => {
              const meta = TYPE_META[bt.key]
              const isSelected = taskType === bt.key
              const sc = bt.statusCounts || {}
              const tot = Math.max(1, bt.total)
              const pDone = ((sc['Đã xử lý'] || 0) * 100) / tot
              const pPend = ((sc['Chưa xử lý'] || 0) * 100) / tot
              const pFail = ((sc['Thao tác không thành công'] || 0) * 100) / tot
              const pCan = ((sc['Hủy'] || 0) * 100) / tot
              return (
                <button
                  key={bt.key}
                  type="button"
                  onClick={() => setTaskType(isSelected ? '' : bt.key)}
                  className={cn(
                    'rounded-xl border bg-card p-3 text-left shadow-xs transition-all hover:border-primary/40',
                    isSelected ? `${meta.border} ring-1 ring-primary/25` : 'border-border'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-bold',
                        meta.bgSoft,
                        meta.border,
                        meta.text
                      )}
                    >
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: meta.color }} />
                      {bt.label}
                    </span>
                    <span className="text-[11px] font-semibold text-muted-foreground">
                      Hôm nay: <strong className="text-foreground">{bt.today}</strong>
                    </span>
                  </div>

                  <div className="mt-2 flex items-baseline justify-between">
                    <span className="text-xl font-extrabold text-foreground">
                      {bt.total.toLocaleString('vi-VN')}
                    </span>
                    <span className="text-[11px] text-emerald-700 dark:text-emerald-300">
                      HT {bt.doneRate}%
                    </span>
                  </div>

                  {/* Thanh phân bổ 4 trạng thái */}
                  <div className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    {pDone > 0 && <div style={{ width: `${pDone}%` }} className="bg-emerald-500" />}
                    {pPend > 0 && <div style={{ width: `${pPend}%` }} className="bg-amber-500" />}
                    {pFail > 0 && <div style={{ width: `${pFail}%` }} className="bg-red-500" />}
                    {pCan > 0 && <div style={{ width: `${pCan}%` }} className="bg-slate-400" />}
                  </div>

                  <div className="mt-1.5 flex flex-wrap gap-x-2.5 gap-y-0.5 text-[10.5px] text-muted-foreground">
                    <span>Chờ: <strong className="text-amber-700 dark:text-amber-300">{sc['Chưa xử lý'] || 0}</strong></span>
                    <span>Xong: <strong className="text-emerald-700 dark:text-emerald-300">{sc['Đã xử lý'] || 0}</strong></span>
                    <span>Lỗi: <strong className="text-red-700 dark:text-red-300">{sc['Thao tác không thành công'] || 0}</strong></span>
                    <span>Hủy: <strong>{sc['Hủy'] || 0}</strong></span>
                  </div>
                </button>
              )
            })}
          </div>

          {/* TẦNG 4: Biểu đồ xu hướng + Top 5 Nhân sự */}
          <div className="grid gap-3 lg:grid-cols-12">
            <section className="rounded-xl border border-border bg-card p-3.5 shadow-xs lg:col-span-7">
              <DailyTrendChart
                data={data?.dailySeries ?? []}
                visibleKeys={visibleLines}
                onToggleKey={(k) => setVisibleLines((prev) => ({ ...prev, [k]: !prev[k] }))}
              />
            </section>

            <section className="rounded-xl border border-border bg-card p-3.5 shadow-xs lg:col-span-5">
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Award className="h-4 w-4 text-amber-600" />
                  <h4 className="text-xs font-bold text-foreground">Top 5 Nhân sự gửi yêu cầu</h4>
                </div>
                <div className="flex flex-wrap gap-1">
                  {(['all', ...ALL_KEYS] as const).map((tk) => (
                    <button
                      key={tk}
                      type="button"
                      onClick={() => setTopTab(tk)}
                      className={cn(
                        'rounded-md border px-2 py-0.5 text-[10.5px] font-semibold transition-colors',
                        topTab === tk
                          ? 'border-primary/40 bg-primary text-primary-foreground'
                          : 'border-border bg-background text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {tk === 'all' ? 'Tất cả' : TYPE_META[tk].label}
                    </button>
                  ))}
                </div>
              </div>

              {topList.length === 0 ? (
                <div className="flex h-[200px] items-center justify-center rounded-lg border border-dashed border-border text-xs text-muted-foreground">
                  Chưa có dữ liệu nhân sự.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {topList.map((emp, idx) => (
                    <div key={emp.key} className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <span className="mr-1.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-primary/10 text-[10px] font-bold text-primary">
                            {idx + 1}
                          </span>
                          <span className="font-semibold text-foreground">{emp.name}</span>
                          <span className="ml-1.5 text-[11px] text-muted-foreground">
                            {[emp.msnv, emp.accountInside].filter(Boolean).join(' · ')}
                          </span>
                        </div>
                        <div className="shrink-0 text-right">
                          <strong className="text-foreground">{emp.count}</strong>
                          <span className="ml-1 text-[10.5px] text-emerald-700 dark:text-emerald-300">
                            ({emp.doneRate}% xong)
                          </span>
                        </div>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-primary transition-all"
                          style={{ width: `${Math.max(6, (emp.count * 100) / topMax)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>

          {/* Khối phân tích bổ trợ: Đội Trưởng / Nguyên Nhân Bypass */}
          <section className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Users className="h-4 w-4 text-primary" />
                <h4 className="text-xs font-bold text-foreground">Phân tích tổng hợp</h4>
              </div>
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => setInsightTab('leader')}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-[11px] font-semibold',
                    insightTab === 'leader'
                      ? 'border-primary/40 bg-primary text-primary-foreground'
                      : 'border-border bg-background text-muted-foreground hover:text-foreground'
                  )}
                >
                  Theo Đội Trưởng ({data?.byLeader.length ?? 0})
                </button>
                <button
                  type="button"
                  onClick={() => setInsightTab('bypass')}
                  className={cn(
                    'rounded-md border px-2.5 py-1 text-[11px] font-semibold',
                    insightTab === 'bypass'
                      ? 'border-primary/40 bg-primary text-primary-foreground'
                      : 'border-border bg-background text-muted-foreground hover:text-foreground'
                  )}
                >
                  Top Nguyên Nhân Bypass ({data?.bypassReasons.length ?? 0})
                </button>
              </div>
            </div>

            {insightTab === 'leader' ? (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-border bg-muted/40 text-left text-[11px] text-muted-foreground">
                      <th className="px-2.5 py-2 font-semibold">Đội Trưởng</th>
                      <th className="px-2 py-2 text-center font-semibold">Bypass</th>
                      <th className="px-2 py-2 text-center font-semibold">Cập Nhật Port</th>
                      <th className="px-2 py-2 text-center font-semibold">Phân Công Tay</th>
                      <th className="px-2 py-2 text-center font-semibold">SpamPool</th>
                      <th className="px-2 py-2 text-center font-semibold">Tổng</th>
                      <th className="px-2 py-2 text-center font-semibold">Chưa XL</th>
                      <th className="px-2 py-2 text-center font-semibold">Đã XL</th>
                      <th className="px-2 py-2 text-center font-semibold">% Hoàn thành</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(data?.byLeader ?? []).map((ld) => (
                      <tr key={ld.doiTruong} className="border-b border-border/60 hover:bg-muted/30">
                        <td className="px-2.5 py-1.5 font-semibold text-foreground">{ld.doiTruong}</td>
                        <td className="px-2 py-1.5 text-center">{ld.bypass}</td>
                        <td className="px-2 py-1.5 text-center">{ld.port}</td>
                        <td className="px-2 py-1.5 text-center">{ld.manual}</td>
                        <td className="px-2 py-1.5 text-center">{ld.spam}</td>
                        <td className="px-2 py-1.5 text-center font-bold text-foreground">{ld.total}</td>
                        <td className="px-2 py-1.5 text-center font-semibold text-amber-700 dark:text-amber-300">
                          {ld.pending}
                        </td>
                        <td className="px-2 py-1.5 text-center font-semibold text-emerald-700 dark:text-emerald-300">
                          {ld.done}
                        </td>
                        <td className="px-2 py-1.5 text-center font-bold">{ld.doneRate}%</td>
                      </tr>
                    ))}
                    {(data?.byLeader ?? []).length === 0 && (
                      <tr>
                        <td colSpan={9} className="py-6 text-center text-muted-foreground">
                          Không có dữ liệu tổng hợp theo Đội Trưởng.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="grid gap-2 sm:grid-cols-2">
                {(data?.bypassReasons ?? []).map((br, idx) => (
                  <div
                    key={`${br.nguyenNhan1}-${br.nguyenNhan2}-${idx}`}
                    className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="truncate font-semibold text-foreground">
                        {idx + 1}. {br.nguyenNhan1}
                      </div>
                      {br.nguyenNhan2 && (
                        <div className="truncate text-[11px] text-muted-foreground">{br.nguyenNhan2}</div>
                      )}
                    </div>
                    <div className="shrink-0 text-right">
                      <Badge variant="secondary" className="font-bold">
                        {br.count} ca ({br.pct}%)
                      </Badge>
                    </div>
                  </div>
                ))}
                {(data?.bypassReasons ?? []).length === 0 && (
                  <div className="col-span-2 py-6 text-center text-xs text-muted-foreground">
                    Không có dữ liệu nguyên nhân Bypass trong phạm vi đang lọc.
                  </div>
                )}
              </div>
            )}
          </section>

          {/* TẦNG 5: Bảng chi tiết tác vụ */}
          <section className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-bold text-foreground">
                  Chi tiết tác vụ ({rows.length.toLocaleString('vi-VN')}
                  {data?.meta.rowsTruncated ? ` / ${data.meta.totalFiltered.toLocaleString('vi-VN')}` : ''} dòng)
                </span>
                {(['', ...ALL_KEYS] as const).map((tk) => (
                  <button
                    key={tk || 'all'}
                    type="button"
                    onClick={() => setTaskType(tk)}
                    className={cn(
                      'rounded-md border px-2 py-0.5 text-[11px] font-semibold transition-colors',
                      taskType === tk
                        ? 'border-primary/40 bg-primary text-primary-foreground'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground'
                    )}
                  >
                    {tk === '' ? 'Tất cả' : TYPE_META[tk].label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 text-xs">
                <span className="text-muted-foreground">Hiển thị:</span>
                <select
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value) || 25)
                    setPage(1)
                  }}
                  className="h-7 rounded-md border border-input bg-background px-2 text-xs"
                >
                  <option value={25}>25 dòng</option>
                  <option value={50}>50 dòng</option>
                  <option value={100}>100 dòng</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-left text-[11px] text-muted-foreground">
                    <th className="px-2 py-2 font-semibold">ID</th>
                    <th className="px-2 py-2 font-semibold">Loại</th>
                    <th className="px-2 py-2 font-semibold">Số HĐ / SHD</th>
                    <th className="px-2 py-2 font-semibold">Nhân sự (MSNV / Account)</th>
                    <th className="px-2 py-2 font-semibold">Đội Trưởng</th>
                    <th className="px-2 py-2 font-semibold">
                      {taskType === 'bypass'
                        ? 'Nguyên Nhân 1 / 2'
                        : taskType === 'port'
                          ? 'Tập Điểm / Port'
                          : taskType === 'manual'
                            ? 'Chi tiết Phân Công'
                            : 'Thông tin chi tiết'}
                    </th>
                    <th className="px-2 py-2 font-semibold">Ngày Cập Nhật</th>
                    <th className="px-2 py-2 font-semibold">Thao Tác</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedRows.map((r) => {
                    const meta = TYPE_META[r.taskKey]
                    return (
                      <tr
                        key={`${r.taskKey}-${r.rowNum}-${r.id}`}
                        className="border-b border-border/60 hover:bg-muted/30"
                      >
                        <td className="px-2 py-2 font-mono text-[11px] text-muted-foreground">#{r.id}</td>
                        <td className="px-2 py-2">
                          <span
                            className={cn(
                              'inline-flex rounded border px-1.5 py-0.5 text-[10.5px] font-semibold',
                              meta.bgSoft,
                              meta.border,
                              meta.text
                            )}
                          >
                            {r.taskLabel}
                          </span>
                        </td>
                        <td className="px-2 py-2 font-mono font-bold text-foreground">{r.soHd || '—'}</td>
                        <td className="px-2 py-2">
                          <div className="font-semibold text-foreground">{r.hoTen}</div>
                          <div className="text-[11px] text-muted-foreground">
                            {[r.msnv, r.accountInside || r.email].filter(Boolean).join(' · ')}
                          </div>
                        </td>
                        <td className="px-2 py-2 text-[11.5px] text-muted-foreground">{r.doiTruong}</td>
                        <td className="px-2 py-2">{renderDetailCell(r)}</td>
                        <td className="whitespace-nowrap px-2 py-2 font-mono text-[11px] text-muted-foreground">
                          {r.ngayCapNhat || '—'}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2">
                          <Badge variant="outline" className={cn('text-[10.5px] font-semibold', statusBadgeClass(r.thaoTac))}>
                            {r.thaoTac}
                          </Badge>
                        </td>
                      </tr>
                    )
                  })}
                  {pagedRows.length === 0 && (
                    <tr>
                      <td colSpan={8} className="py-10 text-center text-muted-foreground">
                        Không tìm thấy tác vụ nào khớp bộ lọc hiện tại.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>

            {/* Phân trang */}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <span>
                Trang <strong>{safePage}</strong> / <strong>{totalPages}</strong> ({rows.length.toLocaleString('vi-VN')} dòng)
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-xs"
                  disabled={safePage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Trước
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-xs"
                  disabled={safePage >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  Sau
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  )
}

export default HoTroTrienKhaiTab

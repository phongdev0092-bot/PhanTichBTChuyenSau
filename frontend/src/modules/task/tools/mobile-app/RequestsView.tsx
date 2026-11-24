import React, { useMemo, useState } from 'react'
import {
  AlertCircle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FlaskConical,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import { cn } from '@/lib/utils'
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
import { EmptyState } from '@/components/common/EmptyState'
import { StatusBadge } from '@/components/common/StatusBadge'
import { useLanguage } from '@/contexts/LanguageContext'
import { mobileAppApi } from './api'
import { formatNowStrings } from './useRequestHistory'
import type { MobileTaskType, TrackedRequest } from './types'

type DateFilter = 'all' | 'today' | 'yesterday' | 'week'

const PAGE_SIZE = 10

const LOOKUP_TASK_OPTIONS: { value: MobileTaskType; label: string }[] = [
  { value: 'BYPASS', label: 'Bypass Công Suất' },
  { value: 'CLEAR', label: 'Clear Cls có SR' },
  { value: 'MYBAE', label: 'Bypass NT Mỹ Bảo' },
  { value: 'MANUAL', label: 'Phân Công Tay' },
  { value: 'SPAM', label: 'Tối Ưu Kênh Truyền' },
  { value: 'RESETMAC', label: 'Reset MAC' },
  { value: 'RECALL_PORT', label: 'Thu Hồi Port' },
]

interface RequestsViewProps {
  userEmail: string
  dryRun: boolean
  items: TrackedRequest[]
  loadingHistory?: boolean
  refreshingId: string | null
  refreshingAll: boolean
  lastError: string | null
  lastSyncedAt?: string | null
  onSetError: (msg: string | null) => void
  onAddRequest: (req: TrackedRequest) => void
  onRefreshOne: (req: TrackedRequest) => Promise<void>
  onRefreshAll: () => Promise<void>
  onRemoveOne: (id: string) => void
  onClearAll: () => void
  onLookupById: (taskType: MobileTaskType, id: string, taskName: string) => Promise<void>
}

function getDateRangeBounds(filter: DateFilter): { start: number; end: number } | null {
  if (filter === 'all') return null
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const dayMs = 24 * 60 * 60 * 1000
  if (filter === 'today') return { start: startOfToday, end: startOfToday + dayMs }
  if (filter === 'yesterday') return { start: startOfToday - dayMs, end: startOfToday }
  return { start: startOfToday - 6 * dayMs, end: startOfToday + dayMs }
}

function statusVariantFor(req: TrackedRequest): 'warning' | 'success' | 'danger' | 'neutral' {
  if (req.dryRun || req.id.startsWith('DRY-')) return 'neutral'
  const s = (req.status || '').toLowerCase()
  if (
    s.includes('không thành công') ||
    s.includes('chưa gửi') ||
    s.includes('chưa vào sheet') ||
    s.includes('chưa vào data base') ||
    s.includes('không tìm thấy') ||
    s.includes('không hợp lệ') ||
    s.includes('thất bại') ||
    s.includes('từ chối') ||
    s.includes('hủy') ||
    s.includes('lỗi') ||
    s.includes('fail')
  ) {
    return 'danger'
  }
  if (
    !req.pending ||
    s.includes('hoàn tất') ||
    s.includes('đã duyệt') ||
    s.includes('thành công') ||
    s.includes('đã xử lý') ||
    s.includes('xong') ||
    s.includes('chấp nhận')
  ) {
    return 'success'
  }
  return 'warning'
}

export const RequestsView: React.FC<RequestsViewProps> = ({
  userEmail,
  dryRun,
  items,
  loadingHistory = false,
  refreshingId,
  refreshingAll,
  lastError,
  lastSyncedAt,
  onSetError,
  onAddRequest,
  onRefreshOne,
  onRefreshAll,
  onRemoveOne,
  onClearAll,
  onLookupById,
}) => {
  const { t } = useLanguage()
  const [searchQuery, setSearchQuery] = useState('')
  const [dateFilter, setDateFilter] = useState<DateFilter>('all')
  const [currentPage, setCurrentPage] = useState(1)
  const [deleteTarget, setDeleteTarget] = useState<TrackedRequest | null>(null)
  const [clearDialogOpen, setClearDialogOpen] = useState(false)

  // Tra cứu mã yêu cầu có sẵn từ GAS
  const [lookupType, setLookupType] = useState<MobileTaskType>('BYPASS')
  const [lookupId, setLookupId] = useState('')
  const [lookingUp, setLookingUp] = useState(false)
  const [drySampleLoading, setDrySampleLoading] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    const bounds = getDateRangeBounds(dateFilter)
    return items.filter((item) => {
      if (bounds) {
        if (item.timestamp < bounds.start || item.timestamp >= bounds.end) {
          return false
        }
      }
      if (!q) return true
      return (
        item.shd.toLowerCase().includes(q) ||
        item.id.toLowerCase().includes(q) ||
        item.taskName.toLowerCase().includes(q) ||
        item.status.toLowerCase().includes(q) ||
        (item.note || '').toLowerCase().includes(q)
      )
    })
  }, [items, searchQuery, dateFilter])

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / PAGE_SIZE))
  const safePage = Math.min(currentPage, totalPages)
  const pageItems = useMemo(() => {
    const start = (safePage - 1) * PAGE_SIZE
    return filteredItems.slice(start, start + PAGE_SIZE)
  }, [filteredItems, safePage])

  const pendingCount = useMemo(
    () => items.filter((i) => i.pending && !i.dryRun && !i.id.startsWith('DRY-')).length,
    [items]
  )

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!lookupId.trim()) return
    setLookingUp(true)
    setNotice(null)
    onSetError(null)
    try {
      const opt = LOOKUP_TASK_OPTIONS.find((o) => o.value === lookupType)
      await onLookupById(lookupType, lookupId.trim(), opt?.label || lookupType)
      setLookupId('')
      setCurrentPage(1)
      setNotice(t('mobileApp.reqLookupSuccess'))
    } catch {
      // error handled via lastError
    } finally {
      setLookingUp(false)
    }
  }

  const handleCreateDrySample = async () => {
    setDrySampleLoading(true)
    setNotice(null)
    onSetError(null)
    try {
      const res = await mobileAppApi.submitTask({
        taskType: 'RESETMAC',
        shd: `SGH${String(Date.now()).slice(-6)}`,
        dry_run: true,
      })
      const now = formatNowStrings()
      onAddRequest({
        id: res.id || `DRY-${String(Date.now()).slice(-5)}`,
        taskType: 'RESETMAC',
        taskName: res.taskName || 'Reset MAC',
        shd: res.shd || 'SGH000001',
        status: res.status || 'Chế độ thử (chưa ghi Data Base)',
        note: res.msg,
        pending: false,
        dryRun: true,
        createdAt: now.createdAt,
        timestamp: now.timestamp,
        dateStr: now.dateStr,
      })
      setCurrentPage(1)
      setNotice(res.msg || t('mobileApp.reqDrySampleCreated'))
    } catch (err) {
      setNotice(null)
      onSetError(err instanceof Error ? err.message : 'Không thể tạo bản ghi thử')
    } finally {
      setDrySampleLoading(false)
    }
  }

  const dateFilterOptions: { id: DateFilter; label: string }[] = [
    { id: 'all', label: t('mobileApp.filterAll') },
    { id: 'today', label: t('common.today') },
    { id: 'yesterday', label: t('mobileApp.filterYesterday') },
    { id: 'week', label: t('common.days7') },
  ]

  return (
    <div className="space-y-3">
      {/* Thanh tổng quan & thao tác nhanh */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card p-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-foreground">
            {t('mobileApp.reqTitle')}
          </h2>
          <Badge variant="outline" className="font-mono text-[11px] tabular-nums">
            {userEmail}
          </Badge>
          <Badge variant="secondary" className="text-[11px] tabular-nums">
            {filteredItems.length} / {items.length}
          </Badge>
          {pendingCount > 0 && (
            <>
              <Badge
                variant="outline"
                className="border-amber-500/40 bg-amber-500/10 text-[11px] tabular-nums text-amber-700 dark:text-amber-300"
              >
                <Clock className="mr-1 h-3 w-3" />
                {pendingCount} {t('mobileApp.reqPending')}
              </Badge>
              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground tabular-nums">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                {t('mobileApp.reqAutoPolling')}
                {lastSyncedAt ? ` • ${lastSyncedAt}` : ''}
              </span>
            </>
          )}
          {pendingCount === 0 && lastSyncedAt && (
            <span className="text-[11px] text-muted-foreground tabular-nums">
              {t('mobileApp.reqLastSynced', { time: lastSyncedAt })}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {dryRun && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-xs"
              disabled={drySampleLoading}
              onClick={() => void handleCreateDrySample()}
            >
              <FlaskConical className="h-3.5 w-3.5" />
              <span>{t('mobileApp.reqCreateDrySample')}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs"
            disabled={refreshingAll || loadingHistory}
            onClick={() => void onRefreshAll()}
          >
            <RefreshCw className={cn('h-3.5 w-3.5', (refreshingAll || loadingHistory) && 'animate-spin')} />
            <span>{t('mobileApp.reqRefreshPending')}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs text-destructive hover:text-destructive"
            disabled={items.length === 0}
            onClick={() => setClearDialogOpen(true)}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{t('mobileApp.reqClearAll')}</span>
          </Button>
        </div>
      </div>

      {/* Thanh tra cứu trạng thái theo mã yêu cầu có sẵn trên GAS */}
      <form
        onSubmit={handleLookup}
        className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3 py-2"
      >
        <span className="text-xs font-medium text-muted-foreground">
          {t('mobileApp.reqLookupLabel')}:
        </span>
        <select
          aria-label={t('mobileApp.reqLookupTypeAria')}
          value={lookupType}
          onChange={(e) => setLookupType(e.target.value as MobileTaskType)}
          className="h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {LOOKUP_TASK_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <Input
          value={lookupId}
          onChange={(e) => setLookupId(e.target.value)}
          placeholder={t('mobileApp.reqLookupPlaceholder')}
          className="h-8 w-44 text-xs"
        />
        <Button
          type="submit"
          size="sm"
          className="h-8 gap-1.5 px-3 text-xs"
          disabled={lookingUp || !lookupId.trim()}
        >
          <Search className="h-3.5 w-3.5" />
          <span>{lookingUp ? t('common.processing') : t('mobileApp.reqLookupBtn')}</span>
        </Button>
      </form>

      {/* Thông báo lỗi / thành công */}
      {lastError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          <div className="flex items-center gap-2">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{lastError}</span>
          </div>
          <button
            type="button"
            onClick={() => onSetError(null)}
            aria-label={t('common.close')}
            className="rounded p-0.5 hover:bg-destructive/15"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{notice}</span>
          </div>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label={t('common.close')}
            className="rounded p-0.5 hover:bg-emerald-500/15"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Bộ lọc tìm kiếm + lọc ngày */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2">
        <div className="relative min-w-[220px] flex-1 max-w-sm">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value)
              setCurrentPage(1)
            }}
            placeholder={t('mobileApp.reqSearchPlaceholder')}
            className="h-8 pl-8 pr-7 text-xs"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('')
                setCurrentPage(1)
              }}
              aria-label={t('common.close')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1" role="group" aria-label={t('mobileApp.reqDateFilterAria')}>
          {dateFilterOptions.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => {
                setDateFilter(opt.id)
                setCurrentPage(1)
              }}
              className={cn(
                'h-7 rounded-md px-2.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                dateFilter === opt.id
                  ? 'bg-primary text-primary-foreground'
                  : 'bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground'
              )}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Bảng lịch sử yêu cầu mật độ cao */}
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        {loadingHistory && items.length === 0 ? (
          <div className="space-y-2 p-4" role="status" aria-busy="true">
            <Skeleton className="h-8 w-full rounded-md" />
            <Skeleton className="h-8 w-full rounded-md" />
            <Skeleton className="h-8 w-full rounded-md" />
          </div>
        ) : pageItems.length === 0 ? (
          <div className="p-6">
            <EmptyState
              title={items.length === 0 ? t('mobileApp.reqEmptyTitle') : t('mobileApp.reqNoMatchTitle')}
              description={items.length === 0 ? t('mobileApp.reqEmptyDesc') : t('mobileApp.reqNoMatchDesc')}
            />
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    <th className="px-3 py-2">{t('mobileApp.colId')}</th>
                    <th className="px-3 py-2">{t('mobileApp.colTask')}</th>
                    <th className="px-3 py-2">{t('mobileApp.colShd')}</th>
                    <th className="px-3 py-2">{t('mobileApp.colStatus')}</th>
                    <th className="px-3 py-2">{t('mobileApp.colTime')}</th>
                    <th className="px-3 py-2 text-right">{t('mobileApp.colActions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {pageItems.map((req) => {
                    const isRefreshing = refreshingId === req.id
                    const isDry = Boolean(req.dryRun || req.id.startsWith('DRY-'))
                    return (
                      <tr
                        key={`${req.taskType}-${req.id}-${req.shd}`}
                        className="transition-colors hover:bg-muted/35"
                      >
                        <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-foreground">
                          #{req.id}
                        </td>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-1.5">
                            <span className="font-medium text-foreground">{req.taskName}</span>
                            {isDry && (
                              <Badge
                                variant="outline"
                                className="h-4 border-amber-500/45 bg-amber-500/10 px-1.5 text-[10px] font-semibold text-amber-800 dark:text-amber-300"
                              >
                                {t('mobileApp.dryTag')}
                              </Badge>
                            )}
                          </div>
                          {req.note && (
                            <p className="mt-0.5 max-w-xs truncate text-[11px] text-muted-foreground" title={req.note}>
                              {req.note}
                            </p>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 font-mono font-semibold text-primary">
                          {req.shd}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2">
                          <StatusBadge variant={statusVariantFor(req)}>
                            {req.status}
                          </StatusBadge>
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">
                          <div>{req.createdAt}</div>
                          {req.updatedAt && (
                            <div className="text-[10.5px] text-muted-foreground/80">
                              ↻ {req.updatedAt}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3 py-2 text-right">
                          <div className="inline-flex items-center gap-1">
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 w-7 p-0"
                              disabled={isDry || isRefreshing || refreshingAll}
                              title={isDry ? t('mobileApp.reqDryNoRefresh') : t('common.refresh')}
                              aria-label={isDry ? t('mobileApp.reqDryNoRefresh') : t('common.refresh')}
                              onClick={() => void onRefreshOne(req)}
                            >
                              <RefreshCw className={cn('h-3.5 w-3.5', isRefreshing && 'animate-spin')} />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                              title={t('common.delete')}
                              aria-label={t('common.delete')}
                              onClick={() => setDeleteTarget(req)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {/* Phân trang */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
              <span className="tabular-nums">
                {t('mobileApp.pageSummary', {
                  page: String(safePage),
                  totalPages: String(totalPages),
                  total: String(filteredItems.length),
                })}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>{t('mobileApp.prevPage')}</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 gap-1 px-2 text-xs"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                >
                  <span>{t('mobileApp.nextPage')}</span>
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Dialog xác nhận xóa 1 yêu cầu */}
      <Dialog open={Boolean(deleteTarget)} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('mobileApp.reqDeleteOneTitle')}</DialogTitle>
            <DialogDescription>
              {deleteTarget
                ? t('mobileApp.reqDeleteOneDesc', { id: deleteTarget.id, shd: deleteTarget.shd })
                : ''}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setDeleteTarget(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                if (deleteTarget) onRemoveOne(deleteTarget.id)
                setDeleteTarget(null)
              }}
            >
              {t('common.delete')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Dialog xác nhận xóa toàn bộ lịch sử cục bộ */}
      <Dialog open={clearDialogOpen} onOpenChange={setClearDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('mobileApp.reqClearAllTitle')}</DialogTitle>
            <DialogDescription>{t('mobileApp.reqClearAllDesc')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setClearDialogOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                onClearAll()
                setClearDialogOpen(false)
                setCurrentPage(1)
              }}
            >
              {t('common.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

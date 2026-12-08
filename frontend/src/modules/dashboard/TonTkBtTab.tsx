import React, { useCallback, useEffect, useMemo, useState } from 'react'
import {
  AlertTriangle,
  BarChart3,
  ClipboardList,
  Download,
  Eye,
  FileText,
  RefreshCw,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { useBranch } from '@/contexts/BranchContext'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  exportRowsToCsv,
  fetchTonTkBtDashboard,
  syncTonTkBtDashboard,
} from './api'
import type { TonTicketItem, TonTkBtDashboardData } from './types'

type SubTab = 'summary' | 'details'
type TypeFilter = 'ALL' | 'TK' | 'BT'
type CondFilter = 'ALL' | 'TK_72H' | 'BT_24H' | 'TK_24H' | 'BT_12H' | 'EARLY_12_24'
type NoteFilter = 'ALL' | 'HAS_NOTE' | 'NO_NOTE'

interface OverdueModalProps {
  open: boolean
  onClose: () => void
  title: string
  badgeText: string
  tone: 'tk' | 'bt'
  items: TonTicketItem[]
  kindColLabel: string
  noteColLabel: string
  emptyNoteLabel: string
  onSelectNote: (item: TonTicketItem) => void
}

const OverdueTicketsModal: React.FC<OverdueModalProps> = ({
  open,
  onClose,
  title,
  badgeText,
  tone,
  items,
  kindColLabel,
  noteColLabel,
  emptyNoteLabel,
  onSelectNote,
}) => (
  <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
    <DialogContent className="max-w-4xl">
      <DialogHeader className="border-b border-border pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
          <DialogTitle
            className={cn(
              'text-sm font-extrabold',
              tone === 'tk'
                ? 'text-red-600 dark:text-red-400'
                : 'text-orange-600 dark:text-orange-400'
            )}
          >
            {title}
          </DialogTitle>
          <Badge
            className={cn(
              'font-bold text-white',
              tone === 'tk' ? 'bg-red-600 hover:bg-red-600' : 'bg-orange-600 hover:bg-orange-600'
            )}
          >
            {badgeText}
          </Badge>
        </div>
      </DialogHeader>

      <div className="max-h-[480px] overflow-auto rounded-lg border border-border bg-card">
        <table className="w-full border-separate border-spacing-0 text-xs">
          <thead className="sticky top-0 z-20 bg-slate-100 shadow-[0_1px_0_0_hsl(var(--border)),0_2px_6px_-2px_rgba(15,23,42,0.08)] dark:bg-slate-800">
            <tr className="bg-slate-100 dark:bg-slate-800">
              <th className="w-12 border-b border-border bg-slate-100 px-2.5 py-2 text-center font-extrabold dark:bg-slate-800">STT</th>
              <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-extrabold dark:bg-slate-800">Số HĐ (SHD)</th>
              <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-extrabold dark:bg-slate-800">Tên Khách Hàng</th>
              <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-extrabold dark:bg-slate-800">{kindColLabel}</th>
              <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-center font-extrabold dark:bg-slate-800">Thời Gian Tồn</th>
              <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-extrabold dark:bg-slate-800">Đội Trưởng</th>
              <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-left font-extrabold dark:bg-slate-800">Nhân Viên (KTV)</th>
              <th className="border-b border-border bg-slate-100 px-2.5 py-2 text-center font-extrabold dark:bg-slate-800">{noteColLabel}</th>
            </tr>
          </thead>
          <tbody className="[&>tr>td]:border-b [&>tr>td]:border-border">
            {items.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-8 text-center text-muted-foreground">
                  Không có phiếu quá hạn theo bộ lọc hiện tại.
                </td>
              </tr>
            ) : (
              items.map((row, idx) => (
                <tr key={row.id || idx} className="hover:bg-muted/40">
                  <td className="px-2.5 py-2 text-center text-muted-foreground">{idx + 1}</td>
                  <td className="px-2.5 py-2 font-extrabold text-blue-600 dark:text-blue-400">
                    {row.soHd}
                  </td>
                  <td className="px-2.5 py-2 font-bold text-foreground">{row.tenKh}</td>
                  <td className="px-2.5 py-2 text-muted-foreground">{row.loaiGd}</td>
                  <td className="px-2.5 py-2 text-center">
                    <Badge
                      className={cn(
                        'font-extrabold',
                        tone === 'tk'
                          ? 'bg-red-100 text-red-700 hover:bg-red-100 dark:bg-red-950 dark:text-red-300'
                          : 'bg-orange-100 text-orange-700 hover:bg-orange-100 dark:bg-orange-950 dark:text-orange-300'
                      )}
                    >
                      {row.tonHrs}h
                    </Badge>
                  </td>
                  <td className="px-2.5 py-2">{row.doiTruong}</td>
                  <td className="px-2.5 py-2 font-bold">
                    {row.nhanSu || '(chưa phân công)'}
                  </td>
                  <td className="px-2.5 py-2 text-center">
                    <Button
                      size="sm"
                      variant="outline"
                      className={cn(
                        'h-7 px-2 text-[11px] font-bold',
                        row.hasNote
                          ? 'border-emerald-400 text-emerald-700 dark:border-emerald-700 dark:text-emerald-400'
                          : 'border-amber-400 text-amber-700 dark:border-amber-700 dark:text-amber-400'
                      )}
                      onClick={() => onSelectNote(row)}
                    >
                      {row.hasNote ? 'Xem Note' : emptyNoteLabel}
                    </Button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <DialogFooter>
        <Button onClick={onClose}>Đóng</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
)

const TonTkBtTab: React.FC = () => {
  const { currentSelectedBranch } = useBranch()
  const activeBranch = currentSelectedBranch || 'SG01'

  const [loading, setLoading] = useState<boolean>(false)
  const [syncing, setSyncing] = useState<boolean>(false)
  const [error, setError] = useState<string>('')
  const [data, setData] = useState<TonTkBtDashboardData | null>(null)

  const [subTab, setSubTab] = useState<SubTab>('summary')
  const [doiTruong, setDoiTruong] = useState<string>('__ALL__')
  const [blockFilter, setBlockFilter] = useState<string>('__ALL__')
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('ALL')
  const [condFilter, setCondFilter] = useState<CondFilter>('ALL')
  const [noteFilter, setNoteFilter] = useState<NoteFilter>('ALL')
  const [search, setSearch] = useState<string>('')

  const [over72hOpen, setOver72hOpen] = useState<boolean>(false)
  const [over24hOpen, setOver24hOpen] = useState<boolean>(false)
  const [selectedNoteItem, setSelectedNoteItem] = useState<TonTicketItem | null>(null)

  const loadData = useCallback(
    async (force = false) => {
      setLoading(true)
      setError('')
      try {
        const res = await fetchTonTkBtDashboard(activeBranch, force)
        setData(res)
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Lỗi tải dữ liệu Tồn TK - BT'
        setError(msg)
        toast.error(msg)
      } finally {
        setLoading(false)
      }
    },
    [activeBranch]
  )

  useEffect(() => {
    void loadData(false)
  }, [loadData])

  const handleSync = async () => {
    setSyncing(true)
    try {
      const res = await syncTonTkBtDashboard(activeBranch)
      if (res.dashboard) {
        setData(res.dashboard)
      }
      toast.success(res.message || 'Đã đồng bộ dữ liệu Tồn TK - BT từ Supabase')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Đồng bộ thất bại')
    } finally {
      setSyncing(false)
    }
  }

  const norm = (s: string | undefined | null) => (s || '').toString().normalize('NFC').trim()

  const dynamicMetrics = useMemo(() => {
    const tkList = data?.tkList || []
    const btList = data?.btList || []
    const filterFn = (item: TonTicketItem) => {
      if (doiTruong !== '__ALL__' && norm(item.doiTruong) !== norm(doiTruong)) return false
      if (blockFilter !== '__ALL__' && item.block !== blockFilter) return false
      return true
    }
    const filteredTk = tkList.filter(filterFn)
    const filteredBt = btList.filter(filterFn)
    const totalTK = filteredTk.length
    const totalBT = filteredBt.length
    const totalAll = totalTK + totalBT
    const countTK72h = filteredTk.filter((r) => r.isOver72h).length
    const countBT24h = filteredBt.filter((r) => r.isOver24h).length
    const hasNoteCount =
      filteredTk.filter((r) => r.hasNote).length + filteredBt.filter((r) => r.hasNote).length
    const notePct = totalAll > 0 ? Math.round((hasNoteCount / totalAll) * 1000) / 10 : 0
    return {
      totalAll,
      totalTK,
      totalBT,
      countTK72h,
      countBT24h,
      hasNoteCount,
      notePct,
      filteredTkList: filteredTk,
      filteredBtList: filteredBt,
    }
  }, [data, doiTruong, blockFilter])

  const filteredSummary = useMemo(() => {
    return (data?.summaryTable || []).filter(
      (r) => doiTruong === '__ALL__' || norm(r.doiTruong) === norm(doiTruong)
    )
  }, [data, doiTruong])

  const filteredDetails = useMemo(() => {
    if (!data) return []
    const combined =
      typeFilter === 'TK'
        ? data.tkList
        : typeFilter === 'BT'
          ? data.btList
          : [...data.tkList, ...data.btList]
    const kw = search.trim().toUpperCase()
    return combined.filter((item) => {
      if (doiTruong !== '__ALL__' && norm(item.doiTruong) !== norm(doiTruong)) return false
      if (blockFilter !== '__ALL__' && item.block !== blockFilter) return false
      if (condFilter === 'TK_72H' && (item.type !== 'TK' || !item.isOver72h)) return false
      if (condFilter === 'BT_24H' && (item.type !== 'BT' || !item.isOver24h)) return false
      if (condFilter === 'TK_24H' && (item.type !== 'TK' || Number(item.tonHrs || 0) < 24)) return false
      if (condFilter === 'BT_12H' && (item.type !== 'BT' || Number(item.tonHrs || 0) < 12)) return false
      if (
        condFilter === 'EARLY_12_24' &&
        !((item.type === 'BT' && Number(item.tonHrs || 0) >= 12) || (item.type === 'TK' && Number(item.tonHrs || 0) >= 24))
      ) {
        return false
      }
      if (noteFilter === 'HAS_NOTE' && !item.hasNote) return false
      if (noteFilter === 'NO_NOTE' && item.hasNote) return false
      if (kw) {
        const hay = `${item.soHd} ${item.tenKh} ${item.block} ${item.nhanSu} ${item.loaiGd}`.toUpperCase()
        if (!hay.includes(kw)) return false
      }
      return true
    })
  }, [data, typeFilter, doiTruong, blockFilter, condFilter, noteFilter, search])

  const handleExportCsv = () => {
    if (filteredDetails.length === 0) {
      toast.warning('Không có phiếu tồn nào để xuất CSV!')
      return
    }
    exportRowsToCsv(
      [
        'STT',
        'Loại',
        'Số HĐ (SHD)',
        'Tên Khách Hàng',
        'Block',
        'Đội Trưởng',
        'Nhân Sự',
        'Loại Giao Dịch',
        'TG Tạo',
        'Thời Gian Tồn (Giờ)',
        'Trạng Thái Note',
        'Nội Dung Note',
      ],
      filteredDetails.map((r, idx) => [
        idx + 1,
        r.typeLabel,
        r.soHd,
        r.tenKh,
        r.block,
        r.doiTruong,
        r.nhanSu,
        r.loaiGd,
        r.createdAt,
        r.tonHrs,
        r.noteStatus,
        r.noteContent,
      ]),
      `Ton_TK_BT_${activeBranch}_${new Date().toISOString().slice(0, 10)}.csv`
    )
    toast.success(`Đã xuất ${filteredDetails.length} phiếu tồn ra CSV`)
  }

  return (
    <div className="space-y-4">
      {error && (
        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-2.5 text-xs font-medium text-destructive">
          {error}
        </div>
      )}

      {/* 4 THẺ KPI TỒN TK - BT */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-blue-200 border-l-4 border-l-blue-600 bg-card p-3.5 dark:border-blue-900/60 dark:border-l-blue-500">
          <p className="text-[11px] font-extrabold uppercase tracking-wider text-blue-600 dark:text-blue-400">
            {doiTruong !== '__ALL__'
              ? `TỔNG TỒN (${doiTruong})`
              : `TỔNG TỒN CHI NHÁNH ${activeBranch}`}
          </p>
          <p className="mt-1 text-3xl font-extrabold tabular-nums text-blue-600 dark:text-blue-400">
            {dynamicMetrics.totalAll} Phiếu
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Gồm {dynamicMetrics.totalTK} Triển Khai & {dynamicMetrics.totalBT} Bảo Trì
          </p>
        </div>

        <div className="flex flex-col justify-between rounded-xl border border-teal-200 border-l-4 border-l-teal-600 bg-card p-3.5 dark:border-teal-900/60 dark:border-l-teal-500">
          <div>
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-teal-700 dark:text-teal-400">
              TỒN TRIỂN KHAI (&gt;72H)
            </p>
            <p
              className={cn(
                'mt-1 text-3xl font-extrabold tabular-nums',
                dynamicMetrics.countTK72h > 0
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-teal-700 dark:text-teal-400'
              )}
            >
              {dynamicMetrics.countTK72h} Phiếu
            </p>
          </div>
          <Button
            size="sm"
            variant="destructive"
            className="mt-2 h-7 w-fit text-[11px] font-bold"
            onClick={() => setOver72hOpen(true)}
          >
            Show chi tiết &gt;72H
          </Button>
        </div>

        <div className="flex flex-col justify-between rounded-xl border border-orange-200 border-l-4 border-l-orange-500 bg-card p-3.5 dark:border-orange-900/60 dark:border-l-orange-500">
          <div>
            <p className="text-[11px] font-extrabold uppercase tracking-wider text-orange-600 dark:text-orange-400">
              TỒN BẢO TRÌ (&gt;24H)
            </p>
            <p
              className={cn(
                'mt-1 text-3xl font-extrabold tabular-nums',
                dynamicMetrics.countBT24h > 0
                  ? 'text-red-600 dark:text-red-400'
                  : 'text-orange-600 dark:text-orange-400'
              )}
            >
              {dynamicMetrics.countBT24h} Phiếu
            </p>
          </div>
          <Button
            size="sm"
            className="mt-2 h-7 w-fit bg-orange-600 text-[11px] font-bold text-white hover:bg-orange-700"
            onClick={() => setOver24hOpen(true)}
          >
            Show chi tiết &gt;24H
          </Button>
        </div>

        <div className="rounded-xl border border-purple-200 border-l-4 border-l-purple-600 bg-card p-3.5 dark:border-purple-900/60 dark:border-l-purple-500">
          <p className="text-[11px] font-extrabold uppercase tracking-wider text-purple-700 dark:text-purple-400">
            TỶ LỆ CÓ GHI CHÚ / THÔNG TIN
          </p>
          <p className="mt-1 text-3xl font-extrabold tabular-nums text-purple-700 dark:text-purple-400">
            {dynamicMetrics.notePct}%
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            Đã có Note: {dynamicMetrics.hasNoteCount} / {dynamicMetrics.totalAll} ca
          </p>
        </div>
      </div>

      {/* SUB TABS TỒN TK - BT */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card p-1.5">
        <div className="flex flex-wrap gap-1.5">
          <Button
            size="sm"
            variant={subTab === 'summary' ? 'default' : 'ghost'}
            className="h-8 gap-1.5 text-xs font-bold"
            onClick={() => setSubTab('summary')}
          >
            <BarChart3 className="h-3.5 w-3.5" />
            Bảng Tổng Hợp Theo Block & Đội Trưởng
          </Button>
          <Button
            size="sm"
            variant={subTab === 'details' ? 'default' : 'ghost'}
            className="h-8 gap-1.5 text-xs font-bold"
            onClick={() => setSubTab('details')}
          >
            <ClipboardList className="h-3.5 w-3.5" />
            Danh Sách Phiếu Tồn Chi Tiết (TK & BT)
          </Button>
        </div>

        {data && (
          <span className="px-2 text-[11px] text-muted-foreground">
            Nguồn: <b>{data.syncSource}</b> · {data.lastSyncTime}
          </span>
        )}
      </div>

      {/* SUB-TAB 1: BẢNG TỔNG HỢP THEO BLOCK & ĐỘI TRƯỞNG */}
      {subTab === 'summary' && (
        <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-muted/40 px-4 py-2.5">
            <h2 className="text-sm font-extrabold text-foreground">
              BẢNG TỔNG HỢP TỒN THEO BLOCK & ĐỘI TRƯỞNG
            </h2>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                size="sm"
                variant="outline"
                className="h-8 gap-1.5 text-xs font-bold"
                onClick={() => void handleSync()}
                disabled={syncing || loading}
                title="Tải dữ liệu Tồn TK & Tồn BT mới nhất từ Supabase MYBAE"
              >
                <RefreshCw className={cn('h-3.5 w-3.5', syncing && 'animate-spin')} />
                {syncing ? 'Đang đồng bộ...' : 'Đồng bộ Tồn'}
              </Button>

              <label className="text-xs font-bold text-muted-foreground">Đội Trưởng:</label>
              <select
                value={doiTruong}
                onChange={(e) => setDoiTruong(e.target.value)}
                className="h-8 w-52 rounded-lg border border-input bg-background px-2 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
              >
                <option value="__ALL__">-- Tất cả Đội Trưởng --</option>
                {(data?.teamLeads || []).map((tl) => (
                  <option key={tl} value={tl}>
                    {tl}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {loading && !data ? (
            <div className="flex items-center justify-center py-14 text-xs text-muted-foreground">
              <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
              Đang tải dữ liệu Tồn TK - BT...
            </div>
          ) : (
            <div className="max-h-[620px] overflow-auto bg-card">
              <table className="w-full border-separate border-spacing-0 text-xs">
                <thead className="sticky top-0 z-20 bg-slate-100 shadow-[0_1px_0_0_hsl(var(--border)),0_2px_6px_-2px_rgba(15,23,42,0.08)] dark:bg-slate-800">
                  <tr className="bg-slate-100 dark:bg-slate-800">
                    <th className="w-12 border-b border-border bg-slate-100 px-2.5 py-2 text-center font-extrabold dark:bg-slate-800">STT</th>
                    <th className="min-w-[160px] border-b border-border bg-slate-100 px-3 py-2 text-left font-extrabold dark:bg-slate-800">Block</th>
                    <th className="min-w-[155px] border-b border-border bg-slate-100 px-3 py-2 text-left font-extrabold dark:bg-slate-800">
                      Đội Trưởng Quản Lý
                    </th>
                    <th className="border-b border-border bg-red-50 px-2.5 py-2 text-center font-extrabold text-red-600 dark:bg-[#331418] dark:text-red-300">
                      Tồn TK &gt;72H
                    </th>
                    <th className="border-b border-border bg-orange-50 px-2.5 py-2 text-center font-extrabold text-orange-700 dark:bg-[#332010] dark:text-orange-300">
                      Tồn BT &gt;24H
                    </th>
                    <th className="border-b border-border bg-blue-50 px-2.5 py-2 text-center font-extrabold text-blue-700 dark:bg-[#102038] dark:text-blue-300">
                      Tổng Tồn TK
                    </th>
                    <th className="border-b border-border bg-blue-50 px-2.5 py-2 text-center font-extrabold text-blue-700 dark:bg-[#102038] dark:text-blue-300">
                      Tổng Tồn BT
                    </th>
                    <th className="border-b border-border bg-orange-100 px-2.5 py-2 text-center font-extrabold text-orange-800 dark:bg-[#3d2511] dark:text-orange-200">
                      Tổng Tồn (TK + BT)
                    </th>
                    <th className="border-b border-border bg-purple-50 px-2.5 py-2 text-center font-extrabold text-purple-700 dark:bg-[#231433] dark:text-purple-300">
                      Tỷ Lệ Đã Ghi Chú (%)
                    </th>
                    <th className="min-w-[115px] border-b border-border bg-slate-100 px-2.5 py-2 text-center font-extrabold dark:bg-slate-800">
                      Thao Tác
                    </th>
                  </tr>
                </thead>
                <tbody className="[&>tr>td]:border-b [&>tr>td]:border-border">
                  {filteredSummary.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="py-10 text-center text-muted-foreground">
                        Chưa có dữ liệu Tồn TK - BT cho chi nhánh {activeBranch}.
                      </td>
                    </tr>
                  ) : (
                    filteredSummary.map((row, idx) => (
                      <tr key={row.block} className="hover:bg-muted/40 even:bg-muted/20">
                        <td className="px-2.5 py-2 text-center tabular-nums text-muted-foreground">
                          {idx + 1}
                        </td>
                        <td className="px-3 py-2 font-bold text-foreground">{row.block}</td>
                        <td className="px-3 py-2 text-muted-foreground">{row.doiTruong}</td>
                        <td
                          className={cn(
                            'px-2.5 py-2 text-center',
                            row.tk72h > 0 && 'bg-red-50/90 dark:bg-red-950/35'
                          )}
                        >
                          <Badge
                            variant={row.tk72h > 0 ? 'destructive' : 'secondary'}
                            className="h-5 font-extrabold tabular-nums"
                          >
                            {row.tk72h}
                          </Badge>
                        </td>
                        <td
                          className={cn(
                            'px-2.5 py-2 text-center',
                            row.bt24h > 0 && 'bg-orange-50/90 dark:bg-orange-950/35'
                          )}
                        >
                          <Badge
                            variant={row.bt24h > 0 ? 'default' : 'secondary'}
                            className={cn(
                              'h-5 font-extrabold tabular-nums',
                              row.bt24h > 0 && 'bg-orange-600 text-white hover:bg-orange-600'
                            )}
                          >
                            {row.bt24h}
                          </Badge>
                        </td>
                        <td className="px-2.5 py-2 text-center font-bold tabular-nums text-teal-700 dark:text-teal-400">
                          {row.totTK}
                        </td>
                        <td className="px-2.5 py-2 text-center font-bold tabular-nums text-orange-600 dark:text-orange-400">
                          {row.totBT}
                        </td>
                        <td className="bg-orange-50/50 px-2.5 py-2 text-center font-extrabold tabular-nums text-orange-700 dark:bg-orange-950/25 dark:text-orange-300">
                          {row.totAll}
                        </td>
                        <td className="px-2.5 py-2 text-center font-bold tabular-nums text-purple-700 dark:text-purple-400">
                          {row.bNotePct}%
                        </td>
                        <td className="px-2.5 py-2 text-center">
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 gap-1 px-2 text-[11px] font-bold"
                            onClick={() => {
                              setBlockFilter(row.block)
                              setSubTab('details')
                            }}
                          >
                            <Eye className="h-3 w-3" />
                            Chi Tiết HĐ
                          </Button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 2: DANH SÁCH PHIẾU TỒN CHI TIẾT */}
      {subTab === 'details' && (
        <div className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
          <div className="border-b border-border bg-muted/40 p-3.5">
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-12 lg:items-end">
              <div className="lg:col-span-2">
                <label className="mb-1 block text-xs font-bold text-foreground">Đội Trưởng</label>
                <select
                  value={doiTruong}
                  onChange={(e) => setDoiTruong(e.target.value)}
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-2 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="__ALL__">-- Tất cả --</option>
                  {(data?.teamLeads || []).map((tl) => (
                    <option key={tl} value={tl}>
                      {tl}
                    </option>
                  ))}
                </select>
              </div>

              <div className="lg:col-span-2">
                <label className="mb-1 block text-xs font-bold text-foreground">
                  Phân Loại Tồn
                </label>
                <select
                  value={typeFilter}
                  onChange={(e) => {
                    const val = e.target.value as TypeFilter
                    setTypeFilter(val)
                    if (val === 'TK' && (condFilter === 'BT_24H' || condFilter === 'BT_12H')) setCondFilter('ALL')
                    if (val === 'BT' && (condFilter === 'TK_72H' || condFilter === 'TK_24H')) setCondFilter('ALL')
                  }}
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-2 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="ALL">Tất cả (TK + BT)</option>
                  <option value="TK">Triển Khai (TK)</option>
                  <option value="BT">Bảo Trì (BT)</option>
                </select>
              </div>

              <div className="lg:col-span-2">
                <label className="mb-1 block text-xs font-bold text-foreground">
                  Điều Kiện Tồn
                </label>
                <select
                  value={condFilter}
                  onChange={(e) => {
                    const val = e.target.value as CondFilter
                    setCondFilter(val)
                    if (val === 'TK_72H' || val === 'TK_24H') setTypeFilter('TK')
                    else if (val === 'BT_24H' || val === 'BT_12H') setTypeFilter('BT')
                    else if (val === 'EARLY_12_24') setTypeFilter('ALL')
                  }}
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-2 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="ALL">Tất cả thời gian</option>
                  <option value="EARLY_12_24">BT ≥12H &amp; TK ≥24H</option>
                  {typeFilter !== 'TK' && <option value="BT_12H">Tồn Bảo Trì ≥12H</option>}
                  {typeFilter !== 'BT' && <option value="TK_24H">Tồn Triển Khai ≥24H</option>}
                  {typeFilter !== 'BT' && <option value="TK_72H">Tồn Triển Khai &gt;72H</option>}
                  {typeFilter !== 'TK' && <option value="BT_24H">Tồn Bảo Trì &gt;24H</option>}
                </select>
              </div>

              <div className="lg:col-span-2">
                <label className="mb-1 block text-xs font-bold text-foreground">
                  Trạng Thái Ghi Chú
                </label>
                <select
                  value={noteFilter}
                  onChange={(e) => setNoteFilter(e.target.value as NoteFilter)}
                  className="flex h-9 w-full rounded-lg border border-input bg-background px-2 text-xs font-medium text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                >
                  <option value="ALL">Tất cả</option>
                  <option value="HAS_NOTE">Có Ghi Chú / Thông Tin</option>
                  <option value="NO_NOTE">Chưa Ghi Chú / Rỗng</option>
                </select>
              </div>

              <div className="lg:col-span-2">
                <label className="mb-1 block text-xs font-bold text-foreground">Tìm Kiếm</label>
                <Input
                  placeholder="Nhập SHD, Tên KH..."
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="h-9 text-xs"
                />
              </div>

              <div className="flex gap-1.5 lg:col-span-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-9 flex-1 gap-1 text-xs font-bold"
                  onClick={() => void handleSync()}
                  disabled={syncing || loading}
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', syncing && 'animate-spin')} />
                  Đồng bộ
                </Button>
                <Button
                  size="sm"
                  className="h-9 flex-1 gap-1 bg-emerald-600 text-xs font-bold text-white hover:bg-emerald-700"
                  onClick={handleExportCsv}
                >
                  <Download className="h-3.5 w-3.5" />
                  Xuất CSV
                </Button>
              </div>
            </div>

            {blockFilter !== '__ALL__' && (
              <div className="mt-2.5 flex items-center gap-2">
                <span className="text-[11px] font-semibold text-muted-foreground">
                  Đang lọc Block:
                </span>
                <Badge variant="secondary" className="gap-1.5 font-bold">
                  {blockFilter}
                  <button
                    type="button"
                    aria-label="Xóa lọc Block"
                    onClick={() => setBlockFilter('__ALL__')}
                    className="rounded-full hover:text-destructive"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </Badge>
              </div>
            )}
          </div>

          <div className="max-h-[620px] overflow-auto bg-card">
            <table className="w-full border-separate border-spacing-0 text-xs">
              <thead className="sticky top-0 z-20 bg-slate-100 shadow-[0_1px_0_0_hsl(var(--border)),0_2px_6px_-2px_rgba(15,23,42,0.08)] dark:bg-slate-800">
                <tr className="bg-slate-100 dark:bg-slate-800">
                  <th className="w-12 border-b border-border bg-slate-100 px-2.5 py-2 text-center font-extrabold dark:bg-slate-800">STT</th>
                  <th className="w-24 border-b border-border bg-slate-100 px-2.5 py-2 text-center font-extrabold dark:bg-slate-800">Loại</th>
                  <th className="min-w-[125px] border-b border-border bg-slate-100 px-2.5 py-2 text-left font-extrabold dark:bg-slate-800">
                    Số HĐ (SHD)
                  </th>
                  <th className="min-w-[160px] border-b border-border bg-slate-100 px-2.5 py-2 text-left font-extrabold dark:bg-slate-800">
                    Tên Khách Hàng
                  </th>
                  <th className="min-w-[165px] border-b border-border bg-slate-100 px-2.5 py-2 text-left font-extrabold dark:bg-slate-800">
                    Block / Đội Trưởng
                  </th>
                  <th className="min-w-[175px] border-b border-border bg-slate-100 px-2.5 py-2 text-left font-extrabold dark:bg-slate-800">
                    Loại Giao Dịch / Tình Trạng
                  </th>
                  <th className="min-w-[115px] border-b border-border bg-slate-100 px-2.5 py-2 text-center font-extrabold dark:bg-slate-800">
                    Thời Gian Tồn
                  </th>
                  <th className="min-w-[135px] border-b border-border bg-slate-100 px-2.5 py-2 text-center font-extrabold dark:bg-slate-800">
                    Trạng Thái Ghi Chú
                  </th>
                  <th className="min-w-[110px] border-b border-border bg-slate-100 px-2.5 py-2 text-center font-extrabold dark:bg-slate-800">Thao Tác</th>
                </tr>
              </thead>
              <tbody className="[&>tr>td]:border-b [&>tr>td]:border-border">
                {filteredDetails.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-10 text-center text-muted-foreground">
                      Không tìm thấy phiếu tồn nào phù hợp với bộ lọc.
                    </td>
                  </tr>
                ) : (
                  filteredDetails.map((row, idx) => {
                    const isDanger =
                      (row.type === 'TK' && row.isOver72h) ||
                      (row.type === 'BT' && row.isOver24h)
                    return (
                      <tr key={row.id || idx} className="hover:bg-muted/40 even:bg-muted/20">
                        <td className="px-2.5 py-2 text-center tabular-nums text-muted-foreground">
                          {idx + 1}
                        </td>
                        <td className="px-2.5 py-2 text-center">
                          <Badge
                            className={cn(
                              'font-extrabold',
                              row.type === 'TK'
                                ? 'bg-blue-100 text-blue-700 hover:bg-blue-100 dark:bg-blue-950 dark:text-blue-300'
                                : 'bg-orange-100 text-orange-700 hover:bg-orange-100 dark:bg-orange-950 dark:text-orange-300'
                            )}
                          >
                            {row.typeLabel}
                          </Badge>
                        </td>
                        <td className="px-2.5 py-2 font-extrabold text-blue-600 dark:text-blue-400">
                          {row.soHd}
                        </td>
                        <td className="px-2.5 py-2 font-bold text-foreground">{row.tenKh}</td>
                        <td className="px-2.5 py-2">
                          <div className="font-semibold text-foreground">{row.block}</div>
                          <div className="text-[11px] text-muted-foreground">
                            {row.doiTruong} {row.nhanSu ? `(${row.nhanSu})` : ''}
                          </div>
                        </td>
                        <td className="px-2.5 py-2 text-muted-foreground">{row.loaiGd}</td>
                        <td className="px-2.5 py-2 text-center">
                          <Badge
                            className={cn(
                              'font-extrabold tabular-nums',
                              isDanger
                                ? 'border border-red-200 bg-red-50 text-red-600 hover:bg-red-50 dark:border-red-900 dark:bg-red-950 dark:text-red-300'
                                : 'bg-muted text-foreground hover:bg-muted'
                            )}
                          >
                            {row.tonHrs} Giờ
                          </Badge>
                        </td>
                        <td className="px-2.5 py-2 text-center">
                          <Badge
                            variant="outline"
                            className={cn(
                              'text-[11px] font-bold',
                              row.hasNote
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                                : 'border-orange-300 bg-orange-50 text-orange-700 dark:border-orange-800 dark:bg-orange-950/60 dark:text-orange-300'
                            )}
                          >
                            {row.noteStatus}
                          </Badge>
                        </td>
                        <td className="px-2.5 py-2 text-center">
                          <Button
                            size="sm"
                            variant={row.hasNote ? 'default' : 'outline'}
                            className="h-7 gap-1 px-2 text-[11px] font-bold"
                            onClick={() => setSelectedNoteItem(row)}
                          >
                            {row.hasNote ? (
                              <>
                                <FileText className="h-3 w-3" />
                                Xem Note
                              </>
                            ) : (
                              <>
                                <Eye className="h-3 w-3" />
                                Chi Tiết
                              </>
                            )}
                          </Button>
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* MODAL CHI TIẾT TỒN TRIỂN KHAI >72H */}
      <OverdueTicketsModal
        open={over72hOpen}
        onClose={() => setOver72hOpen(false)}
        title="CHI TIẾT PHIẾU TỒN TRIỂN KHAI >72H"
        badgeText={`${dynamicMetrics.countTK72h} Ca vi phạm`}
        tone="tk"
        items={dynamicMetrics.filteredTkList.filter((r) => r.isOver72h)}
        kindColLabel="Loại Giao Dịch"
        noteColLabel="Ghi Chú TIN/PNC"
        emptyNoteLabel="Chưa ghi chú"
        onSelectNote={(row) => setSelectedNoteItem(row)}
      />

      {/* MODAL CHI TIẾT TỒN BẢO TRÌ >24H */}
      <OverdueTicketsModal
        open={over24hOpen}
        onClose={() => setOver24hOpen(false)}
        title="CHI TIẾT PHIẾU TỒN BẢO TRÌ >24H"
        badgeText={`${dynamicMetrics.countBT24h} Ca quá hạn`}
        tone="bt"
        items={dynamicMetrics.filteredBtList.filter((r) => r.isOver24h)}
        kindColLabel="Tình Trạng"
        noteColLabel="Thông Tin Note"
        emptyNoteLabel="Chưa có TT"
        onSelectNote={(row) => setSelectedNoteItem(row)}
      />

      {/* MODAL XEM NỘI DUNG GHI CHÚ HỢP ĐỒNG */}
      <Dialog
        open={Boolean(selectedNoteItem)}
        onOpenChange={(o) => !o && setSelectedNoteItem(null)}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader className="border-b border-border pb-3">
            <DialogTitle className="font-extrabold text-primary">
              CHI TIẾT GHI CHÚ HỢP ĐỒNG — {selectedNoteItem?.soHd}
            </DialogTitle>
          </DialogHeader>
          {selectedNoteItem && (
            <div className="space-y-3 text-xs">
              <div className="space-y-1 rounded-lg border border-border bg-muted/40 p-3">
                <div>
                  <b>Số HĐ:</b> {selectedNoteItem.soHd}
                </div>
                <div>
                  <b>Khách Hàng:</b> {selectedNoteItem.tenKh}
                </div>
                <div>
                  <b>Phân Loại:</b> {selectedNoteItem.typeLabel} ({selectedNoteItem.loaiGd})
                </div>
                <div>
                  <b>Block:</b> {selectedNoteItem.block} (Đội trưởng: {selectedNoteItem.doiTruong})
                </div>
                <div>
                  <b>Nhân Viên (KTV):</b> {selectedNoteItem.nhanSu || '(Chưa phân công)'}
                </div>
                <div>
                  <b>TG Tạo / Tồn:</b> {selectedNoteItem.createdAt} ({selectedNoteItem.tonHrs} Giờ)
                </div>
              </div>

              <div>
                <p className="mb-1.5 text-xs font-extrabold text-foreground">
                  Nội Dung Ghi Chú Chi Tiết:
                </p>
                <div className="min-h-[96px] rounded-lg border border-amber-300 bg-amber-50/70 p-3 dark:border-amber-800 dark:bg-amber-950/40">
                  {selectedNoteItem.hasNote ? (
                    <pre className="whitespace-pre-wrap font-mono text-xs text-amber-950 dark:text-amber-100">
                      {selectedNoteItem.noteContent}
                    </pre>
                  ) : (
                    <p className="flex items-center gap-1.5 italic text-amber-700 dark:text-amber-300">
                      <AlertTriangle className="h-3.5 w-3.5" />
                      Chưa có nội dung ghi chú được nhập cho phiếu tồn này.
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button onClick={() => setSelectedNoteItem(null)}>Đóng</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export default TonTkBtTab

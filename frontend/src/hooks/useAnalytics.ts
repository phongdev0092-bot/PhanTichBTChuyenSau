import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  useDashboardFilter,
  type DashboardRange,
} from '@/contexts/DashboardFilterContext'
import type {
  AnaSortCol,
  AnalyticsResponse,
  EmployeeAssessmentItem,
} from '@/types/analytics'

export function useAnalytics() {
  const { range, dateFrom, dateTo, setRange, setDateFrom, setDateTo } = useDashboardFilter()
  const [data, setData] = useState<AnalyticsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [selectedBranch, setSelectedBranch] = useState('')
  const [ratingFilter, setRatingFilter] = useState('')
  const [searchNv, setSearchNv] = useState('')
  const [sortCol, setSortCol] = useState<AnaSortCol>('total_violations')
  const [sortAsc, setSortAsc] = useState(false)

  const mountedRef = useRef(true)
  const reqSeqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const branchRef = useRef('')
  branchRef.current = selectedBranch
  const dateFromRef = useRef('')
  dateFromRef.current = dateFrom
  const dateToRef = useRef('')
  dateToRef.current = dateTo

  const loadAnalytics = useCallback(
    async (overrides?: { branch?: string; dateFrom?: string; dateTo?: string }) => {
      const branch = overrides?.branch !== undefined ? overrides.branch : branchRef.current
      const df = overrides?.dateFrom !== undefined ? overrides.dateFrom : dateFromRef.current
      const dt = overrides?.dateTo !== undefined ? overrides.dateTo : dateToRef.current

      if (df && dt && df > dt) {
        toast.warning('Ngày bắt đầu không được lớn hơn ngày kết thúc!')
        return
      }

      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      const seq = ++reqSeqRef.current

      setLoading(true)
      try {
        const params = new URLSearchParams()
        if (branch) params.set('branch', branch)
        if (df) params.set('date_from', df)
        if (dt) params.set('date_to', dt)
        const qs = params.toString()
        const url = qs ? `/api/analytics?${qs}` : '/api/analytics'
        const r = await fetch(url, { signal: controller.signal })
        const d: AnalyticsResponse = await r.json()
        if (!mountedRef.current || seq !== reqSeqRef.current) return
        if (d.success) {
          setData(d)
          if (overrides?.branch === undefined && !branch && d.current_branch) {
            setSelectedBranch(d.current_branch)
          }
        } else {
          toast.error(d.error || 'Lỗi khi tải thống kê sau phục vụ')
        }
      } catch (e) {
        if ((e as Error)?.name === 'AbortError' || !mountedRef.current) return
        toast.error('Không thể kết nối đến máy chủ')
      } finally {
        if (mountedRef.current && seq === reqSeqRef.current) {
          setLoading(false)
        }
      }
    },
    []
  )

  useEffect(() => {
    mountedRef.current = true
    void loadAnalytics({ branch: selectedBranch, dateFrom, dateTo })
    return () => {
      mountedRef.current = false
      abortRef.current?.abort()
    }
  }, [range, dateFrom, dateTo, selectedBranch, loadAnalytics])

  const handleBranchChange = useCallback((branch: string) => {
    setSelectedBranch(branch)
  }, [])

  const handleRangeChange = useCallback(
    (next: DashboardRange) => {
      setRange(next)
    },
    [setRange]
  )

  const handleDateFromChange = useCallback(
    (val: string) => {
      setDateFrom(val)
    },
    [setDateFrom]
  )

  const handleDateToChange = useCallback(
    (val: string) => {
      setDateTo(val)
    },
    [setDateTo]
  )

  const clearDates = useCallback(() => {
    setRange('all')
  }, [setRange])

  const handleSort = useCallback(
    (col: AnaSortCol) => {
      if (sortCol === col) {
        setSortAsc((prev) => !prev)
      } else {
        setSortCol(col)
        setSortAsc(false)
      }
    },
    [sortCol]
  )

  const rawList: EmployeeAssessmentItem[] = useMemo(
    () => data?.employee_assessment || [],
    [data]
  )

  const filteredAndSorted = useMemo(() => {
    const q = searchNv.trim().toLowerCase()
    const filtered = rawList.filter((item) => {
      if (ratingFilter && item.level !== ratingFilter) return false
      if (q) {
        const nv = (item.nhan_vien || '').toLowerCase()
        const br = (item.branch || '').toLowerCase()
        if (!nv.includes(q) && !br.includes(q)) return false
      }
      return true
    })

    return [...filtered].sort((a, b) => {
      const vA = a[sortCol]
      const vB = b[sortCol]
      if (typeof vA === 'string' && typeof vB === 'string') {
        return sortAsc ? vA.localeCompare(vB) : vB.localeCompare(vA)
      }
      const nA = Number(vA) || 0
      const nB = Number(vB) || 0
      return sortAsc ? nA - nB : nB - nA
    })
  }, [rawList, ratingFilter, searchNv, sortCol, sortAsc])

  const exportAssessmentExcel = useCallback(() => {
    if (!rawList.length) {
      toast.error('Không có dữ liệu để xuất Excel')
      return
    }
    const headers = [
      'STT',
      'Chi Nhánh',
      'Nhân Viên',
      'Tổng HĐ Quét',
      'Sóng Wifi Yếu (Thu phát kém)',
      'Suy Hao Không Đạt (< -23.5dBm)',
      'Rớt Kết Nối Liên Tục',
      'Chưa Tắt Mở Thiết Bị',
      'Tổng Lượt Cảnh Báo',
      'Tỷ Lệ HĐ Vi Phạm (%)',
      'Xếp Loại Đánh Giá',
      'Kết Luận Đánh Giá Nhân Sự',
    ]
    const escCsv = (val: string) => `"${(val || '').replace(/"/g, '""')}"`
    const rows = rawList.map((r, i) => [
      i + 1,
      escCsv(r.branch),
      escCsv(r.nhan_vien),
      r.total_contracts,
      r.c1_wifi,
      r.c2_suy_hao,
      r.c3_rot,
      r.c4_uptime,
      r.total_violations,
      `${r.violation_rate}%`,
      escCsv(r.rating),
      escCsv(r.conclusion),
    ])
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n')
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `Bao_Cao_Thong_Ke_Sau_Phuc_Vu_${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }, [rawList])

  return {
    data,
    loading,
    range,
    selectedBranch,
    dateFrom,
    dateTo,
    ratingFilter,
    setRatingFilter,
    searchNv,
    setSearchNv,
    sortCol,
    sortAsc,
    filteredAndSorted,
    loadAnalytics,
    handleRangeChange,
    handleBranchChange,
    handleDateFromChange,
    handleDateToChange,
    clearDates,
    handleSort,
    exportAssessmentExcel,
  }
}

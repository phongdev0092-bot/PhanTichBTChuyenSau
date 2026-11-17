import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  BypassAutoState,
  BypassFilterStatus,
  BypassRow,
  BypassRunState,
  BypassStats,
} from '@/types/bypass'

const STATUS_POLL_MS = 1500
const AUTO_POLL_MS = 2000

export function useBypass() {
  const [allRows, setAllRows] = useState<BypassRow[]>([])
  const [stats, setStats] = useState<BypassStats>({
    total: 0,
    empty_count: 0,
    dat_count: 0,
    khong_dat_count: 0,
    mat_tin_hieu_count: 0,
    ha_tang_doi_tac_count: 0,
  })
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [hasWebhook, setHasWebhook] = useState(true)

  // Filters & Pagination
  const [onlyEmpty, setOnlyEmpty] = useState(true)
  const [filterStatus, setFilterStatus] = useState<BypassFilterStatus>('all')
  const [search, setSearch] = useState('')
  const [currentPage, setCurrentPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [selectedRowNums, setSelectedRowNums] = useState<Set<number>>(new Set())

  // Running & Auto state
  const [runState, setRunState] = useState<BypassRunState | null>(null)
  const [autoState, setAutoState] = useState<BypassAutoState | null>(null)
  const [checkingRowNum, setCheckingRowNum] = useState<number | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [confirmBusy, setConfirmBusy] = useState(false)

  const mountedRef = useRef(true)
  const statusTimerRef = useRef<number | null>(null)
  const autoTimerRef = useRef<number | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const stopStatusPolling = useCallback(() => {
    if (statusTimerRef.current !== null) {
      window.clearInterval(statusTimerRef.current)
      statusTimerRef.current = null
    }
  }, [])

  const loadBypassConfig = useCallback(async () => {
    try {
      const r = await fetch('/api/bypass/config')
      const d = await r.json()
      if (mountedRef.current) {
        setHasWebhook(Boolean(d.webhook_url && String(d.webhook_url).trim()))
      }
      return String(d.webhook_url || '').trim()
    } catch {
      return ''
    }
  }, [])

  const loadBypassData = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const res = await fetch('/api/bypass/data')
      const data = await res.json()
      if (!mountedRef.current) return
      if (!data.success) {
        setLoadError(data.error || 'Không rõ nguyên nhân')
        setAllRows([])
        return
      }
      const rows: BypassRow[] = data.rows || []
      setAllRows(rows)
      const st = data.stats || {}
      setStats({
        total: st.total || rows.length,
        empty_count: st.empty_count || 0,
        dat_count: st.dat_count || 0,
        khong_dat_count: st.khong_dat_count || 0,
        mat_tin_hieu_count: st.mat_tin_hieu_count || 0,
        ha_tang_doi_tac_count: st.ha_tang_doi_tac_count || 0,
      })
      void loadBypassConfig()
    } catch (e) {
      if (mountedRef.current) {
        setLoadError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      if (mountedRef.current) setLoading(false)
    }
  }, [loadBypassConfig])

  const pollBypassStatusOnce = useCallback(async () => {
    try {
      const res = await fetch('/api/bypass/status')
      const data = await res.json()
      if (!mountedRef.current) return
      const st: BypassRunState = data.state || {}
      setRunState(st)

      if (st.results && st.results.length > 0) {
        setAllRows((prev) =>
          prev.map((row) => {
            const matched = st.results!.find((item) => item.row_num === row.row_num)
            if (!matched) return row
            return {
              ...row,
              hau_kiem: matched.hau_kiem ?? row.hau_kiem,
              suy_hao: matched.suy_hao ?? row.suy_hao,
              tap_diem: matched.tap_diem ?? row.tap_diem,
              cong_suat_thu: matched.cong_suat_thu ?? row.cong_suat_thu,
              is_empty: false,
              synced: matched.synced ?? row.synced,
              sync_msg: matched.sync_msg ?? row.sync_msg,
            }
          })
        )
      }

      if (!st.is_running) {
        stopStatusPolling()
      }
    } catch {
      // Bỏ qua lỗi mạng tạm thời
    }
  }, [stopStatusPolling])

  const startStatusPolling = useCallback(() => {
    stopStatusPolling()
    void pollBypassStatusOnce()
    statusTimerRef.current = window.setInterval(() => {
      void pollBypassStatusOnce()
    }, STATUS_POLL_MS)
  }, [pollBypassStatusOnce, stopStatusPolling])

  const pollAutoBypassState = useCallback(async () => {
    try {
      const res = await fetch('/api/bypass/auto_status')
      const data = await res.json()
      if (mountedRef.current && data.state) {
        setAutoState(data.state as BypassAutoState)
      }
    } catch {
      // Bỏ qua lỗi mạng tạm thời
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    const controller = new AbortController()
    abortRef.current = controller

    void loadBypassData()
    void pollAutoBypassState()

    fetch('/api/bypass/status', { signal: controller.signal })
      .then((r) => r.json())
      .then((d) => {
        if (!mountedRef.current) return
        const st: BypassRunState = d.state || {}
        setRunState(st)
        if (st.is_running) {
          startStatusPolling()
        }
      })
      .catch(() => {})

    autoTimerRef.current = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void pollAutoBypassState()
      }
    }, AUTO_POLL_MS)

    return () => {
      mountedRef.current = false
      stopStatusPolling()
      if (autoTimerRef.current !== null) {
        window.clearInterval(autoTimerRef.current)
        autoTimerRef.current = null
      }
      abortRef.current?.abort()
    }
  }, [loadBypassData, pollAutoBypassState, startStatusPolling, stopStatusPolling])

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    return allRows.filter((r) => {
      if (onlyEmpty && !r.is_empty) return false
      if (filterStatus === 'pending' && !r.is_empty) return false
      if (filterStatus === 'dat') {
        const hk = (r.hau_kiem || '').toLowerCase()
        if (!hk.includes('đạt') || hk.includes('không')) return false
      }
      if (filterStatus === 'khong_dat') {
        const hk = (r.hau_kiem || '').toLowerCase()
        if (!hk.includes('không đạt')) return false
      }
      if (filterStatus === 'mat_tin_hieu') {
        const sh = (r.suy_hao || '').toLowerCase()
        if (!sh.includes('mất tín hiệu')) return false
      }
      if (filterStatus === 'ha_tang_doi_tac') {
        const sh = (r.suy_hao || '').toLowerCase()
        const td = (r.tap_diem || '').toLowerCase()
        if (!sh.includes('hạ tầng đối tác') && !td.includes('/hb')) return false
      }
      if (q) {
        const hit =
          (r.shd || '').toLowerCase().includes(q) ||
          (r.tap_diem || '').toLowerCase().includes(q) ||
          (r.account_inside || '').toLowerCase().includes(q) ||
          (r.msnv || '').toLowerCase().includes(q) ||
          (r.email || '').toLowerCase().includes(q) ||
          (r.nguyen_nhan_1 || '').toLowerCase().includes(q) ||
          (r.nguyen_nhan_2 || '').toLowerCase().includes(q)
        if (!hit) return false
      }
      return true
    })
  }, [allRows, onlyEmpty, filterStatus, search])

  const totalPages = Math.ceil(filteredRows.length / pageSize) || 1
  const safePage = Math.min(Math.max(1, currentPage), totalPages)
  const pagedRows = useMemo(() => {
    const start = (safePage - 1) * pageSize
    return filteredRows.slice(start, start + pageSize)
  }, [filteredRows, safePage, pageSize])

  const startBypassCheck = useCallback(async () => {
    const webhookUrl = await loadBypassConfig()
    const selectedArr = Array.from(selectedRowNums)
    try {
      const res = await fetch('/api/bypass/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          only_empty: onlyEmpty,
          webhook_url: webhookUrl,
          selected_rows: selectedArr.length > 0 ? selectedArr : null,
        }),
      })
      const data = await res.json()
      if (!data.success) {
        toast.error(data.message || 'Không thể khởi động tiến trình')
        return
      }
      setRunState((prev) => ({
        is_running: true,
        total: prev?.total || 0,
        completed: 0,
        percent: 0,
        current_step: 'Đang chuẩn bị tiến trình...',
      }))
      startStatusPolling()
    } catch (e) {
      toast.error('Lỗi khởi động tiến trình: ' + (e instanceof Error ? e.message : String(e)))
    }
  }, [loadBypassConfig, selectedRowNums, onlyEmpty, startStatusPolling])

  const cancelBypassCheck = useCallback(async () => {
    setConfirmBusy(true)
    try {
      await fetch('/api/bypass/cancel', { method: 'POST' })
      toast.warning('Đã gửi lệnh dừng tiến trình Hậu kiểm Bypass')
    } finally {
      if (mountedRef.current) setConfirmBusy(false)
    }
  }, [])

  const checkSingleRow = useCallback(async (row: BypassRow) => {
    setCheckingRowNum(row.row_num)
    try {
      const res = await fetch('/api/bypass/check_single', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shd: row.shd, row_num: row.row_num, id: row.id }),
      })
      const data = await res.json()
      if (!mountedRef.current) return
      if (!data.success) {
        toast.error('Lỗi kiểm tra: ' + (data.error || 'Không rõ'))
        return
      }
      const r = data.result || {}
      setAllRows((prev) =>
        prev.map((item) =>
          item.row_num === row.row_num
            ? {
                ...item,
                hau_kiem: r.hau_kiem || item.hau_kiem,
                suy_hao: r.suy_hao || item.suy_hao,
                tap_diem: r.tap_diem || item.tap_diem,
                synced: r.synced ?? item.synced,
                sync_msg: r.sync_msg ?? item.sync_msg,
                is_empty: false,
              }
            : item
        )
      )
      toast.success(`Đã kiểm tra xong HĐ ${row.shd}`)
    } catch (e) {
      toast.error('Lỗi tra cứu: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (mountedRef.current) setCheckingRowNum(null)
    }
  }, [])

  const syncSelectedRows = useCallback(
    async (onMissingWebhook: () => void) => {
      if (selectedRowNums.size === 0) {
        toast.warning('Vui lòng tích chọn ít nhất 1 dòng hợp đồng để đồng bộ lên Google Sheet.')
        return
      }
      const webhookUrl = await loadBypassConfig()
      if (!webhookUrl) {
        toast.warning('Bạn chưa cấu hình Webhook Google Apps Script!')
        onMissingWebhook()
        return
      }

      const updates = allRows
        .filter((r) => selectedRowNums.has(r.row_num) && Boolean(r.hau_kiem))
        .map((r) => ({
          row: r.row_num,
          id: r.id || String(r.row_num - 1),
          shd: r.shd || '',
          hau_kiem: r.hau_kiem || '',
          suy_hao: r.suy_hao || '',
          tap_diem: r.tap_diem || '',
          col_n: r.tap_diem || '',
        }))

      if (updates.length === 0) {
        toast.warning(
          'Các dòng đã chọn chưa có kết quả Hậu kiểm. Vui lòng bấm "Bắt đầu Hậu kiểm" trước.'
        )
        return
      }

      setSyncing(true)
      try {
        const res = await fetch('/api/bypass/sync_sheet', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ updates, webhook_url: webhookUrl }),
        })
        const data = await res.json()
        if (data.success) {
          toast.success(data.message || 'Đồng bộ thành công!')
          void loadBypassData()
        } else {
          toast.error(data.message || 'Đồng bộ thất bại')
        }
      } catch (e) {
        toast.error('Lỗi đồng bộ: ' + (e instanceof Error ? e.message : String(e)))
      } finally {
        if (mountedRef.current) setSyncing(false)
      }
    },
    [selectedRowNums, loadBypassConfig, allRows, loadBypassData]
  )

  const toggleAutoBypass = useCallback(
    async (enabled: boolean, intervalMinutes: number) => {
      try {
        await fetch('/api/bypass/auto_toggle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled, interval_minutes: intervalMinutes }),
        })
        void pollAutoBypassState()
      } catch (e) {
        toast.error('Lỗi cập nhật Auto Bypass: ' + (e instanceof Error ? e.message : String(e)))
      }
    },
    [pollAutoBypassState]
  )

  const triggerAutoBypassNow = useCallback(async () => {
    setConfirmBusy(true)
    try {
      const res = await fetch('/api/bypass/auto_run_now', { method: 'POST' })
      const data = await res.json()
      if (data.success) toast.success(data.message || 'Đã khởi chạy!')
      else toast.error(data.message || 'Lỗi khởi chạy')
      startStatusPolling()
      void pollAutoBypassState()
    } catch (e) {
      toast.error('Lỗi: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (mountedRef.current) setConfirmBusy(false)
    }
  }, [startStatusPolling, pollAutoBypassState])

  const triggerReviewFailedNow = useCallback(async () => {
    setConfirmBusy(true)
    try {
      const res = await fetch('/api/bypass/review_failed_now', { method: 'POST' })
      const data = await res.json()
      if (!data.success) {
        toast.error(data.message || 'Không thể khởi chạy Review HĐ Không Đạt')
        return
      }
      toast.success(data.message || 'Đã khởi chạy Review HĐ Không Đạt!')
      startStatusPolling()
      void pollAutoBypassState()
    } catch (e) {
      toast.error('Lỗi khởi chạy Review HĐ Không Đạt: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (mountedRef.current) setConfirmBusy(false)
    }
  }, [startStatusPolling, pollAutoBypassState])

  const toggleSelectRow = useCallback((rowNum: number) => {
    setSelectedRowNums((prev) => {
      const next = new Set(prev)
      if (next.has(rowNum)) next.delete(rowNum)
      else next.add(rowNum)
      return next
    })
  }, [])

  const toggleSelectAllOnPage = useCallback(
    (checked: boolean) => {
      setSelectedRowNums((prev) => {
        const next = new Set(prev)
        pagedRows.forEach((r) => {
          if (checked) next.add(r.row_num)
          else next.delete(r.row_num)
        })
        return next
      })
    },
    [pagedRows]
  )

  return {
    allRows,
    stats,
    loading,
    loadError,
    hasWebhook,
    onlyEmpty,
    setOnlyEmpty: (v: boolean) => {
      setOnlyEmpty(v)
      setCurrentPage(1)
    },
    filterStatus,
    setFilterStatus: (v: BypassFilterStatus) => {
      setFilterStatus(v)
      setCurrentPage(1)
    },
    search,
    setSearch: (v: string) => {
      setSearch(v)
      setCurrentPage(1)
    },
    currentPage: safePage,
    setCurrentPage,
    pageSize,
    setPageSize: (s: number) => {
      setPageSize(s)
      setCurrentPage(1)
    },
    totalPages,
    filteredCount: filteredRows.length,
    pagedRows,
    selectedRowNums,
    toggleSelectRow,
    toggleSelectAllOnPage,
    runState,
    autoState,
    checkingRowNum,
    syncing,
    confirmBusy,
    loadBypassData,
    loadBypassConfig,
    startBypassCheck,
    cancelBypassCheck,
    checkSingleRow,
    syncSelectedRows,
    toggleAutoBypass,
    triggerAutoBypassNow,
    triggerReviewFailedNow,
  }
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  SingleAnalyzeLogItem,
  SingleAnalyzeLogsResponse,
  SingleAnalyzeStatus,
  SinglePreset,
} from '@/types/analysis'

function fmtDateISO(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const MAX_POLL_RETRIES = 3

export function useSingleAnalyze() {
  const [soHdInput, setSoHdInput] = useState('')
  const [running, setRunning] = useState(false)
  const [showProgress, setShowProgress] = useState(false)
  const [statusState, setStatusState] = useState<SingleAnalyzeStatus | null>(null)

  const [preset, setPreset] = useState<SinglePreset>('all')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [searchHd, setSearchHd] = useState('')

  const [logs, setLogs] = useState<SingleAnalyzeLogItem[]>([])
  const [logsLoading, setLogsLoading] = useState(true)

  const mountedRef = useRef(true)
  const pollTimerRef = useRef<number | null>(null)
  const isPollingRef = useRef(false)
  const pollErrorCountRef = useRef(0)
  const statusAbortRef = useRef<AbortController | null>(null)

  const logsSeqRef = useRef(0)
  const logsAbortRef = useRef<AbortController | null>(null)
  const searchDebounceRef = useRef<number | null>(null)

  // Keep latest filter refs so polling completion reloads with active filters
  const filtersRef = useRef({ dateFrom: '', dateTo: '', searchHd: '' })
  filtersRef.current = { dateFrom, dateTo, searchHd }

  const stopPolling = useCallback(() => {
    isPollingRef.current = false
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
    statusAbortRef.current?.abort()
    statusAbortRef.current = null
  }, [])

  const loadSingleLogs = useCallback(
    async (overrides?: { dateFrom?: string; dateTo?: string; searchHd?: string }) => {
      const df = overrides?.dateFrom !== undefined ? overrides.dateFrom : filtersRef.current.dateFrom
      const dt = overrides?.dateTo !== undefined ? overrides.dateTo : filtersRef.current.dateTo
      const q = (
        overrides?.searchHd !== undefined ? overrides.searchHd : filtersRef.current.searchHd
      ).trim()

      if (df && dt && df > dt) {
        toast.warning('Ngày bắt đầu không được lớn hơn ngày kết thúc!')
        return
      }

      logsAbortRef.current?.abort()
      const controller = new AbortController()
      logsAbortRef.current = controller
      const seq = ++logsSeqRef.current

      setLogsLoading(true)
      try {
        const params = new URLSearchParams()
        if (df) params.set('date_from', df)
        if (dt) params.set('date_to', dt)
        if (q) params.set('q', q)
        const res = await fetch('/api/single_analyze/logs?' + params.toString(), {
          signal: controller.signal,
        })
        const d: SingleAnalyzeLogsResponse = await res.json()
        if (!mountedRef.current || seq !== logsSeqRef.current) return
        if (d.success) {
          setLogs(d.items || [])
        }
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return
      } finally {
        if (mountedRef.current && seq === logsSeqRef.current) {
          setLogsLoading(false)
        }
      }
    },
    []
  )

  const pollOnce = useCallback(async () => {
    if (!mountedRef.current || !isPollingRef.current) return
    statusAbortRef.current?.abort()
    const controller = new AbortController()
    statusAbortRef.current = controller

    try {
      const res = await fetch('/api/single_analyze/status', { signal: controller.signal })
      const st: SingleAnalyzeStatus = await res.json()
      if (!mountedRef.current || !isPollingRef.current) return

      pollErrorCountRef.current = 0
      if (!st.success) {
        stopPolling()
        setRunning(false)
        return
      }

      setStatusState(st)
      if (st.running || (st.logs && st.logs.length > 0)) {
        setShowProgress(true)
      }

      if (st.running) {
        setRunning(true)
        if (st.so_hd) {
          setSoHdInput((prev) => prev || String(st.so_hd).toUpperCase())
        }
        pollTimerRef.current = window.setTimeout(() => {
          void pollOnce()
        }, 1200)
      } else {
        stopPolling()
        setRunning(false)
        void loadSingleLogs()
      }
    } catch (e) {
      if ((e as Error)?.name === 'AbortError' || !mountedRef.current) return
      pollErrorCountRef.current += 1
      if (pollErrorCountRef.current < MAX_POLL_RETRIES) {
        pollTimerRef.current = window.setTimeout(() => {
          void pollOnce()
        }, 1200)
      } else {
        stopPolling()
        setRunning(false)
        toast.error('Mất kết nối khi theo dõi tiến trình phân tích hợp đồng')
      }
    }
  }, [stopPolling, loadSingleLogs])

  const startPolling = useCallback(() => {
    if (isPollingRef.current) return
    isPollingRef.current = true
    pollErrorCountRef.current = 0
    void pollOnce()
  }, [pollOnce])

  // Initial mount: load logs + check if a single analysis is currently running
  useEffect(() => {
    mountedRef.current = true
    void loadSingleLogs({ dateFrom: '', dateTo: '', searchHd: '' })

    const initController = new AbortController()
    fetch('/api/single_analyze/status', { signal: initController.signal })
      .then((r) => r.json())
      .then((st: SingleAnalyzeStatus) => {
        if (!mountedRef.current || !st.success) return
        if (st.running) {
          setStatusState(st)
          setShowProgress(true)
          setRunning(true)
          if (st.so_hd) {
            setSoHdInput(String(st.so_hd).toUpperCase())
          }
          startPolling()
        }
      })
      .catch(() => {
        // Bỏ qua lỗi mạng khi kiểm tra trạng thái ban đầu
      })

    return () => {
      mountedRef.current = false
      initController.abort()
      stopPolling()
      logsAbortRef.current?.abort()
      if (searchDebounceRef.current !== null) {
        window.clearTimeout(searchDebounceRef.current)
      }
    }
  }, [loadSingleLogs, startPolling, stopPolling])

  const runSingleAnalyze = useCallback(async () => {
    if (running) return
    const soHd = soHdInput.trim().toUpperCase()
    if (!soHd) {
      toast.error('Vui lòng nhập Số Hợp Đồng!')
      return
    }
    setSoHdInput(soHd)
    setRunning(true)
    try {
      const res = await fetch('/api/single_analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ so_hd: soHd }),
      })
      const d = await res.json()
      if (!mountedRef.current) return
      if (!d.success) {
        toast.error(d.error || 'Không thể chạy phân tích')
        setRunning(false)
        return
      }
      setShowProgress(true)
      setStatusState({
        success: true,
        running: true,
        so_hd: soHd,
        step_msg: `Đang khởi tạo phân tích HĐ ${soHd}...`,
        logs: [],
      })
      startPolling()
    } catch (e) {
      if (!mountedRef.current) return
      toast.error('Lỗi kết nối: ' + (e instanceof Error ? e.message : String(e)))
      setRunning(false)
    }
  }, [running, soHdInput, startPolling])

  const applyPreset = useCallback(
    (nextPreset: SinglePreset) => {
      setPreset(nextPreset)
      const today = new Date()
      let nextFrom = ''
      let nextTo = ''
      if (nextPreset === 'today') {
        nextFrom = fmtDateISO(today)
        nextTo = fmtDateISO(today)
      } else if (nextPreset === '7days') {
        const d7 = new Date(today)
        d7.setDate(d7.getDate() - 6)
        nextFrom = fmtDateISO(d7)
        nextTo = fmtDateISO(today)
      } else if (nextPreset === '30days') {
        const d30 = new Date(today)
        d30.setDate(d30.getDate() - 29)
        nextFrom = fmtDateISO(d30)
        nextTo = fmtDateISO(today)
      }
      setDateFrom(nextFrom)
      setDateTo(nextTo)
      void loadSingleLogs({ dateFrom: nextFrom, dateTo: nextTo })
    },
    [loadSingleLogs]
  )

  const handleDateFromChange = useCallback(
    (val: string) => {
      setDateFrom(val)
      void loadSingleLogs({ dateFrom: val })
    },
    [loadSingleLogs]
  )

  const handleDateToChange = useCallback(
    (val: string) => {
      setDateTo(val)
      void loadSingleLogs({ dateTo: val })
    },
    [loadSingleLogs]
  )

  const handleSearchHdChange = useCallback(
    (val: string) => {
      const upper = val.toUpperCase()
      setSearchHd(upper)
      if (searchDebounceRef.current !== null) {
        window.clearTimeout(searchDebounceRef.current)
      }
      searchDebounceRef.current = window.setTimeout(() => {
        void loadSingleLogs({ searchHd: upper })
      }, 250)
    },
    [loadSingleLogs]
  )

  return {
    soHdInput,
    setSoHdInput: (val: string) => setSoHdInput(val.toUpperCase()),
    running,
    showProgress,
    statusState,
    preset,
    dateFrom,
    dateTo,
    searchHd,
    logs,
    logsLoading,
    runSingleAnalyze,
    loadSingleLogs,
    applyPreset,
    handleDateFromChange,
    handleDateToChange,
    handleSearchHdChange,
  }
}

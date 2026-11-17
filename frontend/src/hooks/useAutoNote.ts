import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  AutoNoteContractRow,
  AutoNoteResultItem,
  AutoNoteState,
  TotpTestResponse,
} from '@/types/autonote'

const POLL_MS = 2000

export function useAutoNote() {
  const [totpLoading, setTotpLoading] = useState(false)
  const [totpOtp, setTotpOtp] = useState('')
  const [totpRemaining, setTotpRemaining] = useState<number | null>(null)

  const [contracts, setContracts] = useState<AutoNoteContractRow[]>([])
  const [totalAnalyzed, setTotalAnalyzed] = useState(0)
  const [listLoaded, setListLoaded] = useState(false)
  const [listLoading, setListLoading] = useState(false)

  const [state, setState] = useState<AutoNoteState | null>(null)
  const [showLogCard, setShowLogCard] = useState(false)
  const [showResultCard, setShowResultCard] = useState(false)
  const [results, setResults] = useState<AutoNoteResultItem[]>([])

  const mountedRef = useRef(true)
  const pollTimerRef = useRef<number | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  const pollStatus = useCallback(async () => {
    try {
      const r = await fetch('/api/auto_note/status')
      const d = await r.json()
      if (!mountedRef.current || !d.success || !d.state) return
      const st: AutoNoteState = d.state
      setState(st)

      if (st.running || (st.logs && st.logs.length > 0)) {
        setShowLogCard(true)
      }

      if (!st.running && ['done', 'error', 'cancelled'].includes(st.status)) {
        stopPolling()
        setResults(st.results || [])
        setShowResultCard(true)
      }
    } catch {
      // Bỏ qua lỗi mạng tạm thời khi polling
    }
  }, [stopPolling])

  const startPolling = useCallback(() => {
    stopPolling()
    pollTimerRef.current = window.setInterval(() => {
      void pollStatus()
    }, POLL_MS)
  }, [pollStatus, stopPolling])

  const refreshAutoNoteList = useCallback(async (opts?: { silent?: boolean }) => {
    setListLoading(true)
    try {
      const runId = sessionStorage.getItem('mybae_autonote_run_id')
      if (runId) sessionStorage.removeItem('mybae_autonote_run_id')

      const r = await fetch('/api/history')
      const d = await r.json()
      if (!mountedRef.current) return
      const runs = d.history || []
      const targetRun = runId
        ? runs.find((x: { id?: string }) => x.id === runId) || runs[0]
        : runs[0]
      const allRes: AutoNoteContractRow[] = targetRun?.results || []
      setTotalAnalyzed(allRes.length)

      const filtered = allRes.filter(
        (item) =>
          (item.canh_bao && item.canh_bao !== '—') ||
          (item.can_xu_ly && item.can_xu_ly !== '—')
      )
      setContracts(filtered)
      setListLoaded(true)

      if (!opts?.silent && filtered.length > 0) {
        toast.info(`Đã tải ${filtered.length} HĐ cần ghi chú`)
      }
    } catch {
      if (!opts?.silent) toast.error('Không thể tải danh sách từ lịch sử phân tích')
    } finally {
      if (mountedRef.current) setListLoading(false)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    void refreshAutoNoteList({ silent: true })

    const controller = new AbortController()
    abortRef.current = controller
    fetch('/api/auto_note/status', { signal: controller.signal })
      .then((r) => r.json())
      .then((d) => {
        if (!mountedRef.current || !d.success || !d.state) return
        const st: AutoNoteState = d.state
        if (st.running) {
          setState(st)
          setShowLogCard(true)
          setShowResultCard(false)
          startPolling()
        }
      })
      .catch(() => {})

    return () => {
      mountedRef.current = false
      stopPolling()
      abortRef.current?.abort()
    }
  }, [refreshAutoNoteList, startPolling, stopPolling])

  const testTotp = useCallback(async () => {
    setTotpLoading(true)
    try {
      const r = await fetch('/api/auto_note/test_totp')
      const d: TotpTestResponse = await r.json()
      if (!mountedRef.current) return
      if (d.success && d.otp) {
        setTotpOtp(d.otp)
        setTotpRemaining(d.remaining_seconds ?? null)
        toast.success(`OTP hiện tại: ${d.otp} – còn hiệu lực ${d.remaining_seconds ?? 0}s`)
      } else {
        toast.error(d.error || 'Lỗi lấy OTP')
      }
    } catch {
      if (mountedRef.current) toast.error('Không kết nối được server')
    } finally {
      if (mountedRef.current) setTotpLoading(false)
    }
  }, [])

  const startAutoNote = useCallback(async () => {
    if (!contracts.length) {
      toast.warning('Không có HĐ nào để ghi chú. Bấm "Làm mới" trước.')
      return
    }
    setShowLogCard(true)
    setShowResultCard(false)
    setResults([])
    setState({
      running: true,
      status: 'logging_in',
      percent: 0,
      logs: [],
    })

    try {
      const r = await fetch('/api/auto_note/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ results: contracts }),
      })
      const d = await r.json()
      if (!mountedRef.current) return
      if (!d.success) {
        toast.error(d.error || 'Lỗi khởi động Auto Note')
        setState((prev) => (prev ? { ...prev, running: false, status: 'error' } : null))
        return
      }
      toast.success(d.message || 'Đã bắt đầu Auto Note')
      startPolling()
    } catch {
      if (!mountedRef.current) return
      toast.error('Lỗi kết nối server')
      setState((prev) => (prev ? { ...prev, running: false, status: 'error' } : null))
    }
  }, [contracts, startPolling])

  const cancelAutoNote = useCallback(async () => {
    try {
      await fetch('/api/auto_note/cancel', { method: 'POST' })
      toast.warning('Đã gửi lệnh dừng Auto Note')
    } catch {
      toast.error('Lỗi kết nối')
    }
  }, [])

  return {
    totpLoading,
    totpOtp,
    totpRemaining,
    contracts,
    totalAnalyzed,
    listLoaded,
    listLoading,
    state,
    showLogCard,
    showResultCard,
    results,
    testTotp,
    refreshAutoNoteList,
    startAutoNote,
    cancelAutoNote,
  }
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useBranch } from '@/contexts/BranchContext'
import { useDashboardFilter, type DashboardRange } from '@/contexts/DashboardFilterContext'
import type { CoordinatorStatus, FlowState, ScheduleItem } from '@/types/flow'
import type { OverviewResponse } from '@/types/overview'

const OVERVIEW_POLL_MS = 45000

function fmtIso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function useOverview() {
  const { currentSelectedBranch } = useBranch()
  const { range, dateFrom, dateTo, setRange, setDateFrom, setDateTo } = useDashboardFilter()
  const [overview, setOverview] = useState<OverviewResponse | null>(null)
  const [flowState, setFlowState] = useState<FlowState | null>(null)
  const [coordinator, setCoordinator] = useState<CoordinatorStatus | null>(null)
  const [schedules, setSchedules] = useState<ScheduleItem[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [lastUpdatedAt, setLastUpdatedAt] = useState<string>('')

  const mountedRef = useRef(true)
  const reqSeqRef = useRef(0)
  const abortRef = useRef<AbortController | null>(null)
  const pollTimerRef = useRef<number | null>(null)

  const rangeRef = useRef<DashboardRange>(range)
  rangeRef.current = range
  const dateFromRef = useRef<string>(dateFrom)
  dateFromRef.current = dateFrom
  const dateToRef = useRef<string>(dateTo)
  dateToRef.current = dateTo
  const branchRef = useRef<string>(currentSelectedBranch)
  branchRef.current = currentSelectedBranch

  const fetchSchedulesOnce = useCallback(async (signal?: AbortSignal) => {
    try {
      const r = await fetch('/api/schedules', { signal })
      const d = await r.json()
      if (mountedRef.current && d.success) {
        setSchedules(d.schedules || [])
      }
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') return
    }
  }, [])

  const fetchOverviewTick = useCallback(
    async (opts?: { isManual?: boolean; rangeOverride?: DashboardRange }) => {
      const rng = opts?.rangeOverride ?? rangeRef.current
      const df = dateFromRef.current
      const dt = dateToRef.current
      const branch = branchRef.current

      if (rng === 'custom' && df && dt && df > dt) {
        toast.warning('Ngày bắt đầu không được lớn hơn ngày kết thúc!')
        setLoading(false)
        setRefreshing(false)
        return
      }

      abortRef.current?.abort()
      const controller = new AbortController()
      abortRef.current = controller
      const seq = ++reqSeqRef.current

      if (opts?.isManual) setRefreshing(true)

      try {
        const apiRange = rng === 'all' ? 'custom' : rng
        const params = new URLSearchParams({ range: apiRange })
        if (rng === 'all') {
          params.set('date_from', '2020-01-01')
          params.set('date_to', fmtIso(new Date()))
        } else if (rng === 'custom') {
          if (df) params.set('date_from', df)
          if (dt) params.set('date_to', dt)
        }
        if (branch) params.set('branch', branch)

        const [ovRes, flowRes, coordRes] = await Promise.all([
          fetch('/api/overview?' + params.toString(), { signal: controller.signal }),
          fetch('/api/schedules/status', { signal: controller.signal }),
          fetch('/api/coordinator/status', { signal: controller.signal }),
        ])

        const [ovJson, flowJson, coordJson] = await Promise.all([
          ovRes.json(),
          flowRes.json(),
          coordRes.json(),
        ])

        if (!mountedRef.current || seq !== reqSeqRef.current) return

        if (ovJson.success) {
          setOverview(ovJson as OverviewResponse)
          setLastUpdatedAt(new Date().toLocaleTimeString('vi-VN'))
        }
        if (flowJson.success && flowJson.state) {
          setFlowState(flowJson.state as FlowState)
        }
        if (coordJson.success && coordJson.coordinator) {
          setCoordinator(coordJson.coordinator as CoordinatorStatus)
        }
      } catch (e) {
        if ((e as Error)?.name === 'AbortError' || !mountedRef.current) return
        if (opts?.isManual) {
          toast.error('Không thể làm mới dữ liệu Tổng Quan')
        }
      } finally {
        if (mountedRef.current && seq === reqSeqRef.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    []
  )

  // Initial load + reload on range/branch change + 45s visibility-aware polling
  useEffect(() => {
    mountedRef.current = true
    setLoading(true)

    const initController = new AbortController()
    void fetchSchedulesOnce(initController.signal)
    void fetchOverviewTick()

    const startTimer = () => {
      if (pollTimerRef.current !== null) return
      pollTimerRef.current = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          void fetchOverviewTick()
        }
      }, OVERVIEW_POLL_MS)
    }

    const stopTimer = () => {
      if (pollTimerRef.current !== null) {
        window.clearInterval(pollTimerRef.current)
        pollTimerRef.current = null
      }
    }

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        void fetchOverviewTick()
        startTimer()
      } else {
        stopTimer()
      }
    }

    if (document.visibilityState === 'visible') {
      startTimer()
    }
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      mountedRef.current = false
      initController.abort()
      abortRef.current?.abort()
      stopTimer()
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [range, dateFrom, dateTo, currentSelectedBranch, fetchOverviewTick, fetchSchedulesOnce])

  const handleRangeChange = useCallback(
    (next: DashboardRange) => {
      setRange(next)
    },
    [setRange]
  )

  const handleRefresh = useCallback(() => {
    void fetchOverviewTick({ isManual: true })
  }, [fetchOverviewTick])

  const retrySchedule = useCallback(
    async (scheduleId: string) => {
      if (!scheduleId || retryingId) return
      setRetryingId(scheduleId)
      try {
        const r = await fetch('/api/schedules/run_now', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ schedule_id: scheduleId }),
        })
        const d = await r.json()
        if (!mountedRef.current) return
        if (d.success) {
          toast.success(d.message || 'Đã kích hoạt thực thi lại lịch hẹn!')
          void fetchSchedulesOnce()
          void fetchOverviewTick()
        } else {
          toast.error(d.error || 'Không thể thực thi lại lịch hẹn')
        }
      } catch {
        if (mountedRef.current) {
          toast.error('Lỗi kết nối khi thực thi lại lịch hẹn')
        }
      } finally {
        if (mountedRef.current) {
          setRetryingId(null)
        }
      }
    },
    [retryingId, fetchSchedulesOnce, fetchOverviewTick]
  )

  return {
    range,
    dateFrom,
    setDateFrom,
    dateTo,
    setDateTo,
    handleRangeChange,
    overview,
    flowState,
    coordinator,
    schedules,
    loading,
    refreshing,
    retryingId,
    lastUpdatedAt,
    handleRefresh,
    retrySchedule,
  }
}

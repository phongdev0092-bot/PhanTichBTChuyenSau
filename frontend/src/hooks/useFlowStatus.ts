import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { FlowState } from '@/types/flow'

const FLOW_POLL_MS = 2000

/**
 * Hook theo dõi Flow đang chạy — giữ nguyên API /api/schedules/status (2000ms)
 * và retrySchedule (/api/schedules/run_now) như bản gốc.
 */
export function useFlowStatus() {
  const [flowState, setFlowState] = useState<FlowState | null>(null)
  const [loading, setLoading] = useState(true)

  const pollFlow = useCallback(async () => {
    try {
      const r = await fetch('/api/schedules/status')
      const d = await r.json()
      if (d?.success && d.state) {
        setFlowState(d.state as FlowState)
      }
    } catch {
      // Bỏ qua lỗi mạng tạm thời
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    pollFlow()
    const timer = window.setInterval(pollFlow, FLOW_POLL_MS)
    return () => window.clearInterval(timer)
  }, [pollFlow])

  const retrySchedule = useCallback(
    async (sid?: string) => {
      try {
        const r = await fetch('/api/schedules/run_now', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: sid || 'last' }),
        })
        const d = await r.json()
        if (d.success) {
          toast.success(d.message || 'Đã kích hoạt chạy lại lịch')
        } else {
          toast.warning(d.message || d.error || 'Không thể chạy lại lịch')
        }
        pollFlow()
      } catch (e) {
        toast.error('Lỗi kết nối: ' + (e instanceof Error ? e.message : String(e)))
      }
    },
    [pollFlow]
  )

  return {
    flowState,
    loading,
    pollFlow,
    retrySchedule,
  }
}

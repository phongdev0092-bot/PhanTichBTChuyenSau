import { useCallback, useEffect, useState } from 'react'
import type { CoordinatorStatus } from '@/types/flow'

const POLL_INTERVAL_MS = 2500

/**
 * Hook điều phối tác vụ P1 > P2 > P3 — giữ nguyên API /api/coordinator/status
 * và tần suất polling 2500ms như bản gốc.
 */
export function useCoordinator() {
  const [coordinator, setCoordinator] = useState<CoordinatorStatus | null>(null)
  const [loading, setLoading] = useState(true)

  const pollCoordinatorStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/coordinator/status')
      const data = await res.json()
      if (data?.success && data.coordinator) {
        setCoordinator(data.coordinator as CoordinatorStatus)
      }
    } catch {
      // Bỏ qua lỗi mạng tạm thời giữa các chu kỳ poll
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    pollCoordinatorStatus()
    const timer = window.setInterval(pollCoordinatorStatus, POLL_INTERVAL_MS)
    return () => window.clearInterval(timer)
  }, [pollCoordinatorStatus])

  return {
    coordinator,
    loading,
    pollCoordinatorStatus,
  }
}

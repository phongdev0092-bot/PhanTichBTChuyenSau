import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { MOBILE_REQUESTS_STORAGE_PREFIX } from '@/lib/mobileHistoryStorage'
import { mobileAppApi } from './api'
import type { MobileTaskType, TrackedRequest } from './types'

const AUTO_POLL_INTERVAL_MS = 8000
const MAX_CONCURRENT_STATUS_CHECKS = 4

function storageKeyFor(email: string): string {
  return `${MOBILE_REQUESTS_STORAGE_PREFIX}${email.trim().toLowerCase()}`
}

function readStoredHistory(email: string): TrackedRequest[] {
  if (!email) return []
  try {
    const raw = window.localStorage.getItem(storageKeyFor(email))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as TrackedRequest[]) : []
  } catch {
    return []
  }
}

function writeStoredHistory(email: string, items: TrackedRequest[]): void {
  if (!email) return
  try {
    window.localStorage.setItem(storageKeyFor(email), JSON.stringify(items))
  } catch {
    // ignore quota errors
  }
}

function isPollablePending(item: TrackedRequest): boolean {
  if (!item.pending) return false
  if (item.dryRun || item.id.startsWith('DRY-')) return false
  if (item.taskType === 'OSP' || item.taskType === 'SEARCH_360') return false
  return true
}

export function formatNowStrings(date = new Date()): {
  createdAt: string
  dateStr: string
  timestamp: number
} {
  const dd = String(date.getDate()).padStart(2, '0')
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const yyyy = date.getFullYear()
  const hh = String(date.getHours()).padStart(2, '0')
  const mi = String(date.getMinutes()).padStart(2, '0')
  const dateStr = `${dd}/${mm}/${yyyy}`
  return {
    createdAt: `${hh}:${mi} • ${dateStr}`,
    dateStr,
    timestamp: date.getTime(),
  }
}

function formatTimeShort(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0')
  const mi = String(date.getMinutes()).padStart(2, '0')
  const ss = String(date.getSeconds()).padStart(2, '0')
  return `${hh}:${mi}:${ss}`
}

export function useRequestHistory(email: string) {
  const [items, setItems] = useState<TrackedRequest[]>([])
  const [refreshingId, setRefreshingId] = useState<string | null>(null)
  const [refreshingAll, setRefreshingAll] = useState(false)
  const [lastError, setLastError] = useState<string | null>(null)
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null)

  const itemsRef = useRef<TrackedRequest[]>([])
  itemsRef.current = items
  const inFlightRef = useRef(false)

  useEffect(() => {
    const loaded = readStoredHistory(email)
    itemsRef.current = loaded
    setItems(loaded)
    setLastError(null)
    setLastSyncedAt(null)
  }, [email])

  const pendingLiveCount = useMemo(
    () => items.filter(isPollablePending).length,
    [items]
  )

  const persist = useCallback(
    (updater: (prev: TrackedRequest[]) => TrackedRequest[]) => {
      setItems((prev) => {
        const next = updater(prev)
        itemsRef.current = next
        writeStoredHistory(email, next)
        return next
      })
    },
    [email]
  )

  const addRequest = useCallback(
    (req: TrackedRequest) => {
      persist((prev) => [req, ...prev.filter((p) => !(p.id === req.id && p.taskType === req.taskType))])
    },
    [persist]
  )

  const removeRequest = useCallback(
    (id: string) => {
      persist((prev) => prev.filter((item) => item.id !== id))
    },
    [persist]
  )

  const clearAll = useCallback(() => {
    persist(() => [])
  }, [persist])

  const refreshOne = useCallback(
    async (req: TrackedRequest) => {
      if (req.dryRun || req.id.startsWith('DRY-')) return
      setRefreshingId(req.id)
      setLastError(null)
      try {
        const { httpStatus, data } = await mobileAppApi.checkTaskStatusRaw(req.taskType, req.id)
        const nowStr = formatNowStrings().createdAt
        if (httpStatus === 404 || data.notFound) {
          persist((prev) =>
            prev.map((item) =>
              item.id === req.id && item.taskType === req.taskType
                ? {
                    ...item,
                    status: 'Không tìm thấy trên Data Base',
                    note: data.msg || `Không tìm thấy mã #${req.id} trên Data Base.`,
                    pending: false,
                    updatedAt: nowStr,
                  }
                : item
            )
          )
          setLastSyncedAt(formatTimeShort())
          return
        }
        if (httpStatus < 200 || httpStatus >= 300 || !data.ok) {
          throw new Error(data.msg || data.error || `HTTP ${httpStatus}`)
        }
        persist((prev) =>
          prev.map((item) =>
            item.id === req.id && item.taskType === req.taskType
              ? {
                  ...item,
                  status: data.status || item.status,
                  pending: typeof data.pending === 'boolean' ? data.pending : item.pending,
                  note: data.note || item.note,
                  updatedAt: nowStr,
                }
              : item
          )
        )
        setLastSyncedAt(formatTimeShort())
      } catch (err) {
        setLastError(err instanceof Error ? err.message : 'Không thể làm mới trạng thái')
      } finally {
        setRefreshingId(null)
      }
    },
    [persist]
  )

  const refreshAllPending = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent)
      if (!email || inFlightRef.current) return
      const targets = itemsRef.current.filter(isPollablePending)
      if (targets.length === 0) return

      inFlightRef.current = true
      if (!silent) {
        setRefreshingAll(true)
        setLastError(null)
      }

      try {
        const updates = new Map<
          string,
          { status?: string; pending?: boolean; note?: string; notFound?: boolean }
        >()
        let expiredErrorMsg: string | null = null
        let firstNonSilentError: string | null = null

        let cursor = 0
        const workerCount = Math.min(MAX_CONCURRENT_STATUS_CHECKS, targets.length)
        const runWorker = async () => {
          while (cursor < targets.length) {
            const idx = cursor
            cursor += 1
            const req = targets[idx]
            try {
              const { httpStatus, data } = await mobileAppApi.checkTaskStatusRaw(
                req.taskType,
                req.id
              )
              if (httpStatus === 401) {
                return
              }
              if (data.expired) {
                expiredErrorMsg = data.msg || 'Phiên GAS hết hạn hoặc token bị từ chối.'
                continue
              }
              if (httpStatus === 404 || data.notFound) {
                updates.set(`${req.taskType}:${req.id}`, {
                  status: 'Không tìm thấy trên Data Base',
                  note: data.msg || `Không tìm thấy mã #${req.id} trên Data Base.`,
                  pending: false,
                  notFound: true,
                })
                continue
              }
              if (httpStatus >= 200 && httpStatus < 300 && data.ok) {
                updates.set(`${req.taskType}:${req.id}`, {
                  status: data.status,
                  pending: data.pending,
                  note: data.note,
                })
              } else if (!firstNonSilentError) {
                firstNonSilentError = data.msg || data.error || `HTTP ${httpStatus}`
              }
            } catch (err) {
              if (!firstNonSilentError) {
                firstNonSilentError =
                  err instanceof Error ? err.message : 'Không thể kết nối máy chủ kiểm tra trạng thái'
              }
            }
          }
        }

        await Promise.all(Array.from({ length: workerCount }, () => runWorker()))

        if (updates.size > 0) {
          const nowStr = formatNowStrings().createdAt
          persist((prev) =>
            prev.map((item) => {
              const upd = updates.get(`${item.taskType}:${item.id}`)
              if (!upd) return item
              return {
                ...item,
                status: upd.status || item.status,
                pending: typeof upd.pending === 'boolean' ? upd.pending : item.pending,
                note: upd.note || item.note,
                updatedAt: nowStr,
              }
            })
          )
        }

        setLastSyncedAt(formatTimeShort())

        if (expiredErrorMsg) {
          setLastError(expiredErrorMsg)
        } else if (!silent && firstNonSilentError && updates.size === 0) {
          setLastError(firstNonSilentError)
        }
      } finally {
        inFlightRef.current = false
        if (!silent) {
          setRefreshingAll(false)
        }
      }
    },
    [email, persist]
  )

  // Tự động kiểm tra định kỳ mỗi 8 giây khi có yêu cầu thật đang chờ xử lý (pending = true)
  // Tạm dừng khi tab trình duyệt ẩn và tự làm mới ngay khi quay lại tab.
  useEffect(() => {
    if (!email || pendingLiveCount === 0) return

    let cancelled = false
    let timerId: number | null = null

    const scheduleNext = () => {
      if (cancelled) return
      timerId = window.setTimeout(() => {
        void runCycle()
      }, AUTO_POLL_INTERVAL_MS)
    }

    const runCycle = async () => {
      if (cancelled) return
      if (document.visibilityState === 'visible') {
        await refreshAllPending({ silent: true })
      }
      scheduleNext()
    }

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && !cancelled) {
        void refreshAllPending({ silent: true })
      }
    }

    scheduleNext()
    document.addEventListener('visibilitychange', handleVisibility)
    return () => {
      cancelled = true
      if (timerId !== null) window.clearTimeout(timerId)
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [email, pendingLiveCount, refreshAllPending])

  const lookupExistingById = useCallback(
    async (taskType: MobileTaskType, id: string, taskName: string) => {
      const cleanId = id.trim()
      if (!cleanId) return
      setLastError(null)
      try {
        const res = await mobileAppApi.checkTaskStatus(taskType, cleanId)
        const now = formatNowStrings()
        addRequest({
          id: cleanId,
          taskType,
          taskName,
          shd: cleanId,
          status: res.status || 'Đã tra cứu',
          note: res.note || undefined,
          pending: Boolean(res.pending),
          dryRun: cleanId.startsWith('DRY-'),
          createdAt: now.createdAt,
          updatedAt: now.createdAt,
          timestamp: now.timestamp,
          dateStr: now.dateStr,
        })
        setLastSyncedAt(formatTimeShort())
      } catch (err) {
        setLastError(err instanceof Error ? err.message : 'Không thể tra cứu mã yêu cầu')
        throw err
      }
    },
    [addRequest]
  )

  return {
    items,
    pendingLiveCount,
    refreshingId,
    refreshingAll,
    lastError,
    lastSyncedAt,
    setLastError,
    addRequest,
    removeRequest,
    clearAll,
    refreshOne,
    refreshAllPending,
    lookupExistingById,
  }
}

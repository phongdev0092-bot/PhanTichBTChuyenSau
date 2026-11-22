import { useCallback, useEffect, useState } from 'react'
import { MOBILE_REQUESTS_STORAGE_PREFIX } from '@/lib/mobileHistoryStorage'
import { mobileAppApi } from './api'
import type { MobileTaskType, TrackedRequest } from './types'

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

export function useRequestHistory(email: string) {
  const [items, setItems] = useState<TrackedRequest[]>([])
  const [refreshingId, setRefreshingId] = useState<string | null>(null)
  const [refreshingAll, setRefreshingAll] = useState(false)
  const [lastError, setLastError] = useState<string | null>(null)

  useEffect(() => {
    setItems(readStoredHistory(email))
    setLastError(null)
  }, [email])

  const persist = useCallback(
    (updater: (prev: TrackedRequest[]) => TrackedRequest[]) => {
      setItems((prev) => {
        const next = updater(prev)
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
        const res = await mobileAppApi.checkTaskStatus(req.taskType, req.id)
        const nowStr = formatNowStrings().createdAt
        persist((prev) =>
          prev.map((item) =>
            item.id === req.id && item.taskType === req.taskType
              ? {
                  ...item,
                  status: res.status || item.status,
                  pending: typeof res.pending === 'boolean' ? res.pending : item.pending,
                  note: res.note || item.note,
                  updatedAt: nowStr,
                }
              : item
          )
        )
      } catch (err) {
        setLastError(err instanceof Error ? err.message : 'Không thể làm mới trạng thái')
      } finally {
        setRefreshingId(null)
      }
    },
    [persist]
  )

  const refreshAllPending = useCallback(async () => {
    const targets = items.filter((i) => i.pending && !i.dryRun && !i.id.startsWith('DRY-'))
    if (targets.length === 0) return
    setRefreshingAll(true)
    setLastError(null)
    try {
      const updates = new Map<string, { status?: string; pending?: boolean; note?: string }>()
      for (const req of targets) {
        try {
          const res = await mobileAppApi.checkTaskStatus(req.taskType, req.id)
          updates.set(`${req.taskType}:${req.id}`, {
            status: res.status,
            pending: res.pending,
            note: res.note,
          })
        } catch {
          // continue other items
        }
      }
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
    } catch (err) {
      setLastError(err instanceof Error ? err.message : 'Không thể làm mới danh sách trạng thái')
    } finally {
      setRefreshingAll(false)
    }
  }, [items, persist])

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
      } catch (err) {
        setLastError(err instanceof Error ? err.message : 'Không thể tra cứu mã yêu cầu')
        throw err
      }
    },
    [addRequest]
  )

  return {
    items,
    refreshingId,
    refreshingAll,
    lastError,
    setLastError,
    addRequest,
    removeRequest,
    clearAll,
    refreshOne,
    refreshAllPending,
    lookupExistingById,
  }
}

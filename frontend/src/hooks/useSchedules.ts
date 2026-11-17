import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ScheduleItem } from '@/types/flow'

export interface ClientScheduleItem extends ScheduleItem {
  _clientKey: string
  _isNew?: boolean
}

let _seq = 1
function nextKey(id?: string): string {
  if (id) return `id_${id}`
  _seq += 1
  return `new_${Date.now()}_${_seq}`
}

/**
 * Hook quản lý Lịch hẹn toàn trình — giữ nguyên 100% logic & API:
 * - GET /api/branches
 * - GET /api/schedules
 * - GET /api/team_captains?branch=...
 * - POST /api/schedules
 * - POST /api/schedules/run_now
 */
export function useSchedules(onFlowRefresh?: () => void) {
  const [schedules, setSchedules] = useState<ClientScheduleItem[]>([])
  const [branches, setBranches] = useState<string[]>([])
  const [captainsByBranch, setCaptainsByBranch] = useState<Record<string, string[]>>({})
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [savePulseKey, setSavePulseKey] = useState(0)
  const captainCacheRef = useRef<Record<string, string[]>>({})

  const fetchCaptains = useCallback(async (branch: string): Promise<string[]> => {
    if (!branch) return []
    if (captainCacheRef.current[branch]) {
      return captainCacheRef.current[branch]
    }
    try {
      const r = await fetch('/api/team_captains?branch=' + encodeURIComponent(branch))
      const d = await r.json()
      const caps: string[] = d.captains || []
      captainCacheRef.current[branch] = caps
      setCaptainsByBranch((prev) => ({ ...prev, [branch]: caps }))
      return caps
    } catch {
      captainCacheRef.current[branch] = []
      setCaptainsByBranch((prev) => ({ ...prev, [branch]: [] }))
      return []
    }
  }, [])

  const loadSchedules = useCallback(async () => {
    try {
      const [rb, rs] = await Promise.all([fetch('/api/branches'), fetch('/api/schedules')])
      const b = await rb.json()
      const branchList: string[] = (b.branches || []).map((x: string | { name?: string }) =>
        typeof x === 'string' ? x : x.name || ''
      )
      setBranches(branchList)

      const d = await rs.json()
      const list: ClientScheduleItem[] = (d.schedules || []).map((s: ScheduleItem) => ({
        ...s,
        days: Array.isArray(s.days) ? s.days : [0, 1, 2, 3, 4, 5, 6],
        enabled: s.enabled !== false,
        _clientKey: nextKey(s.id),
      }))
      setSchedules(list)

      // Tải trước danh sách Đội trưởng cho các chi nhánh đang dùng
      const uniqBranches = Array.from(new Set(list.map((s) => s.chi_nhanh).filter(Boolean)))
      await Promise.all(uniqBranches.map((br) => fetchCaptains(br)))
    } catch (e) {
      toast.error('Không tải được lịch: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setLoading(false)
    }
  }, [fetchCaptains])

  useEffect(() => {
    loadSchedules()
  }, [loadSchedules])

  const addScheduleRow = useCallback(
    (defaultBranch?: string) => {
      const br = defaultBranch ?? branches[0] ?? ''
      if (br) void fetchCaptains(br)
      const row: ClientScheduleItem = {
        _clientKey: nextKey(),
        _isNew: true,
        time: '06:00',
        days: [0, 1, 2, 3, 4, 5, 6],
        chi_nhanh: br,
        captain: '',
        enabled: true,
      }
      setSchedules((prev) => [...prev, row])
    },
    [branches, fetchCaptains]
  )

  const updateSchedule = useCallback(
    (clientKey: string, patch: Partial<ClientScheduleItem>) => {
      if (patch.chi_nhanh) {
        void fetchCaptains(patch.chi_nhanh)
      }
      setSchedules((prev) =>
        prev.map((item) => (item._clientKey === clientKey ? { ...item, ...patch } : item))
      )
    },
    [fetchCaptains]
  )

  const removeScheduleRow = useCallback((clientKey: string) => {
    setSchedules((prev) => prev.filter((item) => item._clientKey !== clientKey))
  }, [])

  const saveSchedules = useCallback(
    async (itemsOverride?: ClientScheduleItem[]): Promise<boolean> => {
      const target = itemsOverride ?? schedules
      if (target.some((s) => !s.captain)) {
        toast.warning('Mỗi lịch phải chọn Đội Trưởng!')
        return false
      }
      setSaving(true)
      try {
        const payload = target.map((s) => ({
          id: s.id || undefined,
          enabled: s.enabled !== false,
          time: s.time,
          chi_nhanh: s.chi_nhanh,
          captain: s.captain,
          days: s.days,
        }))
        const r = await fetch('/api/schedules', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ schedules: payload }),
        })
        const d = await r.json()
        if (!d.success) {
          toast.error(d.error || 'Lưu lịch thất bại')
          return false
        }
        toast.success(`Đã lưu ${d.schedules.length} lịch`)
        setSavePulseKey((k) => k + 1)
        await loadSchedules()
        return true
      } catch (e) {
        toast.error('Lỗi khi lưu lịch: ' + (e instanceof Error ? e.message : String(e)))
        return false
      } finally {
        setSaving(false)
      }
    },
    [schedules, loadSchedules]
  )

  const runScheduleNow = useCallback(
    async (clientKey: string) => {
      const target = schedules.find((s) => s._clientKey === clientKey)
      const targetId = target?.id || ''
      if (!(await saveSchedules())) return
      try {
        const r = await fetch('/api/schedules/run_now', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ id: targetId || 'last' }),
        })
        const d = await r.json()
        if (d.success) {
          toast.success(d.message || 'Đã kích hoạt chạy lịch')
        } else {
          toast.warning(d.message || d.error || 'Không thể chạy lịch')
        }
        onFlowRefresh?.()
      } catch (e) {
        toast.error('Lỗi kết nối: ' + (e instanceof Error ? e.message : String(e)))
      }
    },
    [schedules, saveSchedules, onFlowRefresh]
  )

  return {
    schedules,
    branches,
    captainsByBranch,
    loading,
    saving,
    savePulseKey,
    loadSchedules,
    addScheduleRow,
    updateSchedule,
    removeScheduleRow,
    saveSchedules,
    runScheduleNow,
  }
}

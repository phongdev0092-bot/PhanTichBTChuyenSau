import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { BhvItem, BhvPreset, BhvViewMode, Q360AutoState } from '@/types/q360'

export const BHV_PAGE_SIZE = 20
const MAX_FETCH_PAGES = 30
const Q360_POLL_MS = 3000

export type Q360ConfigField = 'enabled' | 'run_time' | 'analysis_mode' | 'date_from' | 'date_to'

function fmtDateISO(d: Date): string {
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

function fmtVi(iso: string): string {
  return iso ? iso.split('-').reverse().join('/') : ''
}

function computePresetDates(preset: BhvPreset): { fromVal: string; toVal: string; hint: string } {
  const today = new Date()
  if (preset === 'this_month') {
    const firstDay = new Date(today.getFullYear(), today.getMonth(), 1)
    const f = fmtDateISO(firstDay)
    const t = fmtDateISO(today)
    return { fromVal: f, toVal: t, hint: `${fmtVi(f)} → ${fmtVi(t)}` }
  }
  if (preset === 'last_month') {
    const firstPrev = new Date(today.getFullYear(), today.getMonth() - 1, 1)
    const lastPrev = new Date(today.getFullYear(), today.getMonth(), 0)
    const f = fmtDateISO(firstPrev)
    const t = fmtDateISO(lastPrev)
    return { fromVal: f, toVal: t, hint: `${fmtVi(f)} → ${fmtVi(t)}` }
  }
  if (preset === '7days') {
    const from = new Date(today)
    from.setDate(from.getDate() - 7)
    const f = fmtDateISO(from)
    const t = fmtDateISO(today)
    return { fromVal: f, toVal: t, hint: `${fmtVi(f)} → ${fmtVi(t)}` }
  }
  if (preset === '30days') {
    const from = new Date(today)
    from.setDate(from.getDate() - 30)
    const f = fmtDateISO(from)
    const t = fmtDateISO(today)
    return { fromVal: f, toVal: t, hint: `${fmtVi(f)} → ${fmtVi(t)}` }
  }
  if (preset === 'all') {
    return { fromVal: '', toVal: '', hint: 'Toàn bộ thời gian' }
  }
  return { fromVal: '', toVal: '', hint: 'Chọn Từ ngày / Đến ngày rồi bấm Phân tích' }
}

/**
 * Hook quản lý toàn bộ dữ liệu & polling trang 360 Quality:
 * - POST /api/maintenance-behavior (tối đa 30 trang * 100 dòng, cảnh báo nếu bị cắt)
 * - GET /api/q360/auto_status (3000ms), GET /api/q360/preview
 * - POST /api/q360/auto_config, /api/q360/run_now, /api/q360/cancel
 */
export function useQ360() {
  const initRange = computePresetDates('this_month')

  // Bộ lọc & bảng kết quả 360 Quality
  const [preset, setPresetState] = useState<BhvPreset>('this_month')
  const [dateFrom, setDateFrom] = useState(initRange.fromVal)
  const [dateTo, setDateTo] = useState(initRange.toVal)
  const [dateRangeHint, setDateRangeHint] = useState(initRange.hint)
  const [employee, setEmployee] = useState('')
  const [soHd, setSoHd] = useState('')
  const [filterResult, setFilterResult] = useState('')
  const [viewMode, setViewModeState] = useState<BhvViewMode>('ready')
  const [currentPage, setCurrentPage] = useState(1)
  const [allItems, setAllItems] = useState<BhvItem[]>([])
  const [loadingTable, setLoadingTable] = useState(true)
  const [truncatedAtLimit, setTruncatedAtLimit] = useState(false)

  // Trạng thái Toàn trình Auto 360 Quality
  const [autoState, setAutoState] = useState<Q360AutoState | null>(null)
  const [eligiblePreview, setEligiblePreview] = useState<number | null>(null)
  const [cfgEnabled, setCfgEnabled] = useState(false)
  const [cfgRunTime, setCfgRunTime] = useState('12:00')
  const [cfgMode, setCfgMode] = useState('compact')
  const [cfgDateFrom, setCfgDateFrom] = useState('')
  const [cfgDateTo, setCfgDateTo] = useState('')
  const [actionBusy, setActionBusy] = useState(false)

  // Refs chống stale closure, dọn request khi unmount, và chống ghi đè khi user đang focus
  const q360WasRunningRef = useRef(false)
  const previewLoadedRef = useRef(false)
  const mountedRef = useRef(true)
  const behaviorAbortRef = useRef<AbortController | null>(null)
  const focusedFieldsRef = useRef<Record<Q360ConfigField, boolean>>({
    enabled: false,
    run_time: false,
    analysis_mode: false,
    date_from: false,
    date_to: false,
  })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      behaviorAbortRef.current?.abort()
    }
  }, [])

  const setFieldFocus = useCallback((field: Q360ConfigField, focused: boolean) => {
    focusedFieldsRef.current[field] = focused
  }, [])

  const loadBehaviorAnalysis = useCallback(
    async (
      page = 1,
      overrideParams?: {
        date_from?: string
        date_to?: string
        employee?: string
        so_hd?: string
        filter_result?: string
        presetVal?: BhvPreset
      }
    ) => {
      behaviorAbortRef.current?.abort()
      const controller = new AbortController()
      behaviorAbortRef.current = controller

      const curPreset = overrideParams?.presetVal ?? preset
      const df = overrideParams?.date_from ?? dateFrom
      const dt = overrideParams?.date_to ?? dateTo
      const emp = (overrideParams?.employee ?? employee).trim()
      const hd = (overrideParams?.so_hd ?? soHd).trim()
      const selRes = overrideParams?.filter_result ?? filterResult

      if (curPreset === 'custom') {
        const fVi = df ? df.split('-').reverse().join('/') : '...'
        const tVi = dt ? dt.split('-').reverse().join('/') : '...'
        setDateRangeHint(df || dt ? `${fVi} → ${tVi}` : 'Toàn bộ thời gian')
      }

      setCurrentPage(page)
      setLoadingTable(true)
      setTruncatedAtLimit(false)

      const baseBody = {
        date_from: df,
        date_to: dt,
        employee: emp,
        so_hd: hd,
        filter_result: '',
        page_size: 100,
      }

      try {
        let collected: BhvItem[] = []
        let p = 1
        let totalPages = 1
        do {
          const res = await fetch('/api/maintenance-behavior', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...baseBody, page: p }),
            signal: controller.signal,
          })
          const data = await res.json()
          if (!data.success) {
            toast.error('Lỗi: ' + (data.error || 'Không xác định'))
            return
          }
          collected = collected.concat(data.items || [])
          totalPages = data.pages || 1
          p += 1
        } while (p <= totalPages && p <= MAX_FETCH_PAGES)

        if (!mountedRef.current || controller.signal.aborted) return

        setAllItems(collected)
        setTruncatedAtLimit(totalPages > MAX_FETCH_PAGES)
        if (selRes === 'chua_doi_chieu') {
          setViewModeState('pending')
        }
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return
        toast.error('Lỗi kết nối: ' + (e instanceof Error ? e.message : String(e)))
      } finally {
        if (mountedRef.current && !controller.signal.aborted) {
          setLoadingTable(false)
        }
      }
    },
    [preset, dateFrom, dateTo, employee, soHd, filterResult]
  )

  const setBhvPreset = useCallback(
    (nextPreset: BhvPreset) => {
      setPresetState(nextPreset)
      if (nextPreset === 'custom') {
        setDateRangeHint('Chọn Từ ngày / Đến ngày rồi bấm Phân tích')
        return
      }
      const { fromVal, toVal, hint } = computePresetDates(nextPreset)
      setDateFrom(fromVal)
      setDateTo(toVal)
      setDateRangeHint(hint)
      void loadBehaviorAnalysis(1, { date_from: fromVal, date_to: toVal, presetVal: nextPreset })
    },
    [loadBehaviorAnalysis]
  )

  const setBhvViewMode = useCallback(
    (mode: BhvViewMode) => {
      setViewModeState(mode)
      if (mode === 'pending' && filterResult && filterResult !== 'chua_doi_chieu') {
        setFilterResult('')
      } else if (mode === 'ready' && filterResult === 'chua_doi_chieu') {
        setFilterResult('')
      }
      setCurrentPage(1)
    },
    [filterResult]
  )

  const onBhvFilterResultChange = useCallback((val: string) => {
    setFilterResult(val)
    setViewModeState(val === 'chua_doi_chieu' ? 'pending' : 'ready')
    setCurrentPage(1)
  }, [])

  const filterBhvByResult = useCallback((val: string) => {
    setFilterResult(val)
    setViewModeState(val === 'chua_doi_chieu' ? 'pending' : 'ready')
    setCurrentPage(1)
  }, [])

  const pollQ360AutoState = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetch('/api/q360/auto_status', { signal })
        const data = await res.json()
        if (!mountedRef.current || signal?.aborted) return

        const st = (data.state || {}) as Q360AutoState
        setAutoState(st)

        // Chỉ đồng bộ các trường cấu hình khi người dùng không đang focus vào trường đó
        if (!focusedFieldsRef.current.enabled) setCfgEnabled(!!st.enabled)
        if (!focusedFieldsRef.current.run_time && st.run_time) setCfgRunTime(st.run_time)
        if (!focusedFieldsRef.current.analysis_mode && st.analysis_mode)
          setCfgMode(st.analysis_mode)
        if (!focusedFieldsRef.current.date_from && st.date_from !== undefined)
          setCfgDateFrom(st.date_from || '')
        if (!focusedFieldsRef.current.date_to && st.date_to !== undefined)
          setCfgDateTo(st.date_to || '')

        const sm = st.summary || {}
        if (sm.eligible === undefined && !previewLoadedRef.current) {
          previewLoadedRef.current = true
          fetch('/api/q360/preview', { signal })
            .then((r) => r.json())
            .then((p) => {
              if (mountedRef.current && p.success) {
                setEligiblePreview(p.total_eligible || 0)
              }
            })
            .catch(() => {})
        }

        // Vừa chạy xong → gọi loadBehaviorAnalysis(1) đúng 1 lần rồi reset cờ
        if (q360WasRunningRef.current && !st.running) {
          q360WasRunningRef.current = false
          void loadBehaviorAnalysis(1)
        } else {
          q360WasRunningRef.current = !!st.running
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return
      }
    },
    [loadBehaviorAnalysis]
  )

  // Khởi tạo dữ liệu tháng này + Polling mỗi 3000ms (dọn sạch khi rời trang)
  useEffect(() => {
    void loadBehaviorAnalysis(1, {
      date_from: initRange.fromVal,
      date_to: initRange.toVal,
      presetVal: 'this_month',
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void pollQ360AutoState(controller.signal)
    const timer = window.setInterval(() => {
      void pollQ360AutoState(controller.signal)
    }, Q360_POLL_MS)

    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [pollQ360AutoState])

  const saveQ360AutoConfig = useCallback(
    async (patch?: Partial<{ enabled: boolean; run_time: string; analysis_mode: string; date_from: string; date_to: string }>) => {
      const payload = {
        enabled: patch?.enabled ?? cfgEnabled,
        run_time: (patch?.run_time ?? cfgRunTime) || '12:00',
        analysis_mode: patch?.analysis_mode ?? cfgMode ?? 'compact',
        date_from: patch?.date_from ?? cfgDateFrom ?? '',
        date_to: patch?.date_to ?? cfgDateTo ?? '',
      }
      try {
        await fetch('/api/q360/auto_config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        })
        void pollQ360AutoState()
      } catch (err) {
        toast.error(
          'Lỗi lưu cấu hình Toàn trình 360: ' +
            (err instanceof Error ? err.message : String(err))
        )
      }
    },
    [cfgEnabled, cfgRunTime, cfgMode, cfgDateFrom, cfgDateTo, pollQ360AutoState]
  )

  const clearQ360DateRange = useCallback(() => {
    setCfgDateFrom('')
    setCfgDateTo('')
    void saveQ360AutoConfig({ date_from: '', date_to: '' })
  }, [saveQ360AutoConfig])

  const runQ360Now = useCallback(async () => {
    setActionBusy(true)
    try {
      const res = await fetch('/api/q360/run_now', { method: 'POST' })
      const data = await res.json()
      const msg = data.message || 'Không thể khởi chạy'
      if (!data.success) {
        toast.error(msg)
      } else if (msg.includes('xếp hàng') || msg.includes('Chờ')) {
        toast.warning(msg)
      } else {
        toast.success(msg)
      }
      void pollQ360AutoState()
    } catch (err) {
      toast.error('Lỗi: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setActionBusy(false)
    }
  }, [pollQ360AutoState])

  const stopQ360Now = useCallback(async () => {
    setActionBusy(true)
    try {
      const res = await fetch('/api/q360/cancel', { method: 'POST' })
      const data = await res.json()
      toast.info(data.message || 'Đã gửi lệnh dừng Toàn trình 360 Quality')
      window.setTimeout(() => void pollQ360AutoState(), 600)
    } catch (err) {
      toast.error('Lỗi khi dừng: ' + (err instanceof Error ? err.message : String(err)))
    } finally {
      setActionBusy(false)
    }
  }, [pollQ360AutoState])

  return {
    // Filter & Table
    preset,
    dateFrom,
    dateTo,
    dateRangeHint,
    employee,
    soHd,
    filterResult,
    viewMode,
    currentPage,
    allItems,
    loadingTable,
    truncatedAtLimit,
    setDateFrom,
    setDateTo,
    setEmployee,
    setSoHd,
    setCurrentPage,
    setBhvPreset,
    setBhvViewMode,
    onBhvFilterResultChange,
    filterBhvByResult,
    loadBehaviorAnalysis,
    // Auto scheduler
    autoState,
    eligiblePreview,
    cfgEnabled,
    cfgRunTime,
    cfgMode,
    cfgDateFrom,
    cfgDateTo,
    actionBusy,
    setCfgEnabled,
    setCfgRunTime,
    setCfgMode,
    setCfgDateFrom,
    setCfgDateTo,
    setFieldFocus,
    saveQ360AutoConfig,
    clearQ360DateRange,
    runQ360Now,
    stopQ360Now,
  }
}

import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useBranch } from '@/contexts/BranchContext'
import type { AutoImportState, SupabaseSummary } from '@/types/importData'

const ALLOWED_EXTS = ['.csv', '.xlsx', '.xls', '.json']
const PER_PAGE = 50

export function isAllowedImportFile(file: File): boolean {
  const lower = file.name.toLowerCase()
  return ALLOWED_EXTS.some((ext) => lower.endsWith(ext))
}

export function useImportData() {
  const { allBranches, currentSelectedBranch, setSelectedBranch, loadBranches, createBranch } =
    useBranch()

  // Card 1: Summary + Captains count
  const [summary, setSummary] = useState<SupabaseSummary>({
    bao_tri: 0,
    ton_bao_tri: 0,
    bt_table: 'bt',
  })
  const [captainsCount, setCaptainsCount] = useState(0)

  // Card 2: Auto Import Inside
  const [autoImportState, setAutoImportState] = useState<AutoImportState | null>(null)
  const [autoImportVisible, setAutoImportVisible] = useState(false)
  const autoImportTimerRef = useRef<number | null>(null)
  const autoImportAbortRef = useRef<AbortController | null>(null)

  // Card 2: Manual Upload (Bước 2: ton_bao_tri, Bước 3: bao_tri)
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [uploading, setUploading] = useState(false)
  const [selectedBaoTriFile, setSelectedBaoTriFile] = useState<File | null>(null)
  const [uploadingBaoTri, setUploadingBaoTri] = useState(false)

  // Card 3: Browser Table
  const [browserTable, setBrowserTable] = useState<'bao_tri' | 'ton_bao_tri'>('bao_tri')
  const [browserSearch, setBrowserSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [browserPage, setBrowserPage] = useState(1)
  const [browserRecords, setBrowserRecords] = useState<Array<Record<string, unknown>>>([])
  const [browserTotal, setBrowserTotal] = useState(0)
  const [browserLoading, setBrowserLoading] = useState(true)
  const [browserError, setBrowserError] = useState('')
  const [confirmBusy, setConfirmBusy] = useState(false)

  const mountedRef = useRef(true)
  const tableReqSeqRef = useRef(0)
  const tableAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (autoImportTimerRef.current !== null) {
        window.clearInterval(autoImportTimerRef.current)
        autoImportTimerRef.current = null
      }
      autoImportAbortRef.current?.abort()
      tableAbortRef.current?.abort()
    }
  }, [])

  // Debounce tìm kiếm 300ms + reset về trang 1
  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedSearch(browserSearch)
      setBrowserPage(1)
    }, 300)
    return () => window.clearTimeout(t)
  }, [browserSearch])

  const loadSupabaseSummary = useCallback(async (branchOverride?: string) => {
    const branchToQuery = branchOverride ?? currentSelectedBranch
    const url = branchToQuery
      ? `/api/supabase/tables_summary?branch=${encodeURIComponent(branchToQuery)}`
      : '/api/supabase/tables_summary'
    try {
      const r = await fetch(url)
      const d = await r.json()
      if (!mountedRef.current) return
      if (d.success && d.summary) {
        setSummary({
          bao_tri: Number(d.summary.bao_tri ?? d.summary.contracts ?? 0),
          ton_bao_tri: Number(d.summary.ton_bao_tri ?? 0),
          bt_table: d.summary.bt_table || 'bt',
        })
      }
      // Lấy số lượng Đội trưởng theo chi nhánh
      const capUrl = branchToQuery
        ? `/api/team_captains?branch=${encodeURIComponent(branchToQuery)}`
        : '/api/team_captains'
      const rc = await fetch(capUrl)
      const dc = await rc.json()
      if (mountedRef.current && dc.success) {
        setCaptainsCount((dc.captains || []).length)
      }
    } catch {
      // Bỏ qua lỗi mạng
    }
  }, [currentSelectedBranch])

  const loadSupabaseTableData = useCallback(
    async (page = browserPage) => {
      tableAbortRef.current?.abort()
      const controller = new AbortController()
      tableAbortRef.current = controller
      const seq = ++tableReqSeqRef.current

      setBrowserLoading(true)
      setBrowserError('')

      try {
        let url = `/api/supabase/table_data?table=${browserTable}&page=${page}&per_page=${PER_PAGE}&search=${encodeURIComponent(debouncedSearch)}`
        if (currentSelectedBranch) {
          url += `&branch=${encodeURIComponent(currentSelectedBranch)}`
        }
        const r = await fetch(url, { signal: controller.signal })
        const d = await r.json()
        if (!mountedRef.current || seq !== tableReqSeqRef.current) return

        if (d.success && d.data) {
          setBrowserRecords(d.data.records || [])
          setBrowserTotal(Number(d.data.total || 0))
        } else {
          setBrowserError(d.error || 'Không tải được dữ liệu')
          setBrowserRecords([])
        }
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return
        if (!mountedRef.current || seq !== tableReqSeqRef.current) return
        setBrowserError('Lỗi kết nối Supabase API')
      } finally {
        if (mountedRef.current && seq === tableReqSeqRef.current) {
          setBrowserLoading(false)
        }
      }
    },
    [browserTable, browserPage, debouncedSearch, currentSelectedBranch]
  )

  useEffect(() => {
    void loadSupabaseSummary()
  }, [loadSupabaseSummary])

  useEffect(() => {
    void loadSupabaseTableData(browserPage)
  }, [loadSupabaseTableData, browserPage])

  const stopAutoImportPolling = useCallback(() => {
    if (autoImportTimerRef.current !== null) {
      window.clearInterval(autoImportTimerRef.current)
      autoImportTimerRef.current = null
    }
    autoImportAbortRef.current?.abort()
    autoImportAbortRef.current = null
  }, [])

  const pollAutoImport = useCallback(async () => {
    autoImportAbortRef.current?.abort()
    const controller = new AbortController()
    autoImportAbortRef.current = controller
    try {
      const r = await fetch('/api/auto_import/status', { signal: controller.signal })
      const d = await r.json()
      if (!mountedRef.current || controller.signal.aborted || !d.success) return
      const s = d.state as AutoImportState
      setAutoImportState(s)

      if (!s.running && ['done', 'error', 'cancelled'].includes(s.status)) {
        stopAutoImportPolling()
        if (s.status === 'done') {
          toast.success(s.result?.message || 'Import tự động hoàn tất')
          void loadSupabaseSummary()
          void loadSupabaseTableData(1)
        } else if (s.status === 'error') {
          toast.error(s.result?.error || 'Import tự động thất bại')
        }
      }
    } catch {
      // Bỏ qua lỗi mạng tạm thời hoặc AbortError
    }
  }, [stopAutoImportPolling, loadSupabaseSummary, loadSupabaseTableData])

  const startAutoImport = useCallback(async () => {
    if (!currentSelectedBranch) {
      toast.warning('Vui lòng chọn Chi Nhánh trước khi import tự động!')
      return
    }
    setConfirmBusy(true)
    try {
      const r = await fetch('/api/auto_import/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chi_nhanh: currentSelectedBranch }),
      })
      const d = await r.json()
      if (!d.success) {
        toast.error(d.error || 'Không khởi động được import tự động')
        return
      }
      toast.info(d.message)
      setAutoImportVisible(true)
      stopAutoImportPolling()
      void pollAutoImport()
      autoImportTimerRef.current = window.setInterval(() => {
        void pollAutoImport()
      }, 2000)
    } catch (e) {
      toast.error('Lỗi kết nối server: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (mountedRef.current) setConfirmBusy(false)
    }
  }, [currentSelectedBranch, stopAutoImportPolling, pollAutoImport])

  const cancelAutoImport = useCallback(async () => {
    await fetch('/api/auto_import/cancel', { method: 'POST' })
    toast.info('Đã gửi lệnh dừng...')
  }, [])

  const uploadFileToTable = useCallback(
    async (tableName: 'ton_bao_tri' | 'bao_tri', file: File | null) => {
      if (!currentSelectedBranch) {
        toast.warning('Vui lòng chọn hoặc đặt tên Chi Nhánh trước khi tải dữ liệu lên!')
        return
      }
      if (!file) {
        toast.warning('Vui lòng chọn file .csv, .xlsx hoặc .json để tải lên')
        return
      }
      const formData = new FormData()
      formData.append('file', file)
      formData.append('table_name', tableName)
      formData.append('chi_nhanh', currentSelectedBranch)

      const setBusy = tableName === 'bao_tri' ? setUploadingBaoTri : setUploading
      const clearFile =
        tableName === 'bao_tri' ? () => setSelectedBaoTriFile(null) : () => setSelectedFile(null)

      setBusy(true)
      try {
        const r = await fetch('/api/supabase/import', { method: 'POST', body: formData })
        const d = await r.json()
        if (d.success) {
          toast.success(d.message || 'Tải dữ liệu lên Supabase thành công!')
          clearFile()
          void loadSupabaseSummary()
          setBrowserPage(1)
          void loadSupabaseTableData(1)
        } else {
          toast.error(d.error || 'Tải dữ liệu lên Supabase thất bại')
        }
      } catch {
        toast.error('Lỗi kết nối khi đẩy dữ liệu lên Supabase')
      } finally {
        if (mountedRef.current) setBusy(false)
      }
    },
    [currentSelectedBranch, loadSupabaseSummary, loadSupabaseTableData]
  )

  const submitImportData = useCallback(
    () => uploadFileToTable('ton_bao_tri', selectedFile),
    [uploadFileToTable, selectedFile]
  )

  const submitImportBaoTriData = useCallback(
    () => uploadFileToTable('bao_tri', selectedBaoTriFile),
    [uploadFileToTable, selectedBaoTriFile]
  )

  const clearTableBeforeImport = useCallback(
    async (tableName: 'ton_bao_tri' | 'bao_tri' = 'ton_bao_tri') => {
      if (!currentSelectedBranch) {
        toast.warning('Vui lòng chọn Chi Nhánh cần xóa dữ liệu!')
        return
      }
      setConfirmBusy(true)
      try {
        const r = await fetch('/api/supabase/clear_table', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ table_name: tableName, chi_nhanh: currentSelectedBranch }),
        })
        const d = await r.json()
        if (d.success) {
          const label =
            tableName === 'bao_tri'
              ? 'Data Sau Bảo Trì (bao_tri)'
              : 'Data Trước Bảo Trì (ton_bao_tri)'
          toast.success(`✅ Đã xóa ${label} của Chi Nhánh "${currentSelectedBranch}"!`)
          void loadSupabaseSummary()
          setBrowserPage(1)
          void loadSupabaseTableData(1)
        } else {
          toast.error(d.error || 'Xóa thất bại')
        }
      } catch {
        toast.error('Lỗi kết nối khi xóa data')
      } finally {
        if (mountedRef.current) setConfirmBusy(false)
      }
    },
    [currentSelectedBranch, loadSupabaseSummary, loadSupabaseTableData]
  )

  const confirmClearSupabaseTable = useCallback(async () => {
    setConfirmBusy(true)
    try {
      const r = await fetch('/api/supabase/clear_table', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          table_name: browserTable,
          chi_nhanh: currentSelectedBranch || undefined,
        }),
      })
      const d = await r.json()
      if (d.success) {
        toast.success(d.message)
        void loadSupabaseSummary()
        setBrowserPage(1)
        void loadSupabaseTableData(1)
      } else {
        toast.error(d.error || 'Xóa dữ liệu bảng thất bại')
      }
    } catch {
      toast.error('Không thể kết nối để xóa dữ liệu bảng')
    } finally {
      if (mountedRef.current) setConfirmBusy(false)
    }
  }, [browserTable, currentSelectedBranch, loadSupabaseSummary, loadSupabaseTableData])

  const doDeduplicateBaoTri = useCallback(async () => {
    setConfirmBusy(true)
    try {
      const r = await fetch('/api/supabase/deduplicate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branch: currentSelectedBranch }),
      })
      const d = await r.json()
      if (d.success) {
        toast.success(d.message || 'Đã lọc trùng thành công!')
        void loadSupabaseSummary()
        setBrowserPage(1)
        void loadSupabaseTableData(1)
      } else {
        toast.error(d.error || 'Lọc trùng thất bại')
      }
    } catch {
      toast.error('Lỗi kết nối khi lọc trùng')
    } finally {
      if (mountedRef.current) setConfirmBusy(false)
    }
  }, [currentSelectedBranch, loadSupabaseSummary, loadSupabaseTableData])

  const handleBranchSelect = useCallback(
    (val: string) => {
      setSelectedBranch(val)
      setBrowserPage(1)
      toast.info(val ? `Đã chuyển làm việc sang Chi Nhánh: ${val}` : 'Đang hiển thị tất cả Chi Nhánh')
    },
    [setSelectedBranch]
  )

  return {
    allBranches,
    currentSelectedBranch,
    handleBranchSelect,
    loadBranches,
    createBranch,
    summary,
    captainsCount,
    loadSupabaseSummary,
    autoImportState,
    autoImportVisible,
    startAutoImport,
    cancelAutoImport,
    selectedFile,
    setSelectedFile,
    uploading,
    submitImportData,
    selectedBaoTriFile,
    setSelectedBaoTriFile,
    uploadingBaoTri,
    submitImportBaoTriData,
    clearTableBeforeImport,
    browserTable,
    setBrowserTable: (t: 'bao_tri' | 'ton_bao_tri') => {
      setBrowserTable(t)
      setBrowserPage(1)
    },
    browserSearch,
    setBrowserSearch,
    browserPage,
    setBrowserPage,
    browserTotalPages: Math.ceil(browserTotal / PER_PAGE) || 1,
    browserTotal,
    browserRecords,
    browserLoading,
    browserError,
    loadSupabaseTableData,
    confirmBusy,
    confirmClearSupabaseTable,
    doDeduplicateBaoTri,
  }
}

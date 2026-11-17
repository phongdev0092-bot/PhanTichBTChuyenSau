import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { AnalysisHistoryRun, NoteHistoryRun } from '@/types/history'

export type HistorySubTab = 'analysis' | 'note'

/**
 * Hook quản lý Lịch Sử Chạy (Phân tích & Note FPT Inside)
 * Giữ nguyên 100% API, method, payload, logic phân trang & hành vi gốc:
 * - GET /api/history, DELETE /api/history
 * - GET /api/note_history, DELETE /api/note_history
 */
export function useHistory() {
  const [subTab, setSubTab] = useState<HistorySubTab>('analysis')

  // Lịch sử Phân tích
  const [historyRuns, setHistoryRuns] = useState<AnalysisHistoryRun[]>([])
  const [historyLoading, setHistoryLoading] = useState(true)
  const [historyError, setHistoryError] = useState('')
  const [historyCurrentPage, setHistoryCurrentPage] = useState(1)
  const [historyRowsPerPage, setHistoryRowsPerPage] = useState(5)
  const [expandedHistoryIds, setExpandedHistoryIds] = useState<Record<string, boolean>>({})

  // Lịch sử Note FPT Inside
  const [noteHistoryRuns, setNoteHistoryRuns] = useState<NoteHistoryRun[]>([])
  const [noteLoading, setNoteLoading] = useState(false)
  const [noteError, setNoteError] = useState('')
  const [noteHistoryCurrentPage, setNoteHistoryCurrentPage] = useState(1)
  const [noteHistoryRowsPerPage, setNoteHistoryRowsPerPage] = useState(5)
  const [expandedNoteIds, setExpandedNoteIds] = useState<Record<string, boolean>>({})

  const loadHistory = useCallback(async () => {
    setHistoryLoading(true)
    setHistoryError('')
    try {
      const r = await fetch('/api/history')
      const d = await r.json()
      if (d.success) {
        setHistoryRuns(d.history || [])
        setHistoryCurrentPage(1)
        // Giống bản cũ: render lại danh sách làm các card thu gọn
        setExpandedHistoryIds({})
      } else {
        setHistoryError(`Lỗi: ${d.error}`)
      }
    } catch {
      setHistoryError('Không thể kết nối server')
    } finally {
      setHistoryLoading(false)
    }
  }, [])

  const loadNoteHistory = useCallback(async () => {
    setNoteLoading(true)
    setNoteError('')
    try {
      const r = await fetch('/api/note_history')
      const d = await r.json()
      if (d.success) {
        setNoteHistoryRuns(d.history || [])
        setNoteHistoryCurrentPage(1)
        setExpandedNoteIds({})
      } else {
        setNoteError(`Lỗi: ${d.error}`)
      }
    } catch {
      setNoteError('Không thể kết nối server')
    } finally {
      setNoteLoading(false)
    }
  }, [])

  useEffect(() => {
    loadHistory()
    loadNoteHistory()
  }, [loadHistory, loadNoteHistory])

  const switchHistorySubTab = useCallback(
    (next: HistorySubTab) => {
      setSubTab(next)
      if (next === 'note') {
        loadNoteHistory()
      } else {
        loadHistory()
      }
    },
    [loadHistory, loadNoteHistory]
  )

  const changeHistoryPage = useCallback((page: number) => {
    setHistoryCurrentPage(page)
    // Bản cũ render lại DOM nên card thu gọn khi chuyển trang
    setExpandedHistoryIds({})
  }, [])

  const changeHistoryRowsPerPage = useCallback((size: number) => {
    setHistoryRowsPerPage(size)
    setHistoryCurrentPage(1)
    setExpandedHistoryIds({})
  }, [])

  const toggleHistoryDetails = useCallback((id: string) => {
    setExpandedHistoryIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }, [])

  const clearHistory = useCallback(async () => {
    try {
      const r = await fetch('/api/history', { method: 'DELETE' })
      const d = await r.json()
      if (d.success) {
        toast.success('Đã xóa lịch sử phân tích!')
        loadHistory()
      }
    } catch {
      toast.error('Không thể xóa lịch sử')
    }
  }, [loadHistory])

  const startAutoNoteFromHistory = useCallback(
    (runId: string) => {
      const run = historyRuns.find((r) => r.id === runId)
      if (!run || !run.results || run.results.length === 0) {
        toast.warning('Không tìm thấy kết quả phân tích trong phiên lịch sử này')
        return
      }
      // Lưu runId vào sessionStorage và chuyển sang tab React Auto Note
      sessionStorage.setItem('mybae_autonote_run_id', runId)
      window.dispatchEvent(new CustomEvent('mybae:navigate-tab', { detail: 'autonote' }))
    },
    [historyRuns]
  )

  const changeNoteHistoryPage = useCallback((page: number) => {
    setNoteHistoryCurrentPage(page)
    setExpandedNoteIds({})
  }, [])

  const changeNoteHistoryRowsPerPage = useCallback((size: number) => {
    setNoteHistoryRowsPerPage(size)
    setNoteHistoryCurrentPage(1)
    setExpandedNoteIds({})
  }, [])

  const toggleNoteHistoryDetails = useCallback((id: string) => {
    setExpandedNoteIds((prev) => ({ ...prev, [id]: !prev[id] }))
  }, [])

  const clearNoteHistory = useCallback(async () => {
    try {
      const r = await fetch('/api/note_history', { method: 'DELETE' })
      const d = await r.json()
      if (d.success) {
        toast.success('Đã xóa lịch sử note!')
        loadNoteHistory()
      }
    } catch {
      toast.error('Không thể xóa lịch sử note')
    }
  }, [loadNoteHistory])

  return {
    subTab,
    switchHistorySubTab,
    // Analysis history
    historyRuns,
    historyLoading,
    historyError,
    historyCurrentPage,
    historyRowsPerPage,
    expandedHistoryIds,
    loadHistory,
    changeHistoryPage,
    changeHistoryRowsPerPage,
    toggleHistoryDetails,
    clearHistory,
    startAutoNoteFromHistory,
    // Note history
    noteHistoryRuns,
    noteLoading,
    noteError,
    noteHistoryCurrentPage,
    noteHistoryRowsPerPage,
    expandedNoteIds,
    loadNoteHistory,
    changeNoteHistoryPage,
    changeNoteHistoryRowsPerPage,
    toggleNoteHistoryDetails,
    clearNoteHistory,
  }
}

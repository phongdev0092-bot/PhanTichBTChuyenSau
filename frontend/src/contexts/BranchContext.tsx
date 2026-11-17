import React, { createContext, useCallback, useContext, useEffect, useState } from 'react'

const STORAGE_KEY = 'mybae_selected_branch'

export function isSameBranch(a?: string | null, b?: string | null): boolean {
  if (!a || !b) return false
  const norm = (s: string) =>
    String(s)
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/sài gòn|sai gon/g, 'sg')
      .replace(/\s+/g, '')
      .replace(/sg0?1/g, 'sg01')
  return norm(a) === norm(b)
}

interface BranchContextValue {
  allBranches: string[]
  currentSelectedBranch: string
  setSelectedBranch: (val: string) => void
  loadBranches: (preferBranch?: string) => Promise<string[]>
  createBranch: (name: string) => Promise<{ success: boolean; message?: string; error?: string }>
}

const BranchContext = createContext<BranchContextValue | null>(null)

export const BranchProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [allBranches, setAllBranches] = useState<string[]>([])
  const [currentSelectedBranch, setCurrentSelectedBranch] = useState<string>(() => {
    try {
      return localStorage.getItem(STORAGE_KEY) || ''
    } catch {
      return ''
    }
  })

  const setSelectedBranch = useCallback((val: string) => {
    setCurrentSelectedBranch(val)
    try {
      if (val) localStorage.setItem(STORAGE_KEY, val)
      else localStorage.removeItem(STORAGE_KEY)
    } catch {
      // Bỏ qua nếu trình duyệt chặn storage
    }
  }, [])

  const loadBranches = useCallback(async (preferBranch?: string): Promise<string[]> => {
    try {
      const r = await fetch('/api/branches')
      const d = await r.json()
      if (d.success && Array.isArray(d.branches)) {
        const list: string[] = d.branches.map((x: string | { name?: string }) =>
          typeof x === 'string' ? x : x.name || ''
        )
        setAllBranches(list)

        const target = preferBranch ?? currentSelectedBranch
        const matched = list.find((b) => isSameBranch(b, target))
        if (matched) {
          setSelectedBranch(matched)
        } else if (!target && list.length > 0) {
          setSelectedBranch(list[0])
        }
        return list
      }
    } catch {
      // Bỏ qua lỗi mạng
    }
    return []
  }, [currentSelectedBranch, setSelectedBranch])

  const createBranch = useCallback(
    async (name: string): Promise<{ success: boolean; message?: string; error?: string }> => {
      const r = await fetch('/api/branches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
      })
      const d = await r.json()
      if (d.success) {
        // Nạp lại danh sách chi nhánh trước rồi mới chọn chi nhánh mới
        await loadBranches(name)
        setSelectedBranch(name)
      }
      return d
    },
    [loadBranches, setSelectedBranch]
  )

  useEffect(() => {
    void loadBranches()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <BranchContext.Provider
      value={{
        allBranches,
        currentSelectedBranch,
        setSelectedBranch,
        loadBranches,
        createBranch,
      }}
    >
      {children}
    </BranchContext.Provider>
  )
}

export function useBranch() {
  const ctx = useContext(BranchContext)
  if (!ctx) throw new Error('useBranch must be used within BranchProvider')
  return ctx
}

import React, { createContext, useCallback, useContext, useMemo, useState } from 'react'
import type { OverviewRange } from '@/types/overview'

export type DashboardRange = OverviewRange | 'all'

function fmtIso(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function computeDatesForRange(
  range: DashboardRange,
  customFrom: string,
  customTo: string
): { dateFrom: string; dateTo: string } {
  const today = new Date()
  if (range === 'today') {
    const s = fmtIso(today)
    return { dateFrom: s, dateTo: s }
  }
  if (range === '7d') {
    const d7 = new Date(today)
    d7.setDate(d7.getDate() - 6)
    return { dateFrom: fmtIso(d7), dateTo: fmtIso(today) }
  }
  if (range === '30d') {
    const d30 = new Date(today)
    d30.setDate(d30.getDate() - 29)
    return { dateFrom: fmtIso(d30), dateTo: fmtIso(today) }
  }
  if (range === 'all') {
    return { dateFrom: '', dateTo: '' }
  }
  return { dateFrom: customFrom, dateTo: customTo }
}

interface DashboardFilterContextValue {
  range: DashboardRange
  dateFrom: string
  dateTo: string
  setRange: (r: DashboardRange) => void
  setCustomDates: (from: string, to: string) => void
  setDateFrom: (from: string) => void
  setDateTo: (to: string) => void
}

const DashboardFilterContext = createContext<DashboardFilterContextValue | null>(null)

export const DashboardFilterProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [range, setRangeState] = useState<DashboardRange>('7d')
  const [dateFrom, setDateFromState] = useState<string>(() => {
    const d = new Date()
    d.setDate(d.getDate() - 6)
    return fmtIso(d)
  })
  const [dateTo, setDateToState] = useState<string>(() => fmtIso(new Date()))

  const setRange = useCallback((next: DashboardRange) => {
    setRangeState(next)
    if (next !== 'custom') {
      const computed = computeDatesForRange(next, '', '')
      setDateFromState(computed.dateFrom)
      setDateToState(computed.dateTo)
    }
  }, [])

  const setCustomDates = useCallback((from: string, to: string) => {
    setRangeState('custom')
    setDateFromState(from)
    setDateToState(to)
  }, [])

  const setDateFrom = useCallback((from: string) => {
    setRangeState('custom')
    setDateFromState(from)
  }, [])

  const setDateTo = useCallback((to: string) => {
    setRangeState('custom')
    setDateToState(to)
  }, [])

  const value = useMemo(
    () => ({
      range,
      dateFrom,
      dateTo,
      setRange,
      setCustomDates,
      setDateFrom,
      setDateTo,
    }),
    [range, dateFrom, dateTo, setRange, setCustomDates, setDateFrom, setDateTo]
  )

  return (
    <DashboardFilterContext.Provider value={value}>{children}</DashboardFilterContext.Provider>
  )
}

export function useDashboardFilter(): DashboardFilterContextValue {
  const ctx = useContext(DashboardFilterContext)
  if (!ctx) {
    throw new Error('useDashboardFilter must be used within DashboardFilterProvider')
  }
  return ctx
}

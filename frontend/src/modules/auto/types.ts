export interface AutoTimelineSlot {
  time: string
  minutes: number | null
  engineId: string
  title: string
  category: 'inside' | 'zalo' | 'mybae'
  note: string
}

export interface AutoConflictItem {
  level: 'warning' | 'info' | 'error'
  code: string
  message: string
}

export interface AutoEngineItem {
  id: string
  group: 'inside' | 'zalo' | 'mybae'
  title: string
  enabled: boolean
  running: boolean
  percent?: number
  scheduleSummary: string
  nextRunAt: string
  lastRunAt: string
  lastStatus: string
  lastSummary: string
  config: Record<string, unknown>
}

export interface AutoCenterOverviewResponse {
  ok?: boolean
  generatedAt: string
  workingHours: { start: string; end: string }
  summary: {
    totalEngines: number
    enabledCount: number
    runningCount: number
    conflictCount: number
    nextSlot: AutoTimelineSlot | null
  }
  timeline: AutoTimelineSlot[]
  conflicts: AutoConflictItem[]
  engines: AutoEngineItem[]
  message?: string
  applied?: string[]
  paused?: string[]
  errors?: string[]
}

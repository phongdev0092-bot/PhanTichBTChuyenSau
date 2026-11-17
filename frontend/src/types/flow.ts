export type FlowStepKey = 'import' | 'login' | 'analyze' | 'note'
export type FlowStepStatus = 'pending' | 'running' | 'done' | 'error' | 'skipped'

export interface FlowStepState {
  status: FlowStepStatus
  detail: string
}

export interface FlowLogEntry {
  time: string
  level?: 'info' | 'warning' | 'error'
  msg: string
}

export interface ScheduleItem {
  id?: string
  time: string
  days: number[]
  chi_nhanh: string
  captain: string
  enabled: boolean
  last_run?: string
  last_status?: string
}

export interface FlowState {
  running: boolean
  schedule_id: string | null
  step: FlowStepKey | ''
  steps: Record<FlowStepKey, FlowStepState>
  logs: FlowLogEntry[]
  schedule: { time: string; chi_nhanh: string; captain: string } | null
  started_at?: string
  queued?: number
  last: {
    ok: boolean
    message: string
    at: string
    schedule_id?: string
  } | null
}

export interface CoordinatorTask {
  task_id: string
  name: string
  priority: number
  code: string
  started_at?: string
  progress?: string
  yield_requested?: boolean
  yield_by?: string | null
}

export interface CoordinatorQueueItem {
  task_id: string
  name: string
  priority: number
  code: string
  reason: string
  enqueued_at: string
  is_resumed: boolean
  progress_label: string
}

export interface CoordinatorLog {
  time: string
  event: string
  level: 'info' | 'warning' | 'error'
  msg: string
}

export interface CoordinatorStatus {
  current_task: CoordinatorTask | null
  queue: CoordinatorQueueItem[]
  yielded: Record<string, { progress?: string; saved_at?: string }>
  logs: CoordinatorLog[]
  updated_at?: string
}

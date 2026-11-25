export interface SupabaseSummary {
  bao_tri: number
  ton_bao_tri: number
  ton_tk: number
  ton_tk_missing?: boolean
  bt_table: string
}

export interface TonTkScheduleConfig {
  enabled: boolean
  interval_minutes: number
  chi_nhanh: string
  last_run: string | null
  last_status: string
  next_run: string | null
}

export interface AutoImportLog {
  time: string
  msg: string
}

export interface AutoImportState {
  running: boolean
  status: 'idle' | 'logging_in' | 'navigating' | 'filtering' | 'exporting' | 'importing' | 'done' | 'error' | 'cancelled' | string
  percent: number
  logs: AutoImportLog[]
  result?: {
    message?: string
    error?: string
  }
}

export interface SupabaseTableResponse {
  records: Array<Record<string, unknown>>
  total: number
}

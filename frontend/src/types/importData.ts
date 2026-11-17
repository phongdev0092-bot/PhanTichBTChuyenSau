export interface SupabaseSummary {
  bao_tri: number
  ton_bao_tri: number
  bt_table: string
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

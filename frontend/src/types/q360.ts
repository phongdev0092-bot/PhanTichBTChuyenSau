export type BhvPreset =
  | 'this_month'
  | 'last_month'
  | '7days'
  | '30days'
  | 'all'
  | 'custom'

export type BhvViewMode = 'ready' | 'pending'

export type BhvOverall =
  | 'rat_tot'
  | 'dat'
  | 'canh_bao'
  | 'chua_dat'
  | 'khan_cap'
  | 'chua_doi_chieu'

export interface Q360Criterion {
  pass: boolean
  label: string
  detail?: string
  action?: string
}

export interface Q360SnapshotSide {
  timestamp?: string
  nhan_vien?: string
  rx?: string | number | null
  mo_hinh_mang?: string
}

export interface BhvItem {
  so_hd: string
  nhan_vien: string
  overall: BhvOverall
  score: number | null
  criteria?: Record<string, Q360Criterion>
  before?: Q360SnapshotSide | null
  after?: Q360SnapshotSide | null
  actions?: string[]
}

export interface Q360AutoLog {
  time: string
  level: 'info' | 'warning' | 'error' | string
  msg: string
}

export interface Q360AutoState {
  enabled: boolean
  run_time: string
  analysis_mode: 'compact' | 'full' | string
  date_from?: string
  date_to?: string
  running: boolean
  next_run?: string
  remaining_seconds?: number
  last_run?: string
  last_result?: string
  step?: string
  summary?: {
    eligible?: number
    with_bt?: number
    analyzed?: number
  }
  logs?: Q360AutoLog[]
}

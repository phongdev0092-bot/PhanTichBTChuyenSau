export type BypassFilterStatus =
  | 'all'
  | 'pending'
  | 'dat'
  | 'khong_dat'
  | 'mat_tin_hieu'
  | 'ha_tang_doi_tac'

export interface BypassRow {
  row_num: number
  id: string
  shd: string
  account_inside?: string
  msnv?: string
  email?: string
  nguyen_nhan_1?: string
  nguyen_nhan_2?: string
  ngay_cap_nhat?: string
  thao_tac?: string
  hau_kiem?: string
  suy_hao?: string
  tap_diem?: string
  cong_suat_thu?: string | number
  is_empty?: boolean
  synced?: boolean
  sync_status?: string
  sync_msg?: string
}

export interface BypassStats {
  total: number
  empty_count: number
  dat_count: number
  khong_dat_count: number
  mat_tin_hieu_count: number
  ha_tang_doi_tac_count: number
}

export interface BypassStatusResultItem {
  row_num: number
  shd?: string
  hau_kiem?: string
  suy_hao?: string
  tap_diem?: string
  cong_suat_thu?: string | number
  synced?: boolean
  sync_msg?: string
}

export interface BypassRunState {
  is_running: boolean
  total: number
  completed: number
  percent: number
  current_step?: string
  end_time?: string
  results?: BypassStatusResultItem[]
}

export interface BypassAutoState {
  enabled: boolean
  interval_minutes: number
  next_run?: string
  last_run?: string
  remaining_seconds: number
  last_result?: string
  next_review_24h?: string
  last_review_24h?: string
  last_review_24h_result?: string
}

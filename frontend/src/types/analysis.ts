export type SinglePreset = 'today' | '7days' | '30days' | 'all'

export interface SingleAnalyzeStatus {
  success: boolean
  running: boolean
  so_hd?: string
  step_msg?: string
  error?: string
  logs?: string[]
}

export interface SingleAnalyzeLogItem {
  run_at?: string
  so_hd?: string
  status?: string
  xu_ly_loi_tu_dong?: string
  can_xu_ly?: string
  canh_bao?: string
  error?: string
  cong_suat_thu?: string | number
  cong_suat_phat?: string | number
  so_lan_rot_ket_noi?: string | number | null
  so_lan_rot?: string | number | null
  doi_chieu_rot_mang?: string | null
  loai_modem?: string
  phien_ban_pm?: string
  mo_hinh_mang?: string
  dns_wan?: string
  doi_chieu_tap_diem?: string
  phan_tich_client?: string
}

export interface SingleAnalyzeLogsResponse {
  success: boolean
  items?: SingleAnalyzeLogItem[]
  error?: string
}

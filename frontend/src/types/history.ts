export interface AnalysisResultItem {
  so_hd: string
  nhan_vien?: string
  tg_hoan_tat?: string
  xu_ly_loi_tu_dong?: string
  can_xu_ly?: string
  canh_bao?: string
  cong_suat_thu?: string
  so_lan_rot?: string | number
  loai_modem?: string
  mo_hinh_mang?: string
  phien_ban_pm?: string
  dns_wan?: string
  doi_chieu_rot_mang?: string
  doi_chieu_tap_diem?: string
  phan_tich_client?: string
  status?: string
  error?: string
}

export interface AnalysisHistoryRun {
  id: string
  timestamp: string
  start_date?: string
  end_date?: string
  team_captain?: string
  chi_nhanh?: string
  data_source?: string
  triggered_by?: string
  analysis_mode?: string
  employees?: string[]
  total_contracts: number
  auto_count?: number
  need_count?: number
  warn_count?: number
  error_count?: number
  results: AnalysisResultItem[]
}

export interface NoteResultItem {
  time?: string
  so_hd: string
  status: 'success' | 'failed' | 'error' | string
  message?: string
  note_parts?: string[] | string
}

export interface NoteHistoryRun {
  id: string
  timestamp: string
  status: 'done' | 'cancelled' | 'error' | string
  total?: number
  success_count?: number
  fail_count?: number
  results: NoteResultItem[]
}

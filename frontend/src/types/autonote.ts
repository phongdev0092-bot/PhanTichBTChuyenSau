export interface TotpTestResponse {
  success: boolean
  otp?: string
  remaining_seconds?: number
  error?: string
}

export interface AutoNoteLogEntry {
  time: string
  level?: 'info' | 'warning' | 'error'
  msg: string
}

export interface AutoNoteResultItem {
  so_hd?: string
  status?: string
  message?: string
  error?: string
}

export interface AutoNoteState {
  running: boolean
  status: string
  percent: number
  current?: string
  progress?: number
  total?: number
  logs?: AutoNoteLogEntry[]
  results?: AutoNoteResultItem[]
}

export interface AutoNoteContractRow {
  so_hd?: string
  nhan_vien?: string
  mo_hinh_mang?: string
  loai_modem?: string
  canh_bao?: string
  can_xu_ly?: string
  [key: string]: unknown
}

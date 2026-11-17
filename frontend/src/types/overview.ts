export type OverviewRange = 'today' | '7d' | '30d' | 'custom'

export interface OverviewKpiMetric {
  value: number | null
  prev_value: number | null
  delta_pct: number | null
  sparkline: Array<number | null> | null
  reason?: string | null
  note?: string | null
  delta_unit?: 'pp' | '%'
  scope?: 'matched_by_so_hd' | 'all'
  unit?: string
  analysis_errors?: {
    value: number
    prev_value: number
    delta_pct: number | null
    sparkline: Array<number | null> | null
  }
}

export interface OverviewTrendPoint {
  label: string
  need_action: number
  warnings: number
  analysis_errors: number
  total: number
}

export interface OverviewErrorGroup {
  key: string
  label: string
  count: number
  pct: number
  color: string
}

export interface OverviewAttentionItem {
  so_hd: string
  nhan_vien: string
  cong_suat_thu: number | null
  cong_suat_phat?: string | number | null
  xu_ly_loi_tu_dong?: string
  can_xu_ly: string
  canh_bao: string
  so_lan_rot?: string | number | null
  loai_modem?: string
  mo_hinh_mang?: string
  phien_ban_pm?: string
  dns_wan?: string
  doi_chieu_rot_mang?: string
  doi_chieu_tap_diem?: string
  phan_tich_client?: string
  status?: string
  error?: string
  priority: number
  group_label: string
  thoi_gian: string
  target_tab: string
}

export interface OverviewTopEmployee {
  branch: string
  nhan_vien: string
  total_contracts: number
  total_violations: number
  violation_rate: number
}

export interface OverviewActivityItem {
  type: 'analysis' | 'auto_note'
  title: string
  detail: string
  timestamp: string
  status: 'ok' | 'error'
}

export interface OverviewBypassRow {
  so_hd: string
  ket_qua: string
  suy_hao: string | number | null
}

export interface OverviewBypassSummary {
  is_running: boolean
  auto_enabled: boolean
  last_run: string
  stats: {
    total: number
    completed: number
    dat_count: number
    khong_dat_count: number
    mat_tin_hieu_count: number
    ha_tang_doi_tac_count: number
  }
  rows: OverviewBypassRow[]
  reason: string | null
}

export interface OverviewResponse {
  success: boolean
  generated_at: string
  range: OverviewRange
  branch: string | null
  norm_branch: string | null
  history_truncated: boolean
  excluded_runs: number
  excluded_runs_note: string | null
  current_period: { start: string; end: string }
  prev_period: { start: string; end: string }
  connections: {
    mypt: { status: string; message: string }
    fpt_inside: {
      label: string
      status: string
      success_count: number
      fail_count: number
      timestamp: string
    } | null
  }
  kpis: {
    ton_bt: OverviewKpiMetric
    analyzed: OverviewKpiMetric
    auto_noted: OverviewKpiMetric
    need_action: OverviewKpiMetric
    warnings: OverviewKpiMetric
    suy_hao_fail_rate: OverviewKpiMetric
  }
  error_trend: OverviewTrendPoint[]
  error_groups: OverviewErrorGroup[]
  attention_items: OverviewAttentionItem[]
  top_employees: OverviewTopEmployee[]
  recent_activities: OverviewActivityItem[]
  bypass_summary: OverviewBypassSummary
}

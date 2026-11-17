export interface CriteriaSummaryItem {
  label: string
  icon: string
  color: string
  bg: string
  count: number
  pct: number
}

export type AssessmentLevel = 'canh_bao' | 'luu_y' | 'dat' | 'tot'

export interface EmployeeAssessmentItem {
  branch: string
  nhan_vien: string
  total_contracts: number
  c1_wifi: number
  c2_suy_hao: number
  c3_rot: number
  c4_uptime: number
  total_violations: number
  violation_rate: number
  level: AssessmentLevel | string
  rating: string
  conclusion: string
}

export type AnaSortCol =
  | 'branch'
  | 'nhan_vien'
  | 'total_contracts'
  | 'c1_wifi'
  | 'c2_suy_hao'
  | 'c3_rot'
  | 'c4_uptime'
  | 'total_violations'
  | 'violation_rate'

export interface AnalyticsResponse {
  success: boolean
  total_contracts_analyzed?: number
  total_employees?: number
  total_violations?: number
  overall_pass_rate?: number
  available_branches?: string[]
  current_branch?: string
  criteria_summary?: Record<string, CriteriaSummaryItem>
  employee_assessment?: EmployeeAssessmentItem[]
  error?: string
}

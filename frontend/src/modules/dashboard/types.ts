export interface LichTrucThresholds {
  tiLeTrucMin: number
  tonPerNsMax: number
}

export type LichTrucImportTarget = 'bt' | 'tk'

export interface LichTrucAutoUpdateConfig {
  enabled: boolean
  intervalEnabled: boolean
  intervalMinutes: number
  dailyEnabled: boolean
  dailyTimes: string[]
  branch: string
  includeTonBt: boolean
  includeTonTk: boolean
}

export interface LichTrucAutoUpdateLogEntry {
  time: string
  level: string
  msg: string
}

export interface LichTrucAutoUpdateTargetResult {
  ok?: boolean
  target?: string
  target_label?: string
  branch?: string
  count?: number
  message?: string
  error?: string
}

export interface LichTrucAutoUpdateHistoryItem {
  time: string
  trigger: string
  by?: string
  branch: string
  status: string
  summary: string
  error?: string
  results?: Record<string, LichTrucAutoUpdateTargetResult>
}

export interface LichTrucAutoUpdateState {
  running: boolean
  phase: string
  percent: number
  message: string
  logs: LichTrucAutoUpdateLogEntry[]
  subLogs?: LichTrucAutoUpdateLogEntry[]
  branch: string
  lastTrigger: string
  lastRunAt: string | null
  lastCompletedAt: string | null
  lastCompletedTs: number
  nextRunAt: string | null
  nextRunReason?: string
  lastStatus: string
  lastSummary: string
  lastError: string
  btCount: number | null
  tkCount: number | null
  lastResults?: Record<string, LichTrucAutoUpdateTargetResult>
  schedulerAlive?: boolean
  insideBusy?: boolean
}

export interface LichTrucAutoUpdateStatusResponse {
  ok?: boolean
  message?: string
  error?: string
  config: LichTrucAutoUpdateConfig
  state: LichTrucAutoUpdateState
  history?: LichTrucAutoUpdateHistoryItem[]
  insideBusy?: boolean
}

export interface LichTrucSummaryRow {
  block: string
  doiTruong: string
  slActive: number
  totTK: number
  totBT: number
  totAll: number
  tonTK0: number
  tonBT0: number
  ton0: number
  ca1Ngay0: number
  tiLeTruc: number
  tonPerNs: number | string
  tonDuKien: number | string
  ca1Ngay1: number
  ton1: number
  tonDuKien1: number | string
  ca1Ngay2: number
  ton2: number
  tonDuKien2: number | string
}

export interface OffStaffItem {
  code: string
  name: string
  mail: string
  partner: string
  block: string
  doiTruong: string
  caTruc: string
  status: string
}

export interface LichTrucSources {
  tonTkCount: number
  tonBtCount: number
  ltMonthRows: number
  ltFetchedAt?: string
  hrTotalCount?: number
  hrActiveCount?: number
  hrFetchedAt?: string
}

export interface LichTrucExportTeamLeadStat {
  doiTruong: string
  totalActive: number
  registeredCount: number
  unregisteredCount: number
  defaultCa1Count: number
  totalExportRows: number
  registeredRate: number
}

export interface LichTrucExportUnregisteredStaff {
  code: string
  name: string
  mail: string
  block: string
  doiTruong: string
  regStatus: string
}

export interface LichTrucSheetWriteStatus {
  configured: boolean
  mode: 'webhook' | 'service_account' | 'none'
  label: string
}

export interface LichTrucExportPreviewResponse {
  ok?: boolean
  generatedAt: string
  branch: string
  year: number
  month: number
  daysInMonth: number
  dateRangeLabel: string
  doiTruong: string
  doiTruongLabel: string
  isOnOrAfterMonthStart: boolean
  defaultCa1Applied: boolean
  totalActive: number
  registeredCount: number
  unregisteredCount: number
  defaultCa1Count: number
  totalExportRows: number
  byTeamLead: LichTrucExportTeamLeadStat[]
  unregisteredStaff: LichTrucExportUnregisteredStaff[]
  teamLeads: string[]
  sheetWriteStatus?: LichTrucSheetWriteStatus
}

export interface LichTrucSyncSheetResponse {
  ok: boolean
  uploadedCount: number
  skippedCount: number
  mode: string
  year: number
  month: number
  doiTruongLabel?: string
  message: string
  error?: string
}

export interface RealtimeProgressRow {
  hoTen: string
  insideAccount: string
  maNv: string
  doiTruong: string
  block: string
  isActive: boolean
  slTk: number
  slBt: number
  tongHoanTat: number
  rtTk?: number | null
  rtTkCount?: number
  rtBt?: number | null
  rtBtCount?: number
}

export interface RealtimeProgressSummary {
  totalStaff: number
  staffWithWork: number
  totalTk: number
  totalBt: number
  totalCompleted: number
  avgRtTk?: number | null
  avgRtBt?: number | null
  dbTotalTk: number
  dbTotalBt: number
  tkLatestTime: string
  btLatestTime: string
}

export interface RealtimeProgressReportResponse {
  ok?: boolean
  generatedAt: string
  queryDate: string
  queryDateLabel: string
  doiTruong: string
  teamLeads: string[]
  summary: RealtimeProgressSummary
  rows: RealtimeProgressRow[]
}

export interface RealtimeProgressAutoConfig {
  partner: string
  includeTk: boolean
  includeBt: boolean
  dailyEnabled: boolean
  dailyTimes: string[]
  intervalEnabled: boolean
  intervalMinutes: number
  finalizeYesterdayEnabled?: boolean
  finalizeYesterdayTime?: string
}

export interface RealtimeProgressSyncState {
  running: boolean
  phase: string
  percent: number
  message: string
  targetDate: string
  partner: string
  logs: { time: string; level: string; msg: string }[]
  lastRunAt: string | null
  lastCompletedAt: string | null
  lastCompletedTs: number
  nextRunAt?: string | null
  nextRunReason?: string
  lastStatus: string
  lastSummary: string
  lastError: string
  tkCount: number | null
  btCount: number | null
}

export interface LichTrucDashboardData {
  ok?: boolean
  generatedAt: string
  branch: string
  queryDate: string
  date0: string
  date1: string
  date2: string
  ca1Total0: number
  activeTotal: number
  tonTotal: number
  totalOff: number
  totalOffNext?: number
  summaryTable: LichTrucSummaryRow[]
  offStaffList: OffStaffItem[]
  offStaffListNext?: OffStaffItem[]
  teamLeads: string[]
  thresholds: LichTrucThresholds
  sources?: LichTrucSources
  error?: string
}

export interface TonTicketItem {
  id: string
  type: 'TK' | 'BT'
  typeLabel: string
  soHd: string
  tenKh: string
  block: string
  doiTruong: string
  nhanSu: string
  loaiGd: string
  createdAt: string
  tonHrs: number
  isOver72h: boolean
  isOver24h: boolean
  hasNote: boolean
  noteStatus: string
  noteContent: string
}

export interface TonSummaryRow {
  block: string
  doiTruong: string
  slActive: number
  totTK: number
  totBT: number
  totAll: number
  tk72h: number
  bt24h: number
  bNotes: number
  bNotePct: number
}

export interface TonTkBtDashboardData {
  ok?: boolean
  generatedAt: string
  lastSyncTime: string
  branch: string
  syncSource: string
  totalAll: number
  totalTK: number
  totalBT: number
  countTK72h: number
  countBT24h: number
  hasNoteCount: number
  notePct: number
  teamLeads: string[]
  blocks: string[]
  summaryTable: TonSummaryRow[]
  tkList: TonTicketItem[]
  btList: TonTicketItem[]
  sources?: {
    hrTotalCount?: number
    hrActiveCount?: number
    hrFetchedAt?: string
  }
  error?: string
}

// ── KPIS TỔNG QUAN (TÍCH HỢP TỪ TOOL KPIs — CHỈ ĐỌC) ──
export interface KpiOptionsResponse {
  ok?: boolean
  team_leads: string[]
  regions: string[]
  partners: string[]
  blocks: string[]
  phuongs: string[]
  blocks_by_teamlead: Record<string, string[]>
  blocks_by_phuong: Record<string, string[]>
  last_sync_time: string
  counts?: { hr: number; tk: number; bt: number; cll30n: number }
  can_import?: boolean
  user_chuc_danh?: string
  error?: string
}

export type KpiImportTarget = 'tk' | 'bt' | 'cll30n'

export interface KpiAutoImportConfig {
  partner: string
  includeTk: boolean
  includeBt: boolean
  includeCll30n: boolean
  intervalEnabled: boolean
  intervalMinutes: number
  dailyEnabled: boolean
  dailyTimes: string[]
}

export interface KpiAutoImportLogEntry {
  time: string
  level: 'info' | 'warning' | 'error' | string
  msg: string
}

export interface KpiAutoImportTargetResult {
  ok?: boolean
  skipped_zero?: boolean
  target?: string
  target_label?: string
  total?: number
  added?: number
  skipped?: number
  db_total?: number
  message?: string
  error?: string
}

export interface KpiAutoImportState {
  running: boolean
  phase: string
  percent: number
  message: string
  logs: KpiAutoImportLogEntry[]
  partner: string
  dateFrom: string
  dateTo: string
  lastTrigger: string
  lastRunAt: string | null
  lastCompletedAt: string | null
  lastCompletedTs: number
  nextRunAt: string | null
  nextRunReason: string
  lastStatus: string
  lastSummary: string
  lastError: string
  lastResults: Record<string, KpiAutoImportTargetResult>
}

export interface KpiAutoImportHistoryItem {
  time: string
  trigger: string
  by: string
  partner: string
  dateRange: string
  status: string
  summary: string
  error?: string
}

export interface KpiAutoImportStatusResponse {
  ok?: boolean
  can_import: boolean
  user_chuc_danh?: string
  config: KpiAutoImportConfig | null
  state: KpiAutoImportState | null
  history: KpiAutoImportHistoryItem[]
  insideBusy?: boolean
  message?: string
  error?: string
}

export interface KpiEmployeeRow {
  account: string
  name: string
  code: string
  team_lead: string
  region: string
  partner: string
  block: string
  phuong: string
  tk_kpi_volume: number
  tk_dung_hen_1: number
  tk_dung_hen_0: number
  tk_dung_hen_pct: number
  tk_gt_24h: number
  tk_gt_72h: number
  rt_tk_hours: number | null
  rt_tk_fmt: string
  rt_tk_status: 'PASS' | 'FAIL' | 'NONE'
  tk_swap_volume: number
  tk_gsafe_volume: number
  tk_total_all_types: number
  bt_volume: number
  bt_dung_hen_1: number
  bt_dung_hen_0: number
  bt_dung_hen_pct: number
  bt_gt_24h: number
  bt_gt_72h: number
  rt_bt_hours: number | null
  rt_bt_fmt: string
  rt_bt_status: 'PASS' | 'FAIL' | 'NONE'
  cll30n_count: number
  clps7n_count: number
  kh_cls_count: number
  cll30n_pct: number
  clps7n_pct: number
  cll30n_status: 'PASS' | 'FAIL'
  clps7n_status: 'PASS' | 'FAIL'
  clpn7n_tk_count: number
  clpn7n_tk_pct: number
  clpn7n_tk_status: 'PASS' | 'FAIL'
  total_dung_hen_pct: number
  dung_hen_status: 'PASS' | 'FAIL'
  total_gt_24h: number
  total_gt_72h: number
  total_completed_work: number
  dv_tong_hoa_don: number | null
  dv_ti_le_da_tt: number | null
  dv_roi_mang_kh: number | null
  dv_roi_mang_du_kien: number | null
  dv_pct_rm_hien_tai: number | null
}

export interface KpiOverallSummary {
  total_nv_active: number
  tk_total_volume: number
  tk_volume_kpi: number
  tk_dung_hen_pct: number
  tk_dung_hen_1: number
  tk_dung_hen_0: number
  tk_gt_24h: number
  tk_gt_72h: number
  rt_tk_hours: number | null
  rt_tk_fmt: string
  rt_tk_status: 'PASS' | 'FAIL'
  tk_swap_volume: number
  tk_gsafe_volume: number
  all_tx_type_counts: Record<string, number>
  bt_volume: number
  bt_dung_hen_pct: number
  bt_dung_hen_1: number
  bt_dung_hen_0: number
  bt_gt_24h: number
  bt_gt_72h: number
  rt_bt_hours: number | null
  rt_bt_fmt: string
  rt_bt_status: 'PASS' | 'FAIL'
  all_bt_type_counts: Record<string, number>
  cll30n_count: number
  clps7n_count: number
  kh_cls_count: number
  cll30n_pct: number
  clps7n_pct: number
  cll30n_status: 'PASS' | 'FAIL'
  clps7n_status: 'PASS' | 'FAIL'
  clpn7n_tk_count: number
  clpn7n_tk_pct: number
  clpn7n_tk_status: 'PASS' | 'FAIL'
  total_dung_hen_pct: number
  dung_hen_status: 'PASS' | 'FAIL'
  total_gt_24h: number
  total_gt_72h: number
  total_work_volume: number
}

export interface KpiDichVuSummary {
  count: number
  avg_ti_le_da_tt: number | null
  total_roi_mang_kh: number
  total_roi_mang_du_kien: number
  avg_pct_rm_hien_tai: number | null
}

export interface KpiReportResponse {
  ok?: boolean
  metadata: {
    last_sync_time: string
    execution_time_ms: number
    total_employees_count: number
  }
  overall_summary: KpiOverallSummary
  employees: KpiEmployeeRow[]
  dich_vu: {
    updated_at: string
    scoped: boolean
    summary: KpiDichVuSummary
    overall: KpiDichVuSummary
  }
  error?: string
}

export interface KpiClpn7nItem {
  so_hd: string
  khach_hang: string
  nv_trien_khai: string
  ten_nv_tk: string
  team_lead: string
  tk_hoan_tat: string
  nv_bao_tri: string
  tg_tao_bt: string
  tg_hoan_tat_bt: string
  so_ngay: number | null
  tinh_trang: string
  ly_do: string
  mo_ta: string
  nguon: string
}

export interface KpiEmployeeDetailsResponse {
  ok?: boolean
  employee_info: {
    account: string
    name: string
    code?: string
    team_lead?: string
    region?: string
    block?: string
  }
  tk_tickets: Array<{
    contract_no: string
    customer_name: string
    service_package: string
    tx_type: string
    dt_created: string
    dt_complete: string
    dung_hen: number
    rt_hours: number | null
    rt_fmt: string
    is_gsafe: boolean
    is_swap: boolean
  }>
  bt_tickets: Array<{
    contract_no: string
    customer_name: string
    dt_created: string
    dt_complete: string
    dung_hen: number
    rt_hours: number | null
    rt_fmt: string
    tx_type: string
  }>
  cll_tickets: Array<{
    contract_no: string
    customer_name: string
    dt_complete: string
    tinh_trang_dau_vao: string
    huong_xu_ly: string
    is_clps_7n_bt: boolean
  }>
  clps7n_tickets: Array<{
    contract_no: string
    customer_name: string
    dt_complete: string
    tinh_trang_dau_vao: string
    huong_xu_ly: string
    is_clps_7n_bt: boolean
  }>
  clpn7n_tickets: KpiClpn7nItem[]
  error?: string
}

// ── BÁO CÁO HỖ TRỢ TRIỂN KHAI (4 SHEET GID: BYPASS / PORT / MANUAL / SPAMPOOL) ──
export type HoTroTaskKey = 'bypass' | 'port' | 'manual' | 'spam'

export interface HoTroTaskTypeMeta {
  key: HoTroTaskKey
  label: string
  gid: number
  columns: string[]
}

export interface HoTroTypeBreakdown {
  key: HoTroTaskKey
  label: string
  gid: number
  total: number
  today: number
  statusCounts: Record<string, number>
  doneRate: number
}

export interface HoTroDailyPoint {
  dateIso: string
  dateLabel: string
  shortLabel: string
  total: number
  bypass: number
  port: number
  manual: number
  spam: number
}

export interface HoTroTopEmployee {
  key: string
  name: string
  msnv: string
  email: string
  accountInside: string
  doiTruong: string
  count: number
  doneCount: number
  pendingCount: number
  doneRate: number
}

export interface HoTroBypassReasonItem {
  nguyenNhan1: string
  nguyenNhan2: string
  count: number
  pct: number
}

export interface HoTroLeaderRow {
  doiTruong: string
  total: number
  bypass: number
  port: number
  manual: number
  spam: number
  pending: number
  done: number
  failed: number
  cancelled: number
  doneRate: number
}

export interface HoTroTaskRow {
  taskKey: HoTroTaskKey
  taskLabel: string
  rowNum: number
  id: string
  tacVu: string
  email: string
  msnv: string
  accountInside: string
  hoTen: string
  doiTruong: string
  block: string
  soHd: string
  ngayCapNhat: string
  dateIso: string
  dateLabel: string
  thaoTac: string
  nguyenNhan1: string
  nguyenNhan2: string
  tapDiem: string
  port: string
  loaiTacVu: string
  doiTacDen: string
  blockDen: string
  nhanVienDen: string
}

export interface HoTroTrienKhaiReportResponse {
  ok?: boolean
  error?: string
  meta: {
    spreadsheetId: string
    sheetUrl: string
    fetchedAt: string
    todayIso: string
    statusOptions: string[]
    taskTypes: HoTroTaskTypeMeta[]
    doiTruongOptions: string[]
    sheetErrors: Record<string, string>
    totalRaw: number
    totalFiltered: number
    rowsTruncated: boolean
  }
  summary: {
    total: number
    todayTotal: number
    statusCounts: Record<string, number>
    doneRate: number
    errorRate: number
  }
  byType: HoTroTypeBreakdown[]
  dailySeries: HoTroDailyPoint[]
  topEmployees: Record<'all' | HoTroTaskKey, HoTroTopEmployee[]>
  bypassReasons: HoTroBypassReasonItem[]
  byLeader: HoTroLeaderRow[]
  rows: HoTroTaskRow[]
}

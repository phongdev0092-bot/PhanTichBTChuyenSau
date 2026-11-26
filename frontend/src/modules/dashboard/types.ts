export interface LichTrucThresholds {
  tiLeTrucMin: number
  tonPerNsMax: number
}

export interface LichTrucAutoUpdateConfig {
  enabled: boolean
  intervalMinutes: number
  branch: string
  includeTonBt: boolean
  includeTonTk: boolean
}

export interface LichTrucAutoUpdateLogEntry {
  time: string
  level: string
  msg: string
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
  lastStatus: string
  lastSummary: string
  lastError: string
  btCount: number | null
  tkCount: number | null
  schedulerAlive?: boolean
  insideBusy?: boolean
}

export interface LichTrucAutoUpdateStatusResponse {
  ok?: boolean
  message?: string
  error?: string
  config: LichTrucAutoUpdateConfig
  state: LichTrucAutoUpdateState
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
  summaryTable: LichTrucSummaryRow[]
  offStaffList: OffStaffItem[]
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

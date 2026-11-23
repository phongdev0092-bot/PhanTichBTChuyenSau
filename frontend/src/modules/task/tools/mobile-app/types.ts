export type MobileTaskType =
  | 'BYPASS'
  | 'CLEAR'
  | 'MYBAE'
  | 'MANUAL'
  | 'SPAM'
  | 'RESETMAC'
  | 'RECALL_PORT'
  | 'OSP'
  | 'SEARCH_360'

export interface OptimizeTargetOption {
  id: 'POOL' | 'BYPASS_IPNAT' | 'DEACTIVE_IP'
  label: string
  sheetTask: string
  gid: number
  desc: string
}

export interface MobileAppMeta {
  ok: boolean
  user: {
    email: string
    name: string
    branch: string
    role: string
  }
  dry_run_default: boolean
  group2_dry_run_only: boolean
  group3_dry_run_only?: boolean
  manual_max_batch: number
  gas_configured: boolean
  max_image_chars: number
  max_image_mb: number
  web_portal_url: string
  options: {
    bypassCause2: string[]
    clearCause1: string[]
    mybaeCause1: string[]
    manualTypes: string[]
    optimizeTargets: OptimizeTargetOption[]
    optimizeCauses: string[]
    recallPortCauses: string[]
    ports: number[]
    ospActions: string[]
    search360Types: string[]
  }
}

export interface FullEmployeeProfile {
  code: string
  name: string
  status: string
  email: string
  area: string
  partner: string
  block: string
  inside: string
  mobisale: string
  cccd: string
  address: string
  phone: string
  startDate: string
  avatar: string
}

export interface StaffOption {
  name: string
  partner: string
  block: string
}

export interface ManualBatchRowResult {
  index: number
  shd: string
  type: string
  partner: string
  block: string
  staff: string
  ok: boolean
  dry_run?: boolean
  resumed?: boolean
  duplicate?: boolean
  id?: string
  taskName?: string
  status?: string
  pending?: boolean
  msg: string
}

export interface TrackedRequest {
  id: string
  taskType: MobileTaskType
  taskName: string
  shd: string
  status: string
  note?: string
  pending: boolean
  dryRun?: boolean
  createdAt: string
  updatedAt?: string
  timestamp: number
  dateStr: string
}

export interface ScheduleMemberRow {
  mail: string
  hoTen: string
  msnv: string
  isMe: boolean
  days: Record<number, string>
}

export interface BlockScheduleData {
  found: boolean
  message?: string
  mail: string
  msnv: string
  hoTen: string
  doiTac: string
  block: string
  soLuongNhanSuTrongBlock: number
  lichBlock: ScheduleMemberRow[]
}

export interface SuggestEmployeeItem {
  mail: string
  hoTen: string
  block: string
}

export interface Search360Result {
  type: string
  code: string
  queriedBy: string
  queriedAt: string
  connected?: boolean
  isMock?: boolean
  status: string
  note: string
}

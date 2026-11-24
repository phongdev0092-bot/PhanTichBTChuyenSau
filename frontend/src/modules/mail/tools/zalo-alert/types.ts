export interface ZaloStatusResponse {
  ok: boolean
  code?: string
  error?: string
  sidecarRunning?: boolean
  zalo?: {
    hasSavedSession: boolean
    connected: boolean
    activeInMemory: boolean
    qrState: string
  }
  schedule?: {
    enabled: boolean
    cron: string
    timezone: string
    lastScanAt: string | null
    nextScanAt: string | null
    scanInProgress: boolean
  }
  mode?: {
    liveSendAllowed: boolean
    effectiveMode: 'dry_run' | 'live_ready'
    maxSendPerScan: number
    maxSendPerHour: number
    sentLastHour: number
    hourlyLimitReached: boolean
    sentIdsIntegrityOk: boolean
    sentIdsIntegrityReason: string | null
  }
  config?: {
    groupId: string
    groupName: string
    imapConfigured: boolean
    socSrMinCount: number
    subjectPrefix: string
    subjectPatterns: string[]
    assigneeKeywordsCount: number
  }
  counts?: {
    members: number
    ktvMap: number
    sheetContracts: number
    sheetUpdatedAt: string | null
  }
}

export interface ZaloTextStyle {
  start: number
  len: number
  st: string
}

export interface ZaloMention {
  pos: number
  uid: string
  len: number
}

export interface ZaloPreviewItem {
  mailType: string
  date: string
  msg: string
  styles: ZaloTextStyle[]
  mentions: ZaloMention[]
  urgency: number
  hasAtAll: boolean
  caseCount: number
}

export interface ZaloScanResponse {
  ok: boolean
  busy?: boolean
  code?: string
  error?: string
  found?: number
  processed?: number
  sent?: number
  dryRun?: boolean
  forcedDryRunReason?: string | null
  sentIdsRecoveryRequired?: boolean
  limited?: boolean
  hasAtAll?: boolean
  previews?: ZaloPreviewItem[]
}

export interface ZaloQrStatusResponse {
  ok: boolean
  state: 'idle' | 'starting' | 'qr_ready' | 'scanned' | 'connected' | 'expired' | 'declined' | 'error'
  expiresAt: string | null
  displayName?: string
  error?: string
  qrImage?: string
}

export interface ZaloGroupItem {
  id: string
  name: string
  totalMember?: number
}

export interface ZaloCurrentGroupResponse {
  ok: boolean
  groupId?: string
  liveGroupName?: string
  memberCount?: number
  savedGroupName?: string
  nameMismatch?: boolean
  error?: string
}

export interface ZaloMemberItem {
  id: string
  displayName: string
  zaloName: string
}

export interface ZaloKtvMapResponse {
  ok: boolean
  manualMap: Record<string, string>
  members: ZaloMemberItem[]
  error?: string
}

export interface ZaloMatcherTestResponse {
  ok: boolean
  matched: { id: string; displayName: string } | null
  tier: number
  tierLabel: string
  error?: string
}

export interface ZaloLogItem {
  id: string
  timestamp: string
  mode: string
  trigger: string
  mailType: string
  found: number
  processed: number
  sent: number
  caseCount: number
  hasAtAll: boolean
  status: string
  errorCode: string
}

export interface ZaloLogsResponse {
  ok: boolean
  items: ZaloLogItem[]
  total: number
  page: number
  pageSize: number
  error?: string
}

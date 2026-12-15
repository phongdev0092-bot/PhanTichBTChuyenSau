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
    insideV5Enabled?: boolean
    socSrEnabled?: boolean
    maxAgeMinutes?: number
    customRulesCount?: number
    activeCustomRulesCount?: number
    directToMailEnabled?: boolean
    directToMailGroupName?: string
    directToEmails?: string[]
    directIncludeCc?: boolean
    directSubjectKeywords?: string[]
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
  ruleName?: string
  targetGroupName?: string
  date: string
  msg: string
  styles: ZaloTextStyle[]
  mentions: ZaloMention[]
  urgency: number
  hasAtAll: boolean
  caseCount: number
  imageDataUrl?: string
}

export interface ZaloSampleItem extends ZaloPreviewItem {
  id: string
  label: string
}

export interface ZaloMentionTarget {
  uid: string
  displayName: string
}

export interface ZaloCustomRule {
  id: string
  name: string
  enabled: boolean
  subjectContains: string
  bodyContains: string
  groupId: string
  groupName: string
  mentionMode: 'none' | 'all' | 'uids'
  mentionUids: ZaloMentionTarget[]
  urgency: 0 | 1 | 2
  template: string
}

export interface ZaloRulesConfig {
  insideV5Enabled: boolean
  subjectPrefix: string
  subjectPatterns: string[]
  socSrEnabled: boolean
  socSrPrefix: string
  socSrMinCount: number
  assigneeKeywords: string[]
  maxAgeMinutes: number
  customRules: ZaloCustomRule[]
}

export interface DirectToMailConfig {
  enabled: boolean
  toEmails: string[]
  includeCc: boolean
  subjectKeywords: string[]
  excludeFromEmails?: string[]
  skipAnswered?: boolean
  autoAckOnReply?: boolean
  sendAsImage: boolean
  ackTrackingEnabled?: boolean
  ackDigestIntervalMinutes?: number
  ackUserName?: string
  ackUserIds?: string[]
  groupId: string
  groupName: string
  excludeSubjectPrefixes: string[]
  maxBodyChars: number
  maxAgeMinutes: number
}

export interface DirectMailAckItem {
  id: string
  dateKey: string
  roleTag: string
  sender: string
  subject: string
  sentAt: string
  sentTime: string
  acked: boolean
  ackedAt: string | null
  ackedTime: string
  ackedByName: string
  ackedIcon: string
  ackSource?: string
}

export interface DirectMailAckSummary {
  dateKey: string
  dateLabel: string
  timeLabel: string
  groupName: string
  ackUserName: string
  total: number
  ackedCount: number
  unackedCount: number
  ackedItems: DirectMailAckItem[]
  unackedItems: DirectMailAckItem[]
  lastDigestAt: string | null
}

export interface DirectMailAckSummaryResponse {
  ok: boolean
  summary?: DirectMailAckSummary
  listenerActive?: boolean
  imageDataUrl?: string
  error?: string
}

export interface DirectMailAckDigestResponse {
  ok: boolean
  dryRun?: boolean
  skipped?: boolean
  reason?: string
  sent?: number
  summary?: DirectMailAckSummary
  caption?: string
  imageDataUrl?: string
  error?: string
}

export interface DirectToMailConfigResponse {
  ok: boolean
  config?: DirectToMailConfig
  liveSendAllowed?: boolean
  samplePreview?: ZaloPreviewItem
  error?: string
}

export interface DirectToMailScanResponse {
  ok: boolean
  busy?: boolean
  dryRun?: boolean
  found?: number
  processed?: number
  sent?: number
  limited?: boolean
  targetGroupId?: string
  targetGroupName?: string
  previews?: ZaloPreviewItem[]
  error?: string
}

export interface ZaloQuickSendPayload {
  title: string
  body: string
  groupId?: string
  mentionMode: 'none' | 'all' | 'uids'
  mentionUids?: ZaloMentionTarget[]
  urgency: 0 | 1 | 2
  confirm_send: boolean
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

export interface ZaloLogDetailItem extends ZaloPreviewItem {
  sent: boolean
  sentAt: string | null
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
  zaloSendStatus?: 'sent' | 'no_mail' | 'dry_run' | 'fallback_dry_run' | 'busy' | 'error'
  zaloSentAt?: string | null
  targetGroupName?: string
  errorCode: string
  details?: ZaloLogDetailItem[]
}

export interface ZaloLogsResponse {
  ok: boolean
  items: ZaloLogItem[]
  total: number
  page: number
  pageSize: number
  error?: string
}

export interface TonAlertConfig {
  branch: string
  partners: string[]
  blocks: string[]
  only_group_members: boolean
  group_id: string
  group_name: string
  fallback_zalo_id: string
  fallback_zalo_name: string
  th1_enabled: boolean
  th1_warn_minutes: number
  th2_enabled: boolean
  th3_enabled: boolean
  th4_enabled: boolean
  th4_bt_hours: number
  th4_tk_hours: number
  th4_send_as_image: boolean
  th4_send_on_first_update: boolean
  th4_interval_enabled: boolean
  th4_interval_minutes: number
  th4_daily_enabled: boolean
  th4_daily_times: string[]
  th4_daily_time: string
  th5_enabled: boolean
  th5_bt_hours: number
  th5_tk_hours: number
  th5_daily_times: string[]
  th5_auto_pull_before_send: boolean
  sla_minutes: number
  sla_warn_remaining_minutes: number
  overdue_repeat_minutes: number
  stale_data_minutes: number
  max_cases_per_message: number
  auto_on_import: boolean
  schedule_enabled: boolean
  schedule_interval_minutes: number
  dry_run_mode: boolean
}

export interface TonAlertStatusResponse {
  ok: boolean
  error?: string
  liveSendAllowed?: boolean
  config?: TonAlertConfig
  dedupTrackedCount?: number
  schedulerAlive?: boolean
  last_run_at?: string | null
  last_trigger?: string
  last_mode?: string
  last_sent?: number
  last_alertable?: number
  last_error?: string
  next_schedule_at?: string | null
  th4State?: {
    first_update_sent_date?: string
    first_update_sent_at?: string
    daily_slot_sent_key?: string
    daily_slot_sent_at?: string
    daily_slots_sent_today?: string[]
    last_interval_sent_at?: string
  }
  th4_last_run_at?: string | null
  th4_last_trigger?: string
  th4_last_sent?: number
  th4_last_error?: string
  th4_next_daily_at?: string | null
  th4_next_run_at?: string | null
  th4_next_run_reason?: string
}

export interface TonBranchOption {
  name: string
  count: number
  latestUpdatedAt: string | null
  ageMinutes: number | null
  isStale: boolean
}

export interface TonNamedCountOption {
  name: string
  count: number
}

export interface TonOptionsResponse {
  ok: boolean
  error?: string
  selectedBranch?: string
  legacyEmptyBranchCount?: number
  branches?: TonBranchOption[]
  partners?: TonNamedCountOption[]
  blocks?: TonNamedCountOption[]
}

export interface TonGroupMembersResponse {
  ok: boolean
  error?: string
  groupId?: string
  groupName?: string
  updatedAt?: string | null
  syncedLive?: boolean
  syncError?: string
  members?: ZaloMemberItem[]
  sheetAccountsCount?: number
  fallbackUid?: string
  fallbackName?: string
  liveSendAllowed?: boolean
}

export interface TonClassifiedCase {
  so_hd: string
  chi_nhanh: string
  doi_tac: string
  block: string
  nhan_su: string
  ten_day_du: string
  staff_display_name?: string
  is_unassigned?: boolean
  ngay_hen_xanh: string
  mui_hen_xanh: string
  ngay_hen_do: string
  mui_hen_do: string
  tg_tao: string
  nguon_tao: string
  do_uu_tien: string
  kh_giuc: string
  ton_gio: string
  case_key: string
  case_type: 'TH1' | 'TH2' | 'TH3' | 'IGNORED'
  stage: 'overdue' | 'warn' | 'on_time' | 'upcoming' | 'ignored'
  status_label: string
  deadline_iso: string | null
  deadline_display: string
  remaining_minutes: number | null
  overdue_minutes: number | null
  age_minutes: number | null
  alert_eligible: boolean
  is_th4b_merged: boolean
  should_send: boolean
  dedup_reason: string
  mention?: {
    uid: string
    displayName: string
    matchedInGroup: boolean
    isFallback: boolean
    isUnassigned?: boolean
    matchTier: number
    matchSource?: string
    staffDisplayName?: string
  }
}

export interface TonTh4Case {
  case_key: string
  case_type: 'TH4'
  ticket_kind: 'BT' | 'TK'
  ticket_label: string
  so_hd: string
  ten_kh?: string
  doi_tac: string
  doi_truong?: string
  block: string
  loai_gd?: string
  nhan_su: string
  staff_display_name?: string
  is_unassigned?: boolean
  tg_tao: string
  ton_hours: number
  has_note: boolean
  note_label: string
  note_status?: string
  status_label: string
  stage: 'overdue'
  mention?: TonClassifiedCase['mention']
}

export interface TonTh4ImagePreview {
  imageDataUrl: string
  width: number
  height: number
  bytes: number
  caption: string
  mentions: Array<{ pos: number; uid: string; len: number }>
  pagesCount: number
  caseCount: number
}

export interface TonTh4Summary {
  total: number
  bt_over_24h: number
  tk_over_72h: number
  bt_hours: number
  tk_hours: number
  staff_count: number
  messages_count: number
  send_as_image?: boolean
}

export interface TonTh4Result {
  summary: TonTh4Summary
  meta: {
    branch: string
    targetGroupId: string
    targetGroupName: string
    latestUpdatedAt: string | null
  }
  cases: TonTh4Case[]
  messages: (ZaloPreviewItem & { caseType?: string; caseKeys?: string[] })[]
  imagePreview?: TonTh4ImagePreview | null
}

export interface TonPreviewSummary {
  th1: { total: number; overdue: number; warn: number; upcoming: number; due: number }
  th2: { total: number; overdue: number; warn: number; on_time: number; due: number }
  th3: { total: number; overdue: number; warn: number; on_time: number; due: number }
  th4?: TonTh4Summary
  ignored: number
  totalInBranch: number
  afterScopeFilter: number
  excludedByScope: number
  excludedByGroupMembers: number
  totalDueCases: number
  totalMessages: number
}

export interface TonPreviewMeta {
  branch: string
  evaluatedAt: string
  latestUpdatedAt: string | null
  dataAgeMinutes: number | null
  isStale: boolean
  targetGroupId: string
  targetGroupName: string
  groupMembersCount: number
  sheetAccountsCount?: number
  selectedBlocksCount?: number
  onlyGroupMembersWarning: boolean
}

export interface TonPreviewResponse {
  ok: boolean
  error?: string
  liveSendAllowed?: boolean
  config?: TonAlertConfig
  meta?: TonPreviewMeta
  summary?: TonPreviewSummary
  cases?: TonClassifiedCase[]
  messages?: (ZaloPreviewItem & { caseType?: string; caseKeys?: string[] })[]
  th4?: TonTh4Result
}

export interface TonSendResponse extends TonPreviewResponse {
  dryRun?: boolean
  sent?: number
  limited?: boolean
  sentAt?: string | null
  partialError?: string | null
  skipped?: string
  message?: string
}

export interface TonTh4SendResponse {
  ok: boolean
  error?: string
  dryRun?: boolean
  sent?: number
  sendMode?: 'image' | 'text'
  sentAt?: string | null
  skipped?: string
  message?: string
  th4?: TonTh4Result
  th4State?: TonAlertStatusResponse['th4State']
}

// ── BC TỒN REALTIME (ẢNH DASHBOARD LỊCH TRỰC -> ZALO + @ALL) ──
export interface BcRealtimeConfig {
  enabled: boolean
  branch: string
  doi_truong: string[]
  blocks: string[]
  group_id: string
  group_name: string
  tag_all: boolean
  include_off_staff: boolean
  custom_note: string
}

export interface BcRealtimeStatusResponse {
  ok: boolean
  error?: string
  liveSendAllowed?: boolean
  config?: BcRealtimeConfig
  last_sent_at?: string | null
  last_trigger?: string
  last_status?: string
  last_group_name?: string
  last_error?: string
  last_updated_at?: string
}

export interface BcRealtimeOptionsResponse {
  ok: boolean
  error?: string
  branch?: string
  branches?: string[]
  teamLeads?: string[]
  blocks?: string[]
  blocksByLead?: Record<string, string[]>
  defaultGroupName?: string
  generatedAt?: string
}

export interface BcRealtimePreviewResponse {
  ok: boolean
  error?: string
  liveSendAllowed?: boolean
  imageDataUrl?: string
  width?: number
  height?: number
  bytes?: number
  caption?: string
  hasAtAll?: boolean
  updatedAt?: string
  date0?: string
  branch?: string
  scopeLabel?: string
  blockLabel?: string
  summary?: {
    ca1Total: number
    activeTotal: number
    tonTkTotal: number
    tonBtTotal: number
    tonTotal: number
    offTotal: number
    blockCount: number
  }
  config?: BcRealtimeConfig
}

export interface BcRealtimeSendResponse {
  ok: boolean
  error?: string
  sent?: number
  sentAt?: string | null
  groupId?: string
  groupName?: string
  hasAtAll?: boolean
  updatedAt?: string
  width?: number
  height?: number
  bytes?: number
  caption?: string
}

export type BcKpisDatePreset =
  | 'month_to_yesterday'
  | 'month_to_today'
  | 'yesterday'
  | 'today'
  | 'last_7_days'
  | 'custom'

export interface BcKpisConfig {
  team_leads: string[]
  date_preset: BcKpisDatePreset
  start_date: string
  end_date: string
  group_id: string
  group_name: string
  tag_all: boolean
  include_cskh: boolean
  include_employee_table: boolean
  custom_note: string
  schedule_enabled: boolean
  interval_enabled: boolean
  interval_minutes: number
  daily_enabled: boolean
  daily_times: string[]
}

export interface BcKpisStatusResponse {
  ok: boolean
  error?: string
  liveSendAllowed?: boolean
  config?: BcKpisConfig
  configPersisted?: boolean
  schedulerAlive?: boolean
  resolvedStartDate?: string
  resolvedEndDate?: string
  resolvedPeriodLabel?: string
  last_sent_at?: string | null
  last_trigger?: string
  last_status?: string
  last_group_name?: string
  last_error?: string
  last_period?: string
  next_run_at?: string | null
  next_run_reason?: string
}

export interface BcKpisOptionsResponse {
  ok: boolean
  error?: string
  teamLeads?: string[]
  lastSyncTime?: string
  counts?: { hr?: number; tk?: number; bt?: number; cll30n?: number }
  defaultGroupName?: string
  defaultRange?: {
    startDate: string
    endDate: string
    label: string
  }
}

export interface BcKpisPreviewResponse {
  ok: boolean
  error?: string
  liveSendAllowed?: boolean
  imageDataUrl?: string
  width?: number
  height?: number
  bytes?: number
  caption?: string
  hasAtAll?: boolean
  startDate?: string
  endDate?: string
  periodLabel?: string
  scopeLabel?: string
  lastSyncTime?: string
  summary?: {
    totalEmployees: number
    totalDungHenPct: number
    dungHenStatus: string
    tkVolume: number
    btVolume: number
    cll30nPct: number
  }
  config?: BcKpisConfig
}

export interface BcKpisSendResponse {
  ok: boolean
  error?: string
  sent?: number
  sentAt?: string | null
  groupId?: string
  groupName?: string
  hasAtAll?: boolean
  periodLabel?: string
  lastSyncTime?: string
  width?: number
  height?: number
  bytes?: number
  caption?: string
  config?: BcKpisConfig
}

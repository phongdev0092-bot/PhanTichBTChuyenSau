import type {
  BcKpisConfig,
  BcKpisOptionsResponse,
  BcKpisPreviewResponse,
  BcKpisSendResponse,
  BcKpisStatusResponse,
  BcRealtimeConfig,
  BcRealtimeOptionsResponse,
  BcRealtimePreviewResponse,
  BcRealtimeSendResponse,
  BcRealtimeStatusResponse,
  TonAlertConfig,
  TonAlertStatusResponse,
  TonGroupMembersResponse,
  TonOptionsResponse,
  TonPreviewResponse,
  TonSendResponse,
  TonTh4SendResponse,
  ZaloCurrentGroupResponse,
  ZaloGroupItem,
  ZaloKtvMapResponse,
  ZaloLogsResponse,
  ZaloMatcherTestResponse,
  ZaloQrStatusResponse,
  ZaloQuickSendPayload,
  ZaloRulesConfig,
  ZaloSampleItem,
  ZaloScanResponse,
  ZaloStatusResponse,
  DirectToMailConfig,
  DirectToMailConfigResponse,
  DirectToMailScanResponse,
} from './types'

const BASE = '/api/mail/zalo'

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  })
  const data = (await res.json().catch(() => ({}))) as T & { ok?: boolean; error?: string }
  if (!res.ok) {
    return {
      ...data,
      ok: false,
      error: data?.error || `HTTP ${res.status}`,
    } as T
  }
  return data
}

export const zaloAlertApi = {
  getStatus: () => requestJson<ZaloStatusResponse>(`${BASE}/status`),

  getSamples: () =>
    requestJson<{ ok: boolean; samples?: ZaloSampleItem[]; error?: string }>(`${BASE}/samples`),

  getRules: () =>
    requestJson<{ ok: boolean; rules?: ZaloRulesConfig; error?: string }>(`${BASE}/rules`),

  saveRules: (patch: Partial<ZaloRulesConfig>) =>
    requestJson<{ ok: boolean; rules?: ZaloRulesConfig; error?: string }>(`${BASE}/rules`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  sendQuick: (payload: ZaloQuickSendPayload) =>
    requestJson<{ ok: boolean; sent?: number; groupId?: string; error?: string }>(`${BASE}/send-quick`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  runDryRun: (opts?: { ignoreSentCache?: boolean; maxAgeMinutes?: number }) =>
    requestJson<ZaloScanResponse>(`${BASE}/scan/dry-run`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }),

  runLive: (confirmSentIdsRecovery = false) =>
    requestJson<ZaloScanResponse>(`${BASE}/scan/live`, {
      method: 'POST',
      body: JSON.stringify({
        confirm_live: true,
        confirm_sent_ids_recovery: confirmSentIdsRecovery,
      }),
    }),

  toggleSchedule: (enabled: boolean) =>
    requestJson<{ ok: boolean; scheduleEnabled?: boolean; nextScanAt?: string | null; error?: string }>(
      `${BASE}/schedule/toggle`,
      {
        method: 'POST',
        body: JSON.stringify({ enabled }),
      }
    ),

  startQr: () =>
    requestJson<{ ok: boolean; started?: boolean; state?: string; error?: string }>(`${BASE}/qr/start`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getQrStatus: () => requestJson<ZaloQrStatusResponse>(`${BASE}/qr/status`),

  disconnect: () =>
    requestJson<{ ok: boolean; disconnected?: boolean; error?: string }>(`${BASE}/disconnect`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getGroups: () =>
    requestJson<{ ok: boolean; groups?: ZaloGroupItem[]; error?: string }>(`${BASE}/groups`),

  getCurrentGroup: () => requestJson<ZaloCurrentGroupResponse>(`${BASE}/groups/current`),

  selectGroup: (groupId: string, groupName: string) =>
    requestJson<{ ok: boolean; groupId?: string; groupName?: string; error?: string }>(
      `${BASE}/groups/select`,
      {
        method: 'POST',
        body: JSON.stringify({ groupId, groupName }),
      }
    ),

  syncMembers: () =>
    requestJson<{ ok: boolean; total?: number; error?: string }>(`${BASE}/sync/members`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  syncSheet: () =>
    requestJson<{ ok: boolean; total?: number; error?: string }>(`${BASE}/sync/sheet`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getKtvMap: () => requestJson<ZaloKtvMapResponse>(`${BASE}/ktv-map`),

  saveKtvMap: (manualMap: Record<string, string>) =>
    requestJson<{ ok: boolean; total?: number; error?: string }>(`${BASE}/ktv-map`, {
      method: 'PUT',
      body: JSON.stringify({ manualMap }),
    }),

  testMatcher: (ktvName: string) =>
    requestJson<ZaloMatcherTestResponse>(`${BASE}/matcher/test`, {
      method: 'POST',
      body: JSON.stringify({ ktvName }),
    }),

  getLogs: (params: { date?: string; page?: number; pageSize?: number }) => {
    const qs = new URLSearchParams()
    if (params.date) qs.set('date', params.date)
    qs.set('page', String(params.page ?? 1))
    qs.set('pageSize', String(params.pageSize ?? 20))
    return requestJson<ZaloLogsResponse>(`${BASE}/logs?${qs.toString()}`)
  },

  // Nhắc Mail To (To: phuongnam.phongnh5@fpt.net -> Nhắc Mail To PhongNH5)
  getDirectToConfig: () =>
    requestJson<DirectToMailConfigResponse>(`${BASE}/direct-to/config`, {
      cache: 'no-store',
    }),

  saveDirectToConfig: (patch: Partial<DirectToMailConfig>) =>
    requestJson<DirectToMailConfigResponse>(`${BASE}/direct-to/config`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  scanDirectToMail: (opts: {
    dry_run: boolean
    scan_today?: boolean
    ignore_sent_cache?: boolean
    confirm_send?: boolean
    config?: Partial<DirectToMailConfig>
  }) =>
    requestJson<DirectToMailScanResponse>(`${BASE}/direct-to/scan`, {
      method: 'POST',
      body: JSON.stringify(opts),
    }),

  getDirectToAckSummary: (withImage = false) =>
    requestJson<import('./types').DirectMailAckSummaryResponse>(
      `${BASE}/direct-to/ack-summary${withImage ? '?image=1' : ''}`,
      { cache: 'no-store' }
    ),

  sendDirectToAckDigest: (opts: { dry_run: boolean; confirm_send?: boolean; only_if_has_items?: boolean }) =>
    requestJson<import('./types').DirectMailAckDigestResponse>(`${BASE}/direct-to/ack-digest`, {
      method: 'POST',
      body: JSON.stringify(opts),
    }),

  // Tồn Bảo Trì (MYBAE)
  getTonConfig: () => requestJson<TonAlertStatusResponse>(`${BASE}/ton/config`),

  saveTonConfig: (patch: Partial<TonAlertConfig>) =>
    requestJson<TonAlertStatusResponse>(`${BASE}/ton/config`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  getTonOptions: (branch?: string) => {
    const qs = branch ? `?branch=${encodeURIComponent(branch)}` : ''
    return requestJson<TonOptionsResponse>(`${BASE}/ton/options${qs}`)
  },

  getTonGroupMembers: (groupId?: string, refresh = false) => {
    const qs = new URLSearchParams()
    if (groupId) qs.set('groupId', groupId)
    if (refresh) qs.set('refresh', '1')
    const q = qs.toString()
    return requestJson<TonGroupMembersResponse>(`${BASE}/ton/group-members${q ? `?${q}` : ''}`)
  },

  previewTonAlerts: (opts?: {
    config?: Partial<TonAlertConfig>
    ignore_dedup?: boolean
    refresh_members?: boolean
  }) =>
    requestJson<TonPreviewResponse>(`${BASE}/ton/preview`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }),

  sendTonAlerts: (opts: {
    confirm_send: boolean
    ignore_dedup?: boolean
    config?: Partial<TonAlertConfig>
  }) =>
    requestJson<TonSendResponse>(`${BASE}/ton/send`, {
      method: 'POST',
      body: JSON.stringify(opts),
    }),

  resetTonState: () =>
    requestJson<{ ok: boolean; cleared?: number; error?: string }>(`${BASE}/ton/state/reset`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  sendTonTh4Alerts: (opts: {
    confirm_send?: boolean
    dry_run?: boolean
    config?: Partial<TonAlertConfig>
  }) =>
    requestJson<TonTh4SendResponse>(`${BASE}/ton/th4/send`, {
      method: 'POST',
      body: JSON.stringify(opts),
    }),

  sendTonTh5Alerts: (opts: {
    confirm_send?: boolean
    dry_run?: boolean
    pull_data?: boolean
    config?: Partial<TonAlertConfig>
  }) =>
    requestJson<TonTh4SendResponse>(`${BASE}/ton/th5/send`, {
      method: 'POST',
      body: JSON.stringify(opts),
    }),

  // BC Tồn RealTime (Ảnh Dashboard Lịch Trực -> Zalo + @All)
  getBcRealtimeConfig: () =>
    requestJson<BcRealtimeStatusResponse>(`${BASE}/bc-realtime/config`, {
      cache: 'no-store',
    }),

  saveBcRealtimeConfig: (patch: Partial<BcRealtimeConfig>) =>
    requestJson<BcRealtimeStatusResponse>(`${BASE}/bc-realtime/config`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  getBcRealtimeOptions: (branch?: string, force = false) => {
    const qs = new URLSearchParams()
    if (branch) qs.set('branch', branch)
    if (force) qs.set('force', '1')
    const q = qs.toString()
    return requestJson<BcRealtimeOptionsResponse>(`${BASE}/bc-realtime/options${q ? `?${q}` : ''}`)
  },

  previewBcRealtime: (opts?: {
    config?: Partial<BcRealtimeConfig>
    date?: string
    force?: boolean
  }) =>
    requestJson<BcRealtimePreviewResponse>(`${BASE}/bc-realtime/preview`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }),

  sendBcRealtime: (opts: {
    confirm_send: boolean
    config?: Partial<BcRealtimeConfig>
    date?: string
    force?: boolean
  }) =>
    requestJson<BcRealtimeSendResponse>(`${BASE}/bc-realtime/send`, {
      method: 'POST',
      body: JSON.stringify(opts),
    }),

  // BC KPIs Tổng Quan (Ảnh Dashboard KPIs Tổng Quan -> Zalo + Lịch định kỳ)
  getBcKpisConfig: () =>
    requestJson<BcKpisStatusResponse>(`${BASE}/bc-kpis/config`, {
      cache: 'no-store',
    }),

  saveBcKpisConfig: (patch: Partial<BcKpisConfig>) =>
    requestJson<BcKpisStatusResponse>(`${BASE}/bc-kpis/config`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  getBcKpisOptions: (force = false) =>
    requestJson<BcKpisOptionsResponse>(`${BASE}/bc-kpis/options${force ? '?force=1' : ''}`),

  previewBcKpis: (opts?: {
    config?: Partial<BcKpisConfig>
    force?: boolean
  }) =>
    requestJson<BcKpisPreviewResponse>(`${BASE}/bc-kpis/preview`, {
      method: 'POST',
      body: JSON.stringify(opts ?? {}),
    }),

  sendBcKpis: (opts: {
    confirm_send: boolean
    config?: Partial<BcKpisConfig>
    force?: boolean
  }) =>
    requestJson<BcKpisSendResponse>(`${BASE}/bc-kpis/send`, {
      method: 'POST',
      body: JSON.stringify(opts),
    }),
}

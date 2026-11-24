import type {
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
}

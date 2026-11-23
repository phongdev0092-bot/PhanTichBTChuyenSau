import { clearMobileRequestHistories } from '@/lib/mobileHistoryStorage'
import type {
  BlockScheduleData,
  FullEmployeeProfile,
  ManualBatchRowResult,
  MobileAppMeta,
  MobileTaskType,
  StaffOption,
  SuggestEmployeeItem,
} from './types'

const BASE = '/api/task/mobile-app'

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  })
  const data = (await res.json().catch(() => ({}))) as T & {
    ok?: boolean
    error?: string
    msg?: string
  }
  if (!res.ok) {
    if (res.status === 401) {
      clearMobileRequestHistories()
    }
    throw new Error(data.msg || data.error || `HTTP ${res.status}`)
  }
  return data
}

export const mobileAppApi = {
  getMeta(): Promise<MobileAppMeta> {
    return requestJson<MobileAppMeta>(`${BASE}/meta`)
  },

  getProfile(): Promise<{ ok: boolean; profile?: FullEmployeeProfile; msg?: string }> {
    return requestJson(`${BASE}/profile`)
  },

  updateProfile(
    data: Partial<Pick<FullEmployeeProfile, 'cccd' | 'address' | 'phone' | 'mobisale' | 'area' | 'avatar'>>,
    dryRun: boolean
  ): Promise<{ ok: boolean; dry_run?: boolean; msg?: string; profile?: FullEmployeeProfile }> {
    return requestJson(`${BASE}/profile`, {
      method: 'POST',
      body: JSON.stringify({ data, dry_run: dryRun }),
    })
  },

  getStaffList(): Promise<{ ok: boolean; items: StaffOption[]; msg?: string }> {
    return requestJson(`${BASE}/staff-list`)
  },

  getTapDiem(): Promise<{ ok: boolean; items: string[]; msg?: string }> {
    return requestJson(`${BASE}/tap-diem`)
  },

  submitTask(payload: {
    taskType: MobileTaskType
    dry_run?: boolean
    [key: string]: unknown
  }): Promise<{
    ok: boolean
    dry_run?: boolean
    resumed?: boolean
    id?: string
    taskName?: string
    shd?: string
    status?: string
    note?: string
    pending?: boolean
    msg?: string
    results?: ManualBatchRowResult[]
    succeeded_count?: number
    failed_count?: number
    result?: Record<string, unknown>
    preview?: Record<string, unknown>
  }> {
    return requestJson(`${BASE}/tasks/submit`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  async submitManualBatchRaw(payload: {
    items: Array<{ shd: string; type: string; partner: string; block: string; staff: string }>
    dry_run: boolean
  }): Promise<{
    httpStatus: number
    data: {
      ok: boolean
      dry_run?: boolean
      results?: ManualBatchRowResult[]
      succeeded_count?: number
      failed_count?: number
      msg?: string
      error?: string
    }
  }> {
    const res = await fetch(`${BASE}/tasks/submit`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskType: 'MANUAL', ...payload }),
    })
    if (res.status === 401) {
      clearMobileRequestHistories()
    }
    const data = (await res.json().catch(() => ({}))) as {
      ok: boolean
      dry_run?: boolean
      results?: ManualBatchRowResult[]
      succeeded_count?: number
      failed_count?: number
      msg?: string
      error?: string
    }
    return { httpStatus: res.status, data }
  },

  checkTaskStatus(
    taskType: MobileTaskType,
    id: string
  ): Promise<{ ok: boolean; status?: string; pending?: boolean; note?: string; msg?: string }> {
    return requestJson(`${BASE}/tasks/status`, {
      method: 'POST',
      body: JSON.stringify({ taskType, id }),
    })
  },

  async checkTaskStatusRaw(
    taskType: MobileTaskType,
    id: string
  ): Promise<{
    httpStatus: number
    data: {
      ok?: boolean
      status?: string
      pending?: boolean
      note?: string
      msg?: string
      error?: string
      notFound?: boolean
      expired?: boolean
    }
  }> {
    const res = await fetch(`${BASE}/tasks/status`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskType, id }),
    })
    if (res.status === 401) {
      clearMobileRequestHistories()
    }
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean
      status?: string
      pending?: boolean
      note?: string
      msg?: string
      error?: string
      notFound?: boolean
      expired?: boolean
    }
    return { httpStatus: res.status, data }
  },

  getScheduleSuggestions(): Promise<{ ok: boolean; items: SuggestEmployeeItem[] }> {
    return requestJson(`${BASE}/schedule/suggestions`)
  },

  getBlockSchedule(
    month: number,
    year: number,
    email?: string
  ): Promise<{ ok: boolean; data: BlockScheduleData; source?: string }> {
    const params = new URLSearchParams({
      month: String(month),
      year: String(year),
    })
    if (email) params.set('email', email)
    return requestJson(`${BASE}/schedule/block?${params.toString()}`)
  },

  checkScheduleDay(
    month: number,
    year: number,
    day: number
  ): Promise<{ ok: boolean; data: Record<string, unknown> }> {
    return requestJson(`${BASE}/schedule/check-day`, {
      method: 'POST',
      body: JSON.stringify({ month, year, day }),
    })
  },

  registerScheduleOff(payload: {
    month: number
    year: number
    day: number
    value: string
    note?: string
    dry_run?: boolean
  }): Promise<{ ok: boolean; dry_run?: boolean; msg?: string }> {
    return requestJson(`${BASE}/schedule/register-off`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },
}

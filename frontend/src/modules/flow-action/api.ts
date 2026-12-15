import type {
  AssignedTaskItem,
  FlowNotificationItem,
  FlowStaffItem,
  TaskScope,
} from './types'

const BASE = '/api/flow-action'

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
    throw new Error(data.msg || data.error || `HTTP ${res.status}`)
  }
  return data
}

export const flowActionApi = {
  getStaff(force = false): Promise<{ ok: boolean; items: FlowStaffItem[]; msg?: string }> {
    const qs = force ? '?force=1' : ''
    return requestJson(`${BASE}/staff${qs}`)
  },

  getTasks(
    scope: TaskScope = 'assigned',
    force = false
  ): Promise<{
    ok: boolean
    items: AssignedTaskItem[]
    source?: string
    warning?: string
    msg?: string
  }> {
    const params = new URLSearchParams({ scope })
    if (force) params.set('force', '1')
    return requestJson(`${BASE}/tasks?${params.toString()}`)
  },

  createTask(payload: {
    assigneeEmail: string
    assigneeInside: string
    assigneeName: string
    content: string
    dueAt?: string
  }): Promise<{
    ok: boolean
    msg?: string
    task?: AssignedTaskItem
  }> {
    return requestJson(`${BASE}/tasks`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },

  cancelTask(taskId: string): Promise<{
    ok: boolean
    msg?: string
    task?: AssignedTaskItem
  }> {
    return requestJson(`${BASE}/tasks/cancel`, {
      method: 'POST',
      body: JSON.stringify({ taskId }),
    })
  },

  getNotifications(force = false): Promise<{
    ok: boolean
    items: FlowNotificationItem[]
    unreadCount: number
    source?: string
    msg?: string
  }> {
    const qs = force ? '?force=1' : ''
    return requestJson(`${BASE}/notifications${qs}`)
  },

  markNotificationRead(payload: {
    notifId?: string
    markAll?: boolean
  }): Promise<{ ok: boolean; updated?: number; msg?: string }> {
    return requestJson(`${BASE}/notifications/read`, {
      method: 'POST',
      body: JSON.stringify(payload),
    })
  },
}

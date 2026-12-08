import type { AutoCenterOverviewResponse } from './types'

async function readJson<T>(res: Response, fallbackMsg: string): Promise<T> {
  const text = await res.text()
  let data: unknown
  try {
    data = text ? JSON.parse(text) : {}
  } catch {
    throw new Error(`${fallbackMsg} (HTTP ${res.status})`)
  }
  if (!res.ok) {
    const errObj = data as { error?: string; msg?: string }
    throw new Error(errObj.error || errObj.msg || `${fallbackMsg} (HTTP ${res.status})`)
  }
  return data as T
}

export async function fetchAutoOverview(): Promise<AutoCenterOverviewResponse> {
  const res = await fetch('/api/auto/overview', {
    credentials: 'include',
    cache: 'no-store',
  })
  return readJson<AutoCenterOverviewResponse>(res, 'Không tải được dữ liệu Auto Center')
}

export async function applyRecommendedAutoSchedule(): Promise<AutoCenterOverviewResponse> {
  const res = await fetch('/api/auto/apply-recommended', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  return readJson<AutoCenterOverviewResponse>(res, 'Áp dụng bộ lịch chuẩn thất bại')
}

export async function updateBcTonRealtimeQuickConfig(patch: Record<string, unknown>) {
  const res = await fetch('/api/mail/zalo/bc-realtime/config', {
    method: 'PUT',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  return readJson<{ ok?: boolean; error?: string }>(res, 'Lưu cấu hình BC Tồn RealTime thất bại')
}

export async function sendBcTonRealtimeNow() {
  const res = await fetch('/api/mail/zalo/bc-realtime/send', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ force: true }),
  })
  return readJson<{ ok?: boolean; message?: string; error?: string }>(
    res,
    'Gửi BC Tồn RealTime thất bại'
  )
}

export async function updateBcKpisQuickConfig(patch: Record<string, unknown>) {
  const res = await fetch('/api/mail/zalo/bc-kpis/config', {
    method: 'PUT',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  return readJson<{ ok?: boolean; error?: string }>(res, 'Lưu cấu hình BC KPIs thất bại')
}

export async function sendBcKpisNow() {
  const res = await fetch('/api/mail/zalo/bc-kpis/send', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  return readJson<{ ok?: boolean; message?: string; error?: string }>(
    res,
    'Gửi BC KPIs Tổng Quan thất bại'
  )
}

export async function sendTonTh4Now() {
  const res = await fetch('/api/mail/zalo/ton/th4/send', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({}),
  })
  return readJson<{ ok?: boolean; message?: string; error?: string }>(
    res,
    'Gửi cảnh báo TH4 thất bại'
  )
}

export async function toggleZaloMailSchedule(enabled: boolean) {
  const res = await fetch('/api/mail/zalo/schedule/toggle', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled }),
  })
  return readJson<{ ok?: boolean; error?: string }>(res, 'Cập nhật lịch quét Mail Zalo thất bại')
}

export async function updateBypassAutoConfig(enabled: boolean, intervalMinutes: number) {
  const res = await fetch('/api/bypass/auto/config', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled, interval_minutes: intervalMinutes }),
  })
  return readJson<{ ok?: boolean; success?: boolean; error?: string }>(
    res,
    'Lưu cấu hình Auto Hậu Kiểm Bypass thất bại'
  )
}

export async function updateQuality360AutoConfig(enabled: boolean, runTime: string) {
  const res = await fetch('/api/quality360/auto/config', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled, run_time: runTime }),
  })
  return readJson<{ ok?: boolean; success?: boolean; error?: string }>(
    res,
    'Lưu cấu hình 360 Quality Auto thất bại'
  )
}

import type {
  LichTrucAutoUpdateConfig,
  LichTrucAutoUpdateStatusResponse,
  LichTrucDashboardData,
  LichTrucThresholds,
  TonTkBtDashboardData,
} from './types'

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

export async function fetchLichTrucDashboard(
  date: string,
  branch: string,
  force = false
): Promise<LichTrucDashboardData> {
  const qs = new URLSearchParams()
  if (date) qs.set('date', date)
  if (branch) qs.set('branch', branch)
  if (force) qs.set('force', '1')
  const res = await fetch(`/api/dashboard/lich-truc?${qs.toString()}`, {
    credentials: 'include',
  })
  return readJson<LichTrucDashboardData>(res, 'Không tải được dữ liệu Lịch Trực')
}

export async function saveLichTrucThresholds(
  payload: LichTrucThresholds
): Promise<LichTrucThresholds> {
  const res = await fetch('/api/dashboard/lich-truc/thresholds', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return readJson<LichTrucThresholds>(res, 'Lưu ngưỡng cảnh báo màu thất bại')
}

export async function fetchLichTrucAutoUpdateStatus(): Promise<LichTrucAutoUpdateStatusResponse> {
  const res = await fetch('/api/dashboard/lich-truc/auto-update/status', {
    credentials: 'include',
  })
  return readJson<LichTrucAutoUpdateStatusResponse>(
    res,
    'Không tải được trạng thái Update tự động Lịch Trực'
  )
}

export async function saveLichTrucAutoUpdateConfig(
  patch: Partial<LichTrucAutoUpdateConfig>
): Promise<LichTrucAutoUpdateStatusResponse> {
  const res = await fetch('/api/dashboard/lich-truc/auto-update/config', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  return readJson<LichTrucAutoUpdateStatusResponse>(
    res,
    'Lưu cấu hình Update tự động Lịch Trực thất bại'
  )
}

export async function runLichTrucAutoUpdateNow(payload?: {
  branch?: string
  includeTonBt?: boolean
  includeTonTk?: boolean
}): Promise<LichTrucAutoUpdateStatusResponse> {
  const res = await fetch('/api/dashboard/lich-truc/auto-update/run', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  })
  return readJson<LichTrucAutoUpdateStatusResponse>(
    res,
    'Không thể khởi chạy Update tự động Lịch Trực'
  )
}

export async function cancelLichTrucAutoUpdate(): Promise<LichTrucAutoUpdateStatusResponse> {
  const res = await fetch('/api/dashboard/lich-truc/auto-update/cancel', {
    method: 'POST',
    credentials: 'include',
  })
  return readJson<LichTrucAutoUpdateStatusResponse>(
    res,
    'Không thể dừng tiến trình Update tự động'
  )
}

export async function fetchTonTkBtDashboard(
  branch: string,
  force = false
): Promise<TonTkBtDashboardData> {
  const qs = new URLSearchParams()
  if (branch) qs.set('branch', branch)
  if (force) qs.set('force', '1')
  const res = await fetch(`/api/dashboard/ton-tk-bt?${qs.toString()}`, {
    credentials: 'include',
  })
  return readJson<TonTkBtDashboardData>(res, 'Không tải được dữ liệu Tồn TK - BT')
}

export async function syncTonTkBtDashboard(branch: string): Promise<{
  ok: boolean
  message?: string
  dashboard: TonTkBtDashboardData
}> {
  const res = await fetch('/api/dashboard/ton-tk-bt/sync', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ branch }),
  })
  return readJson<{ ok: boolean; message?: string; dashboard: TonTkBtDashboardData }>(
    res,
    'Đồng bộ Tồn TK - BT thất bại'
  )
}

export function exportRowsToCsv(
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>,
  filename: string
): void {
  const escapeCell = (val: string | number | null | undefined) =>
    `"${String(val ?? '').replace(/"/g, '""')}"`
  const csv = '\uFEFF' + [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join('\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.setAttribute('download', filename)
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

import type {
  KpiAutoImportConfig,
  KpiAutoImportStatusResponse,
  KpiAutoImportTargetResult,
  KpiClpn7nItem,
  KpiEmployeeDetailsResponse,
  KpiImportTarget,
  KpiOptionsResponse,
  KpiReportResponse,
  LichTrucAutoUpdateConfig,
  LichTrucAutoUpdateStatusResponse,
  LichTrucAutoUpdateTargetResult,
  LichTrucDashboardData,
  LichTrucImportTarget,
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
    cache: 'no-store',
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

export async function uploadLichTrucDatasetFile(
  target: LichTrucImportTarget,
  file: File,
  branch: string
): Promise<LichTrucAutoUpdateTargetResult & Partial<LichTrucAutoUpdateStatusResponse>> {
  const form = new FormData()
  form.append('target', target)
  form.append('branch', branch || 'SG01')
  form.append('file', file)
  const res = await fetch('/api/dashboard/lich-truc/auto-update/upload', {
    method: 'POST',
    credentials: 'include',
    body: form,
  })
  return readJson<LichTrucAutoUpdateTargetResult & Partial<LichTrucAutoUpdateStatusResponse>>(
    res,
    'Không nạp được file dữ liệu Lịch Trực'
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

// ── KPIS TỔNG QUAN API ──
export interface KpiReportFilters {
  start_date?: string
  end_date?: string
  team_lead?: string
  region?: string
  partner?: string
  phuong?: string
  block?: string
  search?: string
  force?: boolean
}

function buildKpiQuery(filters: KpiReportFilters): URLSearchParams {
  const qs = new URLSearchParams()
  if (filters.start_date) qs.set('start_date', filters.start_date)
  if (filters.end_date) qs.set('end_date', filters.end_date)
  if (filters.team_lead) qs.set('team_lead', filters.team_lead)
  if (filters.region) qs.set('region', filters.region)
  if (filters.partner) qs.set('partner', filters.partner)
  if (filters.phuong) qs.set('phuong', filters.phuong)
  if (filters.block) qs.set('block', filters.block)
  if (filters.search) qs.set('search', filters.search)
  if (filters.force) qs.set('force', '1')
  return qs
}

export async function fetchKpiOptions(force = false): Promise<KpiOptionsResponse> {
  const qs = force ? '?force=1' : ''
  const res = await fetch(`/api/dashboard/kpis/options${qs}`, { credentials: 'include' })
  return readJson<KpiOptionsResponse>(res, 'Không tải được bộ lọc KPIs Tổng Quan')
}

export async function fetchKpiReport(
  filters: KpiReportFilters,
  signal?: AbortSignal
): Promise<KpiReportResponse> {
  const qs = buildKpiQuery(filters)
  const res = await fetch(`/api/dashboard/kpis/report?${qs.toString()}`, {
    credentials: 'include',
    signal,
  })
  return readJson<KpiReportResponse>(res, 'Không tải được báo cáo KPIs Tổng Quan')
}

export async function fetchKpiEmployeeDetails(
  account: string,
  startDate?: string,
  endDate?: string
): Promise<KpiEmployeeDetailsResponse> {
  const qs = new URLSearchParams()
  if (startDate) qs.set('start_date', startDate)
  if (endDate) qs.set('end_date', endDate)
  const res = await fetch(
    `/api/dashboard/kpis/employee/${encodeURIComponent(account)}?${qs.toString()}`,
    { credentials: 'include' }
  )
  return readJson<KpiEmployeeDetailsResponse>(res, 'Không tải được chi tiết KPI nhân viên')
}

export async function fetchKpiClpn7nTkList(
  startDate?: string,
  endDate?: string,
  teamLead?: string
): Promise<{ ok: boolean; items: KpiClpn7nItem[]; total: number }> {
  const qs = new URLSearchParams()
  if (startDate) qs.set('start_date', startDate)
  if (endDate) qs.set('end_date', endDate)
  if (teamLead) qs.set('team_lead', teamLead)
  const res = await fetch(`/api/dashboard/kpis/clpn7n-tk?${qs.toString()}`, {
    credentials: 'include',
  })
  return readJson<{ ok: boolean; items: KpiClpn7nItem[]; total: number }>(
    res,
    'Không tải được danh sách CLPN 7N TK'
  )
}

export async function refreshKpiDichVu(): Promise<{ ok: boolean; updated_at?: string }> {
  const res = await fetch('/api/dashboard/kpis/dich-vu?force=1', { credentials: 'include' })
  return readJson<{ ok: boolean; updated_at?: string }>(res, 'Không cập nhật được KPI Dịch Vụ')
}

export function getKpiExportUrl(mode: 'all' | 'phuong', filters: KpiReportFilters): string {
  const qs = buildKpiQuery({ ...filters, force: false })
  qs.set('mode', mode)
  return `/api/dashboard/kpis/export?${qs.toString()}`
}

export async function fetchKpiAutoImportStatus(): Promise<KpiAutoImportStatusResponse> {
  const res = await fetch('/api/dashboard/kpis/auto-import/status', {
    credentials: 'include',
    cache: 'no-store',
  })
  return readJson<KpiAutoImportStatusResponse>(res, 'Không lấy được trạng thái Auto Đổ Data KPI')
}

export async function saveKpiAutoImportConfig(
  patch: Partial<KpiAutoImportConfig>
): Promise<KpiAutoImportStatusResponse> {
  const res = await fetch('/api/dashboard/kpis/auto-import/config', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  return readJson<KpiAutoImportStatusResponse>(res, 'Không lưu được cấu hình lịch định kỳ KPI')
}

export async function runKpiAutoImportNow(payload: {
  partner?: string
  includeTk?: boolean
  includeBt?: boolean
  includeCll30n?: boolean
  startDate?: string
  endDate?: string
}): Promise<KpiAutoImportStatusResponse> {
  const res = await fetch('/api/dashboard/kpis/auto-import/run', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  return readJson<KpiAutoImportStatusResponse>(res, 'Không khởi chạy được Auto Đổ Data KPI')
}

export async function cancelKpiAutoImport(): Promise<KpiAutoImportStatusResponse> {
  const res = await fetch('/api/dashboard/kpis/auto-import/cancel', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  })
  return readJson<KpiAutoImportStatusResponse>(res, 'Không dừng được tiến trình Auto Đổ Data KPI')
}

export async function uploadKpiDatasetFile(
  target: KpiImportTarget,
  file: File
): Promise<KpiAutoImportTargetResult> {
  const form = new FormData()
  form.append('target', target)
  form.append('file', file)
  const res = await fetch('/api/dashboard/kpis/auto-import/upload', {
    method: 'POST',
    credentials: 'include',
    body: form,
  })
  return readJson<KpiAutoImportTargetResult>(res, 'Không import được file dữ liệu KPI')
}

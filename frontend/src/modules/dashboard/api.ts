import type {
  HoTroTrienKhaiReportResponse,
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
  LichTrucExportPreviewResponse,
  LichTrucImportTarget,
  LichTrucSyncSheetResponse,
  LichTrucThresholds,
  RealtimeProgressAutoConfig,
  RealtimeProgressReportResponse,
  RealtimeProgressSyncState,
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

export async function fetchLichTrucExportPreview(params: {
  year: number
  month: number
  doiTruong?: string
  branch?: string
  applyDefaultCa1?: 'auto' | '1' | '0'
  force?: boolean
}): Promise<LichTrucExportPreviewResponse> {
  const qs = new URLSearchParams()
  qs.set('year', String(params.year))
  qs.set('month', String(params.month))
  if (params.doiTruong) qs.set('doi_truong', params.doiTruong)
  if (params.branch) qs.set('branch', params.branch)
  if (params.applyDefaultCa1 && params.applyDefaultCa1 !== 'auto') {
    qs.set('apply_default_ca1', params.applyDefaultCa1)
  }
  if (params.force) qs.set('force', '1')
  const res = await fetch(`/api/dashboard/lich-truc/export-preview?${qs.toString()}`, {
    credentials: 'include',
    cache: 'no-store',
  })
  return readJson<LichTrucExportPreviewResponse>(res, 'Không tải được xem trước xuất Lịch Trực')
}

export async function downloadLichTrucExcel(params: {
  year: number
  month: number
  doiTruong?: string
  branch?: string
  applyDefaultCa1?: 'auto' | '1' | '0'
  force?: boolean
}): Promise<string> {
  const qs = new URLSearchParams()
  qs.set('year', String(params.year))
  qs.set('month', String(params.month))
  if (params.doiTruong) qs.set('doi_truong', params.doiTruong)
  if (params.branch) qs.set('branch', params.branch)
  if (params.applyDefaultCa1 && params.applyDefaultCa1 !== 'auto') {
    qs.set('apply_default_ca1', params.applyDefaultCa1)
  }
  if (params.force) qs.set('force', '1')

  const res = await fetch(`/api/dashboard/lich-truc/export?${qs.toString()}`, {
    credentials: 'include',
  })
  if (!res.ok) {
    const text = await res.text()
    let msg = `Xuất Excel Lịch Trực thất bại (HTTP ${res.status})`
    try {
      const parsed = JSON.parse(text) as { error?: string }
      if (parsed?.error) msg = parsed.error
    } catch {
      // ignore
    }
    throw new Error(msg)
  }

  const disp = res.headers.get('Content-Disposition') || ''
  const m = /filename="?([^"]+)"?/i.exec(disp)
  const filename =
    (m && m[1]) ||
    `Lich_Truc_${params.year}_${String(params.month).padStart(2, '0')}.xlsx`

  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
  return filename
}

export async function syncLichTrucDefaultCa1ToSheet(params: {
  year: number
  month: number
  doiTruong?: string
  branch?: string
  applyDefaultCa1?: boolean
}): Promise<LichTrucSyncSheetResponse> {
  const res = await fetch('/api/dashboard/lich-truc/sync-sheet', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      year: params.year,
      month: params.month,
      doiTruong: params.doiTruong || '__ALL__',
      branch: params.branch || 'SG01',
      applyDefaultCa1: params.applyDefaultCa1 ?? true,
    }),
  })
  return readJson<LichTrucSyncSheetResponse>(
    res,
    'Up lịch trực mặc định CA1 lên Google Sheet thất bại'
  )
}

export async function fetchRealtimeProgressReport(params: {
  date?: string
  doiTruong?: string
  search?: string
  branch?: string
  force?: boolean
}): Promise<RealtimeProgressReportResponse> {
  const qs = new URLSearchParams()
  if (params.date) qs.set('date', params.date)
  if (params.doiTruong) qs.set('doi_truong', params.doiTruong)
  if (params.search) qs.set('search', params.search)
  if (params.branch) qs.set('branch', params.branch)
  if (params.force) qs.set('force', '1')
  const res = await fetch(`/api/dashboard/realtime-progress?${qs.toString()}`, {
    credentials: 'include',
    cache: 'no-store',
  })
  return readJson<RealtimeProgressReportResponse>(
    res,
    'Không tải được Báo Cáo Tiến Độ RealTime'
  )
}

export async function fetchRealtimeProgressSyncStatus(): Promise<{
  ok?: boolean
  config?: RealtimeProgressAutoConfig
  state: RealtimeProgressSyncState
}> {
  const res = await fetch('/api/dashboard/realtime-progress/sync/status', {
    credentials: 'include',
    cache: 'no-store',
  })
  return readJson<{
    ok?: boolean
    config?: RealtimeProgressAutoConfig
    state: RealtimeProgressSyncState
  }>(res, 'Không tải được trạng thái Đổ Data RealTime')
}

export async function saveRealtimeProgressAutoConfig(
  patch: Partial<RealtimeProgressAutoConfig>
): Promise<{
  ok?: boolean
  config?: RealtimeProgressAutoConfig
  state: RealtimeProgressSyncState
}> {
  const res = await fetch('/api/dashboard/realtime-progress/sync/config', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  })
  return readJson<{
    ok?: boolean
    config?: RealtimeProgressAutoConfig
    state: RealtimeProgressSyncState
  }>(res, 'Lưu lịch Auto Đổ Data RealTime thất bại')
}

export async function runRealtimeProgressSyncNow(payload?: {
  date?: string
  partner?: string
  includeTk?: boolean
  includeBt?: boolean
}): Promise<{ ok?: boolean; message?: string; state: RealtimeProgressSyncState }> {
  const res = await fetch('/api/dashboard/realtime-progress/sync/run', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload || {}),
  })
  return readJson<{ ok?: boolean; message?: string; state: RealtimeProgressSyncState }>(
    res,
    'Không khởi chạy được Đổ Data Tiến Độ RealTime'
  )
}

export async function cancelRealtimeProgressSync(): Promise<{
  ok?: boolean
  message?: string
  state: RealtimeProgressSyncState
}> {
  const res = await fetch('/api/dashboard/realtime-progress/sync/cancel', {
    method: 'POST',
    credentials: 'include',
  })
  return readJson<{ ok?: boolean; message?: string; state: RealtimeProgressSyncState }>(
    res,
    'Không dừng được tiến trình Đổ Data RealTime'
  )
}

export async function uploadRealtimeProgressFile(
  target: 'tk' | 'bt',
  file: File,
  date?: string
): Promise<{ ok: boolean; count: number; table: string; message?: string }> {
  const form = new FormData()
  form.append('target', target)
  if (date) form.append('date', date)
  form.append('file', file)
  const res = await fetch('/api/dashboard/realtime-progress/upload', {
    method: 'POST',
    credentials: 'include',
    body: form,
  })
  return readJson<{ ok: boolean; count: number; table: string; message?: string }>(
    res,
    'Upload file Tiến Độ RealTime thất bại'
  )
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

export interface HoTroTrienKhaiQueryParams {
  dateFrom?: string
  dateTo?: string
  taskType?: string
  status?: string
  doiTruong?: string
  search?: string
  branch?: string
  force?: boolean
}

function buildHoTroQuery(params: HoTroTrienKhaiQueryParams): string {
  const qs = new URLSearchParams()
  if (params.dateFrom) qs.set('date_from', params.dateFrom)
  if (params.dateTo) qs.set('date_to', params.dateTo)
  if (params.taskType) qs.set('task_type', params.taskType)
  if (params.status) qs.set('status', params.status)
  if (params.doiTruong) qs.set('doi_truong', params.doiTruong)
  if (params.search) qs.set('search', params.search)
  if (params.branch) qs.set('branch', params.branch)
  if (params.force) qs.set('force', '1')
  return qs.toString()
}

export async function fetchHoTroTrienKhaiReport(
  params: HoTroTrienKhaiQueryParams = {}
): Promise<HoTroTrienKhaiReportResponse> {
  const q = buildHoTroQuery(params)
  const res = await fetch(`/api/dashboard/ho-tro-trien-khai${q ? `?${q}` : ''}`, {
    credentials: 'include',
    cache: 'no-store',
  })
  return readJson<HoTroTrienKhaiReportResponse>(res, 'Không tải được Báo Cáo Hỗ Trợ Triển Khai')
}

export async function downloadHoTroTrienKhaiCsv(
  params: HoTroTrienKhaiQueryParams = {}
): Promise<string> {
  const q = buildHoTroQuery(params)
  const res = await fetch(`/api/dashboard/ho-tro-trien-khai/export${q ? `?${q}` : ''}`, {
    credentials: 'include',
  })
  if (!res.ok) {
    const text = await res.text()
    let msg = `Xuất CSV Báo Cáo Hỗ Trợ Triển Khai thất bại (HTTP ${res.status})`
    try {
      const parsed = JSON.parse(text) as { error?: string }
      if (parsed?.error) msg = parsed.error
    } catch {
      // ignore
    }
    throw new Error(msg)
  }
  const disp = res.headers.get('Content-Disposition') || ''
  const m = /filename="?([^"]+)"?/i.exec(disp)
  const filename = (m && m[1]) || 'BaoCao_HoTroTrienKhai.csv'
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1500)
  return filename
}

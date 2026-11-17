import type { NoteHistoryRun } from '@/types/history'
import type { AnalysisResultItem } from '@/types/history'

export type RxLevel = 'bad' | 'warn' | 'ok' | 'none'

/**
 * Hàm dùng chung duy nhất để phân loại màu Rx Power (dBm) khớp chuẩn kỹ thuật backend:
 * - ĐỎ ('bad'): Rx < -23.5 hoặc Rx > -10 (bao gồm 0.0 và <= -1000)
 * - VÀNG ('warn'): -23.5 <= Rx <= -22.5
 * - XANH ('ok'): -22.5 < Rx <= -10
 * - TRUNG TÍNH ('none'): rỗng, '—', hoặc không phải số
 */
export function getRxLevel(val: string | number | null | undefined): RxLevel {
  if (val === null || val === undefined) return 'none'
  const s = String(val).trim()
  if (!s || s === '—') return 'none'
  const num = parseFloat(s)
  if (Number.isNaN(num)) return 'none'
  if (num < -23.5 || num > -10) return 'bad'
  if (num >= -23.5 && num <= -22.5) return 'warn'
  return 'ok'
}

/**
 * Giữ nguyên logic dropCount cũ: số nguyên > 0 là 'drop', còn lại 'ok', rỗng/'—' là 'none'.
 */
export function dropCountLevel(val: string | number | null | undefined): 'drop' | 'ok' | 'none' {
  if (val === null || val === undefined) return 'none'
  const s = String(val).trim()
  if (!s || s === '—') return 'none'
  const num = parseInt(s, 10)
  if (!Number.isNaN(num) && num > 0) return 'drop'
  return 'ok'
}

export function splitPipeTags(text: string | null | undefined): string[] {
  if (!text || text === '—' || text === '') return []
  return String(text)
    .split(/\s*\|\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
}

export interface DoiChieuTag {
  text: string
  variant: 'warn' | 'auto' | 'info'
}

/**
 * Giữ nguyên 100% logic phân loại badge của doiChieuBadge() bản cũ.
 */
export function doiChieuTagItems(text: string | null | undefined): DoiChieuTag[] {
  const items = splitPipeTags(text)
  return items.map((item) => {
    let variant: 'warn' | 'auto' | 'info' = 'info'
    if (
      item.includes('vẫn rớt') ||
      item.includes('Cảnh báo') ||
      item.includes('Chưa đảm bảo') ||
      item.includes('Chưa đạt') ||
      item.includes('thiết bị kém') ||
      item.includes('không đạt')
    ) {
      variant = 'warn'
    } else if (
      item.includes('ổn định') ||
      item.includes('đơn lẻ') ||
      item.includes('bình thường') ||
      item.startsWith('Đạt') ||
      item.includes('Tốt hơn') ||
      item.includes('không ghi nhận')
    ) {
      variant = 'auto'
    }
    return { text: item, variant }
  })
}

/**
 * Xuất CSV kết quả phân tích — giữ nguyên từng byte so với exportResultsArray() bản cũ
 * (BOM \uFEFF, 15 cột đúng thứ tự, escape dấu ").
 */
export function exportResultsArray(arr: AnalysisResultItem[], filename: string): void {
  const headers = [
    'So HD',
    'Nhan Vien',
    'TG Hoan Tat',
    'Xu ly tu dong',
    'Can xu ly',
    'Canh bao',
    'Cong suat thu',
    'So lan rot',
    'Loai modem',
    'Mo hinh mang',
    'Phien ban PM',
    'DNS WAN',
    'Doi chieu rot mang',
    'Doi chieu tap diem',
    'Phan tich Client',
  ]
  const rows = arr.map((r) =>
    [
      r.so_hd,
      r.nhan_vien,
      r.tg_hoan_tat,
      r.xu_ly_loi_tu_dong,
      r.can_xu_ly,
      r.canh_bao,
      r.cong_suat_thu,
      r.so_lan_rot,
      r.loai_modem,
      r.mo_hinh_mang || r.loai_modem || '',
      r.phien_ban_pm,
      r.dns_wan,
      r.doi_chieu_rot_mang,
      r.doi_chieu_tap_diem,
      r.phan_tich_client,
    ].map((c) => `"${String(c || '').replace(/"/g, '""')}"`)
  )
  const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n')
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = filename
  a.click()
}

/**
 * Xuất CSV lịch sử Note — giữ nguyên từng byte so với exportNoteHistoryCSV() bản cũ
 * (BOM \uFEFF, 6 cột đúng thứ tự, escape dấu ").
 */
export function exportNoteHistoryCSV(run: NoteHistoryRun): void {
  const headers = ['STT', 'Thoi Gian', 'So HD', 'Trang Thai', 'Thong Bao', 'Noi Dung Note']
  const rows = (run.results || []).map((r, i) =>
    [
      i + 1,
      r.time || '',
      r.so_hd || '',
      r.status === 'success' ? 'Thành công' : 'Thất bại',
      r.message || '',
      Array.isArray(r.note_parts) ? r.note_parts.join(' | ') : r.note_parts || '',
    ].map((c) => `"${String(c).replace(/"/g, '""')}"`)
  )
  const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n')
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `note_history_${(run.timestamp || '').replace(/[: ]/g, '_')}.csv`
  a.click()
}

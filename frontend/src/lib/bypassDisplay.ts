import type { AppLanguage } from '@/contexts/LanguageContext'

/**
 * Ánh xạ nhãn kết quả Bypass sang tiếng Anh chỉ ở lớp hiển thị.
 * Bản tiếng Việt giữ nguyên chuỗi gốc; mọi so khớp logic vẫn dùng chuỗi gốc.
 */
export function formatBypassStatusLabel(ketQua: string, lang: AppLanguage): string {
  if (lang !== 'en') return ketQua
  const up = (ketQua || '').toUpperCase()
  if (up.includes('KHÔNG ĐẠT') || up.includes('KHONG DAT')) return 'Fail'
  if (up.includes('ĐẠT') || up.includes('DAT')) return 'Pass'
  if (up.includes('MẤT TÍN HIỆU') || up.includes('MAT TIN HIEU')) return 'Signal lost'
  if (up.includes('HẠ TẦNG ĐỐI TÁC') || up.includes('HA TANG DOI TAC')) {
    return 'Partner infrastructure'
  }
  return ketQua
}

const ATTENTION_PHRASE_MAP: Array<[RegExp, string]> = [
  [/Hàn nối \/ xử lý đứt cáp, kiểm tra toàn bộ tuyến cáp quang/gi, 'Splice / repair fiber cut, inspect full fiber route'],
  [/Yêu cầu Swap WF6 Nâng Cao CLDV/gi, 'Require Wi-Fi 6 swap for service quality'],
  [/Cảnh báo đứt cáp\/lỗi cáp/gi, 'Fiber cut / cable fault warning'],
  [/Cảnh báo tập điểm/gi, 'Splitter warning'],
  [/Công suất thu/gi, 'Rx Power'],
  [/trong khoảng/gi, 'within'],
  [/đến/gi, 'to'],
  [/Chưa đảm bảo/gi, 'Unstable'],
  [/Đảm bảo/gi, 'Stable'],
  [/phát hiện (\d+) lần Ra Mạng/gi, 'detected $1 disconnects'],
  [/NN OLT:/gi, 'OLT cause:'],
  [/kiểm tra suy hao/gi, 'check Rx attenuation'],
  [/kiểm tra tập điểm/gi, 'inspect splitter'],
  [/Kiểm tra thiết bị KH báo lỗi có đang chặn không trong bảng "Danh sách bị chặn"/gi, 'Check if the reported customer device is blocked in the "Blocked list" table'],
  [/Kiểm tra nội dung KH báo lỗi có đang chặn không trong bảng "Danh sách bị chặn"/gi, 'Check if the reported issue is blocked in the "Blocked list" table'],
  [/Xem bảng thiết bị đang kết nối/gi, 'Check connected devices table'],
  [/Di dời modem chính/gi, 'Relocate main modem'],
  [/Tư vấn lắp AP/gi, 'Recommend installing an AP'],
  [/Sóng Wifi yếu/gi, 'Weak Wi-Fi signal'],
  [/Suy hao không đạt chuẩn/gi, 'Out-of-spec attenuation'],
]

export function formatAttentionText(raw: string, lang: AppLanguage): string {
  if (lang !== 'en' || !raw || raw === '—') return raw
  let out = raw
  for (const [pattern, replacement] of ATTENTION_PHRASE_MAP) {
    out = out.replace(pattern, replacement)
  }
  return out
}

const RATING_BY_LEVEL_EN: Record<string, string> = {
  tot: 'Excellent',
  dat: 'Meets standard',
  luu_y: 'Needs attention',
  canh_bao: 'High alert',
}

export function formatEmployeeRating(
  level: string,
  rawRating: string,
  lang: AppLanguage
): string {
  if (lang !== 'en') return rawRating
  return RATING_BY_LEVEL_EN[level] || rawRating
}

const CONCLUSION_PHRASE_MAP: Array<[RegExp, string]> = [
  [/Xuất sắc: 100% đạt chuẩn sau phục vụ, 0 cảnh báo/gi, 'Excellent: 100% passed, 0 issues'],
  [/Đạt chuẩn: Tỷ lệ cảnh báo thấp/gi, 'Passed: Low issue rate'],
  [/Cần lưu ý: Tỷ lệ cảnh báo/gi, 'Needs attention: Issue rate'],
  [/Cảnh báo cao:/gi, 'High alert:'],
  [/HĐ vi phạm/gi, 'contracts with issues'],
  [/(\d+)\s*lỗi\)/gi, '$1 issues)'],
  [/Chủ yếu:/gi, 'Main:'],
  [/Không có lỗi/gi, 'No issues'],
  [/Sóng Wifi yếu/gi, 'Weak Wi-Fi'],
  [/Suy hao cao/gi, 'High attenuation'],
  [/Rớt kết nối/gi, 'Disconnects'],
  [/Chưa tắt mở modem/gi, 'Modem not rebooted'],
  [/\((\d+)\s*HĐ\)/gi, '($1 contracts)'],
  [/Cần chấn chỉnh & tái đào tạo/gi, 'Coaching & retraining needed'],
]

export function formatEmployeeConclusion(raw: string, lang: AppLanguage): string {
  if (lang !== 'en' || !raw) return raw
  let out = raw
  for (const [pattern, replacement] of CONCLUSION_PHRASE_MAP) {
    out = out.replace(pattern, replacement)
  }
  return out
}

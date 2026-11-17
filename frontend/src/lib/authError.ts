import type { AppLanguage } from '@/contexts/LanguageContext'

const KNOWN_HTTP_STATUSES = new Set([400, 401, 409, 429, 503])

/**
 * Khi tiếng Anh được bật, ánh xạ các mã lỗi HTTP cố định (400/401/409/429/503)
 * sang thông báo tiếng Anh theo mã trạng thái (không so khớp nội dung chuỗi server).
 * Khi tiếng Việt, giữ nguyên thông báo trả về từ backend.
 */
export function resolveAuthError(
  status: number,
  serverError: string | undefined,
  lang: AppLanguage,
  t: (key: string) => string
): string {
  if (lang === 'en' && KNOWN_HTTP_STATUSES.has(status)) {
    return t(`auth.http${status}`)
  }
  if (serverError) return serverError
  if (KNOWN_HTTP_STATUSES.has(status)) return t(`auth.http${status}`)
  return t('auth.networkError')
}

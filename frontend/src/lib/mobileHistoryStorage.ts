export const MOBILE_REQUESTS_STORAGE_PREFIX = 'nextsu_mobile_requests_'

/**
 * Xóa toàn bộ lịch sử yêu cầu cục bộ của MobileAPP khỏi localStorage
 * khi người dùng đăng xuất hoặc khi phiên hết hạn (HTTP 401).
 */
export function clearMobileRequestHistories(): void {
  if (typeof window === 'undefined') return
  try {
    const keysToRemove: string[] = []
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i)
      if (k && k.startsWith(MOBILE_REQUESTS_STORAGE_PREFIX)) {
        keysToRemove.push(k)
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k)
    }
  } catch {
    // ignore storage errors
  }
}

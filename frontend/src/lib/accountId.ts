/**
 * Sinh mã định danh tài khoản tự động từ email hoặc tên hiển thị,
 * giữ nguyên logic của hàm _deriveAccountId trong templates/index.html.
 */
export function deriveAccountId(
  email: string,
  accName: string,
  existingAccounts: ReadonlyArray<{ id: string }>
): string {
  let base = ''
  if (email && email.includes('@')) {
    const local = email.split('@')[0]
    base = local.includes('.') ? (local.split('.').pop() || '') : local
  } else if (email) {
    base = email
  } else if (accName) {
    base = accName
  }

  base =
    base.toLowerCase().replace(/[^a-z0-9_]/g, '') ||
    `acc${Date.now().toString().slice(-4)}`

  let candidate = base
  let n = 2
  while (existingAccounts.some((a) => a.id === candidate)) {
    candidate = `${base}_${n++}`
  }
  return candidate
}

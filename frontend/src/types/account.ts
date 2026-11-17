export type OtpMethod = 'auto' | 'manual'

export type LoginStatusValue = 'idle' | 'pending' | 'waiting_otp' | 'ok' | 'error'

export interface AccountItem {
  id: string
  name?: string
  email?: string
  email_password?: string
  inside_account?: string
  inside_password?: string
  use_inside_otp?: boolean
  totp_secret?: string
  is_default?: boolean
}

export interface AccountsListResponse {
  success: boolean
  accounts?: AccountItem[]
  active_id?: string
  message?: string
  error?: string
}

export interface AccountSavePayload {
  id: string
  name: string
  email: string
  email_password: string
  inside_account: string
  inside_password: string
  use_inside_otp: false
  totp_secret: ''
  is_default: true
}

export interface AccountSaveResponse {
  success: boolean
  accounts?: AccountItem[]
  saved_id?: string
  message?: string
  error?: string
}

export interface LoginRequestPayload {
  mode: 'custom'
  otp_method: OtpMethod
  email: string
  email_password: string
  inside_account: string
  inside_password: string
  use_inside_otp: false
  totp_secret: ''
  force_relogin: true
}

export interface LoginStatusResponse {
  status: LoginStatusValue
  mode?: string
  message?: string
}

export interface BasicApiResponse {
  success: boolean
  message?: string
  error?: string
  accounts?: AccountItem[]
}

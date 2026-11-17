export interface AppUser {
  email: string
  name: string
  branch: string
  role: string
}

export interface AuthMeResponse {
  authenticated: boolean
  user: AppUser | null
}

export interface AuthCheckEmailResponse {
  success: boolean
  status?: 'needs_password'
  error?: string
}

export interface AuthLoginResponse {
  success: boolean
  user?: AppUser
  token?: string
  error?: string
}

export interface AuthBasicResponse {
  success: boolean
  message?: string
  error?: string
}

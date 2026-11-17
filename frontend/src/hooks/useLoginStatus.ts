import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type {
  BasicApiResponse,
  LoginStatusResponse,
  LoginStatusValue,
} from '@/types/account'

const POLL_INTERVAL_MS = 2500

export function useLoginStatus() {
  const [status, setStatus] = useState<LoginStatusValue>('idle')
  const [loginMode, setLoginMode] = useState<'custom' | 'default'>('default')
  const [loginLabel, setLoginLabel] = useState('Chưa đăng nhập')
  const [pendingServerMessage, setPendingServerMessage] = useState('')
  const [statusMessage, setStatusMessage] = useState('')
  const [manualOtpOpen, setManualOtpOpen] = useState(false)

  const prevStatusRef = useRef<LoginStatusValue | ''>('')
  const mountedRef = useRef(true)
  const abortRef = useRef<AbortController | null>(null)

  const applyLoginStatus = useCallback((d: LoginStatusResponse) => {
    const modeKind: 'custom' | 'default' = d.mode === 'custom' ? 'custom' : 'default'
    const modeLabel = modeKind === 'custom' ? 'Tùy chọn' : 'Mặc định'
    setStatus(d.status)
    setLoginMode(modeKind)
    setStatusMessage(d.message || '')
    setPendingServerMessage(d.status === 'pending' && d.message ? d.message : '')

    if (d.status === 'ok') {
      setLoginLabel(`Đã đăng nhập (${modeLabel})`)
      setManualOtpOpen(false)
    } else if (d.status === 'waiting_otp') {
      setLoginLabel('Chờ mã OTP...')
      setManualOtpOpen(true)
    } else if (d.status === 'pending') {
      const shortMsg = d.message
        ? d.message.length > 28
          ? `${d.message.slice(0, 28)}...`
          : d.message
        : 'Đang đăng nhập...'
      setLoginLabel(shortMsg)
    } else if (d.status === 'error') {
      setLoginLabel('Đăng nhập thất bại')
      if (prevStatusRef.current !== 'error' && d.message) {
        toast.error(d.message)
      }
    } else if (d.status === 'idle') {
      setLoginLabel('Chưa đăng nhập')
    }

    prevStatusRef.current = d.status
  }, [])

  const pollOnce = useCallback(async () => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    try {
      const r = await fetch('/api/login_status', { signal: controller.signal })
      if (!r.ok) return
      const d: LoginStatusResponse = await r.json()
      if (!mountedRef.current) return
      applyLoginStatus(d)
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return
    }
  }, [applyLoginStatus])

  useEffect(() => {
    mountedRef.current = true
    void pollOnce()
    const timer = window.setInterval(() => {
      void pollOnce()
    }, POLL_INTERVAL_MS)

    return () => {
      mountedRef.current = false
      window.clearInterval(timer)
      abortRef.current?.abort()
    }
  }, [pollOnce])

  const setPendingConnecting = useCallback(() => {
    setStatus('pending')
    setLoginLabel('Đang kết nối đăng nhập...')
  }, [])

  const setLoginErrorBadge = useCallback((label = 'Đăng nhập thất bại') => {
    setStatus('error')
    setLoginLabel(label)
  }, [])

  const setIdleBadge = useCallback(() => {
    setStatus('idle')
    setLoginLabel('Chưa đăng nhập')
    setStatusMessage('')
  }, [])

  const submitManualOtp = useCallback(async (otpRaw: string) => {
    const otp = otpRaw.trim()
    if (!otp || otp.length !== 6 || !/^\d{6}$/.test(otp)) {
      toast.warning('Vui lòng nhập đúng 6 chữ số OTP!')
      return { success: false, invalidFormat: true, error: 'Vui lòng nhập đúng 6 chữ số OTP!' }
    }

    try {
      const r = await fetch('/api/login/submit_otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ otp }),
      })
      const d: BasicApiResponse = await r.json()
      if (d.success) {
        toast.success('✅ Đăng nhập hệ thống MYBAE thành công!')
        setManualOtpOpen(false)
        setStatus('ok')
        setLoginLabel('Đã đăng nhập')
        return { success: true }
      }
      const errMsg = d.error || 'Mã OTP không đúng'
      toast.error(d.error || 'Mã OTP không hợp lệ')
      return { success: false, error: errMsg }
    } catch {
      return { success: false, error: 'Lỗi kết nối khi gửi OTP' }
    }
  }, [])

  const resetLoginDriver = useCallback(async () => {
    toast.info('Đang dọn dẹp trình duyệt và reset phiên...')
    try {
      const r = await fetch('/api/login/reset', { method: 'POST' })
      const d: BasicApiResponse = await r.json()
      toast.success(d.message || 'Đã giải phóng trình duyệt')
      setIdleBadge()
      setManualOtpOpen(false)
      return true
    } catch {
      toast.error('Lỗi kết nối khi reset trình duyệt')
      return false
    }
  }, [setIdleBadge])

  return {
    loginStatus: status,
    loginMode,
    isLoggedIn: status === 'ok',
    isLoggingIn: status === 'pending' || status === 'waiting_otp',
    loginLabel,
    pendingServerMessage,
    statusMessage,
    manualOtpOpen,
    setManualOtpOpen,
    setPendingConnecting,
    setLoginErrorBadge,
    setIdleBadge,
    submitManualOtp,
    resetLoginDriver,
    refreshLoginStatus: pollOnce,
  }
}

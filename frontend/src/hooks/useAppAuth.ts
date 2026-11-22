import { useCallback, useEffect, useRef, useState } from 'react'
import { clearMobileRequestHistories } from '@/lib/mobileHistoryStorage'
import type { AppUser, AuthMeResponse } from '@/types/auth'

export function useAppAuth() {
  const [user, setUser] = useState<AppUser | null>(null)
  const [checking, setChecking] = useState(true)
  const mountedRef = useRef(true)

  const checkMe = useCallback(async (signal?: AbortSignal) => {
    try {
      const r = await fetch('/api/auth/me', {
        credentials: 'include',
        signal,
      })
      if (!mountedRef.current) return
      if (r.ok) {
        const d: AuthMeResponse = await r.json()
        if (!mountedRef.current) return
        if (d.authenticated && d.user) {
          setUser(d.user)
        } else {
          clearMobileRequestHistories()
          setUser(null)
        }
      } else {
        if (r.status === 401) {
          clearMobileRequestHistories()
        }
        setUser(null)
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') return
      if (mountedRef.current) setUser(null)
    } finally {
      if (mountedRef.current) setChecking(false)
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    const controller = new AbortController()
    void checkMe(controller.signal)
    return () => {
      mountedRef.current = false
      controller.abort()
    }
  }, [checkMe])

  const logout = useCallback(async () => {
    try {
      await fetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'include',
      })
    } finally {
      clearMobileRequestHistories()
      if (mountedRef.current) {
        setUser(null)
      }
    }
  }, [])

  return {
    user,
    checking,
    setUser,
    logout,
    refreshMe: checkMe,
  }
}

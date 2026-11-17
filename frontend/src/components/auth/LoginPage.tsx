import React, { useEffect, useState } from 'react'
import { Activity, Bot, Languages, Moon, Sparkles, Sun, Workflow } from 'lucide-react'
import nextsuLogo from '@/assets/nextsu-logo.jpg'
import { useLanguage } from '@/contexts/LanguageContext'
import { resolveAuthError } from '@/lib/authError'
import { cn } from '@/lib/utils'
import { EmailStep } from './EmailStep'
import { PasswordStep } from './PasswordStep'
import { SetupPasswordDialog } from './SetupPasswordDialog'
import type {
  AppUser,
  AuthBasicResponse,
  AuthCheckEmailResponse,
  AuthLoginResponse,
} from '@/types/auth'

interface LoginPageProps {
  onLoginSuccess: (user: AppUser) => void
}

export const LoginPage: React.FC<LoginPageProps> = ({ onLoginSuccess }) => {
  const { lang, setLang, t } = useLanguage()
  const [step, setStep] = useState<'email' | 'password'>('email')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [remember, setRemember] = useState(false)
  const [loading, setLoading] = useState(false)
  const [requestingOtp, setRequestingOtp] = useState(false)
  const [error, setError] = useState('')
  const [shakeKey, setShakeKey] = useState(0)
  const [setupOpen, setSetupOpen] = useState(false)
  const [fptLogoError, setFptLogoError] = useState(false)
  const [nextsuLogoError, setNextsuLogoError] = useState(false)
  const [successAnim, setSuccessAnim] = useState(false)

  const [darkMode, setDarkMode] = useState(() => {
    try {
      return localStorage.getItem('mybae_theme') === 'dark'
    } catch {
      return false
    }
  })

  useEffect(() => {
    const root = document.documentElement
    if (darkMode) root.classList.add('dark')
    else root.classList.remove('dark')
    try {
      localStorage.setItem('mybae_theme', darkMode ? 'dark' : 'light')
    } catch {
      // ignore storage errors
    }
  }, [darkMode])

  const completeLogin = (user: AppUser) => {
    setPassword('')
    setSuccessAnim(true)
    window.setTimeout(() => {
      onLoginSuccess(user)
    }, 260)
  }

  const handleCheckEmail = async () => {
    const clean = email.trim().toLowerCase()
    if (!clean) {
      setError(t('auth.emailRequired'))
      return
    }
    if (!/^[^\s@]+@(fpt\.net|fpt\.com)$/i.test(clean)) {
      setError(t('auth.invalidCompanyEmail'))
      return
    }
    setEmail(clean)
    setLoading(true)
    setError('')
    try {
      const r = await fetch('/api/auth/check_email', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: clean }),
      })
      const d: AuthCheckEmailResponse = await r.json()
      if (r.ok && d.success) {
        setStep('password')
      } else {
        setError(resolveAuthError(r.status, d.error, lang, t))
      }
    } catch {
      setError(t('auth.networkError'))
    } finally {
      setLoading(false)
    }
  }

  const handleLogin = async () => {
    if (!password) {
      setError(t('auth.passwordRequired'))
      setShakeKey((k) => k + 1)
      return
    }
    setLoading(true)
    setError('')
    try {
      const r = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, remember }),
      })
      const d: AuthLoginResponse = await r.json()
      if (r.ok && d.success && d.user) {
        completeLogin(d.user)
      } else {
        setError(resolveAuthError(r.status, d.error, lang, t))
        setShakeKey((k) => k + 1)
      }
    } catch {
      setError(t('auth.networkError'))
      setShakeKey((k) => k + 1)
    } finally {
      setLoading(false)
    }
  }

  const sendOtpRequest = async (): Promise<boolean> => {
    try {
      const r = await fetch('/api/auth/request_otp', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      })
      const d: AuthBasicResponse = await r.json()
      if (!r.ok) {
        setError(resolveAuthError(r.status, d.error, lang, t))
        return false
      }
      return true
    } catch {
      setError(t('auth.networkError'))
      return false
    }
  }

  const handleOpenSetup = async () => {
    if (requestingOtp) return
    setRequestingOtp(true)
    setError('')
    const ok = await sendOtpRequest()
    setRequestingOtp(false)
    if (ok) {
      setSetupOpen(true)
    }
  }

  return (
    <div className="relative min-h-screen overflow-hidden bg-slate-50 font-sans text-foreground dark:bg-slate-950">
      {/* Nền AI-style: gradient + lưới nơ-ron SVG mờ + chấm sáng chuyển động chậm */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-gradient-to-br from-blue-600/15 via-indigo-500/10 to-teal-400/15 dark:from-blue-900/45 dark:via-indigo-950/60 dark:to-teal-900/35"
      />
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 h-full w-full opacity-35 dark:opacity-25"
      >
        <defs>
          <pattern
            id="ai-neural-grid"
            width="48"
            height="48"
            patternUnits="userSpaceOnUse"
          >
            <circle cx="2" cy="2" r="1.2" fill="currentColor" className="text-primary/50" />
            <path
              d="M 48 0 L 0 0 0 48"
              fill="none"
              stroke="currentColor"
              strokeWidth="0.5"
              className="text-primary/15"
            />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#ai-neural-grid)" />
      </svg>

      {/* Chấm sáng chuyển động chậm (tắt khi prefers-reduced-motion) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -left-24 -top-24 h-80 w-80 rounded-full bg-primary/20 blur-3xl animate-pulse motion-reduce:animate-none"
      />
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -bottom-24 -right-24 h-96 w-96 rounded-full bg-teal-500/20 blur-3xl animate-pulse motion-reduce:animate-none"
      />

      {/* Nút đổi Ngôn ngữ + Light / Dark */}
      <div className="relative z-10 flex items-center justify-end gap-2 px-5 pt-4">
        <div
          role="group"
          aria-label={t('header.languageLabel')}
          title={t('header.languageLabel')}
          className="inline-flex h-9 items-center rounded-xl border border-border/80 bg-card/70 p-0.5 backdrop-blur-md"
        >
          <Languages className="ml-1.5 mr-1 hidden h-3.5 w-3.5 text-muted-foreground sm:block" />
          {(['vi', 'en'] as const).map((code) => {
            const active = lang === code
            return (
              <button
                key={code}
                type="button"
                onClick={() => setLang(code)}
                aria-pressed={active}
                className={cn(
                  'rounded-lg px-2 py-1 text-[11px] font-extrabold uppercase transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                  active
                    ? 'bg-card text-primary shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {code.toUpperCase()}
              </button>
            )
          })}
        </div>

        <button
          type="button"
          onClick={() => setDarkMode((d) => !d)}
          aria-label={t('header.toggleTheme')}
          title={darkMode ? t('header.toLightMode') : t('header.toDarkMode')}
          className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-border/80 bg-card/70 text-muted-foreground backdrop-blur-md hover:bg-card hover:text-foreground transition-colors"
        >
          {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </button>
      </div>

      {/* Layout 2 cột desktop, 1 cột mobile */}
      <main className="relative z-10 mx-auto flex min-h-[calc(100vh-56px)] max-w-6xl items-center justify-center px-4 py-8 sm:px-6">
        <div className="grid w-full grid-cols-1 items-center gap-10 lg:grid-cols-12">
          {/* Cột trái: Khu thương hiệu (ẩn trên mobile theo yêu cầu 1 cột) */}
          <section className="hidden lg:col-span-7 lg:flex lg:flex-col lg:gap-6 lg:pr-6">
            <div className="flex flex-wrap items-center gap-4">
              {!fptLogoError ? (
                <img
                  src="https://management.mypt.vn/images/FPT_Telecom_logo.svg"
                  alt="FPT Telecom"
                  onError={() => setFptLogoError(true)}
                  className="h-11 w-auto object-contain"
                />
              ) : (
                <div className="inline-flex h-10 items-center gap-2 rounded-xl border border-primary/25 bg-primary/10 px-3.5 text-sm font-extrabold tracking-wide text-primary">
                  <Sparkles className="h-4 w-4" />
                  <span>FPT Telecom</span>
                </div>
              )}

              <span aria-hidden="true" className="h-7 w-px bg-border" />

              {!nextsuLogoError ? (
                <img
                  src={nextsuLogo}
                  alt="Caption Nextsu AI"
                  onError={() => setNextsuLogoError(true)}
                  className="h-11 w-auto rounded-xl bg-white/95 px-2 py-1 object-contain shadow-xs ring-1 ring-border/60"
                />
              ) : (
                <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-2.5 py-1 text-[11px] font-bold text-primary">
                  <Bot className="h-3.5 w-3.5" />
                  MYBAE • NextSu Caption
                </span>
              )}
            </div>

            <div className="space-y-3">
              <h1 className="text-3xl font-extrabold leading-tight tracking-tight text-foreground xl:text-4xl">
                {t('auth.brandTitle')}
              </h1>
              <p className="max-w-xl text-base font-medium text-muted-foreground">
                {t('auth.brandTagline')}
              </p>
            </div>

            <ul className="grid max-w-lg gap-3.5 pt-2">
              {[
                {
                  icon: Sparkles,
                  title: t('auth.feature1Title'),
                  desc: t('auth.feature1Desc'),
                },
                {
                  icon: Workflow,
                  title: t('auth.feature2Title'),
                  desc: t('auth.feature2Desc'),
                },
                {
                  icon: Activity,
                  title: t('auth.feature3Title'),
                  desc: t('auth.feature3Desc'),
                },
              ].map((item) => {
                const Icon = item.icon
                return (
                  <li
                    key={item.title}
                    className="flex items-start gap-3.5 rounded-2xl border border-border/60 bg-card/55 p-3.5 backdrop-blur-md"
                  >
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/12 text-primary">
                      <Icon className="h-4.5 w-4.5" />
                    </div>
                    <div>
                      <div className="text-sm font-bold text-foreground">
                        {item.title}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {item.desc}
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>

          {/* Cột phải: Thẻ đăng nhập kính mờ bo 20px */}
          <section className="mx-auto w-full max-w-[420px] lg:col-span-5">
            <div
              style={{ '--animate-duration': '380ms' } as React.CSSProperties}
              className={`rounded-[20px] border border-white/40 bg-card/80 p-6 shadow-2xl shadow-slate-900/10 backdrop-blur-xl dark:border-slate-700/60 dark:bg-card/85 sm:p-8 animate__animated ${
                successAnim ? 'animate__bounceIn' : 'animate__fadeInUp'
              }`}
            >
              {/* Brand header gọn cho mobile */}
              <div className="mb-5 flex items-center gap-2.5 lg:hidden">
                {!fptLogoError ? (
                  <img
                    src="https://management.mypt.vn/images/FPT_Telecom_logo.svg"
                    alt="FPT Telecom"
                    onError={() => setFptLogoError(true)}
                    className="h-7 w-auto object-contain"
                  />
                ) : (
                  <div className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-primary/10 px-2 text-xs font-extrabold text-primary">
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>FPT Telecom</span>
                  </div>
                )}
                {!nextsuLogoError && (
                  <img
                    src={nextsuLogo}
                    alt="Caption Nextsu AI"
                    onError={() => setNextsuLogoError(true)}
                    className="h-7 w-auto rounded-md bg-white px-1.5 py-0.5 object-contain ring-1 ring-border/60"
                  />
                )}
              </div>

              {step === 'email' ? (
                <EmailStep
                  email={email}
                  onEmailChange={(v) => {
                    setEmail(v)
                    if (error) setError('')
                  }}
                  loading={loading}
                  error={error}
                  onSubmit={() => void handleCheckEmail()}
                />
              ) : (
                <PasswordStep
                  email={email}
                  password={password}
                  onPasswordChange={(v) => {
                    setPassword(v)
                    if (error) setError('')
                  }}
                  remember={remember}
                  onRememberChange={setRemember}
                  loading={loading}
                  requestingOtp={requestingOtp}
                  error={error}
                  shakeKey={shakeKey}
                  onBackToEmail={() => {
                    setStep('email')
                    setPassword('')
                    setError('')
                  }}
                  onRequestOtp={() => void handleOpenSetup()}
                  onSubmit={() => void handleLogin()}
                />
              )}
            </div>
          </section>
        </div>
      </main>

      <SetupPasswordDialog
        open={setupOpen}
        onOpenChange={setSetupOpen}
        email={email}
        remember={remember}
        onResendOtp={sendOtpRequest}
        onSuccess={completeLogin}
      />
    </div>
  )
}

import React, { useCallback, useEffect, useRef, useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import {
  AlertCircle,
  Eye,
  EyeOff,
  Info,
  KeyRound,
  Loader2,
  Lock,
  RotateCcw,
  Save,
  Star,
  Trash2,
  UserCog,
  UserPlus,
  X,
} from 'lucide-react'
import { toast } from 'sonner'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { deriveAccountId } from '@/lib/accountId'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'
import type {
  AccountItem,
  AccountSavePayload,
  AccountSaveResponse,
  AccountsListResponse,
  BasicApiResponse,
  LoginRequestPayload,
  OtpMethod,
} from '@/types/account'

type ConfigTab = 'general' | 'mypt' | 'inside'

interface AccountConfigModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  isLoggingIn?: boolean
  onLoginStarted: () => void
  onLoginFailed: (label?: string) => void
  onResetDriver: () => Promise<boolean>
}

export const AccountConfigModal: React.FC<AccountConfigModalProps> = ({
  open,
  onOpenChange,
  isLoggingIn = false,
  onLoginStarted,
  onLoginFailed,
  onResetDriver,
}) => {
  const { t } = useLanguage()
  // Danh sách & lựa chọn tài khoản
  const [accounts, setAccounts] = useState<AccountItem[]>([])
  const [activeAccountId, setActiveAccountId] = useState('')
  const [loadingAccounts, setLoadingAccounts] = useState(false)

  // State cục bộ của form (không đưa lên Context hay localStorage)
  const [cfgAccountName, setCfgAccountName] = useState('')
  const [cfgAccountId, setCfgAccountId] = useState('')
  const [otpMethod, setOtpMethod] = useState<OtpMethod>('auto')
  const [cfgEmail, setCfgEmail] = useState('')
  const [cfgEmailPassword, setCfgEmailPassword] = useState('')
  const [cfgSameAsMypt, setCfgSameAsMypt] = useState(true)
  const [cfgInsideAccount, setCfgInsideAccount] = useState('')
  const [cfgInsidePassword, setCfgInsidePassword] = useState('')

  // State thuần UI
  const [activeTab, setActiveTab] = useState<ConfigTab>('general')
  const [showEmailPwd, setShowEmailPwd] = useState(false)
  const [showInsidePwd, setShowInsidePwd] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [saving, setSaving] = useState(false)
  const [settingDefault, setSettingDefault] = useState(false)
  const [submittingLogin, setSubmittingLogin] = useState(false)
  const [resetting, setResetting] = useState(false)
  const [addPromptOpen, setAddPromptOpen] = useState(false)
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const emailInputRef = useRef<HTMLInputElement | null>(null)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const fillAccountForm = useCallback((accId: string, list: AccountItem[]) => {
    const acc: Partial<AccountItem> = list.find((a) => a.id === accId) || {}
    const email = acc.email || ''
    const emailPass = acc.email_password || ''
    const insideAcc = acc.inside_account || ''
    const insidePass = acc.inside_password || ''

    setCfgAccountId(acc.id || '')
    setCfgAccountName(acc.name || '')
    setCfgEmail(email)
    setCfgEmailPassword(emailPass)
    setCfgInsideAccount(insideAcc)
    setCfgInsidePassword(insidePass)

    const emailUser = email.includes('@')
      ? email.split('@')[0].toLowerCase()
      : email.toLowerCase()
    const isSeparate =
      Boolean(
        insideAcc &&
          insideAcc.toLowerCase() !== email.toLowerCase() &&
          insideAcc.toLowerCase() !== emailUser
      ) || Boolean(insidePass && insidePass !== emailPass)
    setCfgSameAsMypt(!isSeparate)
    setShowEmailPwd(false)
    setShowInsidePwd(false)
  }, [])

  const loadAccountsList = useCallback(
    async (signal?: AbortSignal) => {
      setLoadingAccounts(true)
      setErrorMsg('')
      try {
        const r = await fetch('/api/accounts', { signal })
        const d: AccountsListResponse = await r.json()
        if (!mountedRef.current) return
        if (d.success && d.accounts) {
          const nextActive =
            d.active_id || (d.accounts[0] ? d.accounts[0].id : '')
          setAccounts(d.accounts)
          setActiveAccountId(nextActive)
          fillAccountForm(nextActive, d.accounts)
        } else if (!d.success) {
          setErrorMsg(d.message || d.error || t('accountConfig.errLoadList'))
        }
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') return
        if (mountedRef.current) {
          setErrorMsg(t('accountConfig.errLoadConn'))
        }
      } finally {
        if (mountedRef.current) setLoadingAccounts(false)
      }
    },
    [fillAccountForm, t]
  )

  useEffect(() => {
    if (!open) {
      setErrorMsg('')
      setShowEmailPwd(false)
      setShowInsidePwd(false)
      return
    }
    setActiveTab('general')
    const controller = new AbortController()
    void loadAccountsList(controller.signal)
    return () => controller.abort()
  }, [open, loadAccountsList])

  const onAccountSelected = (nextId: string) => {
    setActiveAccountId(nextId)
    setErrorMsg('')
    fillAccountForm(nextId, accounts)
  }

  const addNewAccountPrompt = () => {
    setActiveAccountId('')
    setCfgAccountId('')
    setCfgAccountName('')
    setCfgEmail('')
    setCfgEmailPassword('')
    setCfgInsideAccount('')
    setCfgInsidePassword('')
    setCfgSameAsMypt(true)
    setErrorMsg('')
    setShowEmailPwd(false)
    setShowInsidePwd(false)
    setActiveTab('mypt')
    toast.info(t('accountConfig.addNewToast'))
    window.setTimeout(() => {
      emailInputRef.current?.focus()
    }, 60)
  }

  const saveCurrentAccountCredentials = async (): Promise<{
    ok: boolean
    savedId: string
  }> => {
    const email = cfgEmail.trim()
    const emailPass = cfgEmailPassword.trim()
    if (!email) {
      const msg = t('accountConfig.errEnterEmail')
      setErrorMsg(msg)
      toast.error(msg)
      return { ok: false, savedId: activeAccountId }
    }

    let accId = cfgAccountId.trim()
    let accName = cfgAccountName.trim()
    if (!accId) {
      accId = deriveAccountId(email, accName, accounts)
    }
    if (!accName) {
      accName = email.split('@')[0]
    }

    let insideAcc = cfgSameAsMypt ? '' : cfgInsideAccount.trim()
    let insidePass = cfgSameAsMypt ? '' : cfgInsidePassword.trim()
    if (!insideAcc) {
      insideAcc = email.includes('@') ? email.split('@')[0] : email
    }
    if (!insidePass && emailPass) {
      insidePass = emailPass
    }

    const payload: AccountSavePayload = {
      id: accId,
      name: accName,
      email,
      email_password: emailPass,
      inside_account: insideAcc,
      inside_password: insidePass,
      use_inside_otp: false,
      totp_secret: '',
      is_default: true,
    }

    setSaving(true)
    setErrorMsg('')
    try {
      const r = await fetch('/api/accounts/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const d: AccountSaveResponse = await r.json()
      if (d.success) {
        toast.success(d.message || t('accountConfig.saveOkToast'))
        const nextAccounts = d.accounts || []
        const nextId = d.saved_id || accId
        setAccounts(nextAccounts)
        setActiveAccountId(nextId)
        fillAccountForm(nextId, nextAccounts)
        return { ok: true, savedId: nextId }
      }
      const errText = d.message || d.error || t('accountConfig.errSave')
      setErrorMsg(errText)
      toast.error(`${t('common.error')}: ${errText}`)
      return { ok: false, savedId: activeAccountId }
    } catch {
      const msg = t('accountConfig.errSaveConn')
      setErrorMsg(msg)
      toast.error(msg)
      return { ok: false, savedId: activeAccountId }
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  const setActiveAccountCurrent = async () => {
    if (!activeAccountId) return
    setSettingDefault(true)
    setErrorMsg('')
    try {
      const r = await fetch('/api/accounts/active', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: activeAccountId }),
      })
      const d: BasicApiResponse = await r.json()
      if (d.success) {
        toast.success(
          t('accountConfig.setDefaultOkToast', { id: activeAccountId })
        )
        await loadAccountsList()
      } else {
        const errText = d.message || d.error || t('accountConfig.errSetDefault')
        setErrorMsg(errText)
        toast.error(`${t('common.error')}: ${errText}`)
      }
    } catch {
      const msg = t('accountConfig.errConn')
      setErrorMsg(msg)
      toast.error(msg)
    } finally {
      if (mountedRef.current) setSettingDefault(false)
    }
  }

  const confirmDeleteAccount = async () => {
    if (!activeAccountId) return
    setDeleting(true)
    setErrorMsg('')
    try {
      const r = await fetch('/api/accounts/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: activeAccountId }),
      })
      const d: BasicApiResponse = await r.json()
      if (d.success) {
        toast.success(t('accountConfig.deleteOkToast', { id: activeAccountId }))
        const nextAccounts = d.accounts || []
        const nextId = nextAccounts[0] ? nextAccounts[0].id : ''
        setAccounts(nextAccounts)
        setActiveAccountId(nextId)
        fillAccountForm(nextId, nextAccounts)
        setDeleteDialogOpen(false)
      } else {
        const errText = d.message || d.error || t('accountConfig.errDelete')
        setErrorMsg(errText)
        toast.error(t('accountConfig.errDeletePrefix', { err: errText }))
      }
    } catch {
      const msg = t('accountConfig.errConn')
      setErrorMsg(msg)
      toast.error(msg)
    } finally {
      if (mountedRef.current) setDeleting(false)
    }
  }

  const saveAndDoLogin = async () => {
    const { ok: savedOk, savedId } = await saveCurrentAccountCredentials()
    if (!savedOk) return

    const email = cfgEmail.trim()
    const emailPass = cfgEmailPassword.trim()
    let insideAcc = cfgSameAsMypt ? '' : cfgInsideAccount.trim()
    let insidePass = cfgSameAsMypt ? '' : cfgInsidePassword.trim()
    if (!insideAcc && email) {
      insideAcc = email.includes('@') ? email.split('@')[0] : email
    }
    if (!insidePass && emailPass) {
      insidePass = emailPass
    }

    if (!email) {
      const msg = t('accountConfig.errEnterEmail')
      setErrorMsg(msg)
      toast.error(msg)
      return
    }
    if (otpMethod === 'auto' && !emailPass) {
      const msg = t('accountConfig.errOtpAutoPwd')
      setErrorMsg(msg)
      toast.error(msg)
      return
    }
    if (!emailPass && !insidePass) {
      const msg = t('accountConfig.errEnterPwdLogin')
      setErrorMsg(msg)
      toast.error(msg)
      return
    }

    const payload: LoginRequestPayload = {
      mode: 'custom',
      otp_method: otpMethod,
      email,
      email_password: emailPass,
      inside_account: insideAcc,
      inside_password: insidePass,
      use_inside_otp: false,
      totp_secret: '',
      force_relogin: true,
    }

    setSubmittingLogin(true)
    onOpenChange(false)
    onLoginStarted()

    try {
      const r = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const d: BasicApiResponse = await r.json()
      if (d.success) {
        toast.info(t('accountConfig.loginStartedToast', { id: savedId }))
      } else {
        toast.error(t('accountConfig.errLoginPrefix', { err: d.message || d.error || '' }))
        onLoginFailed(t('accountConfig.loginFailedLabel'))
      }
    } catch {
      toast.error(t('accountConfig.errServerConn'))
      onLoginFailed(t('accountConfig.networkErrLabel'))
    } finally {
      if (mountedRef.current) setSubmittingLogin(false)
    }
  }

  const handleResetDriver = async () => {
    setResetting(true)
    const ok = await onResetDriver()
    if (mountedRef.current) {
      setResetting(false)
      if (ok) onOpenChange(false)
    }
  }

  // Giá trị hiển thị cho 2 chip tóm tắt (đọc trực tiếp từ form, không state mới)
  const selectedAccount = accounts.find((a) => a.id === activeAccountId)
  const avatarText = (
    cfgAccountName.trim() ||
    cfgEmail.trim() ||
    activeAccountId ||
    '?'
  )
    .charAt(0)
    .toUpperCase()
  const myptSummaryText = cfgEmail.trim() || t('accountConfig.myptNotEntered')
  const insideSummaryText =
    cfgSameAsMypt || !cfgInsideAccount.trim()
      ? cfgEmail.trim()
        ? `${cfgEmail.trim()} ${t('accountConfig.sharedIamSuffix')}`
        : t('accountConfig.sharedMyptAbove')
      : cfgInsideAccount.trim()

  // Chấm trạng thái tab (chỉ hiển thị, không validate hay chặn submit)
  const generalFilled = Boolean(cfgAccountName.trim() || cfgAccountId.trim())
  const myptFilled =
    Boolean(cfgEmail.trim()) &&
    (otpMethod === 'manual' || Boolean(cfgEmailPassword.trim()))
  const insideFilled = cfgSameAsMypt
    ? Boolean(cfgEmail.trim())
    : Boolean(cfgInsideAccount.trim() && cfgInsidePassword.trim())

  const busy = saving || submittingLogin || resetting || deleting || isLoggingIn

  return (
    <>
      <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs" />
          <DialogPrimitive.Content
            aria-describedby="account-config-desc"
            className={cn(
              'fixed z-50 flex flex-col focus:outline-none',
              // Mobile: full-screen sheet
              'inset-0 h-[100dvh] w-full',
              // Desktop/tablet: centered dialog ~640px
              'sm:inset-auto sm:left-1/2 sm:top-1/2 sm:h-auto sm:max-h-[90vh] sm:w-[94vw] sm:max-w-[640px] sm:-translate-x-1/2 sm:-translate-y-1/2'
            )}
          >
            <div className="flex h-full max-h-[100dvh] flex-col overflow-hidden border-0 border-border bg-card text-foreground shadow-2xl sm:max-h-[90vh] sm:rounded-2xl sm:border animate__animated animate__fadeInUp animate__faster">
            {/* Header cố định */}
            <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-5 py-4">
              <div className="flex items-center gap-3 min-w-0">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground shadow-xs">
                  <UserCog className="h-5 w-5" />
                </div>
                <div className="min-w-0">
                  <DialogPrimitive.Title className="truncate text-base font-extrabold tracking-tight text-foreground">
                    {t('accountConfig.title')}
                  </DialogPrimitive.Title>
                  <DialogPrimitive.Description
                    id="account-config-desc"
                    className="truncate text-xs text-muted-foreground"
                  >
                    {t('accountConfig.subtitle')}
                  </DialogPrimitive.Description>
                </div>
              </div>
              <DialogPrimitive.Close asChild>
                <button
                  type="button"
                  aria-label={t('accountConfig.closeDialogAria')}
                  className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <X className="h-4 w-4" />
                </button>
              </DialogPrimitive.Close>
            </div>

            {/* Phần thân cuộn */}
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
              {/* Alert lỗi trong modal */}
              {errorMsg && (
                <div
                  role="alert"
                  className="flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50/90 px-3.5 py-2.5 text-xs font-medium text-red-700 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-300"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span className="break-words">{errorMsg}</span>
                </div>
              )}

              {/* Section 1: Chọn Tài Khoản Định Danh */}
              <section className="space-y-3 pb-4 border-b border-border">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h3 className="text-[13px] font-bold text-foreground">
                    {t('accountConfig.sectionSelectAccount')}
                  </h3>
                  {selectedAccount?.is_default ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-[11px] font-bold text-primary">
                      <Star className="h-3 w-3 fill-current" />
                      {t('accountConfig.defaultAutoBadge')}
                    </span>
                  ) : (
                    activeAccountId && (
                      <button
                        type="button"
                        onClick={() => void setActiveAccountCurrent()}
                        disabled={settingDefault || loadingAccounts}
                        title={t('accountConfig.setDefaultBtn')}
                        className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-0.5 text-[11px] font-semibold text-primary hover:bg-muted disabled:opacity-50 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                      >
                        <Star className="h-3 w-3" />
                        <span>{t('accountConfig.setDefaultBtn')}</span>
                      </button>
                    )
                  )}
                </div>

                {loadingAccounts ? (
                  <div className="space-y-2.5">
                    <div className="h-10 w-full animate-pulse rounded-xl bg-muted" />
                    <div className="flex gap-2">
                      <div className="h-6 w-44 animate-pulse rounded-full bg-muted" />
                      <div className="h-6 w-44 animate-pulse rounded-full bg-muted" />
                    </div>
                  </div>
                ) : (
                  <>
                    {/* Một hàng: Select có avatar + nhóm nút icon + Lưu Mật Khẩu */}
                    <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
                      <div className="relative flex min-w-0 flex-1 items-center">
                        <span
                          aria-hidden="true"
                          className="pointer-events-none absolute left-2.5 flex h-6 w-6 items-center justify-center rounded-full bg-primary/15 text-[11px] font-extrabold text-primary"
                        >
                          {avatarText}
                        </span>
                        <select
                          aria-label={t('accountConfig.selectAccountAria')}
                          value={activeAccountId}
                          onChange={(e) => onAccountSelected(e.target.value)}
                          className="h-10 w-full rounded-xl border border-border bg-background pl-10 pr-3 text-sm font-semibold text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
                        >
                          {!activeAccountId && (
                            <option value="">{t('accountConfig.unsavedNewAccount')}</option>
                          )}
                          {accounts.map((acc) => {
                            const isDef = acc.is_default
                              ? ` ${t('accountConfig.activeOptionTag')}`
                              : ''
                            const mypt = acc.email || acc.id
                            const inside = acc.inside_account || mypt
                            return (
                              <option key={acc.id} value={acc.id}>
                                {`${acc.name || acc.id} — MyPT: ${mypt} | Inside: ${inside}${isDef}`}
                              </option>
                            )
                          })}
                        </select>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => setAddPromptOpen(true)}
                          title={t('accountConfig.addAccountTitle')}
                          aria-label={t('accountConfig.addAccountTitle')}
                          className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border bg-background text-foreground hover:bg-muted transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                        >
                          <UserPlus className="h-4 w-4" />
                        </button>

                        <button
                          type="button"
                          onClick={() => setDeleteDialogOpen(true)}
                          disabled={accounts.length <= 1 || !activeAccountId}
                          title={t('common.delete')}
                          aria-label={t('accountConfig.deleteAccountAria')}
                          className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-red-200 bg-background text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-40 dark:border-red-900/60 dark:text-red-400 dark:hover:bg-red-950/40 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>

                        <button
                          type="button"
                          onClick={() => void saveCurrentAccountCredentials()}
                          disabled={saving || submittingLogin}
                          title={t('accountConfig.savePasswordBtn')}
                          aria-label={t('accountConfig.savePasswordBtn')}
                          className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-primary px-3 text-xs font-bold text-primary-foreground shadow-xs hover:bg-primary/90 disabled:opacity-50 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                        >
                          {saving ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Save className="h-3.5 w-3.5" />
                          )}
                          <span>{t('accountConfig.savePasswordBtn')}</span>
                        </button>
                      </div>
                    </div>

                    {/* 2 chip tóm tắt trung tính (đọc từ form state) */}
                    <div className="flex flex-wrap gap-2">
                      <div className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-muted/60 px-2.5 py-1 text-[11px] text-muted-foreground">
                        <span className="font-bold text-foreground">MyPT:</span>
                        <span className="truncate">{myptSummaryText}</span>
                      </div>
                      <div className="inline-flex max-w-full items-center gap-1.5 rounded-lg border border-border bg-muted/60 px-2.5 py-1 text-[11px] text-muted-foreground">
                        <span className="font-bold text-foreground">Inside:</span>
                        <span className="truncate">{insideSummaryText}</span>
                      </div>
                    </div>
                  </>
                )}
              </section>

              {/* Section 2: Tabs 3 phần (mọi panel luôn mounted) */}
              <section className="space-y-4">
                <div
                  role="tablist"
                  aria-label={t('accountConfig.tabsAria')}
                  className="flex gap-1 border-b border-border"
                >
                  {(
                    [
                      { id: 'general', label: t('accountConfig.tabGeneral'), ok: generalFilled },
                      { id: 'mypt', label: t('accountConfig.tabMypt'), ok: myptFilled },
                      { id: 'inside', label: t('accountConfig.tabInside'), ok: insideFilled },
                    ] as const
                  ).map((tab) => {
                    const selected = activeTab === tab.id
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        onClick={() => setActiveTab(tab.id)}
                        className={cn(
                          'relative inline-flex items-center gap-2 border-b-2 px-3 py-2 text-[13px] font-bold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                          selected
                            ? 'border-primary text-primary'
                            : 'border-transparent text-muted-foreground hover:text-foreground'
                        )}
                      >
                        <span
                          aria-hidden="true"
                          className={cn(
                            'h-1.5 w-1.5 rounded-full',
                            tab.ok ? 'bg-primary' : 'bg-muted-foreground/40'
                          )}
                        />
                        <span>{tab.label}</span>
                      </button>
                    )
                  })}
                </div>

                {/* Tab 1: Thông tin chung */}
                <div
                  role="tabpanel"
                  style={{ '--animate-duration': '200ms' } as React.CSSProperties}
                  className={cn(
                    activeTab === 'general'
                      ? 'block animate__animated animate__fadeIn space-y-4'
                      : 'hidden'
                  )}
                >
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div className="sm:col-span-2 space-y-1.5">
                      <label
                        htmlFor="cfgAccountName"
                        className="block text-[13px] font-semibold text-foreground"
                      >
                        {t('accountConfig.displayNameLabel')}
                      </label>
                      <input
                        id="cfgAccountName"
                        type="text"
                        value={cfgAccountName}
                        onChange={(e) => setCfgAccountName(e.target.value)}
                        placeholder={t('accountConfig.displayNamePlaceholder')}
                        className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label
                        htmlFor="cfgAccountId"
                        className="block text-[13px] font-semibold text-foreground"
                      >
                        {t('accountConfig.accountIdLabel')}
                      </label>
                      <div className="relative flex items-center">
                        <Lock className="pointer-events-none absolute left-3 h-3.5 w-3.5 text-muted-foreground" />
                        <input
                          id="cfgAccountId"
                          type="text"
                          value={cfgAccountId}
                          readOnly
                          placeholder={t('accountConfig.accountIdPlaceholder')}
                          className="h-10 w-full cursor-not-allowed rounded-xl border border-border bg-muted pl-8 pr-3 text-sm font-bold text-muted-foreground outline-none"
                        />
                      </div>
                    </div>
                  </div>
                </div>

                {/* Tab 2: 1. MyPT & IAM (management.mypt.vn) */}
                <div
                  role="tabpanel"
                  style={{ '--animate-duration': '200ms' } as React.CSSProperties}
                  className={cn(
                    activeTab === 'mypt'
                      ? 'block animate__animated animate__fadeIn space-y-4'
                      : 'hidden'
                  )}
                >
                  <div className="space-y-2">
                    <div className="text-[13px] font-semibold text-foreground">
                      {t('accountConfig.otpMethodLabel')}
                    </div>
                    {/* Segmented control 2 lựa chọn */}
                    <div
                      role="radiogroup"
                      aria-label={t('accountConfig.otpMethodLabel')}
                      className="grid grid-cols-1 gap-1 rounded-xl border border-border bg-muted p-1 sm:grid-cols-2"
                    >
                      {(
                        [
                          {
                            value: 'auto',
                            label: t('accountConfig.otpAutoLabel'),
                          },
                          {
                            value: 'manual',
                            label: t('accountConfig.otpManualLabel'),
                          },
                        ] as const
                      ).map((opt) => {
                        const checked = otpMethod === opt.value
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="radio"
                            aria-checked={checked}
                            onClick={() => setOtpMethod(opt.value)}
                            className={cn(
                              'rounded-lg px-3 py-2 text-xs font-bold transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                              checked
                                ? 'bg-card text-primary shadow-xs'
                                : 'text-muted-foreground hover:text-foreground'
                            )}
                          >
                            {opt.label}
                          </button>
                        )
                      })}
                    </div>

                    <div className="flex items-start gap-2 rounded-xl border border-border bg-muted/50 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
                      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                      {otpMethod === 'auto' ? (
                        <span>
                          {t('accountConfig.otpAutoDescPrefix')}{' '}
                          <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-foreground">
                            mail.fpt.net
                          </code>{' '}
                          {t('accountConfig.otpAutoDescSuffix')}
                        </span>
                      ) : (
                        <span>{t('accountConfig.otpManualDesc')}</span>
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <label
                        htmlFor="cfgEmail"
                        className="block text-[13px] font-semibold text-foreground"
                      >
                        {t('accountConfig.emailLabel')}
                      </label>
                      <input
                        ref={emailInputRef}
                        id="cfgEmail"
                        type="email"
                        value={cfgEmail}
                        onChange={(e) => setCfgEmail(e.target.value)}
                        placeholder={t('accountConfig.emailPlaceholder')}
                        className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
                      />
                    </div>

                    {otpMethod !== 'manual' && (
                      <div className="space-y-1.5">
                        <label
                          htmlFor="cfgEmailPassword"
                          className="block text-[13px] font-semibold text-foreground"
                        >
                          {t('accountConfig.emailPwdLabel')}
                        </label>
                        <div className="relative flex items-center">
                          <input
                            id="cfgEmailPassword"
                            type={showEmailPwd ? 'text' : 'password'}
                            value={cfgEmailPassword}
                            onChange={(e) => setCfgEmailPassword(e.target.value)}
                            placeholder={t('accountConfig.emailPwdPlaceholder')}
                            className="h-10 w-full rounded-xl border border-border bg-background pl-3 pr-10 text-sm text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
                          />
                          <button
                            type="button"
                            onClick={() => setShowEmailPwd((s) => !s)}
                            aria-label={
                              showEmailPwd ? t('accountConfig.hidePwdAria') : t('accountConfig.showPwdAria')
                            }
                            className="absolute right-2 inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                          >
                            {showEmailPwd ? (
                              <EyeOff className="h-4 w-4" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Tab 3: 2. FPT Inside (IAM / AM) */}
                <div
                  role="tabpanel"
                  style={{ '--animate-duration': '200ms' } as React.CSSProperties}
                  className={cn(
                    activeTab === 'inside'
                      ? 'block animate__animated animate__fadeIn space-y-4'
                      : 'hidden'
                  )}
                >
                  <label className="inline-flex cursor-pointer items-center gap-2.5 text-[13px] font-semibold text-foreground">
                    <input
                      type="checkbox"
                      checked={cfgSameAsMypt}
                      onChange={(e) => setCfgSameAsMypt(e.target.checked)}
                      className="h-4 w-4 rounded border-border accent-primary"
                    />
                    <span>{t('accountConfig.sameAsMyptLabel')}</span>
                  </label>

                  {!cfgSameAsMypt && (
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="cfgInsideAccount"
                          className="block text-[13px] font-semibold text-foreground"
                        >
                          {t('accountConfig.insideAccLabel')}
                        </label>
                        <input
                          id="cfgInsideAccount"
                          type="text"
                          value={cfgInsideAccount}
                          onChange={(e) => setCfgInsideAccount(e.target.value)}
                          placeholder={t('accountConfig.emailPlaceholder')}
                          className="h-10 w-full rounded-xl border border-border bg-background px-3 text-sm text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
                        />
                      </div>

                      <div className="space-y-1.5">
                        <label
                          htmlFor="cfgInsidePassword"
                          className="block text-[13px] font-semibold text-foreground"
                        >
                          {t('accountConfig.insidePwdLabel')}
                        </label>
                        <div className="relative flex items-center">
                          <input
                            id="cfgInsidePassword"
                            type={showInsidePwd ? 'text' : 'password'}
                            value={cfgInsidePassword}
                            onChange={(e) =>
                              setCfgInsidePassword(e.target.value)
                            }
                            placeholder={t('accountConfig.insidePwdPlaceholder')}
                            className="h-10 w-full rounded-xl border border-border bg-background pl-3 pr-10 text-sm text-foreground outline-none transition focus:border-primary focus:ring-2 focus:ring-primary/20"
                          />
                          <button
                            type="button"
                            onClick={() => setShowInsidePwd((s) => !s)}
                            aria-label={
                              showInsidePwd ? t('accountConfig.hidePwdAria') : t('accountConfig.showPwdAria')
                            }
                            className="absolute right-2 inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
                          >
                            {showInsidePwd ? (
                              <EyeOff className="h-4 w-4" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="flex items-start gap-2 rounded-xl border border-border bg-muted/50 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                    <span>
                      {t('accountConfig.insideNotePrefix')}{' '}
                      <strong className="text-foreground">
                        {t('accountConfig.insideNoteBold')}
                      </strong>{' '}
                      {t('accountConfig.insideNoteSuffix')}
                    </span>
                  </div>
                </div>
              </section>
            </div>

            {/* Footer sticky */}
            <div className="flex shrink-0 flex-wrap items-center justify-between gap-2.5 border-t border-border bg-card px-5 py-3.5">
              <button
                type="button"
                onClick={() => void handleResetDriver()}
                disabled={resetting || submittingLogin}
                title={t('accountConfig.resetDriverTitle')}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl px-3 text-xs font-bold text-red-600 hover:bg-red-50 disabled:opacity-50 dark:text-red-400 dark:hover:bg-red-950/40 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
              >
                {resetting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="h-3.5 w-3.5" />
                )}
                <span>{t('accountConfig.resetDriverBtn')}</span>
              </button>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  className="inline-flex h-9 items-center rounded-xl border border-border bg-background px-4 text-xs font-bold text-foreground hover:bg-muted transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {t('common.close')}
                </button>
                <button
                  type="button"
                  onClick={() => void saveAndDoLogin()}
                  disabled={busy}
                  className="inline-flex h-9 min-w-[160px] items-center justify-center gap-1.5 rounded-xl bg-primary px-4 text-xs font-bold text-primary-foreground shadow-sm hover:bg-primary/90 disabled:opacity-50 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {submittingLogin || saving ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <KeyRound className="h-3.5 w-3.5" />
                  )}
                  <span>{t('accountConfig.confirmLoginBtn')}</span>
                </button>
              </div>
            </div>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      <ConfirmDialog
        open={addPromptOpen}
        onOpenChange={setAddPromptOpen}
        title={t('accountConfig.addPromptTitle')}
        description={t('accountConfig.addPromptDesc')}
        confirmLabel={t('common.confirm')}
        cancelLabel={t('common.cancel')}
        destructive={false}
        onConfirm={() => {
          setAddPromptOpen(false)
          addNewAccountPrompt()
        }}
      />

      <ConfirmDialog
        open={deleteDialogOpen}
        onOpenChange={setDeleteDialogOpen}
        title={t('accountConfig.deleteDialogTitle')}
        description={t('accountConfig.deleteDialogDesc', { id: activeAccountId })}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        destructive
        loading={deleting}
        onConfirm={confirmDeleteAccount}
      />
    </>
  )
}

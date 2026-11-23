import React, { useRef, useState } from 'react'
import { AlertCircle, Info, Search, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { useLanguage } from '@/contexts/LanguageContext'
import { mobileAppApi } from './api'
import type { MobileAppMeta, Search360Result } from './types'

const CODE_REGEX = /^[A-Z0-9][A-Z0-9._/-]{2,39}$/

interface Search360PanelProps {
  meta: MobileAppMeta
}

export const Search360Panel: React.FC<Search360PanelProps> = ({ meta }) => {
  const { t } = useLanguage()
  const searchTypes = meta.options.search360Types

  const [searchType, setSearchType] = useState(searchTypes[0] || 'Hợp đồng')
  const [code, setCode] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [searching, setSearching] = useState(false)
  const searchingRef = useRef(false)
  const [result, setResult] = useState<Search360Result | null>(null)

  const cleanCode = code.trim().toUpperCase()

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault()
    if (searchingRef.current) return
    if (!CODE_REGEX.test(cleanCode)) {
      setFormError(t('mobileApp.search360ErrCode', { type: searchType }))
      return
    }
    searchingRef.current = true
    setSearching(true)
    setFormError(null)
    try {
      const res = await mobileAppApi.submitTask({
        taskType: 'SEARCH_360',
        searchType,
        code: cleanCode,
      })
      if (res.result) {
        setResult(res.result as unknown as Search360Result)
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Tra cứu 360 thất bại.')
    } finally {
      searchingRef.current = false
      setSearching(false)
    }
  }

  return (
    <div className="space-y-4">
      <div
        role="status"
        className="flex items-center gap-2 rounded-lg border border-amber-500/45 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-900 dark:text-amber-200"
      >
        <AlertCircle className="h-4 w-4 shrink-0" />
        <span>{t('mobileApp.notConnectedBanner')}</span>
      </div>

      <div
        role="note"
        className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground"
      >
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
        <span>{t('mobileApp.search360ScopeNote')}</span>
      </div>

      {formError && (
        <div
          role="alert"
          className="flex items-start justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
        >
          <div className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{formError}</span>
          </div>
          <button
            type="button"
            onClick={() => setFormError(null)}
            aria-label={t('common.close')}
            className="rounded p-0.5 hover:bg-destructive/15"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <form onSubmit={(e) => void handleSearch(e)} className="space-y-4">
        <div className="space-y-1.5">
          <span className="block text-xs font-semibold text-foreground">
            {t('mobileApp.search360TypeLabel')} <span className="text-destructive">*</span>
          </span>
          <div className="grid grid-cols-2 gap-2">
            {searchTypes.map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => {
                  setSearchType(opt)
                  setResult(null)
                  setFormError(null)
                }}
                className={cn(
                  'h-9 rounded-lg border text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  searchType === opt
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                {opt}
              </button>
            ))}
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="search360-code-input" className="block text-xs font-semibold text-foreground">
            {searchType === 'TSTC'
              ? t('mobileApp.search360TstcLabel')
              : t('mobileApp.fieldShdLabel')}{' '}
            <span className="text-destructive">*</span>
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              id="search360-code-input"
              value={code}
              onChange={(e) => {
                setCode(e.target.value.toUpperCase())
                if (formError) setFormError(null)
              }}
              placeholder={
                searchType === 'TSTC'
                  ? t('mobileApp.search360TstcPlaceholder')
                  : 'VD: SGH992751, SGAAC5785...'
              }
              maxLength={40}
              autoComplete="off"
              className="h-9 flex-1 font-mono text-xs uppercase"
            />
            <Button
              type="submit"
              size="sm"
              disabled={searching}
              className="h-9 gap-1.5 px-4 text-xs"
            >
              <Search className="h-3.5 w-3.5" />
              <span>{searching ? t('common.processing') : t('mobileApp.search360Btn')}</span>
            </Button>
          </div>
        </div>
      </form>

      {result && (
        <div
          role="status"
          className="rounded-lg border border-border bg-muted/25 p-3.5 text-xs space-y-2 tabular-nums"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2">
            <div className="flex items-center gap-2 font-semibold text-foreground">
              <Search className="h-3.5 w-3.5 text-primary" />
              <span>
                {result.type}: <span className="font-mono text-primary">{result.code}</span>
              </span>
            </div>
            <Badge variant="secondary" className="text-[10.5px]">
              {result.connected ? t('mobileApp.search360Connected') : t('mobileApp.search360NotConnected')}
            </Badge>
          </div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            <div>
              <span className="text-muted-foreground">{t('mobileApp.colStatus')}: </span>
              <span className="font-medium text-foreground">{result.status}</span>
            </div>
            <div>
              <span className="text-muted-foreground">{t('mobileApp.colTime')}: </span>
              <span className="font-mono text-foreground">{result.queriedAt}</span>
            </div>
            <div className="sm:col-span-2">
              <span className="text-muted-foreground">{t('mobileApp.confirmActorLabel')}: </span>
              <span className="font-mono text-foreground">{result.queriedBy}</span>
            </div>
          </div>
          <p className="rounded-md border border-border/60 bg-background/60 px-2.5 py-2 text-[11.5px] text-muted-foreground">
            {result.note}
          </p>
        </div>
      )}
    </div>
  )
}

import React, { useEffect, useRef, useState } from 'react'
import * as SwitchPrimitive from '@radix-ui/react-switch'
import {
  Bot,
  Info,
  Zap,
  Square,
  ChevronDown,
  Clock,
  CalendarCheck,
  X,
  Loader2,
  CheckCircle2,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import type { Q360AutoState } from '@/types/q360'
import type { Q360ConfigField } from '@/hooks/useQ360'

interface Q360AutoBarProps {
  autoState: Q360AutoState | null
  eligiblePreview: number | null
  cfgEnabled: boolean
  cfgRunTime: string
  cfgMode: string
  cfgDateFrom: string
  cfgDateTo: string
  actionBusy: boolean
  onFieldFocus: (field: Q360ConfigField, focused: boolean) => void
  onChangeEnabled: (val: boolean) => void
  onChangeRunTime: (val: string) => void
  onChangeMode: (val: string) => void
  onChangeDateFrom: (val: string) => void
  onChangeDateTo: (val: string) => void
  onSaveConfig: (patch?: Partial<{ enabled: boolean; run_time: string; analysis_mode: string; date_from: string; date_to: string }>) => void
  onClearDateRange: () => void
  onRunNow: () => Promise<void>
  onStopNow: () => Promise<void>
}

export const Q360AutoBar: React.FC<Q360AutoBarProps> = ({
  autoState,
  eligiblePreview,
  cfgEnabled,
  cfgRunTime,
  cfgMode,
  cfgDateFrom,
  cfgDateTo,
  actionBusy,
  onFieldFocus,
  onChangeEnabled,
  onChangeRunTime,
  onChangeMode,
  onChangeDateFrom,
  onChangeDateTo,
  onSaveConfig,
  onClearDateRange,
  onRunNow,
  onStopNow,
}) => {
  const { t } = useLanguage()
  const [infoOpen, setInfoOpen] = useState(false)
  const [logsOpen, setLogsOpen] = useState(false)
  const [confirmRunOpen, setConfirmRunOpen] = useState(false)
  const [confirmStopOpen, setConfirmStopOpen] = useState(false)
  const popoverRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!infoOpen) return
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setInfoOpen(false)
      }
    }
    document.addEventListener('click', onDocClick)
    return () => document.removeEventListener('click', onDocClick)
  }, [infoOpen])

  const st = autoState
  const isRunning = !!st?.running
  const isEnabled = !!st?.enabled

  let nextTxt = isEnabled ? st?.next_run || '--' : t('q360.autoDisabled')
  if (isEnabled && (st?.remaining_seconds ?? 0) > 0) {
    const rem = st!.remaining_seconds!
    const h = Math.floor(rem / 3600)
    const m = Math.floor((rem % 3600) / 60)
    nextTxt += t('q360.remainingFmt', { h, m })
  }

  const sm = st?.summary || {}
  const eligibleCount = sm.eligible !== undefined ? sm.eligible : (eligiblePreview ?? 0)
  const withBtCount = sm.with_bt ?? 0
  const analyzedCount = sm.analyzed ?? 0
  const logs = st?.logs ?? []

  return (
    <section
      aria-label={t('q360.autoTitle')}
      className="relative rounded-2xl border border-violet-300 dark:border-violet-800 bg-card shadow-sm"
    >
      {/* Dòng 1: Thanh Auto gọn */}
      <div className="flex flex-wrap items-center gap-2 rounded-t-2xl bg-gradient-to-r from-violet-50 to-purple-50 dark:from-violet-950/40 dark:to-purple-950/30 px-4 py-2.5 border-b border-violet-200/80 dark:border-violet-800/60">
        <div className="flex items-center gap-2">
          <Bot
            id="q360AutoIcon"
            className={cn('h-4 w-4 text-violet-600 dark:text-violet-400', isRunning && 'animate-bounce')}
          />
          <h2 className="text-sm font-extrabold text-violet-900 dark:text-violet-200">
            {t('q360.autoTitle')}
          </h2>
          <div ref={popoverRef} className="relative">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setInfoOpen((v) => !v)
              }}
              title={t('q360.infoBtnTitle')}
              aria-label={t('q360.infoBtnAria')}
              className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-violet-300 bg-white text-violet-700 hover:bg-violet-100 dark:border-violet-700 dark:bg-slate-900 dark:text-violet-300"
            >
              <Info className="h-3 w-3" />
            </button>
            {infoOpen && (
              <div
                id="q360InfoPopover"
                className="absolute left-0 top-7 z-50 w-[340px] sm:w-[500px] rounded-xl border border-violet-300 bg-card p-3.5 text-xs leading-relaxed text-foreground shadow-xl animate__animated animate__fadeIn animate__faster"
              >
                <div className="mb-1.5 flex items-center justify-between">
                  <strong className="inline-flex items-center gap-1.5 text-violet-800 dark:text-violet-300">
                    <Info className="h-3.5 w-3.5" />
                    {t('q360.infoPopoverTitle')}
                  </strong>
                  <button
                    type="button"
                    onClick={() => setInfoOpen(false)}
                    className="rounded p-0.5 text-muted-foreground hover:bg-muted"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {t('q360.infoDesc1')} <strong>12:00</strong>{t('q360.infoDesc2')}{' '}
                <strong>{t('q360.infoCompactWord')}</strong> {t('q360.infoDesc3')}
                <ul className="my-1.5 list-disc pl-5 space-y-0.5">
                  <li>
                    <strong>{t('q360.infoRule1Bold')}</strong> {t('q360.infoRule1Suffix')}
                  </li>
                  <li>
                    <strong>{t('q360.infoRule2Bold')}</strong>
                  </li>
                </ul>
                {t('q360.infoFooter')}
              </div>
            )}
          </div>

          <span
            id="q360AutoBadge"
            className={cn(
              'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold',
              isRunning
                ? 'bg-violet-600 text-white'
                : isEnabled
                  ? 'bg-emerald-600 text-white'
                  : 'bg-muted text-muted-foreground'
            )}
          >
            {isRunning ? (
              <>
                <Loader2 className="h-3 w-3 animate-spin" />
                {t('q360.badgeRunning')}
              </>
            ) : isEnabled ? (
              <>
                <CheckCircle2 className="h-3 w-3" />
                {t('q360.badgeOn', { time: st?.run_time || '12:00' })}
              </>
            ) : (
              t('q360.badgeOff')
            )}
          </span>
        </div>

        {/* 4 Badge số liệu thu gọn */}
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] tabular-nums">
          <span className="rounded-md border border-border bg-card px-2 py-0.5 text-muted-foreground">
            {t('q360.nextLabel')}{' '}
            <strong id="q360NextRun" className="font-mono text-violet-700 dark:text-violet-300">
              {nextTxt}
            </strong>
          </span>
          <span className="rounded-md border border-violet-200 bg-violet-50 px-2 py-0.5 text-violet-700 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-300">
            {t('q360.eligibleLabel')} <strong id="q360StatEligible">{eligibleCount}</strong>
          </span>
          <span className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
            {t('q360.withBtLabel')} <strong id="q360StatWithBt">{withBtCount}</strong>
          </span>
          <span className="rounded-md border border-blue-200 bg-blue-50 px-2 py-0.5 text-blue-700 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300">
            {t('q360.analyzedLabel')} <strong id="q360StatAnalyzed">{analyzedCount}</strong>
          </span>
        </div>

        {/* Điều khiển Auto bên phải */}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-lg border border-violet-200 dark:border-violet-800 bg-card px-2.5 py-1">
            <span className="text-[11px] font-bold text-violet-800 dark:text-violet-300">AUTO:</span>
            <SwitchPrimitive.Root
              id="q360AutoToggle"
              checked={cfgEnabled}
              onFocus={() => onFieldFocus('enabled', true)}
              onBlur={() => onFieldFocus('enabled', false)}
              onCheckedChange={(checked) => {
                onChangeEnabled(checked)
                onSaveConfig({ enabled: checked })
              }}
              aria-label={t('q360.autoSwitchAria')}
              className={cn(
                'relative inline-flex h-4 w-8 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors',
                cfgEnabled ? 'bg-emerald-500' : 'bg-muted-foreground/30'
              )}
            >
              <SwitchPrimitive.Thumb
                className={cn(
                  'pointer-events-none block h-3 w-3 rounded-full bg-white shadow-xs transition-transform',
                  cfgEnabled ? 'translate-x-4' : 'translate-x-0'
                )}
              />
            </SwitchPrimitive.Root>
          </div>

          <input
            type="time"
            id="q360AutoTime"
            value={cfgRunTime}
            onFocus={() => onFieldFocus('run_time', true)}
            onBlur={() => {
              onFieldFocus('run_time', false)
              onSaveConfig()
            }}
            onChange={(e) => {
              onChangeRunTime(e.target.value)
              onSaveConfig({ run_time: e.target.value })
            }}
            title={t('q360.runTimeTitle')}
            className="h-8 rounded-lg border border-violet-200 dark:border-violet-800 bg-card px-2 text-xs font-semibold text-foreground tabular-nums"
          />

          <select
            id="q360AnalysisMode"
            value={cfgMode}
            onFocus={() => onFieldFocus('analysis_mode', true)}
            onBlur={() => onFieldFocus('analysis_mode', false)}
            onChange={(e) => {
              onChangeMode(e.target.value)
              onSaveConfig({ analysis_mode: e.target.value })
            }}
            title={t('q360.modeTitle')}
            className="h-8 rounded-lg border border-violet-200 dark:border-violet-800 bg-card px-2 text-xs font-semibold text-foreground"
          >
            <option value="compact">{t('q360.modeCompact')}</option>
            <option value="full">{t('q360.modeFull')}</option>
          </select>

          <button
            type="button"
            id="q360RunNowBtn"
            disabled={isRunning || actionBusy}
            onClick={() => setConfirmRunOpen(true)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-violet-600 px-3 text-xs font-bold text-white hover:bg-violet-700 disabled:opacity-50 transition-colors"
          >
            <Zap className="h-3.5 w-3.5" />
            {t('q360.runNowBtn')}
          </button>

          {isRunning && (
            <button
              type="button"
              id="q360StopBtn"
              disabled={actionBusy}
              onClick={() => setConfirmStopOpen(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-red-600 px-3 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-50 transition-colors"
            >
              <Square className="h-3 w-3" />
              {t('q360.stopBtn')}
            </button>
          )}

          <button
            type="button"
            onClick={() => setLogsOpen((v) => !v)}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-violet-200 dark:border-violet-800 bg-card px-2.5 text-xs font-semibold text-violet-700 dark:text-violet-300 hover:bg-violet-50 dark:hover:bg-violet-950/50 transition-colors"
          >
            {t('q360.logsBtn')}
            <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', logsOpen && 'rotate-180')} />
          </button>
        </div>
      </div>

      {/* Dòng 2: Gần nhất + Tiến độ + Lọc TG Hoàn Tất (Cột F) */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 bg-violet-50/35 dark:bg-violet-950/15 px-4 py-2 text-xs text-muted-foreground rounded-b-2xl">
        <span className="inline-flex items-center gap-1.5">
          <Clock className="h-3.5 w-3.5 text-violet-600" />
          {t('q360.lastRunLabel')}{' '}
          <strong id="q360LastRun" className="text-foreground tabular-nums">
            {st?.last_run || t('q360.neverRun')}
          </strong>
        </span>

        {st?.last_result && (
          <span id="q360LastResult" className="font-semibold text-foreground">
            {st.last_result}
          </span>
        )}

        {isRunning && (
          <span id="q360Step" className="inline-flex items-center gap-1.5 font-bold text-violet-700 dark:text-violet-300">
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
            <span id="q360StepText">{st?.step || t('common.processing')}</span>
          </span>
        )}

        <div
          className="ml-auto flex flex-wrap items-center gap-1.5"
          title={t('q360.filterDateTitle')}
        >
          <span className="inline-flex items-center gap-1 font-bold text-violet-800 dark:text-violet-300">
            <CalendarCheck className="h-3.5 w-3.5" />
            {t('q360.filterDateLabel')}
          </span>
          <input
            type="date"
            id="q360DateFrom"
            value={cfgDateFrom}
            onFocus={() => onFieldFocus('date_from', true)}
            onBlur={() => {
              onFieldFocus('date_from', false)
              onSaveConfig()
            }}
            onChange={(e) => {
              onChangeDateFrom(e.target.value)
              onSaveConfig({ date_from: e.target.value })
            }}
            className="h-7 rounded-md border border-violet-200 dark:border-violet-800 bg-card px-2 text-[11.5px] text-foreground tabular-nums"
          />
          <span>→</span>
          <input
            type="date"
            id="q360DateTo"
            value={cfgDateTo}
            onFocus={() => onFieldFocus('date_to', true)}
            onBlur={() => {
              onFieldFocus('date_to', false)
              onSaveConfig()
            }}
            onChange={(e) => {
              onChangeDateTo(e.target.value)
              onSaveConfig({ date_to: e.target.value })
            }}
            className="h-7 rounded-md border border-violet-200 dark:border-violet-800 bg-card px-2 text-[11.5px] text-foreground tabular-nums"
          />
          <button
            type="button"
            onClick={onClearDateRange}
            title={t('q360.clearDateTitle')}
            className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-violet-200 dark:border-violet-800 bg-card text-muted-foreground hover:bg-muted"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Khung nhật ký thu gọn mặc định */}
      {logsOpen && (
        <div
          id="q360LogBox"
          className="mx-4 mb-3 mt-1 max-h-48 overflow-auto rounded-xl bg-slate-950 p-3 font-mono text-[11.5px] leading-relaxed text-slate-200"
        >
          {logs.length > 0 ? (
            logs.map((l, i) => (
              <div
                key={i}
                className={cn(
                  l.level === 'error'
                    ? 'text-red-400'
                    : l.level === 'warning'
                      ? 'text-amber-300'
                      : 'text-slate-200'
                )}
              >
                [{l.time}] {l.msg}
              </div>
            ))
          ) : (
            <div className="text-slate-400">{t('q360.noLogsYet')}</div>
          )}
        </div>
      )}

      {/* ConfirmDialog: Chạy ngay */}
      <ConfirmDialog
        open={confirmRunOpen}
        onOpenChange={setConfirmRunOpen}
        title={t('q360.confirmRunTitle')}
        description={t('q360.confirmRunDesc')}
        confirmLabel={t('q360.runNowBtn')}
        destructive={false}
        loading={actionBusy}
        onConfirm={async () => {
          await onRunNow()
          setConfirmRunOpen(false)
          setLogsOpen(true)
        }}
      />

      {/* ConfirmDialog: Dừng */}
      <ConfirmDialog
        open={confirmStopOpen}
        onOpenChange={setConfirmStopOpen}
        title={t('q360.confirmStopTitle')}
        description={t('q360.confirmStopDesc')}
        confirmLabel={t('q360.confirmStopBtn')}
        destructive
        loading={actionBusy}
        onConfirm={async () => {
          await onStopNow()
          setConfirmStopOpen(false)
        }}
      />
    </section>
  )
}

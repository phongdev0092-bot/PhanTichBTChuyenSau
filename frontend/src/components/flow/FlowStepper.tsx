import React, { useEffect, useRef, useState } from 'react'
import {
  Workflow,
  Download,
  LogIn,
  ScanSearch,
  PenLine,
  ArrowRight,
  CheckCircle2,
  XCircle,
  RotateCw,
  ChevronDown,
  Terminal,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Animated } from '@/components/ui/Animated'
import { useLanguage } from '@/contexts/LanguageContext'
import type { FlowState, FlowStepKey, FlowStepStatus } from '@/types/flow'

const FLOW_STEPS: Array<{
  key: FlowStepKey
  labelKey: string
  icon: React.ComponentType<{ className?: string }>
}> = [
  { key: 'import', labelKey: 'flow.stepImport', icon: Download },
  { key: 'login', labelKey: 'flow.stepLogin', icon: LogIn },
  { key: 'analyze', labelKey: 'flow.stepAnalyze', icon: ScanSearch },
  { key: 'note', labelKey: 'flow.stepNote', icon: PenLine },
]

const STATUS_LABEL_KEYS: Record<FlowStepStatus, string> = {
  pending: 'flow.stepPending',
  running: 'flow.stepRunning',
  done: 'flow.stepDone',
  error: 'flow.stepError',
  skipped: 'flow.stepSkipped',
}

interface FlowStepperProps {
  flowState: FlowState | null
  loading?: boolean
  onRetry: (sid?: string) => void
}

export const FlowStepper: React.FC<FlowStepperProps> = ({
  flowState,
  loading = false,
  onRetry,
}) => {
  const { t } = useLanguage()
  const [showLogs, setShowLogs] = useState(true)
  const logBoxRef = useRef<HTMLPreElement>(null)

  const logs = flowState?.logs ?? []
  useEffect(() => {
    if (logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight
    }
  }, [logs.length])

  const sc = flowState?.schedule
  const headerText = sc
    ? t('flow.flowHeaderText', {
        time: sc.time,
        branch: sc.chi_nhanh,
        captain: sc.captain,
      }) +
      (flowState?.started_at ? t('flow.flowStartedAt', { at: flowState.started_at }) : '') +
      ((flowState?.queued ?? 0) > 1
        ? t('flow.flowQueued', { count: (flowState?.queued ?? 1) - 1 })
        : '')
    : t('flow.flowNoSchedule')

  // Tính % thanh tiến trình mượt từ trạng thái 4 bước
  const stepsMap = flowState?.steps
  const progressPct = (() => {
    if (!stepsMap) return 0
    let score = 0
    FLOW_STEPS.forEach(({ key }) => {
      const st = stepsMap[key]?.status ?? 'pending'
      if (st === 'done' || st === 'skipped') score += 100
      else if (st === 'running') score += 50
    })
    return Math.round(score / FLOW_STEPS.length)
  })()

  return (
    <section
      aria-label={t('flow.flowRunningTitle')}
      className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-4"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-accent/10 text-accent">
            <Workflow className="h-4 w-4" />
          </div>
          <h2 className="text-[15px] font-extrabold tracking-tight text-foreground">
            {t('flow.flowRunningTitle')}
          </h2>
          {flowState?.running && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-0.5 text-[11px] font-bold text-amber-700 border border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800">
              <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-ping" />
              {t('flow.flowExecuting')}
            </span>
          )}
        </div>

        <div className="text-xs font-medium text-muted-foreground tabular-nums">
          {loading && !flowState ? (
            <span className="inline-block h-4 w-40 rounded bg-muted animate-pulse" />
          ) : (
            headerText
          )}
        </div>
      </div>

      {/* 4 Step Cards Horizontal Stepper */}
      <div className="flex flex-col lg:flex-row items-stretch lg:items-center gap-2.5">
        {FLOW_STEPS.map(({ key, labelKey, icon: Icon }, idx) => {
          const step = stepsMap?.[key] ?? { status: 'pending', detail: '' }
          const st = step.status
          const isRunning = st === 'running'
          const isDone = st === 'done'
          const isError = st === 'error'

          return (
            <React.Fragment key={key}>
              <div
                style={
                  isRunning
                    ? ({ '--animate-duration': '1.8s' } as React.CSSProperties)
                    : undefined
                }
                className={cn(
                  'flex-1 min-w-0 rounded-xl border p-3.5 transition-all duration-200',
                  isRunning &&
                    'border-amber-400 bg-amber-50/70 dark:bg-amber-950/30 dark:border-amber-600 shadow-xs animate__animated animate__pulse animate__infinite',
                  isDone &&
                    'border-emerald-300 bg-emerald-50/60 dark:bg-emerald-950/25 dark:border-emerald-700',
                  isError &&
                    'border-red-400 bg-red-50/70 dark:bg-red-950/30 dark:border-red-700 animate__animated animate__shakeX',
                  !isRunning &&
                    !isDone &&
                    !isError &&
                    'border-border bg-muted/35'
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div
                      className={cn(
                        'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg',
                        isRunning && 'bg-amber-500/15 text-amber-600 dark:text-amber-400',
                        isDone && 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400',
                        isError && 'bg-red-500/15 text-red-600 dark:text-red-400',
                        !isRunning && !isDone && !isError && 'bg-muted text-muted-foreground'
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" />
                    </div>
                    <span className="truncate text-[13px] font-bold text-foreground">
                      {t(labelKey)}
                    </span>
                  </div>

                  {/* Status Badge */}
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold shrink-0',
                      isRunning && 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200',
                      isDone && 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200',
                      isError && 'bg-red-100 text-red-800 dark:bg-red-900/60 dark:text-red-200',
                      !isRunning && !isDone && !isError && 'bg-muted text-muted-foreground'
                    )}
                  >
                    {isDone && (
                      <Animated name="bounceIn" speed="fast">
                        <CheckCircle2 className="h-3 w-3" />
                      </Animated>
                    )}
                    {isError && <XCircle className="h-3 w-3" />}
                    {t(STATUS_LABEL_KEYS[st])}
                  </span>
                </div>

                <p className="mt-2 min-h-[18px] text-xs text-muted-foreground break-words line-clamp-2">
                  {step.detail || '—'}
                </p>
              </div>

              {idx < FLOW_STEPS.length - 1 && (
                <div className="hidden lg:flex items-center justify-center shrink-0 px-0.5">
                  <ArrowRight
                    style={
                      isRunning
                        ? ({ '--animate-duration': '1.2s' } as React.CSSProperties)
                        : undefined
                    }
                    className={cn(
                      'h-4 w-4 transition-colors',
                      isRunning
                        ? 'text-amber-500 animate__animated animate__fadeInRight animate__infinite'
                        : isDone
                          ? 'text-emerald-500'
                          : 'text-muted-foreground/40'
                    )}
                  />
                </div>
              )}
            </React.Fragment>
          )
        })}
      </div>

      {/* Smooth Progress Bar */}
      <div className="space-y-1.5">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            style={{ width: `${progressPct}%` }}
            className={cn(
              'h-full rounded-full transition-all duration-300 ease-out',
              flowState?.running
                ? 'bg-gradient-to-r from-primary via-amber-500 to-accent'
                : progressPct === 100
                  ? 'bg-emerald-500'
                  : 'bg-primary'
            )}
          />
        </div>
      </div>

      {/* Last Result Banner */}
      {!flowState?.running && flowState?.last && (
        <div
          className={cn(
            'flex flex-wrap items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs font-semibold',
            flowState.last.ok
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300'
              : 'border-red-200 bg-red-50/70 text-red-800 dark:border-red-800 dark:bg-red-950/30 dark:text-red-300'
          )}
        >
          <span className="tabular-nums">
            {flowState.last.ok ? '✅' : '❌'} {flowState.last.message} ({flowState.last.at})
          </span>
          <button
            type="button"
            onClick={() => onRetry(flowState.last?.schedule_id)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-bold transition-colors',
              flowState.last.ok
                ? 'border-emerald-300 bg-white text-emerald-700 hover:bg-emerald-50 dark:bg-slate-900 dark:border-emerald-700 dark:text-emerald-300'
                : 'border-red-300 bg-white text-red-700 hover:bg-red-50 dark:bg-slate-900 dark:border-red-700 dark:text-red-300'
            )}
          >
            <RotateCw className="h-3.5 w-3.5" />
            {flowState.last.ok ? t('flow.retryThis') : t('flow.retryOnError')}
          </button>
        </div>
      )}

      {/* Flow Logs */}
      <div className="rounded-xl border border-border bg-muted/30">
        <button
          type="button"
          onClick={() => setShowLogs((v) => !v)}
          className="flex w-full items-center justify-between px-3.5 py-2 text-xs font-bold text-muted-foreground hover:text-foreground transition-colors"
        >
          <span className="inline-flex items-center gap-1.5 tabular-nums">
            <Terminal className="h-3.5 w-3.5" />
            {t('flow.flowLogsTitle', { count: logs.length })}
          </span>
          <ChevronDown
            className={cn('h-3.5 w-3.5 transition-transform', !showLogs && '-rotate-90')}
          />
        </button>
        {showLogs && (
          <pre
            ref={logBoxRef}
            className="max-h-44 overflow-auto border-t border-border bg-slate-950/95 p-3 font-mono text-[11.5px] leading-relaxed text-slate-200 rounded-b-xl whitespace-pre-wrap"
          >
            {logs.length > 0
              ? logs.map((l) => `[${l.time}] ${l.msg}`).join('\n')
              : t('flow.flowLogsEmpty')}
          </pre>
        )}
      </div>
    </section>
  )
}

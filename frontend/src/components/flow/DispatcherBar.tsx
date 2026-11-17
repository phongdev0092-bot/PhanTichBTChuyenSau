import React, { useRef } from 'react'
import { Layers, Terminal, PauseCircle, Clock } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useAnimate } from '@/components/ui/Animated'
import { useLanguage } from '@/contexts/LanguageContext'
import type { CoordinatorStatus } from '@/types/flow'

const TASK_META_KEYS: Record<string, { nameKey: string; code: string }> = {
  ton_bao_tri: { nameKey: 'flow.taskTonBt', code: 'P1' },
  hau_kiem: { nameKey: 'flow.taskHauKiem', code: 'P2' },
  quality_360: { nameKey: 'flow.task360', code: 'P3' },
}

interface DispatcherBarProps {
  coordinator: CoordinatorStatus | null
  loading?: boolean
  onOpenLogs: () => void
}

export const DispatcherBar: React.FC<DispatcherBarProps> = ({
  coordinator,
  loading = false,
  onOpenLogs,
}) => {
  const { t } = useLanguage()
  const cur = coordinator?.current_task ?? null
  const queue = coordinator?.queue ?? []
  const yieldedEntries = Object.entries(coordinator?.yielded ?? {})
  const logCount = coordinator?.logs?.length ?? 0

  const statusTextRef = useRef<HTMLSpanElement>(null)
  const statusKey = cur ? `${cur.task_id}-${cur.yield_requested ? 'y' : 'r'}` : 'idle'
  useAnimate(statusTextRef, 'flipInX', statusKey)

  const priorityBadgeClass = (priority: number) => {
    if (priority === 1)
      return 'bg-red-50 text-red-700 border-red-200 dark:bg-red-950/60 dark:text-red-300 dark:border-red-800'
    if (priority === 2)
      return 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800'
    return 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/60 dark:text-violet-300 dark:border-violet-800'
  }

  return (
    <div className="rounded-xl border border-border border-l-4 border-l-primary bg-card px-4 py-2.5 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <span
            title={t('flow.coordTooltip')}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-foreground"
          >
            <Layers className="h-3.5 w-3.5 text-primary shrink-0" />
            <span>{t('flow.coordLabel')}</span>
          </span>

          {loading && !coordinator ? (
            <span className="h-6 w-48 rounded-full bg-muted animate-pulse" />
          ) : (
            <span
              ref={statusTextRef}
              className={cn(
                'inline-flex items-center gap-2 rounded-full border px-2.5 py-0.5 text-xs font-semibold tabular-nums',
                cur
                  ? priorityBadgeClass(cur.priority)
                  : 'border-border bg-muted/70 text-muted-foreground'
              )}
            >
              <span
                style={cur ? ({ '--animate-duration': '1.4s' } as React.CSSProperties) : undefined}
                className={cn(
                  'h-2 w-2 rounded-full shrink-0',
                  cur
                    ? 'bg-amber-500 animate__animated animate__flash animate__infinite'
                    : 'bg-slate-400'
                )}
              />
              {cur ? (
                <span className="truncate max-w-[460px]">
                  [{cur.code}] {cur.name}
                  {cur.progress ? ` — ${cur.progress}` : ''}
                  {cur.yield_requested
                    ? ` ${t('flow.coordYielding', {
                        by: cur.yield_by || t('flow.coordHighPriority'),
                      })}`
                    : ''}
                </span>
              ) : (
                <span>{t('flow.coordIdle')}</span>
              )}
            </span>
          )}

          {/* Trạng thái Tạm nhường */}
          {yieldedEntries.length > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300 tabular-nums">
              <PauseCircle className="h-3.5 w-3.5 shrink-0" />
              <span>
                {t('flow.coordYieldedPrefix')}{' '}
                {yieldedEntries
                  .map(([tid, y]) => {
                    const m = TASK_META_KEYS[tid]
                    const name = m ? t(m.nameKey) : tid
                    const code = m?.code || ''
                    return `${name}${code ? ` (${code})` : ''} ${t('flow.coordAt')} ${y?.progress || '?'}`
                  })
                  .join(', ')}
              </span>
            </span>
          )}

          {/* Hàng đợi chờ chạy */}
          {queue.map((q) => (
            <span
              key={q.task_id}
              className="inline-flex items-center gap-1.5 rounded-full border border-orange-200 bg-orange-50 px-2.5 py-0.5 text-xs font-semibold text-orange-800 dark:border-orange-800 dark:bg-orange-950/50 dark:text-orange-300"
            >
              <Clock className="h-3 w-3 shrink-0" />
              <span>
                [{q.code}] {q.name}
                {q.is_resumed ? t('flow.coordResume') : ''}: {q.reason || t('flow.coordWaiting')}
              </span>
            </span>
          ))}
        </div>

        <button
          type="button"
          onClick={onOpenLogs}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-muted/50 px-2.5 py-1.5 text-xs font-semibold text-foreground hover:bg-muted transition-colors tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Terminal className="h-3.5 w-3.5 text-muted-foreground" />
          <span>{t('flow.coordLogsBtn', { count: logCount })}</span>
        </button>
      </div>
    </div>
  )
}

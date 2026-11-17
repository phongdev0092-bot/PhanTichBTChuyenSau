import React, { useEffect, useRef, useState } from 'react'
import * as SwitchPrimitive from '@radix-ui/react-switch'
import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import { Zap, Trash2, RotateCw, CheckCircle2, AlertCircle, Clock } from 'lucide-react'
import { cn } from '@/lib/utils'
import { WeekdayChips } from './WeekdayChips'
import { useLanguage } from '@/contexts/LanguageContext'
import type { ClientScheduleItem } from '@/hooks/useSchedules'

interface ScheduleRowProps {
  item: ClientScheduleItem
  index: number
  branches: string[]
  captains: string[]
  onChange: (clientKey: string, patch: Partial<ClientScheduleItem>) => void
  onRunNow: (clientKey: string) => void
  onRequestDelete: (item: ClientScheduleItem) => void
  isDeleting?: boolean
  onDeleteAnimationEnd?: (clientKey: string) => void
}

export const ScheduleRow: React.FC<ScheduleRowProps> = ({
  item,
  index,
  branches,
  captains,
  onChange,
  onRunNow,
  onRequestDelete,
  isDeleting = false,
  onDeleteAnimationEnd,
}) => {
  const { t } = useLanguage()
  const rowRef = useRef<HTMLDivElement>(null)
  const [boltBeat, setBoltBeat] = useState(false)

  useEffect(() => {
    if (item._isNew && rowRef.current) {
      rowRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }
  }, [item._isNew])

  const isErr = Boolean(item.last_status && item.last_status.startsWith('LỖI'))
  const isOk = Boolean(item.last_status && item.last_status.startsWith('OK'))
  const enabled = item.enabled !== false

  // Tối đa 12 dòng đầu stagger 60ms, các dòng sau không delay
  const enterDelay = index < 12 ? index * 60 : 0

  return (
    <div
      ref={rowRef}
      style={
        isDeleting
          ? ({ '--animate-duration': '220ms' } as React.CSSProperties)
          : ({
              '--animate-duration': '360ms',
              animationDelay: item._isNew ? '0ms' : `${enterDelay}ms`,
            } as React.CSSProperties)
      }
      onAnimationEnd={() => {
        if (isDeleting) onDeleteAnimationEnd?.(item._clientKey)
      }}
      className={cn(
        'group rounded-xl border border-border bg-card p-3.5 shadow-xs transition-opacity duration-200 hover:border-primary/40 animate__animated',
        isDeleting
          ? 'animate__fadeOutRight'
          : item._isNew
            ? 'animate__zoomIn'
            : 'animate__fadeInUp',
        !enabled && 'opacity-55'
      )}
    >
      {/* Top row: Switch + Time + Selects + Days + Actions */}
      <div className="flex flex-wrap items-center gap-3">
        {/* Switch + Time */}
        <div className="flex items-center gap-2.5">
          <SwitchPrimitive.Root
            checked={enabled}
            onCheckedChange={(checked) => onChange(item._clientKey, { enabled: checked })}
            aria-label="Bật hoặc tắt lịch hẹn"
            className={cn(
              'relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              enabled ? 'bg-primary' : 'bg-muted-foreground/30'
            )}
          >
            <SwitchPrimitive.Thumb
              className={cn(
                'pointer-events-none block h-4 w-4 rounded-full bg-white shadow-sm transition-transform',
                enabled ? 'translate-x-4' : 'translate-x-0'
              )}
            />
          </SwitchPrimitive.Root>

          <input
            type="time"
            value={item.time}
            onChange={(e) => onChange(item._clientKey, { time: e.target.value })}
            aria-label={t('flow.rowTimeAria')}
            className="h-9 rounded-lg border border-border bg-background px-2.5 text-base font-extrabold tracking-tight text-foreground tabular-nums focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
        </div>

        {/* Chi nhánh + Đội trưởng */}
        <div className="flex flex-1 flex-wrap items-center gap-2 min-w-[220px]">
          <select
            value={item.chi_nhanh}
            onChange={(e) =>
              onChange(item._clientKey, { chi_nhanh: e.target.value, captain: '' })
            }
            aria-label={t('flow.rowBranchAria')}
            className="h-9 min-w-[115px] flex-1 rounded-lg border border-border bg-background px-2.5 text-xs font-semibold text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          >
            <option value="">{t('flow.rowBranchPlaceholder')}</option>
            {branches.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>

          <select
            value={item.captain}
            onChange={(e) => onChange(item._clientKey, { captain: e.target.value })}
            aria-label={t('flow.rowCaptainAria')}
            className={cn(
              'h-9 min-w-[165px] flex-[1.4] rounded-lg border bg-background px-2.5 text-xs font-semibold text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20',
              !item.captain ? 'border-amber-400' : 'border-border'
            )}
          >
            <option value="">{t('flow.rowCaptainPlaceholder')}</option>
            {captains.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        {/* Weekday chips */}
        <WeekdayChips
          days={item.days}
          onChange={(days) => onChange(item._clientKey, { days })}
        />

        {/* Action icon buttons */}
        <TooltipPrimitive.Provider delayDuration={150}>
          <div className="flex items-center gap-1.5 ml-auto">
            <TooltipPrimitive.Root>
              <TooltipPrimitive.Trigger asChild>
                <button
                  type="button"
                  aria-label={t('flow.rowRunNowAria')}
                  onClick={() => {
                    setBoltBeat(true)
                    onRunNow(item._clientKey)
                  }}
                  onAnimationEnd={() => setBoltBeat(false)}
                  className={cn(
                    'inline-flex h-8 w-8 items-center justify-center rounded-lg border border-accent/30 bg-accent/10 text-accent hover:bg-accent hover:text-white transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent',
                    boltBeat && 'animate__animated animate__heartBeat'
                  )}
                >
                  <Zap className="h-3.5 w-3.5 group-hover:animate__animated group-hover:animate__tada" />
                </button>
              </TooltipPrimitive.Trigger>
              <TooltipPrimitive.Portal>
                <TooltipPrimitive.Content
                  side="top"
                  sideOffset={6}
                  className="z-50 rounded-md bg-slate-900 px-2 py-1 text-[11px] font-medium text-white shadow-md"
                >
                  {t('flow.rowRunNowTooltip')}
                </TooltipPrimitive.Content>
              </TooltipPrimitive.Portal>
            </TooltipPrimitive.Root>

            <TooltipPrimitive.Root>
              <TooltipPrimitive.Trigger asChild>
                <button
                  type="button"
                  aria-label={t('flow.rowDeleteAria')}
                  onClick={() => onRequestDelete(item)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-red-200 bg-red-50 text-red-600 hover:bg-red-600 hover:text-white dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-400 dark:hover:bg-red-600 dark:hover:text-white transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-red-500"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </TooltipPrimitive.Trigger>
              <TooltipPrimitive.Portal>
                <TooltipPrimitive.Content
                  side="top"
                  sideOffset={6}
                  className="z-50 rounded-md bg-slate-900 px-2 py-1 text-[11px] font-medium text-white shadow-md"
                >
                  {t('flow.rowDeleteTooltip')}
                </TooltipPrimitive.Content>
              </TooltipPrimitive.Portal>
            </TooltipPrimitive.Root>
          </div>
        </TooltipPrimitive.Provider>
      </div>

      {/* Bottom status line: Lần chạy gần nhất */}
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2 text-[11.5px]">
        {item.last_run ? (
          <TooltipPrimitive.Provider delayDuration={200}>
            <TooltipPrimitive.Root>
              <TooltipPrimitive.Trigger asChild>
                <div className="flex items-center gap-2 min-w-0 flex-1 cursor-default animate__animated animate__fadeIn">
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-bold shrink-0 animate__animated',
                      isErr
                        ? 'bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300 animate__headShake'
                        : isOk
                          ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300 animate__bounceIn'
                          : 'bg-muted text-muted-foreground'
                    )}
                  >
                    {isErr ? (
                      <AlertCircle className="h-3 w-3" />
                    ) : isOk ? (
                      <CheckCircle2 className="h-3 w-3" />
                    ) : (
                      <Clock className="h-3 w-3" />
                    )}
                    {isErr
                      ? t('flow.rowBadgeError')
                      : isOk
                        ? t('flow.rowBadgeOk')
                        : t('flow.rowBadgeStatus')}
                  </span>
                  <span className="font-semibold text-muted-foreground tabular-nums shrink-0">
                    {item.last_run}
                  </span>
                  <span className="truncate text-foreground/80">
                    {item.last_status || ''}
                  </span>
                </div>
              </TooltipPrimitive.Trigger>
              <TooltipPrimitive.Portal>
                <TooltipPrimitive.Content
                  side="bottom"
                  sideOffset={6}
                  className="z-50 max-w-md rounded-lg bg-slate-900 px-3 py-2 text-xs text-white shadow-lg"
                >
                  {item.last_run} — {item.last_status}
                </TooltipPrimitive.Content>
              </TooltipPrimitive.Portal>
            </TooltipPrimitive.Root>
          </TooltipPrimitive.Provider>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-muted-foreground">
            <Clock className="h-3 w-3" />
            {t('flow.rowNeverRun')}
          </span>
        )}

        {isErr && (
          <button
            type="button"
            onClick={() => onRunNow(item._clientKey)}
            className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-2 py-0.5 text-[11px] font-bold text-red-700 hover:bg-red-100 dark:border-red-900 dark:bg-red-950/50 dark:text-red-300"
          >
            <RotateCw className="h-3 w-3" />
            {t('common.retry')}
          </button>
        )}
      </div>
    </div>
  )
}

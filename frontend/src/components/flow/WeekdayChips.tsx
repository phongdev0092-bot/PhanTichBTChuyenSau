import React, { useState } from 'react'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'

const DAY_LABELS_VI = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN']
const DAY_LABELS_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

interface WeekdayChipsProps {
  days: number[]
  onChange: (nextDays: number[]) => void
  disabled?: boolean
}

export const WeekdayChips: React.FC<WeekdayChipsProps> = ({
  days,
  onChange,
  disabled = false,
}) => {
  const { lang, t } = useLanguage()
  const [pulsedDay, setPulsedDay] = useState<number | null>(null)
  const dayLabels = lang === 'en' ? DAY_LABELS_EN : DAY_LABELS_VI

  const toggle = (dayIdx: number) => {
    if (disabled) return
    setPulsedDay(dayIdx)
    const exists = days.includes(dayIdx)
    const next = exists ? days.filter((d) => d !== dayIdx) : [...days, dayIdx].sort((a, b) => a - b)
    onChange(next)
  }

  return (
    <div role="group" aria-label={t('flow.weekdaysAria')} className="flex flex-wrap items-center gap-1">
      {dayLabels.map((label, idx) => {
        const active = days.includes(idx)
        return (
          <button
            key={label}
            type="button"
            disabled={disabled}
            aria-pressed={active}
            onClick={() => toggle(idx)}
            onAnimationEnd={() => {
              if (pulsedDay === idx) setPulsedDay(null)
            }}
            className={cn(
              'h-7 w-7 rounded-full text-[11px] font-bold transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
              active
                ? 'bg-primary text-primary-foreground shadow-xs'
                : 'border border-border bg-muted/50 text-muted-foreground hover:bg-muted hover:text-foreground',
              pulsedDay === idx && 'animate__animated animate__pulse animate__faster',
              disabled && 'pointer-events-none opacity-60'
            )}
          >
            {label}
          </button>
        )
      })}
    </div>
  )
}

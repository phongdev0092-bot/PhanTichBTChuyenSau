import React, { useEffect, useState } from 'react'
import { X, Terminal } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'
import type { CoordinatorLog } from '@/types/flow'

interface LogDrawerProps {
  open: boolean
  onClose: () => void
  logs: CoordinatorLog[]
}

export const LogDrawer: React.FC<LogDrawerProps> = ({ open, onClose, logs }) => {
  const { t } = useLanguage()
  const [rendered, setRendered] = useState(open)
  const [isLeaving, setIsLeaving] = useState(false)

  useEffect(() => {
    if (open) {
      setRendered(true)
      setIsLeaving(false)
    } else if (rendered) {
      setIsLeaving(true)
    }
  }, [open, rendered])

  useEffect(() => {
    if (!rendered) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [rendered, onClose])

  if (!rendered) return null

  const levelBadge = (level: CoordinatorLog['level']) => {
    if (level === 'error')
      return 'bg-red-500/15 text-red-600 border-red-500/30 dark:text-red-400'
    if (level === 'warning')
      return 'bg-amber-500/15 text-amber-700 border-amber-500/30 dark:text-amber-400'
    return 'bg-blue-500/15 text-blue-700 border-blue-500/30 dark:text-blue-400'
  }

  const dotColor = (level: CoordinatorLog['level']) => {
    if (level === 'error') return 'bg-red-500'
    if (level === 'warning') return 'bg-amber-500'
    return 'bg-blue-500'
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t('flow.drawerAria')}
      className="fixed inset-0 z-50 flex justify-end"
    >
      {/* Backdrop */}
      <div
        onClick={onClose}
        className={cn(
          'fixed inset-0 bg-slate-950/40 backdrop-blur-[2px] transition-opacity duration-200',
          isLeaving ? 'opacity-0' : 'opacity-100'
        )}
      />

      {/* Drawer Panel */}
      <div
        style={{ '--animate-duration': isLeaving ? '220ms' : '280ms' } as React.CSSProperties}
        onAnimationEnd={() => {
          if (isLeaving) {
            setIsLeaving(false)
            setRendered(false)
          }
        }}
        className={cn(
          'relative z-10 flex h-full w-full max-w-lg flex-col border-l border-border bg-card shadow-2xl animate__animated',
          isLeaving ? 'animate__slideOutRight' : 'animate__slideInRight'
        )}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Terminal className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-extrabold text-foreground">
                {t('flow.drawerTitle')}
              </h2>
              <p className="text-xs text-muted-foreground tabular-nums">
                {t('flow.drawerSubtitle', { count: logs.length })}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('flow.drawerCloseAria')}
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Timeline list */}
        <div className="flex-1 overflow-y-auto p-5">
          {logs.length === 0 ? (
            <div className="flex h-48 items-center justify-center text-xs text-muted-foreground">
              {t('flow.drawerEmpty')}
            </div>
          ) : (
            <ol className="relative border-l border-border ml-2.5 space-y-4">
              {logs.map((entry, idx) => (
                <li key={`${entry.time}-${idx}`} className="ml-4">
                  <span
                    className={cn(
                      'absolute -left-[5px] mt-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-card',
                      dotColor(entry.level)
                    )}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[11px] font-mono text-muted-foreground tabular-nums">
                      {entry.time}
                    </span>
                    <span
                      className={cn(
                        'rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide',
                        levelBadge(entry.level)
                      )}
                    >
                      {entry.event}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-foreground/90 break-words">
                    {entry.msg}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </div>
  )
}

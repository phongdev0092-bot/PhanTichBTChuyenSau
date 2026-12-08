import React from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowUpRight, Loader2, Zap } from 'lucide-react'
import { cn } from '@/lib/utils'

interface AutoCenterBadgeProps {
  running?: boolean
  percent?: number
  active?: boolean
  label?: string
  className?: string
}

export const AutoCenterBadge: React.FC<AutoCenterBadgeProps> = ({
  running = false,
  percent = 0,
  active = false,
  label,
  className,
}) => {
  const navigate = useNavigate()

  return (
    <button
      type="button"
      onClick={() => navigate('/auto')}
      title="Mở Auto Center để quản lý tập trung lịch tự động"
      className={cn(
        'inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs font-bold transition-colors',
        running
          ? 'border-amber-400 bg-amber-50 text-amber-800 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-300'
          : active
            ? 'border-emerald-300 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
            : 'border-border bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground',
        className
      )}
    >
      {running ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-600" />
      ) : (
        <Zap className={cn('h-3.5 w-3.5', active ? 'text-emerald-600' : 'text-muted-foreground')} />
      )}
      <span>
        {running
          ? `Auto Center · Đang chạy (${percent}%)`
          : label || (active ? 'Auto Center · Đang bật' : 'Auto Center')}
      </span>
      <ArrowUpRight className="h-3.5 w-3.5 opacity-70" />
    </button>
  )
}

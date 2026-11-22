import React from 'react'
import { cn } from '@/lib/utils'

export type StatusBadgeVariant =
  | 'success'
  | 'danger'
  | 'warning'
  | 'orange'
  | 'info'
  | 'neutral'

const VARIANT_CLASSES: Record<StatusBadgeVariant, string> = {
  success:
    'bg-emerald-500/12 text-emerald-700 border-emerald-500/25 dark:bg-emerald-500/15 dark:text-emerald-300 dark:border-emerald-500/30',
  danger:
    'bg-red-500/12 text-red-700 border-red-500/25 dark:bg-red-500/15 dark:text-red-300 dark:border-red-500/30',
  warning:
    'bg-amber-500/12 text-amber-700 border-amber-500/25 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30',
  orange:
    'bg-orange-500/12 text-orange-700 border-orange-500/25 dark:bg-orange-500/15 dark:text-orange-300 dark:border-orange-500/30',
  info:
    'bg-primary/10 text-primary border-primary/25 dark:bg-primary/15 dark:text-primary dark:border-primary/30',
  neutral:
    'bg-muted text-muted-foreground border-border',
}

interface StatusBadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: StatusBadgeVariant
  children: React.ReactNode
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  variant = 'neutral',
  className,
  children,
  ...rest
}) => {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-bold leading-tight',
        VARIANT_CLASSES[variant],
        className
      )}
      {...rest}
    >
      {children}
    </span>
  )
}

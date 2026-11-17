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
  // ĐẠT / Thành công / OK: #dcfce7 / #15803d
  success:
    'bg-[#dcfce7] text-[#15803d] border-[#bbf7d0] dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800',
  // KHÔNG ĐẠT / Lỗi / Thất bại: #fee2e2 / #b91c1c
  danger:
    'bg-[#fee2e2] text-[#b91c1c] border-[#fecaca] dark:bg-red-950/60 dark:text-red-300 dark:border-red-800',
  // Cảnh báo vàng
  warning:
    'bg-[#fef3c7] text-[#b45309] border-[#fde68a] dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
  // Tồn Bảo Trì / Mất Tín Hiệu: #ffedd5 / #c2410c
  orange:
    'bg-[#ffedd5] text-[#c2410c] border-[#fed7aa] dark:bg-orange-950/60 dark:text-orange-300 dark:border-orange-800',
  // Bảo Trì / Info: #eff6ff / #1d4ed8
  info:
    'bg-[#eff6ff] text-[#1d4ed8] border-[#bfdbfe] dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800',
  // Trung tính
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

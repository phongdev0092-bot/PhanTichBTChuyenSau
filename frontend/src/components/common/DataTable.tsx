import React from 'react'
import { cn } from '@/lib/utils'

interface DataTableProps {
  headers: React.ReactNode
  children: React.ReactNode
  className?: string
  tableClassName?: string
  maxHeightClass?: string
}

export const DataTable: React.FC<DataTableProps> = ({
  headers,
  children,
  className,
  tableClassName,
  maxHeightClass = 'max-h-[460px]',
}) => {
  return (
    <div
      className={cn(
        'w-full overflow-auto rounded-xl border border-border bg-card',
        maxHeightClass,
        className
      )}
    >
      <table className={cn('w-full border-collapse text-xs tabular-nums', tableClassName)}>
        <thead className="sticky top-0 z-10 border-b border-border bg-muted/90 backdrop-blur-xs text-left text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
          {headers}
        </thead>
        <tbody className="divide-y divide-border/70">{children}</tbody>
      </table>
    </div>
  )
}

import React from 'react'
import { cn } from '@/lib/utils'

interface FilterBarProps {
  children: React.ReactNode
  className?: string
}

export const FilterBar: React.FC<FilterBarProps> = ({ children, className }) => {
  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-2 rounded-xl border border-border bg-muted/30 px-3 py-2',
        className
      )}
    >
      {children}
    </div>
  )
}

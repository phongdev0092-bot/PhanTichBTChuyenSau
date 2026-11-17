import React from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

interface PaginationBarProps {
  totalItems: number
  currentPage: number
  rowsPerPage: number
  unitLabel?: string
  pageSizeOptions?: number[]
  onPageChange: (page: number) => void
  onRowsPerPageChange: (size: number) => void
}

export const PaginationBar: React.FC<PaginationBarProps> = ({
  totalItems,
  currentPage,
  rowsPerPage,
  unitLabel = 'phiên',
  pageSizeOptions = [5, 10, 20],
  onPageChange,
  onRowsPerPageChange,
}) => {
  if (totalItems === 0) return null

  const totalPages = Math.ceil(totalItems / rowsPerPage) || 1
  const safePage = Math.min(Math.max(1, currentPage), totalPages)
  const startNum = (safePage - 1) * rowsPerPage + 1
  const endNum = Math.min(safePage * rowsPerPage, totalItems)

  const pageTokens: Array<number | 'ellipsis'> = []
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p === totalPages || (p >= safePage - 1 && p <= safePage + 1)) {
      pageTokens.push(p)
    } else if (p === safePage - 2 || p === safePage + 2) {
      pageTokens.push('ellipsis')
    }
  }

  return (
    <div className="mui-pagination-wrap flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3.5 mt-4 text-xs text-muted-foreground">
      <div className="mui-pagination-left flex items-center gap-2">
        <span>Hiển thị</span>
        <select
          className="mui-pagination-select h-8 rounded-lg border border-border bg-background px-2 text-xs font-semibold text-foreground focus:border-primary focus:outline-none"
          value={rowsPerPage}
          onChange={(e) => onRowsPerPageChange(parseInt(e.target.value, 10))}
        >
          {pageSizeOptions.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
        <span>{unitLabel} mỗi trang</span>
      </div>

      <div className="mui-pagination-right flex items-center gap-1.5 tabular-nums">
        <span className="mui-pagination-info mr-1.5 font-medium">
          {startNum}–{endNum} trên {totalItems} {unitLabel}
        </span>

        <button
          type="button"
          className="mui-page-btn inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-muted disabled:opacity-40 disabled:pointer-events-none"
          disabled={safePage === 1}
          onClick={() => onPageChange(safePage - 1)}
          aria-label="Trang trước"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>

        {pageTokens.map((tok, i) =>
          tok === 'ellipsis' ? (
            <span key={`el-${i}`} className="px-1 text-muted-foreground">
              ...
            </span>
          ) : (
            <button
              key={tok}
              type="button"
              onClick={() => onPageChange(tok)}
              className={cn(
                'mui-page-btn inline-flex h-8 min-w-[32px] items-center justify-center rounded-lg border px-2 text-xs font-bold transition-colors',
                tok === safePage
                  ? 'active border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-background text-foreground hover:bg-muted'
              )}
            >
              {tok}
            </button>
          )
        )}

        <button
          type="button"
          className="mui-page-btn inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-muted disabled:opacity-40 disabled:pointer-events-none"
          disabled={safePage === totalPages}
          onClick={() => onPageChange(safePage + 1)}
          aria-label="Trang sau"
        >
          <ChevronRight className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  )
}

import React, { Suspense } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { useLanguage } from '@/contexts/LanguageContext'
import { DEFAULT_QA_QS_TOOL_ID, QA_QS_TOOLS } from './toolRegistry'

function ToolFallback() {
  return (
    <div className="space-y-3" role="status" aria-busy="true">
      <Skeleton className="h-16 w-full rounded-xl" />
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  )
}

const QaQsModule: React.FC = () => {
  const { toolId } = useParams<{ toolId: string }>()
  const { t } = useLanguage()

  const activeTool = QA_QS_TOOLS.find((tool) => tool.id === toolId)
  if (!activeTool) {
    return <Navigate to={`/qa-qs/${DEFAULT_QA_QS_TOOL_ID}`} replace />
  }

  const ActiveToolComponent = activeTool.component

  return (
    <div className="space-y-2.5">
      {/* Thanh chọn tool QA/QS theo registry (tự mở rộng khi đăng ký thêm tool) */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
            {t('platform.qaToolsLabel')}
          </span>
          {QA_QS_TOOLS.map((tool) => {
            const Icon = tool.icon
            const isActive = tool.id === activeTool.id
            if (tool.disabled) {
              return (
                <span
                  key={tool.id}
                  aria-disabled="true"
                  className="inline-flex h-7 cursor-not-allowed items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2.5 text-xs font-medium text-muted-foreground opacity-65"
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{tool.shortLabel}</span>
                  {tool.badge && (
                    <Badge variant="secondary" className="h-4 px-1 text-[9.5px]">
                      {tool.badge}
                    </Badge>
                  )}
                </span>
              )
            }
            return (
              <Link
                key={tool.id}
                to={`/qa-qs/${tool.id}`}
                aria-current={isActive ? 'page' : undefined}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isActive
                    ? 'border-primary/30 bg-primary/10 text-primary'
                    : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>{tool.shortLabel}</span>
              </Link>
            )
          })}
        </div>

        <span className="hidden text-xs text-muted-foreground md:inline">
          {t(activeTool.descriptionKey)}
        </span>
      </div>

      <Suspense fallback={<ToolFallback />}>
        <ActiveToolComponent />
      </Suspense>
    </div>
  )
}

export default QaQsModule

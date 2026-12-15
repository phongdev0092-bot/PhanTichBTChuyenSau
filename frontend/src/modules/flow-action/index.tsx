import React, { Suspense } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'
import { useLanguage } from '@/contexts/LanguageContext'
import { DEFAULT_FLOW_ACTION_TAB_ID, FLOW_ACTION_TABS } from './toolRegistry'

function TabFallback() {
  return (
    <div className="space-y-3" role="status" aria-busy="true">
      <Skeleton className="h-14 w-full rounded-xl" />
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  )
}

const FlowActionModule: React.FC = () => {
  const { toolId } = useParams<{ toolId?: string }>()
  const { lang } = useLanguage()

  const activeTab = FLOW_ACTION_TABS.find((t) => t.id === toolId)
  if (!activeTab) {
    return <Navigate to={`/flow-action/${DEFAULT_FLOW_ACTION_TAB_ID}`} replace />
  }

  const ActiveComponent = activeTab.component

  return (
    <div className="space-y-3">
      {/* Thanh chọn tag cấp 1: [GIAO VIỆC] */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
            Flow Action
          </span>
          {FLOW_ACTION_TABS.map((tab) => {
            const Icon = tab.icon
            const isActive = tab.id === activeTab.id
            return (
              <Link
                key={tab.id}
                to={`/flow-action/${tab.id}`}
                aria-current={isActive ? 'page' : undefined}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isActive
                    ? 'border-primary/30 bg-primary/10 text-primary'
                    : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>[{tab.tagLabel}]</span>
                <span className="hidden text-[11px] font-medium sm:inline">
                  · {lang === 'en' ? tab.labelEn : tab.labelVi}
                </span>
              </Link>
            )
          })}
        </div>

        <span className="hidden text-xs text-muted-foreground md:inline">
          {lang === 'en' ? activeTab.descriptionEn : activeTab.descriptionVi}
        </span>
      </div>

      <Suspense fallback={<TabFallback />}>
        <ActiveComponent />
      </Suspense>
    </div>
  )
}

export default FlowActionModule

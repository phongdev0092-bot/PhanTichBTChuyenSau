import React, { Suspense } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { ShieldAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { useLanguage } from '@/contexts/LanguageContext'
import type { AppUser } from '@/types/auth'
import { DEFAULT_MAIL_TOOL_ID, MAIL_TOOLS } from './toolRegistry'

function ToolFallback() {
  return (
    <div className="space-y-3" role="status" aria-busy="true">
      <Skeleton className="h-14 w-full rounded-xl" />
      <Skeleton className="h-64 w-full rounded-xl" />
    </div>
  )
}

interface MailModuleProps {
  appUser?: AppUser
}

const MailModule: React.FC<MailModuleProps> = ({ appUser }) => {
  const { toolId } = useParams<{ toolId: string }>()
  const { lang } = useLanguage()

  const activeTool = MAIL_TOOLS.find((tool) => tool.id === toolId)
  if (!activeTool) {
    return <Navigate to={`/mail/${DEFAULT_MAIL_TOOL_ID}`} replace />
  }

  const ActiveToolComponent = activeTool.component
  const isAdmin = appUser?.role === 'Admin'

  return (
    <div className="space-y-2.5">
      {/* Thanh chọn tag cấp 1: [ZALO] [MAIL] */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
            {lang === 'en' ? 'Mail Tags' : 'Phân hệ Mail'}
          </span>
          {MAIL_TOOLS.map((tool) => {
            const Icon = tool.icon
            const isActive = tool.id === activeTool.id
            return (
              <Link
                key={tool.id}
                to={`/mail/${tool.id}`}
                aria-current={isActive ? 'page' : undefined}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isActive
                    ? 'border-primary/30 bg-primary/10 text-primary'
                    : 'border-border bg-card text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                <Icon className="h-3.5 w-3.5" />
                <span>[{tool.tagLabel}]</span>
                {tool.badge && (
                  <Badge variant="secondary" className="h-4 px-1 text-[9.5px]">
                    {tool.badge}
                  </Badge>
                )}
              </Link>
            )
          })}
        </div>

        <span className="hidden text-xs text-muted-foreground md:inline">
          {lang === 'en' ? activeTool.descriptionEn : activeTool.descriptionVi}
        </span>
      </div>

      {activeTool.adminOnly && !isAdmin ? (
        <div className="flex min-h-[260px] flex-col items-center justify-center rounded-xl border border-border bg-card p-6 text-center">
          <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400">
            <ShieldAlert className="h-5 w-5" />
          </div>
          <h2 className="text-sm font-bold text-foreground">
            {lang === 'en' ? 'Admin Permission Required' : 'Cần quyền Admin'}
          </h2>
          <p className="mt-1 max-w-md text-xs text-muted-foreground">
            {lang === 'en'
              ? 'Only Admin accounts can access and operate the Mail -> Zalo Alert tool.'
              : 'Chỉ tài khoản Admin mới có quyền truy cập và vận hành công cụ Cảnh báo Mail → Zalo.'}
          </p>
        </div>
      ) : (
        <Suspense fallback={<ToolFallback />}>
          <ActiveToolComponent />
        </Suspense>
      )}
    </div>
  )
}

export default MailModule

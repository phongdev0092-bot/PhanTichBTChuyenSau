import React from 'react'
import { Link } from 'react-router-dom'
import type { LucideIcon } from 'lucide-react'
import { ArrowRight, CheckCircle2, FolderGit2 } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { useLanguage } from '@/contexts/LanguageContext'

interface ModulePlaceholderProps {
  title: string
  description: string
  icon: LucideIcon
  modulePath: string
  capabilities: string[]
}

export const ModulePlaceholder: React.FC<ModulePlaceholderProps> = ({
  title,
  description,
  icon: Icon,
  modulePath,
  capabilities,
}) => {
  const { t } = useLanguage()

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <section className="rounded-xl border border-border bg-card p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/60 text-primary">
              <Icon className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-base font-bold tracking-tight text-foreground">
                  {title}
                </h1>
                <Badge variant="secondary" className="text-[11px] font-semibold">
                  {t('platform.inDevelopment')}
                </Badge>
              </div>
              <p className="max-w-2xl text-xs leading-relaxed text-muted-foreground">
                {description}
              </p>
            </div>
          </div>

          <Button asChild size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
            <Link to="/qa-qs/mybae-auto">
              <span>{t('platform.placeholderGoQaQs')}</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </Button>
        </div>

        <Separator className="my-4" />

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* Planned capabilities */}
          <div className="rounded-lg border border-border bg-muted/20 p-4 space-y-2.5">
            <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
              {t('platform.placeholderPlannedTitle')}
            </h2>
            <ul className="space-y-2">
              {capabilities.map((cap, idx) => (
                <li
                  key={idx}
                  className="flex items-start gap-2 text-xs leading-relaxed text-foreground/90"
                >
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                  <span>{cap}</span>
                </li>
              ))}
            </ul>
          </div>

          {/* Extension slot */}
          <div className="flex flex-col justify-between rounded-lg border border-dashed border-border bg-background/60 p-4 space-y-3">
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-muted-foreground">
                <FolderGit2 className="h-3.5 w-3.5" />
                <span>{t('platform.placeholderExtTitle')}</span>
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">
                {t('platform.placeholderExtDesc')}
              </p>
            </div>
            <div className="rounded-md border border-border bg-muted/50 px-2.5 py-1.5 font-mono text-[11px] text-foreground">
              {modulePath}
            </div>
          </div>
        </div>
      </section>
    </div>
  )
}

import React from 'react'
import { LayoutDashboard } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { useLanguage } from '@/contexts/LanguageContext'

const DashboardModule: React.FC = () => {
  const { t } = useLanguage()
  return (
    <div className="rounded-xl border border-border bg-card p-6">
      <div className="flex items-center gap-2.5">
        <LayoutDashboard className="h-5 w-5 text-primary" />
        <h1 className="text-base font-bold text-foreground">{t('platform.navDashboard')}</h1>
        <Badge variant="secondary">{t('platform.inDevelopment')}</Badge>
      </div>
    </div>
  )
}

export default DashboardModule

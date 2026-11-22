import React from 'react'
import { LayoutDashboard } from 'lucide-react'
import { ModulePlaceholder } from '@/components/common/ModulePlaceholder'
import { useLanguage } from '@/contexts/LanguageContext'

const DashboardModule: React.FC = () => {
  const { t } = useLanguage()
  return (
    <ModulePlaceholder
      title={t('platform.navDashboard')}
      description={t('platform.dashboardDesc')}
      icon={LayoutDashboard}
      modulePath="frontend/src/modules/dashboard/"
      capabilities={[
        t('platform.dashboardCap1'),
        t('platform.dashboardCap2'),
        t('platform.dashboardCap3'),
      ]}
    />
  )
}

export default DashboardModule

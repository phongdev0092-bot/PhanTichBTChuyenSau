import React from 'react'
import { Workflow } from 'lucide-react'
import { ModulePlaceholder } from '@/components/common/ModulePlaceholder'
import { useLanguage } from '@/contexts/LanguageContext'

const FlowActionModule: React.FC = () => {
  const { t } = useLanguage()
  return (
    <ModulePlaceholder
      title={t('platform.navFlowAction')}
      description={t('platform.flowActionDesc')}
      icon={Workflow}
      modulePath="frontend/src/modules/flow-action/"
      capabilities={[
        t('platform.flowActionCap1'),
        t('platform.flowActionCap2'),
        t('platform.flowActionCap3'),
      ]}
    />
  )
}

export default FlowActionModule

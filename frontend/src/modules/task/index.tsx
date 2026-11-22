import React from 'react'
import { CheckSquare } from 'lucide-react'
import { ModulePlaceholder } from '@/components/common/ModulePlaceholder'
import { useLanguage } from '@/contexts/LanguageContext'

const TaskModule: React.FC = () => {
  const { t } = useLanguage()
  return (
    <ModulePlaceholder
      title={t('platform.navTask')}
      description={t('platform.taskDesc')}
      icon={CheckSquare}
      modulePath="frontend/src/modules/task/"
      capabilities={[
        t('platform.taskCap1'),
        t('platform.taskCap2'),
        t('platform.taskCap3'),
      ]}
    />
  )
}

export default TaskModule

import React from 'react'
import { Mail } from 'lucide-react'
import { ModulePlaceholder } from '@/components/common/ModulePlaceholder'
import { useLanguage } from '@/contexts/LanguageContext'

const MailModule: React.FC = () => {
  const { t } = useLanguage()
  return (
    <ModulePlaceholder
      title={t('platform.navMail')}
      description={t('platform.mailDesc')}
      icon={Mail}
      modulePath="frontend/src/modules/mail/"
      capabilities={[
        t('platform.mailCap1'),
        t('platform.mailCap2'),
        t('platform.mailCap3'),
      ]}
    />
  )
}

export default MailModule

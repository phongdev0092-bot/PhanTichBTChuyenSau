import React from 'react'
import { Mail } from 'lucide-react'
import { useLanguage } from '@/contexts/LanguageContext'

const MailPlaceholderTool: React.FC = () => {
  const { lang } = useLanguage()
  return (
    <div className="flex min-h-[320px] flex-col items-center justify-center rounded-xl border border-dashed border-border bg-card/60 p-8 text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
        <Mail className="h-6 w-6" />
      </div>
      <h2 className="text-base font-bold text-foreground">
        {lang === 'en' ? 'Mail Workspace — Under Development' : 'Phân hệ Mail — Đang phát triển'}
      </h2>
      <p className="mt-1.5 max-w-md text-xs text-muted-foreground">
        {lang === 'en'
          ? 'This workspace is reserved for upcoming FPT Mail inbox and rule tools. Please use the [ZALO] tag to manage Mail -> Zalo alerts.'
          : 'Khu vực này dành cho các công cụ đọc/lọc hòm thư FPT Mail sắp tới. Hiện tại vui lòng sử dụng tag [ZALO] để vận hành Cảnh báo Mail → Zalo.'}
      </p>
    </div>
  )
}

export default MailPlaceholderTool

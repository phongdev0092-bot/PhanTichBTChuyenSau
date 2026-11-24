import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import { BellRing, Mail, type LucideIcon } from 'lucide-react'

export interface MailToolEntry {
  id: string
  tagLabel: string
  name: string
  descriptionVi: string
  descriptionEn: string
  icon: LucideIcon
  component: LazyExoticComponent<ComponentType>
  badge?: string
  adminOnly?: boolean
}

const ZaloAlertTool = lazy(() => import('./tools/zalo-alert/ZaloAlertTool'))
const MailPlaceholderTool = lazy(() => import('./tools/mail-placeholder/MailPlaceholderTool'))

/**
 * Registry công cụ thuộc phân hệ Mail.
 * Thêm tool mới = đăng ký thêm 1 object vào mảng này.
 */
export const MAIL_TOOLS: MailToolEntry[] = [
  {
    id: 'zalo',
    tagLabel: 'ZALO',
    name: 'Cảnh báo Mail -> Zalo',
    descriptionVi: 'Quét mail Inside New V5 & SOC-SR, khớp KTV và gửi cảnh báo nhóm Zalo',
    descriptionEn: 'Scan Inside New V5 & SOC-SR emails, match technicians and notify Zalo group',
    icon: BellRing,
    component: ZaloAlertTool,
    adminOnly: true,
  },
  {
    id: 'mail',
    tagLabel: 'MAIL',
    name: 'Hòm thư & Lọc Mail',
    descriptionVi: 'Đang phát triển',
    descriptionEn: 'Under development',
    icon: Mail,
    component: MailPlaceholderTool,
    badge: 'Soon',
  },
]

export const DEFAULT_MAIL_TOOL_ID = MAIL_TOOLS[0].id

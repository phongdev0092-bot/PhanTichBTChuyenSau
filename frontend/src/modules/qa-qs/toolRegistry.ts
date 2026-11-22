import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import type { LucideIcon } from 'lucide-react'
import { ShieldCheck } from 'lucide-react'

export interface QaQsToolDefinition {
  id: string
  name: string
  shortLabel: string
  descriptionKey: string
  icon: LucideIcon
  component: LazyExoticComponent<ComponentType>
  disabled?: boolean
  badge?: string
}

/**
 * Registry công cụ bên trong phân hệ QA/QS.
 * Sau này thêm tool QA/QS mới chỉ cần đăng ký thêm 1 dòng tại mảng này.
 */
export const QA_QS_TOOLS: QaQsToolDefinition[] = [
  {
    id: 'mybae-auto',
    name: 'MYBAE AUTO',
    shortLabel: 'MYBAE AUTO',
    descriptionKey: 'platform.mybaeToolDesc',
    icon: ShieldCheck,
    component: lazy(() => import('./tools/mybae-auto/MybaeAutoTool')),
  },
]

export const DEFAULT_QA_QS_TOOL_ID = QA_QS_TOOLS[0].id

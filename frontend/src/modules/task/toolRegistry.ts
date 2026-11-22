import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import { Smartphone, type LucideIcon } from 'lucide-react'

export interface TaskToolEntry {
  id: string
  name: string
  shortLabel: string
  descriptionKey: string
  icon: LucideIcon
  component: LazyExoticComponent<ComponentType>
  badge?: string
  disabled?: boolean
}

const MobileAppTool = lazy(() => import('./tools/mobile-app/MobileAppTool'))

/**
 * Registry công cụ thuộc phân hệ Task.
 * Để thêm tool mới vào Task sau này, chỉ cần đăng ký thêm 1 object vào mảng này.
 */
export const TASK_TOOLS: TaskToolEntry[] = [
  {
    id: 'mobile-app',
    name: 'MobileAPP',
    shortLabel: 'MobileAPP',
    descriptionKey: 'platform.mobileAppToolDesc',
    icon: Smartphone,
    component: MobileAppTool,
  },
]

export const DEFAULT_TASK_TOOL_ID = TASK_TOOLS[0].id

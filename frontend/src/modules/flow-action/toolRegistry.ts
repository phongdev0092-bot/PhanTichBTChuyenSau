import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import { ClipboardCheck, type LucideIcon } from 'lucide-react'

export interface FlowActionTabEntry {
  id: string
  tagLabel: string
  labelVi: string
  labelEn: string
  descriptionVi: string
  descriptionEn: string
  icon: LucideIcon
  component: LazyExoticComponent<ComponentType>
}

const GiaoViecTab = lazy(() => import('./GiaoViecTab'))

export const FLOW_ACTION_TABS: FlowActionTabEntry[] = [
  {
    id: 'giao-viec',
    tagLabel: 'GIAO VIỆC',
    labelVi: 'Giao & Quản Lý Việc',
    labelEn: 'Task Assignment',
    descriptionVi:
      'Gửi đầu việc đến nhân sự trên MobileApp, theo dõi trạng thái Đã giao → Đã nhận → Chưa xử lý xong / Đã xử lý & nhận thông báo phản hồi',
    descriptionEn:
      'Assign tasks to MobileApp staff, track status Assigned → Accepted → Incomplete / Completed & receive live notifications',
    icon: ClipboardCheck,
    component: GiaoViecTab,
  },
]

export const DEFAULT_FLOW_ACTION_TAB_ID = FLOW_ACTION_TABS[0].id

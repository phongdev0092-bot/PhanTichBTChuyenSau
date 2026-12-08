import type { LucideIcon } from 'lucide-react'
import {
  CheckSquare,
  Workflow,
  ShieldCheck,
  Mail,
  LayoutDashboard,
  Zap,
} from 'lucide-react'

export type PlatformModuleId =
  | 'task'
  | 'flow-action'
  | 'qa-qs'
  | 'mail'
  | 'dashboard'
  | 'auto'

export interface PlatformNavItem {
  id: PlatformModuleId
  path: string
  labelKey: string
  icon: LucideIcon
  badge?: 'soon'
}

export const PLATFORM_NAV_ITEMS: PlatformNavItem[] = [
  {
    id: 'task',
    path: '/task',
    labelKey: 'platform.navTask',
    icon: CheckSquare,
  },
  {
    id: 'flow-action',
    path: '/flow-action',
    labelKey: 'platform.navFlowAction',
    icon: Workflow,
    badge: 'soon',
  },
  {
    id: 'qa-qs',
    path: '/qa-qs',
    labelKey: 'platform.navQaQs',
    icon: ShieldCheck,
  },
  {
    id: 'mail',
    path: '/mail',
    labelKey: 'platform.navMail',
    icon: Mail,
  },
  {
    id: 'dashboard',
    path: '/dashboard',
    labelKey: 'platform.navDashboard',
    icon: LayoutDashboard,
  },
  {
    id: 'auto',
    path: '/auto',
    labelKey: 'platform.navAuto',
    icon: Zap,
  },
]

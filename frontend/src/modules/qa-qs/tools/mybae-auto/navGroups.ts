import type { LucideIcon } from 'lucide-react'
import {
  Activity,
  BarChart3,
  Bot,
  CheckCircle2,
  ClipboardCheck,
  Cpu,
  Crosshair,
  Database,
  History,
  LayoutDashboard,
  ShieldCheck,
  Wrench,
  Workflow,
} from 'lucide-react'

export type MybaeTabId =
  | 'overview'
  | 'analytics'
  | 'analysis'
  | 'history'
  | 'behavior'
  | 'flow'
  | 'autonote'
  | 'import'
  | 'bypass'
  | 'audit_verify'
  | 'audit_deploy'
  | 'audit_maint'
  | 'audit_cll'

export type MybaeGroupId =
  | 'overview'
  | 'analysis'
  | 'operations'
  | 'q360'
  | 'audit'
  | 'history_data'

export interface MybaeTabItem {
  id: MybaeTabId
  labelKey: string
  icon: LucideIcon
  disabled?: boolean
  comingSoon?: boolean
}

export interface MybaeTabGroup {
  id: MybaeGroupId
  labelKey: string
  icon: LucideIcon
  items: MybaeTabItem[]
}

export const MYBAE_DEFAULT_TAB: MybaeTabId = 'overview'

export const MYBAE_TAB_GROUPS: MybaeTabGroup[] = [
  {
    id: 'overview',
    labelKey: 'platform.mybaeGroupOverview',
    icon: LayoutDashboard,
    items: [
      { id: 'overview', labelKey: 'nav.overview', icon: LayoutDashboard },
      { id: 'analytics', labelKey: 'nav.analytics', icon: BarChart3 },
    ],
  },
  {
    id: 'analysis',
    labelKey: 'platform.mybaeGroupAnalysis',
    icon: Cpu,
    items: [
      { id: 'analysis', labelKey: 'nav.analysis', icon: Cpu },
    ],
  },
  {
    id: 'operations',
    labelKey: 'platform.mybaeGroupOperations',
    icon: Workflow,
    items: [
      { id: 'flow', labelKey: 'nav.flow', icon: Workflow },
      { id: 'autonote', labelKey: 'nav.autonote', icon: Bot },
    ],
  },
  {
    id: 'q360',
    labelKey: 'platform.mybaeGroupQ360',
    icon: Crosshair,
    items: [
      { id: 'behavior', labelKey: 'nav.behavior', icon: Crosshair },
    ],
  },
  {
    id: 'audit',
    labelKey: 'platform.mybaeGroupAudit',
    icon: ShieldCheck,
    items: [
      { id: 'bypass', labelKey: 'nav.bypass', icon: ShieldCheck },
      {
        id: 'audit_verify',
        labelKey: 'nav.audit_verify',
        icon: ClipboardCheck,
        disabled: true,
        comingSoon: true,
      },
      {
        id: 'audit_deploy',
        labelKey: 'nav.audit_deploy',
        icon: CheckCircle2,
        disabled: true,
        comingSoon: true,
      },
      {
        id: 'audit_maint',
        labelKey: 'nav.audit_maint',
        icon: Wrench,
        disabled: true,
        comingSoon: true,
      },
      {
        id: 'audit_cll',
        labelKey: 'nav.audit_cll',
        icon: Activity,
        disabled: true,
        comingSoon: true,
      },
    ],
  },
  {
    id: 'history_data',
    labelKey: 'platform.mybaeGroupHistoryData',
    icon: Database,
    items: [
      { id: 'history', labelKey: 'nav.history', icon: History },
      { id: 'import', labelKey: 'nav.import', icon: Database },
    ],
  },
]

export const ALL_MYBAE_TABS: MybaeTabId[] = MYBAE_TAB_GROUPS.flatMap((g) =>
  g.items.map((item) => item.id)
)

export const COMING_SOON_TAB_IDS = new Set<MybaeTabId>([
  'audit_verify',
  'audit_deploy',
  'audit_maint',
  'audit_cll',
])

export function isValidMybaeTab(value: string | null | undefined): value is MybaeTabId {
  return Boolean(value && ALL_MYBAE_TABS.includes(value as MybaeTabId))
}

export function findGroupForTab(tabId: MybaeTabId): MybaeTabGroup {
  return (
    MYBAE_TAB_GROUPS.find((g) => g.items.some((item) => item.id === tabId)) ??
    MYBAE_TAB_GROUPS[0]
  )
}

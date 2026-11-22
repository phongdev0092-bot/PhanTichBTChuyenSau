import type { LucideIcon } from 'lucide-react'
import {
  Briefcase,
  CalendarDays,
  FileCheck2,
  Terminal,
  UserRound,
} from 'lucide-react'

export type MobileAppSectionId =
  | 'tasks'
  | 'requests'
  | 'schedule'
  | 'profile'
  | 'net-tools'

export interface MobileAppSection {
  id: MobileAppSectionId
  labelKey: string
  icon: LucideIcon
  disabled?: boolean
  badgeKey?: string
}

export const DEFAULT_MOBILE_APP_SECTION: MobileAppSectionId = 'tasks'

export const MOBILE_APP_SECTIONS: MobileAppSection[] = [
  {
    id: 'tasks',
    labelKey: 'mobileApp.secTasks',
    icon: Briefcase,
  },
  {
    id: 'requests',
    labelKey: 'mobileApp.secRequests',
    icon: FileCheck2,
  },
  {
    id: 'schedule',
    labelKey: 'mobileApp.secSchedule',
    icon: CalendarDays,
  },
  {
    id: 'profile',
    labelKey: 'mobileApp.secProfile',
    icon: UserRound,
  },
  {
    id: 'net-tools',
    labelKey: 'mobileApp.secNetTools',
    icon: Terminal,
    disabled: true,
    badgeKey: 'mobileApp.phase2Badge',
  },
]

const VALID_SECTION_IDS = new Set<string>(MOBILE_APP_SECTIONS.map((s) => s.id))

export function isValidMobileAppSection(
  value: string | null | undefined
): value is MobileAppSectionId {
  return Boolean(value && VALID_SECTION_IDS.has(value))
}

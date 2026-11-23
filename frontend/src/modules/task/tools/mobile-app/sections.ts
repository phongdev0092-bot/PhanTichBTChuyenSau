import type { LucideIcon } from 'lucide-react'
import { Briefcase, FileCheck2 } from 'lucide-react'

export type MobileAppSectionId = 'tasks' | 'requests'

export interface MobileAppSection {
  id: MobileAppSectionId
  labelKey: string
  icon: LucideIcon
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
]

const VALID_SECTION_IDS = new Set<string>(MOBILE_APP_SECTIONS.map((s) => s.id))

export function isValidMobileAppSection(
  value: string | null | undefined
): value is MobileAppSectionId {
  return Boolean(value && VALID_SECTION_IDS.has(value))
}

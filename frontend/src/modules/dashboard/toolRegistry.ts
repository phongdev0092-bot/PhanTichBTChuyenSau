import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import { CalendarCheck2, Layers, type LucideIcon } from 'lucide-react'

export interface DashboardTabEntry {
  id: string
  tagLabel: string
  labelVi: string
  labelEn: string
  descriptionVi: string
  descriptionEn: string
  icon: LucideIcon
  component: LazyExoticComponent<ComponentType>
}

const LichTrucTab = lazy(() => import('./LichTrucTab'))
const TonTkBtTab = lazy(() => import('./TonTkBtTab'))

export const DASHBOARD_TABS: DashboardTabEntry[] = [
  {
    id: 'lich-truc',
    tagLabel: 'LỊCH TRỰC',
    labelVi: 'Tra cứu Theo Ngày',
    labelEn: 'Daily Shift Lookup',
    descriptionVi:
      'Tra cứu tỷ lệ trực, Tồn TK + BT theo Block (d0 / d0+1 / d0+2) & danh sách nhân sự nghỉ (Ca O)',
    descriptionEn:
      'Daily attendance ratio, TK + BT backlog per Block (d0 / d0+1 / d0+2) & Off-shift (Ca O) staff list',
    icon: CalendarCheck2,
    component: LichTrucTab,
  },
  {
    id: 'ton-tk-bt',
    tagLabel: 'TỒN TK - BT',
    labelVi: 'Tồn Triển Khai & Bảo Trì',
    labelEn: 'Deploy & Maint Backlog',
    descriptionVi:
      'Theo dõi tồn >72H Triển Khai, tồn >24H Bảo Trì, tỷ lệ có ghi chú & chi tiết từng hợp đồng từ Supabase',
    descriptionEn:
      'Monitor Deploy >72H, Maint >24H backlog, note coverage ratio & contract details from Supabase',
    icon: Layers,
    component: TonTkBtTab,
  },
]

export const DEFAULT_DASHBOARD_TAB_ID = DASHBOARD_TABS[0].id

import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import { Activity, BarChart3, CalendarCheck2, ClipboardList, Layers, type LucideIcon } from 'lucide-react'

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

const KpisTongQuanTab = lazy(() => import('./KpisTongQuanTab'))
const LichTrucTab = lazy(() => import('./LichTrucTab'))
const TonTkBtTab = lazy(() => import('./TonTkBtTab'))
const TienDoRealtimeTab = lazy(() => import('./TienDoRealtimeTab'))
const HoTroTrienKhaiTab = lazy(() => import('./HoTroTrienKhaiTab'))

export const DASHBOARD_TABS: DashboardTabEntry[] = [
  {
    id: 'kpis-tong-quan',
    tagLabel: 'KPIs TỔNG QUAN',
    labelVi: 'KPIs Tổng Quan',
    labelEn: 'KPIs Overview',
    descriptionVi:
      'Tổng hợp 8 chỉ số KPI Kỹ thuật (TK, BT, RT, CLL30N, CLPS 7N, CLPN 7N, Đúng Hẹn) & 4 chỉ số CSKH theo Đội Trưởng / Phường / Block',
    descriptionEn:
      'Executive overview of 8 technical KPIs (TK, BT, RT, CLL30N, CLPS 7N, CLPN 7N, On-time) & 4 customer care KPIs',
    icon: BarChart3,
    component: KpisTongQuanTab,
  },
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
  {
    id: 'tien-do-realtime',
    tagLabel: 'TIẾN ĐỘ REALTIME',
    labelVi: 'Báo Cáo Tiến Độ RealTime',
    labelEn: 'Realtime Progress',
    descriptionVi:
      'Theo dõi sản lượng hoàn tất Triển Khai (ht_tk_theo_ngay) & Bảo Trì (ht_bt_theo_ngay) theo từng nhân sự trong ngày',
    descriptionEn:
      'Track daily realtime completed Deploy & Maintenance counts per staff from Supabase',
    icon: Activity,
    component: TienDoRealtimeTab,
  },
  {
    id: 'ho-tro-trien-khai',
    tagLabel: 'HỖ TRỢ TRIỂN KHAI',
    labelVi: 'Báo Cáo Hỗ Trợ Triển Khai',
    labelEn: 'Deployment Support Report',
    descriptionVi:
      'Tổng hợp 4 tác vụ Hỗ Trợ Triển Khai (Bypass, Cập Nhật Port, Phân Công Tay, SpamPool) theo ngày, trạng thái & nhân sự',
    descriptionEn:
      'Track Bypass, Port Update, Manual Dispatch & SpamPool support requests by date, status & staff',
    icon: ClipboardList,
    component: HoTroTrienKhaiTab,
  },
]

export const DEFAULT_DASHBOARD_TAB_ID = DASHBOARD_TABS[0].id

export interface FlowStaffItem {
  email: string
  inside: string
  name: string
  code: string
  partner: string
  block: string
}

export type TaskStatusValue =
  | 'Đã giao'
  | 'Đã nhận'
  | 'Chưa xử lý xong'
  | 'Đã xử lý'
  | 'Đã hủy'
  | string

export interface AssignedTaskItem {
  maViec: string
  ngayGiao: string
  nguoiGiaoMail: string
  nguoiGiaoTen: string
  nhanSuMail: string
  insideAccount: string
  nhanSuTen: string
  noiDungGiao: string
  hanXuLy: string
  tinhTrang: TaskStatusValue
  thoiGianNhan: string
  ketQuaXuLy: string
  thoiGianHoanThanh: string
}

export interface FlowNotificationItem {
  id: string
  thoiGian: string
  nguoiNhanMail: string
  nguoiGuiMail: string
  nguoiGuiTen: string
  maViec: string
  loai: 'GIAO_MOI' | 'DA_NHAN' | 'CHUA_XU_LY_XONG' | 'DA_XU_LY' | string
  tieuDe: string
  noiDung: string
  daDoc: boolean
}

export type TaskScope = 'assigned' | 'all' | 'mine'

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  Bell,
  Calendar,
  CheckCheck,
  CheckCircle2,
  ClipboardList,
  Clock,
  FileText,
  Loader2,
  MapPin,
  Phone,
  RefreshCw,
  Search,
  Send,
  User,
  UserCheck,
  UserPlus,
  X,
  XCircle,
} from 'lucide-react'
import { toast } from 'sonner'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { flowActionApi } from './api'
import type {
  AssignedTaskItem,
  FlowNotificationItem,
  FlowStaffItem,
  TaskScope,
} from './types'

const STATUS_FILTERS = [
  'Tất cả',
  'Đã giao',
  'Đã nhận',
  'Chưa xử lý xong',
  'Đã xử lý',
  'Đã hủy',
] as const
const QUICK_TIME_PRESETS = ['09:00', '10:30', '12:00', '14:00', '15:30', '17:00', '17:30'] as const

type DatePresetKey = 'today' | 'yesterday' | '7days' | 'month' | 'all' | 'custom'
type DueTimeMode = 'pick' | 'custom'

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function getTodayVnDateKey(): string {
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Ho_Chi_Minh',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date())
    if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) return formatted
  } catch {
    // fallback local date
  }
  const now = new Date()
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
}

function shiftDateKey(baseKey: string, deltaDays: number): string {
  const [y, m, d] = baseKey.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  dt.setUTCDate(dt.getUTCDate() + deltaDays)
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`
}

function formatDateKeyVn(dateKey: string): string {
  if (!dateKey || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return dateKey
  const [y, m, d] = dateKey.split('-')
  return `${d}/${m}/${y}`
}

function extractDateKey(raw: string): string | null {
  const s = String(raw || '').trim()
  if (!s) return null

  // ISO: YYYY-MM-DD (có thể kèm giờ)
  const isoMatch = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/)
  if (isoMatch) {
    const [, y, m, d] = isoMatch
    return `${y}-${pad2(Number(m))}-${pad2(Number(d))}`
  }

  // VN: dd/MM/yyyy hoặc dd-MM-yyyy (có thể đứng trước hoặc sau giờ)
  const vnMatch = s.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{4})/)
  if (vnMatch) {
    const [, d, m, y] = vnMatch
    const day = Number(d)
    const month = Number(m)
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${y}-${pad2(month)}-${pad2(day)}`
    }
  }

  const parsed = new Date(s)
  if (!Number.isNaN(parsed.getTime())) {
    try {
      const formatted = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(parsed)
      if (/^\d{4}-\d{2}-\d{2}$/.test(formatted)) return formatted
    } catch {
      return `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())}`
    }
  }

  return null
}

function extractShdCodes(raw: string): string[] {
  const text = String(raw || '').trim()
  if (!text) return []
  const found = new Set<string>()

  // 1. Khớp các dòng/cụm có nhãn rõ ràng: SHD:, Số HĐ:, HĐ:, HD:
  const labeledRe = /(?:^|[\n\r,;|\s])(?:SHD|S[ỐO]\s*H[ĐD]|H[ĐD])\s*[:#-]?\s*([A-Za-z]{2,6}[A-Za-z0-9]{4,10})(?![A-Za-z0-9.@])/gi
  let m: RegExpExecArray | null
  while ((m = labeledRe.exec(text)) !== null) {
    const code = m[1].toUpperCase()
    const digitCount = (code.match(/\d/g) || []).length
    if (digitCount >= 3) found.add(code)
  }

  // 2. Khớp mã hợp đồng chuẩn FPT đứng độc lập (VD: SGH636771, SGAFZ8883, SGJ119636...)
  const standaloneRe = /(?:^|[^A-Za-z0-9.@])([A-Za-z]{2,6}\d{4,7})(?![A-Za-z0-9.@])/g
  while ((m = standaloneRe.exec(text)) !== null) {
    found.add(m[1].toUpperCase())
  }

  return Array.from(found)
}

function composeStructuredContent(fields: {
  contractCode?: string
  customerName: string
  customerPhone: string
  customerAddress: string
  detailContent: string
}): string {
  const lines: string[] = []
  const cleanShd = String(fields.contractCode || '').trim().toUpperCase()
  if (cleanShd) {
    lines.push(`SHD: ${cleanShd}`)
  }
  lines.push(
    `Tên KHG: ${fields.customerName.trim()}`,
    `SDT: ${fields.customerPhone.trim()}`,
    `Địa Chỉ: ${fields.customerAddress.trim()}`,
    `Nội Dung chi tiết: ${fields.detailContent.trim()}`
  )
  return lines.join('\n')
}

function renderTaskContent(raw: string): React.ReactNode {
  const text = String(raw || '').trim()
  if (!text) return null
  const structuredRe = /^(SHD|Tên KHG|SDT|SĐT|Địa Chỉ|Nội Dung chi tiết)\s*:/i
  const lines = text.split(/\r?\n/)
  const hasStructured = lines.some((line) => structuredRe.test(line.trim()))
  if (!hasStructured) {
    return <p className="whitespace-pre-wrap text-foreground">{text}</p>
  }
  return (
    <div className="space-y-0.5 text-foreground">
      {lines.map((line, idx) => {
        const match = line.match(/^(SHD|Tên KHG|SDT|SĐT|Địa Chỉ|Nội Dung chi tiết)\s*:\s*(.*)$/i)
        if (match) {
          return (
            <div key={idx} className="leading-relaxed">
              <span className="font-semibold text-muted-foreground">{match[1]}: </span>
              <span className="whitespace-pre-wrap text-foreground">{match[2]}</span>
            </div>
          )
        }
        return (
          <div key={idx} className="whitespace-pre-wrap leading-relaxed">
            {line}
          </div>
        )
      })}
    </div>
  )
}

function statusBadgeClass(status: string): string {
  switch (status) {
    case 'Đã xử lý':
      return 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800/60 dark:bg-emerald-950/50 dark:text-emerald-300'
    case 'Chưa xử lý xong':
      return 'border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-800/60 dark:bg-rose-950/50 dark:text-rose-300'
    case 'Đã nhận':
      return 'border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-800/60 dark:bg-sky-950/50 dark:text-sky-300'
    case 'Đã hủy':
      return 'border-slate-200 bg-slate-100 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
    default:
      return 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800/60 dark:bg-amber-950/50 dark:text-amber-300'
  }
}

const GiaoViecTab: React.FC = () => {
  const [staffList, setStaffList] = useState<FlowStaffItem[]>([])
  const [loadingStaff, setLoadingStaff] = useState(false)
  const [staffQuery, setStaffQuery] = useState('')
  const [staffDropdownOpen, setStaffDropdownOpen] = useState(false)

  const [assigneeEmail, setAssigneeEmail] = useState('')
  const [assigneeInside, setAssigneeInside] = useState('')
  const [assigneeName, setAssigneeName] = useState('')
  const [contractCode, setContractCode] = useState('')
  const [customerName, setCustomerName] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [customerAddress, setCustomerAddress] = useState('')
  const [detailContent, setDetailContent] = useState('')
  const [dueTimeMode, setDueTimeMode] = useState<DueTimeMode>('pick')
  const [dueAt, setDueAt] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [checkingDuplicate, setCheckingDuplicate] = useState(false)
  const [duplicateConfirm, setDuplicateConfirm] = useState<{
    shds: string[]
    matches: AssignedTaskItem[]
  } | null>(null)

  const todayKey = useMemo(() => getTodayVnDateKey(), [])
  const [fromDate, setFromDate] = useState<string>(() => getTodayVnDateKey())
  const [toDate, setToDate] = useState<string>(() => getTodayVnDateKey())
  const [scope, setScope] = useState<TaskScope>('assigned')
  const [statusFilter, setStatusFilter] = useState<string>('Tất cả')
  const [searchText, setSearchText] = useState('')
  const [tasks, setTasks] = useState<AssignedTaskItem[]>([])
  const [loadingTasks, setLoadingTasks] = useState(false)
  const [tasksWarning, setTasksWarning] = useState('')
  const [cancellingId, setCancellingId] = useState<string | null>(null)

  const [notifications, setNotifications] = useState<FlowNotificationItem[]>([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [notifOpen, setNotifOpen] = useState(false)
  const [markingRead, setMarkingRead] = useState(false)

  const knownNotifIdsRef = useRef<Set<string>>(new Set())
  const notifInitializedRef = useRef(false)
  const pickerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const handleOutside = (ev: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(ev.target as Node)) {
        setStaffDropdownOpen(false)
      }
    }
    document.addEventListener('mousedown', handleOutside)
    return () => document.removeEventListener('mousedown', handleOutside)
  }, [])

  const loadStaff = useCallback(async (force = false) => {
    setLoadingStaff(true)
    try {
      const res = await flowActionApi.getStaff(force)
      if (res.ok && Array.isArray(res.items)) {
        setStaffList(res.items)
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Không tải được danh sách nhân sự')
    } finally {
      setLoadingStaff(false)
    }
  }, [])

  const loadTasks = useCallback(
    async (force = false, silent = false) => {
      if (!silent) setLoadingTasks(true)
      try {
        const res = await flowActionApi.getTasks(scope, force)
        if (res.ok && Array.isArray(res.items)) {
          setTasks(res.items)
          setTasksWarning(res.warning || '')
        } else if (!silent && res.msg) {
          toast.error(res.msg)
        }
      } catch (err) {
        if (!silent) {
          toast.error(err instanceof Error ? err.message : 'Không tải được danh sách giao việc')
        }
      } finally {
        if (!silent) setLoadingTasks(false)
      }
    },
    [scope]
  )

  const loadNotifications = useCallback(async (force = false, notifyNew = false) => {
    try {
      const res = await flowActionApi.getNotifications(force)
      if (!res.ok || !Array.isArray(res.items)) return
      setNotifications(res.items)
      setUnreadCount(Number(res.unreadCount || 0))

      if (notifInitializedRef.current && notifyNew) {
        const freshUnread = res.items.filter(
          (item) => !item.daDoc && item.id && !knownNotifIdsRef.current.has(item.id)
        )
        if (freshUnread.length > 0) {
          const newest = freshUnread[0]
          const toastFn =
            newest.loai === 'CHUA_XU_LY_XONG'
              ? toast.warning
              : newest.loai === 'DA_XU_LY'
              ? toast.success
              : toast.info
          toastFn(newest.tieuDe || 'Có cập nhật mới từ Giao Việc', {
            description: newest.noiDung,
            duration: 6000,
          })
          // Tự làm mới bảng danh sách việc khi có thông báo nhận/cập nhật/xử lý mới
          loadTasks(true, true)
        }
      }

      const nextSet = new Set<string>(knownNotifIdsRef.current)
      res.items.forEach((it) => {
        if (it.id) nextSet.add(it.id)
      })
      knownNotifIdsRef.current = nextSet
      notifInitializedRef.current = true
    } catch {
      // Bỏ qua lỗi mạng thoáng qua khi polling nền
    }
  }, [loadTasks])

  useEffect(() => {
    loadStaff()
  }, [loadStaff])

  useEffect(() => {
    loadTasks(false)
  }, [loadTasks])

  useEffect(() => {
    loadNotifications(false, false)
    const timer = window.setInterval(() => {
      loadNotifications(true, true)
    }, 20000)
    return () => window.clearInterval(timer)
  }, [loadNotifications])

  const filteredStaff = useMemo(() => {
    const q = staffQuery.trim().toLowerCase()
    if (!q) return staffList.slice(0, 40)
    return staffList
      .filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.inside.toLowerCase().includes(q) ||
          s.email.toLowerCase().includes(q) ||
          s.block.toLowerCase().includes(q) ||
          s.code.toLowerCase().includes(q)
      )
      .slice(0, 40)
  }, [staffList, staffQuery])

  const activeDatePreset: DatePresetKey = useMemo(() => {
    if (!fromDate && !toDate) return 'all'
    if (fromDate === todayKey && toDate === todayKey) return 'today'
    const yesterdayKey = shiftDateKey(todayKey, -1)
    if (fromDate === yesterdayKey && toDate === yesterdayKey) return 'yesterday'
    const sevenDaysKey = shiftDateKey(todayKey, -6)
    if (fromDate === sevenDaysKey && toDate === todayKey) return '7days'
    const monthStartKey = `${todayKey.slice(0, 7)}-01`
    if (fromDate === monthStartKey && toDate === todayKey) return 'month'
    return 'custom'
  }, [fromDate, toDate, todayKey])

  const applyDatePreset = (preset: Exclude<DatePresetKey, 'custom'>) => {
    if (preset === 'today') {
      setFromDate(todayKey)
      setToDate(todayKey)
    } else if (preset === 'yesterday') {
      const y = shiftDateKey(todayKey, -1)
      setFromDate(y)
      setToDate(y)
    } else if (preset === '7days') {
      setFromDate(shiftDateKey(todayKey, -6))
      setToDate(todayKey)
    } else if (preset === 'month') {
      setFromDate(`${todayKey.slice(0, 7)}-01`)
      setToDate(todayKey)
    } else {
      setFromDate('')
      setToDate('')
    }
  }

  const dateRangeLabel = useMemo(() => {
    if (!fromDate && !toDate) return 'Tất cả thời gian'
    if (fromDate && toDate && fromDate === toDate) {
      return fromDate === todayKey
        ? `Hôm nay (${formatDateKeyVn(fromDate)})`
        : `Ngày ${formatDateKeyVn(fromDate)}`
    }
    if (fromDate && toDate) {
      return `${formatDateKeyVn(fromDate)} → ${formatDateKeyVn(toDate)}`
    }
    if (fromDate) return `Từ ${formatDateKeyVn(fromDate)}`
    return `Đến ${formatDateKeyVn(toDate)}`
  }, [fromDate, toDate, todayKey])

  const dateFilteredTasks = useMemo(() => {
    if (!fromDate && !toDate) return tasks
    const start = fromDate && toDate && fromDate > toDate ? toDate : fromDate
    const end = fromDate && toDate && fromDate > toDate ? fromDate : toDate
    return tasks.filter((item) => {
      const key = extractDateKey(item.ngayGiao)
      if (!key) return false
      if (start && key < start) return false
      if (end && key > end) return false
      return true
    })
  }, [tasks, fromDate, toDate])

  const stats = useMemo(() => {
    let assigned = 0
    let accepted = 0
    let incomplete = 0
    let done = 0
    let cancelled = 0
    for (const t of dateFilteredTasks) {
      if (t.tinhTrang === 'Đã xử lý') done += 1
      else if (t.tinhTrang === 'Chưa xử lý xong') incomplete += 1
      else if (t.tinhTrang === 'Đã nhận') accepted += 1
      else if (t.tinhTrang === 'Đã hủy') cancelled += 1
      else if (t.tinhTrang === 'Đã giao') assigned += 1
    }
    return { total: dateFilteredTasks.length, assigned, accepted, incomplete, done, cancelled }
  }, [dateFilteredTasks])

  const filteredTasks = useMemo(() => {
    const q = searchText.trim().toLowerCase()
    return dateFilteredTasks.filter((item) => {
      if (statusFilter !== 'Tất cả' && item.tinhTrang !== statusFilter) return false
      if (!q) return true
      return (
        item.maViec.toLowerCase().includes(q) ||
        item.nhanSuTen.toLowerCase().includes(q) ||
        item.nhanSuMail.toLowerCase().includes(q) ||
        item.insideAccount.toLowerCase().includes(q) ||
        item.noiDungGiao.toLowerCase().includes(q) ||
        item.ketQuaXuLy.toLowerCase().includes(q)
      )
    })
  }, [dateFilteredTasks, statusFilter, searchText])

  const composedContent = useMemo(
    () =>
      composeStructuredContent({
        contractCode,
        customerName,
        customerPhone,
        customerAddress,
        detailContent,
      }),
    [contractCode, customerName, customerPhone, customerAddress, detailContent]
  )

  const currentFormShds = useMemo(() => {
    const set = new Set<string>()
    const direct = contractCode.trim().toUpperCase()
    if (direct && /[A-Za-z]/.test(direct) && /\d/.test(direct) && direct.length >= 5) {
      set.add(direct)
    }
    extractShdCodes(`${direct ? `SHD: ${direct}\n` : ''}${detailContent}`).forEach((c) => set.add(c))
    return Array.from(set)
  }, [contractCode, detailContent])

  const findSameDayDuplicateTasks = useCallback(
    (shds: string[], pool: AssignedTaskItem[]): { shds: string[]; matches: AssignedTaskItem[] } => {
      if (shds.length === 0) return { shds: [], matches: [] }
      const targetSet = new Set(shds.map((s) => s.toUpperCase()))
      const matchedShds = new Set<string>()
      const matches: AssignedTaskItem[] = []
      const seenTaskIds = new Set<string>()

      for (const task of pool) {
        if (task.tinhTrang === 'Đã hủy') continue
        if (extractDateKey(task.ngayGiao) !== todayKey) continue
        const taskShds = extractShdCodes(task.noiDungGiao)
        const overlap = taskShds.filter((code) => targetSet.has(code))
        if (overlap.length > 0) {
          overlap.forEach((c) => matchedShds.add(c))
          const dedupId = task.maViec || `${task.ngayGiao}-${task.nhanSuMail}-${task.noiDungGiao}`
          if (!seenTaskIds.has(dedupId)) {
            seenTaskIds.add(dedupId)
            matches.push(task)
          }
        }
      }
      return { shds: Array.from(matchedShds), matches }
    },
    [todayKey]
  )

  const liveDuplicateInfo = useMemo(
    () => findSameDayDuplicateTasks(currentFormShds, tasks),
    [currentFormShds, tasks, findSameDayDuplicateTasks]
  )

  const handleSelectStaff = (s: FlowStaffItem) => {
    setAssigneeEmail(s.email)
    setAssigneeInside(s.inside)
    setAssigneeName(s.name)
    setStaffQuery(`${s.name}${s.inside ? ` (${s.inside})` : ''}`)
    setStaffDropdownOpen(false)
  }

  const handleClearAssignee = () => {
    setAssigneeEmail('')
    setAssigneeInside('')
    setAssigneeName('')
    setStaffQuery('')
  }

  const performCreateTask = async () => {
    const cleanEmail = assigneeEmail.trim().toLowerCase()
    const cleanInside = assigneeInside.trim()
    const cleanContent = composeStructuredContent({
      contractCode,
      customerName,
      customerPhone,
      customerAddress,
      detailContent,
    })

    setSubmitting(true)
    try {
      const res = await flowActionApi.createTask({
        assigneeEmail: cleanEmail,
        assigneeInside: cleanInside,
        assigneeName: assigneeName.trim(),
        content: cleanContent,
        dueAt: dueAt.trim(),
      })
      if (!res.ok) {
        toast.error(res.msg || 'Không thể giao việc.')
        return
      }
      toast.success(res.msg || 'Đã giao việc thành công!')
      setContractCode('')
      setCustomerName('')
      setCustomerPhone('')
      setCustomerAddress('')
      setDetailContent('')
      setDueAt('')
      setDuplicateConfirm(null)
      await loadTasks(true)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Lỗi gửi giao việc.')
    } finally {
      setSubmitting(false)
    }
  }

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanEmail = assigneeEmail.trim().toLowerCase()
    const cleanInside = assigneeInside.trim()
    if (!cleanEmail && !cleanInside) {
      toast.error('Vui lòng chọn nhân sự hoặc nhập Email / Inside Account nhận việc.')
      return
    }
    if (!customerName.trim()) {
      toast.error('Vui lòng nhập Tên KHG.')
      return
    }
    if (!customerPhone.trim()) {
      toast.error('Vui lòng nhập SĐT khách hàng.')
      return
    }
    if (!customerAddress.trim()) {
      toast.error('Vui lòng nhập Địa Chỉ khách hàng.')
      return
    }
    if (!detailContent.trim()) {
      toast.error('Vui lòng nhập Nội Dung chi tiết.')
      return
    }
    const cleanContent = composeStructuredContent({
      contractCode,
      customerName,
      customerPhone,
      customerAddress,
      detailContent,
    })
    if (cleanContent.length > 2000) {
      toast.error('Tổng nội dung giao việc tối đa 2000 ký tự.')
      return
    }

    // Kiểm tra trùng SHD trong cùng ngày hôm nay (không apply liền để tránh giao trùng)
    if (currentFormShds.length > 0) {
      setCheckingDuplicate(true)
      try {
        let checkPool = tasks
        try {
          const freshAll = await flowActionApi.getTasks('all', true)
          if (freshAll.ok && Array.isArray(freshAll.items)) {
            checkPool = freshAll.items
          }
        } catch {
          // fallback về danh sách tasks hiện có trên giao diện
        }
        const dup = findSameDayDuplicateTasks(currentFormShds, checkPool)
        if (dup.matches.length > 0) {
          setDuplicateConfirm(dup)
          toast.warning(
            `Cảnh báo trùng SHD (${dup.shds.join(', ')}) đã giao trong hôm nay! Vui lòng kiểm tra trước khi xác nhận.`
          )
          return
        }
      } finally {
        setCheckingDuplicate(false)
      }
    }

    await performCreateTask()
  }

  const handleCancelTask = async (taskId: string) => {
    if (!window.confirm(`Xác nhận hủy đầu việc ${taskId}?`)) return
    setCancellingId(taskId)
    try {
      const res = await flowActionApi.cancelTask(taskId)
      if (!res.ok) {
        toast.error(res.msg || 'Không thể hủy đầu việc.')
        return
      }
      toast.success(res.msg || `Đã hủy ${taskId}`)
      await loadTasks(true)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Lỗi khi hủy đầu việc.')
    } finally {
      setCancellingId(null)
    }
  }

  const handleMarkRead = async (notifId?: string, markAll = false) => {
    setMarkingRead(true)
    try {
      await flowActionApi.markNotificationRead({ notifId, markAll })
      await loadNotifications(true, false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Không cập nhật được trạng thái thông báo.')
    } finally {
      setMarkingRead(false)
    }
  }

  return (
    <div className="space-y-4 pb-6">
      {/* Bộ lọc thời gian ngày giao (mặc định: Hôm nay) — áp dụng chung cho KPI cards & danh sách */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border bg-card px-3.5 py-2.5 shadow-xs">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <Calendar className="h-4 w-4 text-primary" />
            <span>Ngày giao:</span>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ['today', 'Hôm nay'],
                ['yesterday', 'Hôm qua'],
                ['7days', '7 ngày'],
                ['month', 'Tháng này'],
                ['all', 'Tất cả'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => applyDatePreset(key)}
                className={cn(
                  'rounded-lg px-2.5 py-1 text-xs font-semibold transition-colors',
                  activeDatePreset === key
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'bg-muted text-muted-foreground hover:text-foreground'
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">Từ</span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              className="h-8 rounded-lg border border-input bg-background px-2 text-xs text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] font-medium text-muted-foreground">Đến</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              className="h-8 rounded-lg border border-input bg-background px-2 text-xs text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </div>
          {(fromDate !== todayKey || toDate !== todayKey) && (
            <button
              type="button"
              onClick={() => applyDatePreset('today')}
              className="rounded-lg border border-border px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
              title="Về mặc định hôm nay"
            >
              Về hôm nay
            </button>
          )}
        </div>
      </div>

      {/* KPI strip (chịu ảnh hưởng chung của bộ lọc ngày giao) */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-5">
        <button
          type="button"
          onClick={() => setStatusFilter('Tất cả')}
          className={cn(
            'rounded-xl border bg-card p-3 text-left shadow-xs transition-all hover:border-primary/50',
            statusFilter === 'Tất cả' ? 'border-primary/60 ring-1 ring-primary/20' : 'border-border'
          )}
        >
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>Tổng đầu việc</span>
            <ClipboardList className="h-4 w-4 text-primary" />
          </div>
          <p className="mt-1 text-2xl font-bold text-foreground">{stats.total}</p>
          <p className="mt-0.5 truncate text-[10px] text-muted-foreground">{dateRangeLabel}</p>
        </button>
        <button
          type="button"
          onClick={() => setStatusFilter('Đã giao')}
          className={cn(
            'rounded-xl border bg-amber-50/60 p-3 text-left shadow-xs transition-all hover:border-amber-400 dark:bg-amber-950/20',
            statusFilter === 'Đã giao'
              ? 'border-amber-500 ring-1 ring-amber-400/40'
              : 'border-amber-200/80 dark:border-amber-900/50'
          )}
        >
          <div className="flex items-center justify-between text-xs text-amber-700 dark:text-amber-300">
            <span>Đã giao (chờ nhận)</span>
            <Clock className="h-4 w-4" />
          </div>
          <p className="mt-1 text-2xl font-bold text-amber-800 dark:text-amber-200">{stats.assigned}</p>
          <p className="mt-0.5 truncate text-[10px] text-amber-700/70 dark:text-amber-300/70">
            {dateRangeLabel}
          </p>
        </button>
        <button
          type="button"
          onClick={() => setStatusFilter('Đã nhận')}
          className={cn(
            'rounded-xl border bg-sky-50/60 p-3 text-left shadow-xs transition-all hover:border-sky-400 dark:bg-sky-950/20',
            statusFilter === 'Đã nhận'
              ? 'border-sky-500 ring-1 ring-sky-400/40'
              : 'border-sky-200/80 dark:border-sky-900/50'
          )}
        >
          <div className="flex items-center justify-between text-xs text-sky-700 dark:text-sky-300">
            <span>Đã nhận (đang xử lý)</span>
            <UserCheck className="h-4 w-4" />
          </div>
          <p className="mt-1 text-2xl font-bold text-sky-800 dark:text-sky-200">{stats.accepted}</p>
          <p className="mt-0.5 truncate text-[10px] text-sky-700/70 dark:text-sky-300/70">
            {dateRangeLabel}
          </p>
        </button>
        <button
          type="button"
          onClick={() => setStatusFilter('Chưa xử lý xong')}
          className={cn(
            'rounded-xl border bg-rose-50/60 p-3 text-left shadow-xs transition-all hover:border-rose-400 dark:bg-rose-950/20',
            statusFilter === 'Chưa xử lý xong'
              ? 'border-rose-500 ring-1 ring-rose-400/40'
              : 'border-rose-200/80 dark:border-rose-900/50'
          )}
        >
          <div className="flex items-center justify-between text-xs text-rose-700 dark:text-rose-300">
            <span>Chưa xử lý xong</span>
            <AlertTriangle className="h-4 w-4" />
          </div>
          <p className="mt-1 text-2xl font-bold text-rose-800 dark:text-rose-200">
            {stats.incomplete}
          </p>
          <p className="mt-0.5 truncate text-[10px] text-rose-700/70 dark:text-rose-300/70">
            {dateRangeLabel}
          </p>
        </button>
        <button
          type="button"
          onClick={() => setStatusFilter('Đã xử lý')}
          className={cn(
            'rounded-xl border bg-emerald-50/60 p-3 text-left shadow-xs transition-all hover:border-emerald-400 dark:bg-emerald-950/20',
            statusFilter === 'Đã xử lý'
              ? 'border-emerald-500 ring-1 ring-emerald-400/40'
              : 'border-emerald-200/80 dark:border-emerald-900/50'
          )}
        >
          <div className="flex items-center justify-between text-xs text-emerald-700 dark:text-emerald-300">
            <span>Đã xử lý xong</span>
            <CheckCircle2 className="h-4 w-4" />
          </div>
          <p className="mt-1 text-2xl font-bold text-emerald-800 dark:text-emerald-200">{stats.done}</p>
          <p className="mt-0.5 truncate text-[10px] text-emerald-700/70 dark:text-emerald-300/70">
            {dateRangeLabel}
          </p>
        </button>
      </div>

      {/* Warning banner if Code.gs chưa deploy bản mới */}
      {tasksWarning && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold">Đang đọc chế độ dự phòng từ Google Sheet CSV</p>
            <p className="mt-0.5 opacity-90">{tasksWarning}</p>
          </div>
        </div>
      )}

      {/* Action bar: Thông báo phản hồi từ User + Làm mới */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5">
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="inline-flex h-2 w-2 rounded-full bg-emerald-500" />
          <span>
            Đồng bộ trực tiếp với Sheet <strong>Giao Việc</strong> (GID 144919615) &{' '}
            <strong>Thông Báo</strong> (GID 1123737105)
          </span>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant={notifOpen ? 'default' : 'outline'}
            size="sm"
            onClick={() => {
              setNotifOpen((prev) => !prev)
              if (!notifOpen) loadNotifications(true, false)
            }}
            className="relative h-8 gap-1.5 text-xs"
          >
            <Bell className="h-3.5 w-3.5" />
            <span>Thông báo phản hồi</span>
            {unreadCount > 0 && (
              <span className="ml-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-rose-600 px-1.5 text-[10px] font-bold text-white">
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            )}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              loadTasks(true)
              loadNotifications(true, false)
            }}
            disabled={loadingTasks}
            className="h-8 gap-1.5 text-xs"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', loadingTasks && 'animate-spin')} />
            <span>Làm mới</span>
          </Button>
        </div>
      </div>

      {/* Collapsible Notifications Panel */}
      {notifOpen && (
        <div className="rounded-xl border border-primary/25 bg-card p-3.5 shadow-sm">
          <div className="mb-2.5 flex items-center justify-between gap-2 border-b border-border pb-2">
            <div className="flex items-center gap-2">
              <Bell className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-bold text-foreground">
                Thông báo nhận việc, cập nhật & hoàn thành ({unreadCount} chưa đọc)
              </h3>
            </div>
            <div className="flex items-center gap-1.5">
              {unreadCount > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={markingRead}
                  onClick={() => handleMarkRead(undefined, true)}
                  className="h-7 gap-1 px-2 text-xs text-primary"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  <span>Đánh dấu tất cả đã đọc</span>
                </Button>
              )}
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-7 w-7"
                onClick={() => setNotifOpen(false)}
              >
                <X className="h-4 w-4" />
              </Button>
            </div>
          </div>

          {notifications.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">
              Chưa có thông báo phản hồi nào từ nhân sự.
            </p>
          ) : (
            <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
              {notifications.map((n) => (
                <div
                  key={n.id || `${n.maViec}-${n.thoiGian}`}
                  className={cn(
                    'flex items-start justify-between gap-3 rounded-lg border p-2.5 text-xs transition-colors',
                    n.daDoc
                      ? 'border-border bg-muted/20 text-muted-foreground'
                      : 'border-primary/30 bg-primary/5 text-foreground'
                  )}
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={cn(
                          'rounded px-1.5 py-0.5 text-[10px] font-bold uppercase',
                          n.loai === 'DA_XU_LY'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                            : n.loai === 'CHUA_XU_LY_XONG'
                            ? 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300'
                            : n.loai === 'DA_NHAN'
                            ? 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300'
                            : 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300'
                        )}
                      >
                        {n.loai === 'DA_XU_LY'
                          ? 'Đã xử lý'
                          : n.loai === 'CHUA_XU_LY_XONG'
                          ? 'Chưa xong'
                          : n.loai === 'DA_NHAN'
                          ? 'Đã nhận'
                          : 'Giao mới'}
                      </span>
                      <span className="font-semibold text-foreground">{n.tieuDe}</span>
                      <span className="text-[11px] text-muted-foreground">· {n.thoiGian}</span>
                    </div>
                    <p className="whitespace-pre-wrap text-xs opacity-90">{n.noiDung}</p>
                  </div>
                  {!n.daDoc && n.id && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={markingRead}
                      onClick={() => handleMarkRead(n.id, false)}
                      className="h-7 shrink-0 px-2 text-[11px] text-primary"
                    >
                      Đã đọc
                    </Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Main 2-column responsive layout */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Form gửi giao việc */}
        <form
          onSubmit={handleCreateTask}
          className="space-y-3.5 rounded-xl border border-border bg-card p-4 shadow-xs lg:col-span-4"
        >
          <div className="flex items-center justify-between border-b border-border pb-2.5">
            <div className="flex items-center gap-2">
              <UserPlus className="h-4 w-4 text-primary" />
              <h2 className="text-sm font-bold text-foreground">Tạo & Gửi Giao Việc</h2>
            </div>
            <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
              Mặc định: Đã giao
            </span>
          </div>

          {/* Tìm & chọn nhân sự */}
          <div ref={pickerRef} className="relative space-y-1.5">
            <label className="text-xs font-semibold text-foreground">
              Chọn nhân sự nhận việc <span className="text-rose-500">*</span>
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute top-2.5 left-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                value={staffQuery}
                onFocus={() => setStaffDropdownOpen(true)}
                onChange={(e) => {
                  setStaffQuery(e.target.value)
                  setStaffDropdownOpen(true)
                }}
                placeholder={
                  loadingStaff
                    ? 'Đang tải danh sách nhân sự...'
                    : 'Tìm theo Tên, Inside Account, Email, Block...'
                }
                className="h-9 w-full rounded-lg border border-input bg-background pr-8 pl-8 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
              {(staffQuery || assigneeEmail || assigneeInside) && (
                <button
                  type="button"
                  onClick={handleClearAssignee}
                  className="absolute top-2 right-2 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  title="Xóa chọn"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {staffDropdownOpen && (
              <div className="absolute z-30 mt-1 max-h-56 w-full overflow-y-auto rounded-lg border border-border bg-popover p-1 shadow-lg">
                {filteredStaff.length === 0 ? (
                  <p className="px-2.5 py-2 text-xs text-muted-foreground">
                    Không tìm thấy nhân sự phù hợp. Bạn có thể nhập thủ công Email / Inside bên dưới.
                  </p>
                ) : (
                  filteredStaff.map((s) => (
                    <button
                      key={`${s.email}-${s.inside}`}
                      type="button"
                      onClick={() => handleSelectStaff(s)}
                      className="flex w-full flex-col items-start rounded-md px-2.5 py-1.5 text-left text-xs hover:bg-accent"
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="font-semibold text-foreground">{s.name}</span>
                        {s.block && (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                            {s.block}
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-muted-foreground">
                        {s.inside ? `Inside: ${s.inside}` : ''}
                        {s.inside && s.email ? ' · ' : ''}
                        {s.email}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          {/* Email & Inside Account */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted-foreground">Email nhân sự</label>
              <input
                type="email"
                value={assigneeEmail}
                onChange={(e) => setAssigneeEmail(e.target.value)}
                placeholder="ten@fpt.com"
                className="h-8.5 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-muted-foreground">Inside Account</label>
              <input
                type="text"
                value={assigneeInside}
                onChange={(e) => setAssigneeInside(e.target.value)}
                placeholder="vd: dungnt12"
                className="h-8.5 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] font-medium text-muted-foreground">Tên nhân sự</label>
            <input
              type="text"
              value={assigneeName}
              onChange={(e) => setAssigneeName(e.target.value)}
              placeholder="Họ và tên"
              className="h-8.5 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </div>

          {/* Thời gian / Hạn xử lý: Chọn giờ hoặc Tự điền */}
          <div className="space-y-1.5 rounded-lg border border-border/80 bg-muted/25 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1 text-xs font-semibold text-foreground">
                <Clock className="h-3.5 w-3.5 text-primary" />
                <span>Thời gian (không bắt buộc)</span>
              </label>
              <div className="inline-flex rounded-md border border-border bg-background p-0.5 text-[10px] font-semibold">
                <button
                  type="button"
                  onClick={() => setDueTimeMode('pick')}
                  className={cn(
                    'rounded px-2 py-0.5 transition-colors',
                    dueTimeMode === 'pick'
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  Chọn giờ
                </button>
                <button
                  type="button"
                  onClick={() => setDueTimeMode('custom')}
                  className={cn(
                    'rounded px-2 py-0.5 transition-colors',
                    dueTimeMode === 'custom'
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  )}
                >
                  Tự điền
                </button>
              </div>
            </div>

            {dueTimeMode === 'pick' ? (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <input
                    type="time"
                    value={/^\d{2}:\d{2}$/.test(dueAt) ? dueAt : ''}
                    onChange={(e) => setDueAt(e.target.value)}
                    className="h-8.5 flex-1 rounded-lg border border-input bg-background px-2.5 text-xs text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                  />
                  {dueAt && (
                    <button
                      type="button"
                      onClick={() => setDueAt('')}
                      className="flex h-8.5 w-8.5 shrink-0 items-center justify-center rounded-lg border border-input bg-background text-muted-foreground hover:bg-muted hover:text-foreground"
                      title="Xóa thời gian"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1">
                  {QUICK_TIME_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setDueAt(preset)}
                      className={cn(
                        'rounded-md border px-2 py-0.5 text-[10px] font-semibold transition-colors',
                        dueAt === preset
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground'
                      )}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                {dueAt && !/^\d{2}:\d{2}$/.test(dueAt) && (
                  <p className="text-[10px] text-amber-600 dark:text-amber-400">
                    Đang lưu dạng tự điền: <strong>{dueAt}</strong> (chuyển sang &quot;Tự điền&quot; để sửa)
                  </p>
                )}
              </div>
            ) : (
              <div className="relative">
                <input
                  type="text"
                  maxLength={80}
                  value={dueAt}
                  onChange={(e) => setDueAt(e.target.value)}
                  placeholder="VD: Trước 10h30, 14:00 - 16:00, trong ngày..."
                  className="h-8.5 w-full rounded-lg border border-input bg-background pr-8 pl-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
                {dueAt && (
                  <button
                    type="button"
                    onClick={() => setDueAt('')}
                    className="absolute top-2 right-2 rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                    title="Xóa thời gian"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Nội dung giao việc: 4 dòng cố định (Tên KHG / SDT / Địa Chỉ / Nội Dung chi tiết) */}
          <div className="space-y-2.5 rounded-lg border border-border/80 bg-muted/20 p-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground">
                Nội dung giao việc <span className="text-rose-500">*</span>
              </span>
              <span
                className={cn(
                  'text-[11px]',
                  composedContent.length > 2000 ? 'font-bold text-rose-600' : 'text-muted-foreground'
                )}
              >
                {composedContent.length}/2000
              </span>
            </div>

            <div className="space-y-1">
              <label className="flex items-center justify-between text-[11px] font-medium text-foreground">
                <span className="flex items-center gap-1">
                  <ClipboardList className="h-3 w-3 text-muted-foreground" />
                  <span>Số hợp đồng (SHD)</span>
                </span>
                <span className="text-[10px] text-muted-foreground">Tự cảnh báo nếu trùng trong ngày</span>
              </label>
              <input
                type="text"
                value={contractCode}
                onChange={(e) => setContractCode(e.target.value.toUpperCase())}
                placeholder="VD: SGH636771, SGAFZ8883..."
                className="h-8.5 w-full rounded-lg border border-input bg-background px-2.5 text-xs font-medium uppercase text-foreground placeholder:font-normal placeholder:normal-case placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
              <div className="space-y-1">
                <label className="flex items-center gap-1 text-[11px] font-medium text-foreground">
                  <User className="h-3 w-3 text-muted-foreground" />
                  <span>
                    Tên KHG <span className="text-rose-500">*</span>
                  </span>
                </label>
                <input
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Nhập họ tên khách hàng"
                  className="h-8.5 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>

              <div className="space-y-1">
                <label className="flex items-center gap-1 text-[11px] font-medium text-foreground">
                  <Phone className="h-3 w-3 text-muted-foreground" />
                  <span>
                    SĐT <span className="text-rose-500">*</span>
                  </span>
                </label>
                <input
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="VD: 0901234567"
                  className="h-8.5 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
            </div>

            <div className="space-y-1">
              <label className="flex items-center gap-1 text-[11px] font-medium text-foreground">
                <MapPin className="h-3 w-3 text-muted-foreground" />
                <span>
                  Địa Chỉ <span className="text-rose-500">*</span>
                </span>
              </label>
              <input
                type="text"
                value={customerAddress}
                onChange={(e) => setCustomerAddress(e.target.value)}
                placeholder="Nhập địa chỉ khách hàng"
                className="h-8.5 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>

            <div className="space-y-1">
              <label className="flex items-center gap-1 text-[11px] font-medium text-foreground">
                <FileText className="h-3 w-3 text-muted-foreground" />
                <span>
                  Nội Dung chi tiết <span className="text-rose-500">*</span>
                </span>
              </label>
              <textarea
                rows={4}
                maxLength={1800}
                value={detailContent}
                onChange={(e) => setDetailContent(e.target.value)}
                placeholder="Nhập chi tiết đầu việc cần xử lý (Số HĐ, yêu cầu cụ thể...)"
                className="w-full resize-y rounded-lg border border-input bg-background p-2.5 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
              />
            </div>

            {liveDuplicateInfo.matches.length > 0 && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">
                    Phát hiện trùng SHD trong hôm nay: {liveDuplicateInfo.shds.join(', ')}
                  </p>
                  <p className="mt-0.5 opacity-90">
                    Đã có {liveDuplicateInfo.matches.length} đầu việc cùng SHD hôm nay (
                    {liveDuplicateInfo.matches
                      .slice(0, 2)
                      .map((t) => `${t.maViec} · ${t.nhanSuTen || t.insideAccount || t.nhanSuMail}`)
                      .join('; ')}
                    ). Hệ thống sẽ hỏi xác nhận trước khi gửi.
                  </p>
                </div>
              </div>
            )}
          </div>

          <Button type="submit" disabled={submitting || checkingDuplicate} className="w-full gap-2">
            {submitting || checkingDuplicate ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
            <span>
              {checkingDuplicate
                ? 'Đang kiểm tra trùng SHD...'
                : submitting
                ? 'Đang gửi giao việc...'
                : 'Gửi giao việc ngay'}
            </span>
          </Button>
        </form>

        {/* Bảng quản lý danh sách việc đã giao */}
        <div className="flex min-w-0 flex-col rounded-xl border border-border bg-card p-4 shadow-xs lg:col-span-8">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setScope('assigned')}
                className={cn(
                  'rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors',
                  scope === 'assigned'
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-muted text-muted-foreground hover:text-foreground'
                )}
              >
                Việc tôi giao
              </button>
              <button
                type="button"
                onClick={() => setScope('all')}
                className={cn(
                  'rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors',
                  scope === 'all'
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-muted text-muted-foreground hover:text-foreground'
                )}
              >
                Toàn bộ
              </button>
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-muted-foreground" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Lọc mã việc, nhân sự, nội dung..."
                className="h-8 w-full rounded-lg border border-input bg-background pr-3 pl-8 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
              />
            </div>
          </div>

          {/* Status filter chips */}
          <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {STATUS_FILTERS.map((st) => {
                const count =
                  st === 'Tất cả'
                    ? stats.total
                    : st === 'Đã giao'
                    ? stats.assigned
                    : st === 'Đã nhận'
                    ? stats.accepted
                    : st === 'Chưa xử lý xong'
                    ? stats.incomplete
                    : st === 'Đã xử lý'
                    ? stats.done
                    : stats.cancelled
                return (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={cn(
                      'rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors',
                      statusFilter === st
                        ? 'border-primary bg-primary/10 text-primary'
                        : 'border-border bg-background text-muted-foreground hover:bg-muted'
                    )}
                  >
                    {st} ({count})
                  </button>
                )
              })}
            </div>
            <span className="text-[11px] text-muted-foreground">
              Hiển thị <strong>{filteredTasks.length}</strong> / {stats.total} việc ({dateRangeLabel})
            </span>
          </div>

          {/* Content area */}
          <div className="mt-3 min-w-0 flex-1">
            {loadingTasks && tasks.length === 0 ? (
              <div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Đang tải danh sách giao việc...</span>
              </div>
            ) : filteredTasks.length === 0 ? (
              <div className="rounded-lg border border-dashed border-border py-10 text-center text-xs text-muted-foreground">
                Chưa có đầu việc nào khớp bộ lọc hiện tại.
              </div>
            ) : (
              <>
                {/* Desktop table */}
                <div className="hidden overflow-x-auto rounded-lg border border-border md:block">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="bg-muted/60 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      <tr>
                        <th className="px-3 py-2.5">Mã / Thời gian</th>
                        <th className="px-3 py-2.5">Nhân sự nhận</th>
                        <th className="px-3 py-2.5">Nội dung & Kết quả xử lý</th>
                        <th className="px-3 py-2.5">Tình trạng</th>
                        <th className="px-3 py-2.5 text-right">Thao tác</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {filteredTasks.map((t) => (
                        <tr key={t.maViec} className="align-top hover:bg-muted/30">
                          <td className="whitespace-nowrap px-3 py-2.5">
                            <div className="font-bold text-primary">{t.maViec}</div>
                            <div className="mt-0.5 text-[11px] text-muted-foreground">{t.ngayGiao}</div>
                            {t.hanXuLy && (
                              <div className="mt-0.5 text-[11px] font-medium text-amber-600 dark:text-amber-400">
                                Hạn: {t.hanXuLy}
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="font-semibold text-foreground">{t.nhanSuTen || '—'}</div>
                            {t.insideAccount && (
                              <div className="text-[11px] font-medium text-primary">
                                Inside: {t.insideAccount}
                              </div>
                            )}
                            {t.nhanSuMail && (
                              <div className="text-[11px] text-muted-foreground">{t.nhanSuMail}</div>
                            )}
                          </td>
                          <td className="max-w-md px-3 py-2.5">
                            {renderTaskContent(t.noiDungGiao)}
                            {t.thoiGianNhan && (
                              <p className="mt-1 text-[11px] text-sky-700 dark:text-sky-300">
                                Nhận lúc: {t.thoiGianNhan}
                              </p>
                            )}
                            {t.ketQuaXuLy && (
                              <div
                                className={cn(
                                  'mt-1.5 rounded-md border p-2 text-[11px]',
                                  t.tinhTrang === 'Đã xử lý'
                                    ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200'
                                    : 'border-rose-200 bg-rose-50/70 text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200'
                                )}
                              >
                                <span className="font-bold">
                                  {t.tinhTrang === 'Đã xử lý'
                                    ? 'Kết quả xử lý: '
                                    : 'Cập nhật chưa xử lý xong: '}
                                </span>
                                <span className="whitespace-pre-wrap">{t.ketQuaXuLy}</span>
                                {t.tinhTrang === 'Đã xử lý' && t.thoiGianHoanThanh && (
                                  <div className="mt-0.5 text-[10px] opacity-80">
                                    Hoàn thành: {t.thoiGianHoanThanh}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5">
                            <span
                              className={cn(
                                'inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-bold',
                                statusBadgeClass(t.tinhTrang)
                              )}
                            >
                              {t.tinhTrang}
                            </span>
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-right">
                            {t.tinhTrang !== 'Đã xử lý' && t.tinhTrang !== 'Đã hủy' ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={cancellingId === t.maViec}
                                onClick={() => handleCancelTask(t.maViec)}
                                className="h-7 gap-1 px-2 text-xs text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-950/40"
                              >
                                {cancellingId === t.maViec ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <XCircle className="h-3.5 w-3.5" />
                                )}
                                <span>Hủy</span>
                              </Button>
                            ) : (
                              <span className="text-[11px] text-muted-foreground">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile cards */}
                <div className="space-y-2.5 md:hidden">
                  {filteredTasks.map((t) => (
                    <div
                      key={t.maViec}
                      className="space-y-2 rounded-xl border border-border bg-background p-3 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <span className="font-bold text-primary">{t.maViec}</span>
                          <p className="text-[11px] text-muted-foreground">{t.ngayGiao}</p>
                        </div>
                        <span
                          className={cn(
                            'rounded-full border px-2 py-0.5 text-[11px] font-bold',
                            statusBadgeClass(t.tinhTrang)
                          )}
                        >
                          {t.tinhTrang}
                        </span>
                      </div>

                      <div className="rounded-lg bg-muted/50 px-2.5 py-1.5">
                        <div className="font-semibold text-foreground">{t.nhanSuTen || '—'}</div>
                        <div className="text-[11px] text-muted-foreground">
                          {[t.insideAccount && `Inside: ${t.insideAccount}`, t.nhanSuMail]
                            .filter(Boolean)
                            .join(' · ')}
                        </div>
                      </div>

                      <div>{renderTaskContent(t.noiDungGiao)}</div>
                      {t.hanXuLy && (
                        <p className="text-[11px] font-medium text-amber-600 dark:text-amber-400">
                          Hạn xử lý: {t.hanXuLy}
                        </p>
                      )}
                      {t.thoiGianNhan && (
                        <p className="text-[11px] text-sky-700 dark:text-sky-300">
                          Nhận lúc: {t.thoiGianNhan}
                        </p>
                      )}
                      {t.ketQuaXuLy && (
                        <div
                          className={cn(
                            'rounded-md border p-2 text-[11px]',
                            t.tinhTrang === 'Đã xử lý'
                              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200'
                              : 'border-rose-200 bg-rose-50/70 text-rose-900 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200'
                          )}
                        >
                          <span className="font-bold">
                            {t.tinhTrang === 'Đã xử lý' ? 'Kết quả: ' : 'Chưa xử lý xong: '}
                          </span>
                          <span className="whitespace-pre-wrap">{t.ketQuaXuLy}</span>
                          {t.tinhTrang === 'Đã xử lý' && t.thoiGianHoanThanh && (
                            <div className="mt-0.5 text-[10px] opacity-80">
                              Hoàn thành: {t.thoiGianHoanThanh}
                            </div>
                          )}
                        </div>
                      )}

                      {t.tinhTrang !== 'Đã xử lý' && t.tinhTrang !== 'Đã hủy' && (
                        <div className="flex justify-end pt-1">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={cancellingId === t.maViec}
                            onClick={() => handleCancelTask(t.maViec)}
                            className="h-7 gap-1 border-rose-200 px-2.5 text-xs text-rose-600"
                          >
                            <XCircle className="h-3.5 w-3.5" />
                            <span>Hủy việc</span>
                          </Button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Modal cảnh báo trùng SHD trong cùng ngày (không apply liền để tránh giao trùng) */}
      {duplicateConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-[1px]"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-lg rounded-2xl border border-amber-300 bg-card p-5 shadow-xl dark:border-amber-800">
            <div className="flex items-start gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-sm font-bold text-foreground">
                  Cảnh báo trùng Số Hợp Đồng trong ngày hôm nay
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  SHD{' '}
                  <span className="inline-flex flex-wrap gap-1 align-middle">
                    {duplicateConfirm.shds.map((code) => (
                      <span
                        key={code}
                        className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[11px] font-bold text-amber-900 dark:bg-amber-950 dark:text-amber-200"
                      >
                        {code}
                      </span>
                    ))}
                  </span>{' '}
                  đã được giao trong ngày <strong>{formatDateKeyVn(todayKey)}</strong>. Hệ thống đã
                  tạm dừng chưa gửi để tránh giao trùng.
                </p>
              </div>
            </div>

            <div className="mt-3.5 max-h-60 space-y-2 overflow-y-auto pr-1">
              {duplicateConfirm.matches.map((task) => (
                <div
                  key={task.maViec || `${task.ngayGiao}-${task.nhanSuMail}`}
                  className="rounded-xl border border-border bg-muted/40 p-2.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-primary">{task.maViec || '—'}</span>
                      <span className="text-[11px] text-muted-foreground">{task.ngayGiao}</span>
                    </div>
                    <span
                      className={cn(
                        'rounded-full border px-2 py-0.5 text-[10px] font-bold',
                        statusBadgeClass(task.tinhTrang)
                      )}
                    >
                      {task.tinhTrang}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-foreground">
                    <span className="font-semibold">Nhân sự nhận: </span>
                    <span>
                      {task.nhanSuTen || '—'}
                      {task.insideAccount ? ` (${task.insideAccount})` : ''}
                    </span>
                  </div>
                  <div className="mt-1 line-clamp-3 whitespace-pre-wrap text-[11px] text-muted-foreground">
                    {task.noiDungGiao}
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={submitting}
                onClick={() => setDuplicateConfirm(null)}
              >
                Hủy / Kiểm tra lại
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={submitting}
                onClick={performCreateTask}
                className="gap-1.5 bg-amber-600 text-white hover:bg-amber-700"
              >
                {submitting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                <span>Vẫn giao việc (xác nhận trùng)</span>
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default GiaoViecTab

import React, { useEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowRight,
  Camera,
  CheckCircle2,
  Cpu,
  FileX2,
  FlaskConical,
  ImageIcon,
  Network,
  RefreshCw,
  Rocket,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Users,
  X,
  Zap,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useLanguage } from '@/contexts/LanguageContext'
import { mobileAppApi } from './api'
import { ManualBatchPanel } from './ManualBatchPanel'
import { OspAdminPanel } from './OspAdminPanel'
import { RecallPortPanel } from './RecallPortPanel'
import { ResetMacPanel } from './ResetMacPanel'
import { Search360Panel } from './Search360Panel'
import { SpamChannelPanel } from './SpamChannelPanel'
import { formatNowStrings } from './useRequestHistory'
import type { MobileAppMeta, MobileTaskType, TrackedRequest } from './types'

const SHD_REGEX = /^[A-Z0-9][A-Z0-9._/-]{3,29}$/

type ActiveTaskId = MobileTaskType

interface TaskCatalogItem {
  id: MobileTaskType
  labelKey: string
  descKey: string
  icon: React.ComponentType<{ className?: string }>
  enabled: boolean
  groupBadge?: string
  adminOnly?: boolean
}

const TASK_CATALOG: TaskCatalogItem[] = [
  {
    id: 'BYPASS',
    labelKey: 'mobileApp.taskBypass',
    descKey: 'mobileApp.taskBypassDesc',
    icon: Zap,
    enabled: true,
  },
  {
    id: 'CLEAR',
    labelKey: 'mobileApp.taskClear',
    descKey: 'mobileApp.taskClearDesc',
    icon: FileX2,
    enabled: true,
  },
  {
    id: 'MYBAE',
    labelKey: 'mobileApp.taskMybae',
    descKey: 'mobileApp.taskMybaeDesc',
    icon: Camera,
    enabled: true,
  },
  {
    id: 'MANUAL',
    labelKey: 'mobileApp.taskManual',
    descKey: 'mobileApp.taskManualDesc',
    icon: Users,
    enabled: true,
    groupBadge: 'Dry-run',
  },
  {
    id: 'SPAM',
    labelKey: 'mobileApp.taskSpam',
    descKey: 'mobileApp.taskSpamDesc',
    icon: Rocket,
    enabled: true,
    groupBadge: 'Dry-run',
  },
  {
    id: 'RESETMAC',
    labelKey: 'mobileApp.taskResetMac',
    descKey: 'mobileApp.taskResetMacDesc',
    icon: RefreshCw,
    enabled: true,
    groupBadge: 'Dry-run',
  },
  {
    id: 'RECALL_PORT',
    labelKey: 'mobileApp.taskRecallPort',
    descKey: 'mobileApp.taskRecallPortDesc',
    icon: Network,
    enabled: true,
    groupBadge: 'Dry-run',
  },
  {
    id: 'SEARCH_360',
    labelKey: 'mobileApp.taskSearch360',
    descKey: 'mobileApp.taskSearch360Desc',
    icon: Search,
    enabled: true,
    groupBadge: 'Tra cứu',
  },
  {
    id: 'OSP',
    labelKey: 'mobileApp.taskOsp',
    descKey: 'mobileApp.taskOspDesc',
    icon: ShieldCheck,
    enabled: true,
    groupBadge: 'Admin',
    adminOnly: true,
  },
]

interface TasksViewProps {
  meta: MobileAppMeta
  dryRun: boolean
  onRequestCreated: (req: TrackedRequest) => void
  onGoToRequests: () => void
}

interface SubmitSuccessBanner {
  id: string
  taskName: string
  shd: string
  status: string
  dryRun: boolean
  msg: string
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

const MAX_RAW_IMAGE_BYTES = 20 * 1024 * 1024 // 20 MB

/**
 * Đọc file ảnh và chuẩn hóa sang data:image/jpeg hoặc data:image/png
 * đúng định dạng mà Code.gs (submitMyBae_) chấp nhận:
 * - Chặn rõ HEIC/HEIF, ảnh hỏng (0 byte / không giải mã được), ảnh > 20 MB.
 * - Nén giữ độ sắc nét để đọc rõ chữ (2048px -> 1600px, quality 0.90 -> 0.82 -> 0.75).
 * - Trả về kích thước trước/sau nén & độ phân giải để hiển thị cho người dùng (không in dữ liệu ảnh).
 */
async function readAndNormalizeImage(
  file: File,
  maxChars: number
): Promise<{ dataUrl: string; sizeLabel: string; dimensions: string }> {
  const lowerName = (file.name || '').toLowerCase()
  const lowerType = (file.type || '').toLowerCase()

  if (
    lowerType === 'image/heic' ||
    lowerType === 'image/heif' ||
    lowerName.endsWith('.heic') ||
    lowerName.endsWith('.heif')
  ) {
    throw new Error(
      'Trình duyệt không hỗ trợ trực tiếp ảnh HEIC/HEIF (iPhone). Vui lòng đổi sang JPG hoặc PNG rồi tải lên lại.'
    )
  }

  if (file.size <= 0) {
    throw new Error('Tệp ảnh rỗng hoặc bị hỏng (0 byte). Vui lòng chọn ảnh khác.')
  }

  if (file.size > MAX_RAW_IMAGE_BYTES) {
    throw new Error(
      `Tệp ảnh gốc quá lớn (${formatBytes(file.size)}, giới hạn đọc tối đa 20 MB). Vui lòng chọn ảnh nhỏ hơn.`
    )
  }

  const allowedMimes = new Set(['image/jpeg', 'image/png', 'image/webp'])
  if (!allowedMimes.has(lowerType)) {
    throw new Error('Định dạng ảnh không được hỗ trợ. Vui lòng chọn ảnh JPEG, PNG hoặc WEBP.')
  }

  const beforeLabel = formatBytes(file.size)

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('Không thể đọc tệp ảnh (tệp có thể bị hỏng).'))
    reader.readAsDataURL(file)
  })

  // Luôn giải mã thử bằng Image để phát hiện tệp ảnh hỏng / đổi đuôi giả mạo
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image()
    el.onload = () => {
      if (!el.naturalWidth || !el.naturalHeight) {
        reject(new Error('Tệp ảnh bị hỏng hoặc không có nội dung hình ảnh hợp lệ.'))
        return
      }
      resolve(el)
    }
    el.onerror = () =>
      reject(new Error('Tệp ảnh bị hỏng hoặc không giải mã được. Vui lòng chọn ảnh khác.'))
    el.src = rawDataUrl
  })

  const origW = img.naturalWidth
  const origH = img.naturalHeight

  // Nếu đã là JPEG/PNG và nằm trong giới hạn ký tự -> giữ nguyên độ nét gốc
  if (
    /^data:image\/(jpeg|png);base64,/i.test(rawDataUrl) &&
    rawDataUrl.length <= maxChars
  ) {
    const afterBytes = Math.round((rawDataUrl.length * 3) / 4)
    const fmt = lowerType === 'image/png' ? 'PNG' : 'JPEG'
    return {
      dataUrl: rawDataUrl,
      sizeLabel: `Giữ nguyên: ${beforeLabel} (${fmt}, ~${formatBytes(afterBytes)})`,
      dimensions: `${origW}×${origH}`,
    }
  }

  // Nén ưu tiên độ sắc nét cao để đọc rõ chữ trên màn hình/phiếu chụp
  const attempts: Array<{ maxDim: number; quality: number }> = [
    { maxDim: 2048, quality: 0.9 },
    { maxDim: 2048, quality: 0.82 },
    { maxDim: 1600, quality: 0.82 },
    { maxDim: 1600, quality: 0.75 },
  ]

  for (const step of attempts) {
    let w = origW
    let h = origH
    if (w > step.maxDim || h > step.maxDim) {
      const ratio = Math.min(step.maxDim / w, step.maxDim / h)
      w = Math.max(1, Math.round(w * ratio))
      h = Math.max(1, Math.round(h * ratio))
    }

    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Trình duyệt không hỗ trợ xử lý ảnh (Canvas).')
    ctx.drawImage(img, 0, 0, w, h)

    const compressed = canvas.toDataURL('image/jpeg', step.quality)
    if (compressed.length <= maxChars) {
      const afterBytes = Math.round((compressed.length * 3) / 4)
      return {
        dataUrl: compressed,
        sizeLabel: `Trước: ${beforeLabel} → Sau nén: ${formatBytes(afterBytes)} (JPEG)`,
        dimensions: `${w}×${h}`,
      }
    }
  }

  const maxMb = ((maxChars * 3) / 4 / (1024 * 1024)).toFixed(2)
  throw new Error(
    `Ảnh gốc (${beforeLabel}) vẫn vượt giới hạn (~${maxMb} MB) dù đã nén giữ rõ chữ. Vui lòng chụp/cắt gọn lại ảnh.`
  )
}

export const TasksView: React.FC<TasksViewProps> = ({
  meta,
  dryRun,
  onRequestCreated,
  onGoToRequests,
}) => {
  const { t } = useLanguage()
  const [activeTask, setActiveTask] = useState<ActiveTaskId>('BYPASS')
  const [shd, setShd] = useState('')
  const [cause, setCause] = useState('')
  const [imageBase64, setImageBase64] = useState<string | null>(null)
  const [imageMeta, setImageMeta] = useState<{
    name: string
    sizeLabel: string
    dimensions: string
  } | null>(null)
  const [imageProcessing, setImageProcessing] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [successInfo, setSuccessInfo] = useState<SubmitSuccessBanner | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const causeOptions =
    activeTask === 'BYPASS'
      ? meta.options.bypassCause2
      : activeTask === 'CLEAR'
        ? meta.options.clearCause1
        : meta.options.mybaeCause1

  // Khi chuyển loại tác vụ, đặt nguyên nhân mặc định đầu tiên và xóa lỗi cũ
  useEffect(() => {
    setCause(causeOptions[0] ?? '')
    setFormError(null)
  }, [activeTask, causeOptions])

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setFormError(null)
    setImageProcessing(true)
    try {
      const { dataUrl, sizeLabel, dimensions } = await readAndNormalizeImage(
        file,
        meta.max_image_chars
      )
      setImageBase64(dataUrl)
      setImageMeta({ name: file.name, sizeLabel, dimensions })
    } catch (err) {
      setImageBase64(null)
      setImageMeta(null)
      setFormError(err instanceof Error ? err.message : 'Lỗi xử lý hình ảnh.')
    } finally {
      setImageProcessing(false)
    }
  }

  const validateForm = (): string | null => {
    const cleanShd = shd.trim().toUpperCase()
    if (!SHD_REGEX.test(cleanShd)) {
      return t('mobileApp.errInvalidShd')
    }
    if (!cause || !causeOptions.includes(cause)) {
      return t('mobileApp.errMissingCause')
    }
    if (activeTask === 'MYBAE') {
      if (!imageBase64) {
        return t('mobileApp.errMissingImage')
      }
      if (imageBase64.length > meta.max_image_chars) {
        return t('mobileApp.errImageTooLarge', { maxMb: String(meta.max_image_mb) })
      }
    }
    return null
  }

  const liveTasks = meta.live_tasks || []
  const group1TaskLockedDryRun = !liveTasks.includes(activeTask)
  const effectiveGroup1DryRun = group1TaskLockedDryRun || dryRun

  const executeSubmit = async () => {
    if (submittingRef.current) return
    submittingRef.current = true
    const cleanShd = shd.trim().toUpperCase()
    setSubmitting(true)
    setFormError(null)
    setSuccessInfo(null)
    try {
      const payload: {
        taskType: MobileTaskType
        dry_run: boolean
        shd: string
        cause2?: string
        cause1?: string
        image?: string
      } = {
        taskType: activeTask,
        dry_run: effectiveGroup1DryRun,
        shd: cleanShd,
      }
      if (activeTask === 'BYPASS') {
        payload.cause2 = cause
      } else if (activeTask === 'CLEAR') {
        payload.cause1 = cause
      } else {
        payload.cause1 = cause
        payload.image = imageBase64 ?? ''
      }

      const res = await mobileAppApi.submitTask(payload)
      const now = formatNowStrings()
      const isDryResp = Boolean(res.dry_run)
      const reqId = res.id || (isDryResp ? `DRY-${String(now.timestamp).slice(-5)}` : '')
      const taskName =
        res.taskName ||
        (activeTask === 'BYPASS'
          ? 'Bypass Công Suất'
          : activeTask === 'CLEAR'
            ? 'Clear Cls có SR'
            : 'Bypass NT Mỹ Bảo')

      const tracked: TrackedRequest = {
        id: reqId,
        taskType: activeTask,
        taskName,
        shd: res.shd || cleanShd,
        status: res.status || (isDryResp ? 'Chế độ thử (chưa ghi Data Base)' : 'Chưa cập nhật'),
        note: isDryResp ? res.msg : cause,
        pending: !isDryResp && Boolean(res.pending ?? true),
        dryRun: isDryResp,
        createdAt: now.createdAt,
        timestamp: now.timestamp,
        dateStr: now.dateStr,
      }
      onRequestCreated(tracked)
      setSuccessInfo({
        id: reqId,
        taskName,
        shd: tracked.shd,
        status: tracked.status,
        dryRun: isDryResp,
        msg: res.msg || t('mobileApp.submitSuccessDefault'),
      })
      setShd('')
      if (activeTask === 'MYBAE') {
        setImageBase64(null)
        setImageMeta(null)
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Gửi yêu cầu thất bại.')
    } finally {
      submittingRef.current = false
      setSubmitting(false)
      setConfirmOpen(false)
    }
  }

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const validationErr = validateForm()
    if (validationErr) {
      setFormError(validationErr)
      return
    }
    setFormError(null)
    if (!effectiveGroup1DryRun) {
      // Luôn mở hộp xác nhận rõ tham số trước khi gửi lệnh thật
      setConfirmOpen(true)
      return
    }
    void executeSubmit()
  }

  const activeCatalogItem = TASK_CATALOG.find((c) => c.id === activeTask)!
  const cleanShdPreview = shd.trim().toUpperCase()
  const isAdmin = meta.user.role === 'Admin'
  const visibleCatalog = TASK_CATALOG.filter((item) => !item.adminOnly || isAdmin)
  const enabledVisibleCount = visibleCatalog.filter((item) => item.enabled).length

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
      {/* Cột trái: Danh sách tác vụ nghiệp vụ MobileAPP (đủ 9 tác vụ theo quyền) */}
      <div className="rounded-xl border border-border bg-card p-3 lg:col-span-4 space-y-2">
        <div className="flex items-center justify-between border-b border-border/70 pb-2">
          <div className="flex items-center gap-1.5">
            <Cpu className="h-4 w-4 text-primary" />
            <h2 className="text-xs font-semibold uppercase tracking-wide text-foreground">
              {t('mobileApp.tasksCatalogTitle')}
            </h2>
          </div>
          <Badge variant="secondary" className="text-[10px] tabular-nums">
            {enabledVisibleCount} / {visibleCatalog.length}
          </Badge>
        </div>

        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-1">
          {visibleCatalog.map((item) => {
            const Icon = item.icon
            const isSelected = item.id === activeTask
            const isLockedDryRun = item.id !== 'SEARCH_360' && !liveTasks.includes(item.id)
            const badgeText =
              item.id === 'SEARCH_360'
                ? item.groupBadge
                : isLockedDryRun
                  ? item.adminOnly
                    ? 'Admin • Dry-run'
                    : 'Dry-run'
                  : item.adminOnly
                    ? 'Admin'
                    : undefined
            return (
              <button
                key={item.id}
                type="button"
                disabled={!item.enabled}
                onClick={() => {
                  if (item.enabled) {
                    setActiveTask(item.id as ActiveTaskId)
                    setSuccessInfo(null)
                    setFormError(null)
                  }
                }}
                className={cn(
                  'flex w-full items-start gap-2.5 rounded-lg border px-2.5 py-2 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  !item.enabled
                    ? 'cursor-not-allowed border-border/60 bg-muted/25 text-muted-foreground/65 opacity-75'
                    : isSelected
                      ? 'border-primary/40 bg-primary/10 text-foreground shadow-xs'
                      : 'border-border bg-background hover:bg-muted/50 text-foreground'
                )}
              >
                <div
                  className={cn(
                    'mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md',
                    isSelected && item.enabled
                      ? 'bg-primary text-primary-foreground'
                      : 'bg-muted text-muted-foreground'
                  )}
                >
                  <Icon className="h-3.5 w-3.5" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate text-xs font-semibold">
                      {t(item.labelKey)}
                    </span>
                    {badgeText && (
                      <Badge variant="secondary" className="h-4 shrink-0 px-1.5 text-[9.5px]">
                        {badgeText}
                      </Badge>
                    )}
                  </div>
                  <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                    {t(item.descKey)}
                  </p>
                </div>
              </button>
            )
          })}
        </div>
      </div>

      {/* Cột phải: Biểu mẫu nhập & gửi yêu cầu cho tác vụ đang chọn */}
      <div className="rounded-xl border border-border bg-card p-4 lg:col-span-8 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-3">
          <div>
            <h3 className="text-sm font-semibold text-foreground">
              {t(activeCatalogItem.labelKey)}
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {t(activeCatalogItem.descKey)}
            </p>
          </div>
          <Badge variant="outline" className="font-mono text-[11px]">
            {meta.user.email}
          </Badge>
        </div>

        {/* Nếu đang chọn Nhóm (2) hoặc Nhóm (3): render panel chuyên biệt */}
        {activeTask === 'MANUAL' ? (
          <ManualBatchPanel
            meta={meta}
            dryRun={dryRun}
            onRequestCreated={onRequestCreated}
            onGoToRequests={onGoToRequests}
          />
        ) : activeTask === 'SPAM' ? (
          <SpamChannelPanel
            meta={meta}
            dryRun={dryRun}
            onRequestCreated={onRequestCreated}
            onGoToRequests={onGoToRequests}
          />
        ) : activeTask === 'RESETMAC' ? (
          <ResetMacPanel
            meta={meta}
            dryRun={dryRun}
            onRequestCreated={onRequestCreated}
            onGoToRequests={onGoToRequests}
          />
        ) : activeTask === 'RECALL_PORT' ? (
          <RecallPortPanel
            meta={meta}
            dryRun={dryRun}
            onRequestCreated={onRequestCreated}
            onGoToRequests={onGoToRequests}
          />
        ) : activeTask === 'SEARCH_360' ? (
          <Search360Panel meta={meta} />
        ) : activeTask === 'OSP' ? (
          <OspAdminPanel
            meta={meta}
            dryRun={dryRun}
            onRequestCreated={onRequestCreated}
            onGoToRequests={onGoToRequests}
          />
        ) : (
        <>
        {group1TaskLockedDryRun && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-800 dark:text-amber-300"
          >
            <FlaskConical className="h-4 w-4 shrink-0" />
            <span>{t('mobileApp.taskLockedDryRunBanner')}</span>
          </div>
        )}
        {/* Thông báo lỗi rõ ràng — không nuốt lỗi */}
        {formError && (
          <div
            role="alert"
            className="flex items-start justify-between gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{formError}</span>
            </div>
            <button
              type="button"
              onClick={() => setFormError(null)}
              aria-label={t('common.close')}
              className="rounded p-0.5 hover:bg-destructive/15"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Kết quả vừa gửi + mã yêu cầu + link nhanh sang tab Yêu cầu */}
        {successInfo && (
          <div
            role="status"
            className={cn(
              'rounded-lg border p-3 text-xs space-y-2',
              successInfo.dryRun
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200'
                : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-900 dark:text-emerald-200'
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold">
                {successInfo.dryRun ? (
                  <FlaskConical className="h-4 w-4 shrink-0" />
                ) : (
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                )}
                <span>{successInfo.msg}</span>
              </div>
              <Badge variant="outline" className="font-mono text-[11px] tabular-nums">
                #{successInfo.id}
              </Badge>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] opacity-90">
              <span>
                {successInfo.taskName} • <strong className="font-mono">{successInfo.shd}</strong> • {successInfo.status}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 gap-1 px-2.5 text-xs"
                onClick={onGoToRequests}
              >
                <span>{t('mobileApp.viewInRequests')}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>
        )}

        <form onSubmit={handleFormSubmit} className="space-y-4">
          {/* Số Hợp Đồng (SHD) */}
          <div className="space-y-1.5">
            <label
              htmlFor="mobile-task-shd"
              className="block text-xs font-semibold text-foreground"
            >
              {t('mobileApp.fieldShdLabel')} <span className="text-destructive">*</span>
            </label>
            <Input
              id="mobile-task-shd"
              value={shd}
              onChange={(e) => {
                setShd(e.target.value.toUpperCase())
                if (formError) setFormError(null)
              }}
              placeholder="VD: SGH992751, SGAAC5785..."
              maxLength={30}
              autoComplete="off"
              className="h-9 font-mono text-xs uppercase"
            />
            <p className="text-[11px] text-muted-foreground">
              {t('mobileApp.fieldShdHint')}
            </p>
          </div>

          {/* Nguyên nhân */}
          <div className="space-y-1.5">
            <span className="block text-xs font-semibold text-foreground">
              {activeTask === 'BYPASS'
                ? t('mobileApp.fieldCause2Label')
                : t('mobileApp.fieldCause1Label')}{' '}
              <span className="text-destructive">*</span>
            </span>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {causeOptions.map((opt) => {
                const selected = cause === opt
                return (
                  <button
                    key={opt}
                    type="button"
                    onClick={() => {
                      setCause(opt)
                      if (formError) setFormError(null)
                    }}
                    className={cn(
                      'flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      selected
                        ? 'border-primary bg-primary/10 font-semibold text-primary'
                        : 'border-border bg-background text-foreground hover:bg-muted/50'
                    )}
                  >
                    <span
                      className={cn(
                        'h-3.5 w-3.5 shrink-0 rounded-full border',
                        selected
                          ? 'border-primary bg-primary ring-2 ring-primary/25'
                          : 'border-muted-foreground/50'
                      )}
                    />
                    <span className="leading-snug">{opt}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Đính kèm ảnh minh chứng — riêng cho Bypass NT Mỹ Bảo */}
          {activeTask === 'MYBAE' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-semibold text-foreground">
                  {t('mobileApp.fieldImageLabel')} <span className="text-destructive">*</span>
                </label>
                <span className="text-[11px] text-muted-foreground tabular-nums">
                  JPEG / PNG • ≤ {meta.max_image_mb} MB
                </span>
              </div>

              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => void handleFileChange(e)}
                className="hidden"
              />

              {imageBase64 && imageMeta ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted/25 p-2.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <img
                      src={imageBase64}
                      alt={imageMeta.name}
                      className="h-14 w-14 shrink-0 rounded-md border border-border object-cover"
                    />
                    <div className="min-w-0">
                      <p className="truncate text-xs font-medium text-foreground">
                        {imageMeta.name}
                      </p>
                      <p className="text-[11px] text-muted-foreground tabular-nums">
                        {imageMeta.sizeLabel} • {imageMeta.dimensions}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 px-2.5 text-xs"
                      disabled={imageProcessing}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {t('mobileApp.changeImageBtn')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-7 w-7 p-0 text-destructive hover:text-destructive"
                      aria-label={t('common.delete')}
                      onClick={() => {
                        setImageBase64(null)
                        setImageMeta(null)
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={imageProcessing}
                  onClick={() => fileInputRef.current?.click()}
                  className="flex w-full flex-col items-center justify-center gap-1.5 rounded-lg border border-dashed border-border bg-muted/20 px-4 py-5 text-xs text-muted-foreground transition-colors hover:border-primary/50 hover:bg-muted/40 hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <ImageIcon className="h-5 w-5" />
                  <span className="font-medium">
                    {imageProcessing
                      ? t('common.processing')
                      : t('mobileApp.pickImagePrompt')}
                  </span>
                  <span className="text-[11px] text-muted-foreground">
                    {t('mobileApp.pickImageHint', { maxMb: String(meta.max_image_mb) })}
                  </span>
                </button>
              )}
            </div>
          )}

          {/* Nút gửi */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3">
            <span className="text-[11px] text-muted-foreground">
              {effectiveGroup1DryRun ? t('mobileApp.submitDryHint') : t('mobileApp.submitLiveHint')}
            </span>
            <Button
              type="submit"
              size="sm"
              disabled={submitting || imageProcessing || (!effectiveGroup1DryRun && !meta.gas_configured)}
              className="h-8 gap-1.5 px-4 text-xs"
            >
              {effectiveGroup1DryRun ? (
                <FlaskConical className="h-3.5 w-3.5" />
              ) : (
                <Send className="h-3.5 w-3.5" />
              )}
              <span>
                {submitting
                  ? t('common.processing')
                  : effectiveGroup1DryRun
                    ? t('mobileApp.submitDryBtn')
                    : t('mobileApp.submitLiveBtn')}
              </span>
            </Button>
          </div>
        </form>
        </>
        )}
      </div>

      {/* Hộp xác nhận trước khi gửi lệnh THẬT lên Google Sheet */}
      <Dialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!submitting) setConfirmOpen(open)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-amber-600 dark:text-amber-400" />
              <span>{t('mobileApp.confirmLiveTitle')}</span>
            </DialogTitle>
            <DialogDescription>
              {t('mobileApp.confirmLiveDesc')}
            </DialogDescription>
          </DialogHeader>

          <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-800 dark:text-amber-300">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{t('mobileApp.confirmLiveWarning')}</span>
          </div>

          <div className="rounded-lg border border-border bg-muted/30 p-3 text-xs space-y-1.5 tabular-nums">
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">{t('mobileApp.colTask')}:</span>
              <span className="font-semibold text-foreground">{t(activeCatalogItem.labelKey)}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">{t('mobileApp.colShd')}:</span>
              <span className="font-mono font-semibold text-primary">{cleanShdPreview}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">{t('mobileApp.confirmCauseLabel')}:</span>
              <span className="text-right font-medium text-foreground">{cause}</span>
            </div>
            {activeTask === 'MYBAE' && imageMeta && (
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">{t('mobileApp.fieldImageLabel')}:</span>
                <span className="truncate font-medium text-foreground">
                  {imageMeta.name} ({imageMeta.sizeLabel})
                </span>
              </div>
            )}
            <div className="flex justify-between gap-2 border-t border-border/60 pt-1.5">
              <span className="text-muted-foreground">{t('mobileApp.confirmActorLabel')}:</span>
              <span className="font-mono text-foreground">{meta.user.email}</span>
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={() => setConfirmOpen(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={submitting}
              onClick={() => void executeSubmit()}
            >
              {submitting ? t('common.processing') : t('mobileApp.confirmLiveSubmitBtn')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

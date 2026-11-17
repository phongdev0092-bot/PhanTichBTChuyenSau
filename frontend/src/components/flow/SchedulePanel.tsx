import React, { useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { CalendarCheck, Info, Plus, Save, CalendarX2 } from 'lucide-react'
import { cn } from '@/lib/utils'
import { ScheduleRow } from './ScheduleRow'
import { useLanguage } from '@/contexts/LanguageContext'
import type { ClientScheduleItem } from '@/hooks/useSchedules'

interface SchedulePanelProps {
  schedules: ClientScheduleItem[]
  branches: string[]
  captainsByBranch: Record<string, string[]>
  loading: boolean
  saving: boolean
  savePulseKey: number
  onAddRow: () => void
  onChangeRow: (clientKey: string, patch: Partial<ClientScheduleItem>) => void
  onRemoveRow: (clientKey: string) => void
  onSave: () => void
  onRunNow: (clientKey: string) => void
}

export const SchedulePanel: React.FC<SchedulePanelProps> = ({
  schedules,
  branches,
  captainsByBranch,
  loading,
  saving,
  savePulseKey,
  onAddRow,
  onChangeRow,
  onRemoveRow,
  onSave,
  onRunNow,
}) => {
  const { t } = useLanguage()
  const [deleteTarget, setDeleteTarget] = useState<ClientScheduleItem | null>(null)
  const [deletingKeys, setDeletingKeys] = useState<Record<string, boolean>>({})

  const confirmDelete = () => {
    if (!deleteTarget) return
    const key = deleteTarget._clientKey
    setDeleteTarget(null)
    setDeletingKeys((prev) => ({ ...prev, [key]: true }))
  }

  return (
    <section
      aria-label={t('flow.schedTitle')}
      className="rounded-2xl border border-border bg-card p-5 shadow-sm space-y-4"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <CalendarCheck className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-[15px] font-extrabold tracking-tight text-foreground">
              {t('flow.schedTitle')}
            </h2>
            <p className="text-xs text-muted-foreground">
              {t('flow.schedSubtitle')}
            </p>
          </div>
        </div>
        <span className="rounded-full border border-border bg-muted/60 px-2.5 py-0.5 text-xs font-bold text-foreground tabular-nums">
          {t('flow.schedCount', { count: schedules.length })}
        </span>
      </div>

      {/* Alert lưu ý */}
      <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 px-3.5 py-2.5 text-xs leading-relaxed text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/30 dark:text-amber-200 animate__animated animate__fadeInDown animate__faster">
        <Info className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
        <p>
          {t('flow.schedNoticePrefix')}{' '}
          <strong className="font-bold">{t('flow.schedNoticeCaptain')}</strong>
          {t('flow.schedNoticeMiddle')}{' '}
          <strong className="font-bold">{t('flow.schedNoticeCompact')}</strong>
          {t('flow.schedNoticeKeepOpenPrefix')}{' '}
          <strong className="font-bold">{t('flow.schedNoticeKeepOpenBold')}</strong>{' '}
          {t('flow.schedNoticeSuffix')}
        </p>
      </div>

      {/* Danh sách lịch hẹn (Skeleton / Empty State / Grid 2 cột trên màn lớn) */}
      {loading ? (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
          {[1, 2].map((i) => (
            <div
              key={i}
              className="h-28 rounded-xl border border-border bg-muted/40 animate-pulse"
            />
          ))}
        </div>
      ) : schedules.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border bg-muted/20 py-10 px-4 text-center animate__animated animate__fadeIn">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-accent/10 text-accent animate-soft-float">
            <CalendarX2 className="h-6 w-6" />
          </div>
          <p className="mt-3 text-sm font-bold text-foreground">{t('flow.schedEmptyTitle')}</p>
          <p className="mt-1 text-xs text-muted-foreground max-w-sm">
            {t('flow.schedEmptyDesc')}
          </p>
          <button
            type="button"
            onClick={onAddRow}
            className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-bold text-primary-foreground shadow-xs hover:bg-primary/90 transition-colors"
          >
            <Plus className="h-3.5 w-3.5" />
            {t('flow.schedAddFirst')}
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-3.5">
          {schedules.map((item, idx) => (
            <ScheduleRow
              key={item._clientKey}
              item={item}
              index={idx}
              branches={branches}
              captains={captainsByBranch[item.chi_nhanh] ?? []}
              onChange={onChangeRow}
              onRunNow={onRunNow}
              onRequestDelete={setDeleteTarget}
              isDeleting={!!deletingKeys[item._clientKey]}
              onDeleteAnimationEnd={(key) => {
                setDeletingKeys((prev) => {
                  const next = { ...prev }
                  delete next[key]
                  return next
                })
                onRemoveRow(key)
              }}
            />
          ))}
        </div>
      )}

      {/* Sticky Action Bar */}
      <div className="sticky bottom-3 z-20 flex flex-wrap items-center justify-end gap-2.5 rounded-xl border border-border bg-card/90 backdrop-blur-md px-4 py-2.5 shadow-sm">
        <button
          type="button"
          onClick={onAddRow}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-3.5 py-2 text-xs font-bold text-foreground hover:bg-muted transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          <Plus className="h-3.5 w-3.5" />
          {t('common.addSchedule')}
        </button>

        <button
          key={savePulseKey}
          type="button"
          disabled={saving}
          onClick={onSave}
          className={cn(
            'inline-flex items-center gap-1.5 rounded-lg bg-accent px-4 py-2 text-xs font-bold text-white shadow-sm hover:bg-accent/90 disabled:opacity-60 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent',
            savePulseKey > 0 && 'animate__animated animate__rubberBand'
          )}
        >
          <Save className="h-3.5 w-3.5" />
          {saving ? t('flow.schedSaving') : t('common.saveSchedules')}
        </button>
      </div>

      {/* Radix Confirm Delete Dialog */}
      <DialogPrimitive.Root
        open={!!deleteTarget}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null)
        }}
      >
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950/45 backdrop-blur-xs" />
          <DialogPrimitive.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 focus:outline-none">
            <div className="rounded-2xl border border-border bg-card p-5 shadow-2xl animate__animated animate__zoomIn animate__faster">
            <DialogPrimitive.Title className="text-base font-extrabold text-foreground">
              {t('flow.schedDeleteTitle')}
            </DialogPrimitive.Title>
            <DialogPrimitive.Description className="mt-2 text-xs leading-relaxed text-muted-foreground">
              {t('flow.schedDeleteDescPrefix')}{' '}
              <strong className="text-foreground">
                {deleteTarget?.time} • {deleteTarget?.chi_nhanh || t('flow.schedNoBranch')} •{' '}
                {deleteTarget?.captain || t('flow.schedNoCaptain')}
              </strong>{' '}
              {t('flow.schedDeleteDescMid')}{' '}
              <strong className="text-foreground">{t('common.saveSchedules')}</strong>
              {t('flow.schedDeleteDescEnd')}
            </DialogPrimitive.Description>
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-border bg-background px-3.5 py-2 text-xs font-bold text-foreground hover:bg-muted"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={confirmDelete}
                className="rounded-lg bg-red-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-red-700"
              >
                {t('flow.schedDeleteConfirm')}
              </button>
            </div>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </section>
  )
}

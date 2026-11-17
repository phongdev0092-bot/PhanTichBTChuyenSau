import React, { useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { AlertOctagon, CalendarClock, ChevronRight, HelpCircle, RotateCw, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { getRxLevel } from '@/lib/formatters'
import { Animated } from '@/components/ui/Animated'
import { DataTable } from '@/components/common/DataTable'
import { EmptyState } from '@/components/common/EmptyState'
import { StatusBadge } from '@/components/common/StatusBadge'
import { SingleDetailDialog } from '@/components/analysis/SingleDetailDialog'
import { useLanguage } from '@/contexts/LanguageContext'
import { formatAttentionText } from '@/lib/bypassDisplay'
import type { SingleAnalyzeLogItem } from '@/types/analysis'
import type { FlowState, ScheduleItem } from '@/types/flow'
import type { OverviewAttentionItem } from '@/types/overview'

interface OverviewMiddleRowProps {
  attentionItems: OverviewAttentionItem[]
  schedules: ScheduleItem[]
  flowState: FlowState | null
  retryingId: string | null
  loading: boolean
  onNavigate: (tab: string) => void
  onRetrySchedule: (scheduleId: string) => void
}

function rxClass(level: ReturnType<typeof getRxLevel>): string {
  if (level === 'bad') return 'text-red-600 dark:text-red-400 font-bold'
  if (level === 'warn') return 'text-amber-600 dark:text-amber-400 font-bold'
  if (level === 'ok') return 'text-emerald-600 dark:text-emerald-400 font-semibold'
  return 'text-muted-foreground'
}

const PRIORITY_LABELS_EN: Record<number, string> = {
  1: 'Pending >24h (Signal lost)',
  2: 'Splitter >= 50% Offline',
  3: 'Pending >= 3 days',
  4: 'Disconnects >=4 times / 24h',
}

export const OverviewMiddleRow: React.FC<OverviewMiddleRowProps> = ({
  attentionItems,
  schedules,
  flowState,
  retryingId,
  loading,
  onNavigate,
  onRetrySchedule,
}) => {
  const { lang, t } = useLanguage()
  const [selectedItem, setSelectedItem] = useState<SingleAnalyzeLogItem | null>(null)
  const [ruleOpen, setRuleOpen] = useState(false)
  // 0 = T2 .. 6 = CN
  const todayIdx = (new Date().getDay() + 6) % 7
  const todaySchedules = schedules.filter(
    (s) => Array.isArray(s.days) && s.days.includes(todayIdx)
  )

  return (
    <>
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
      {/* Bảng Cần chú ý ngay (5-8 dòng, bấm xem chi tiết ngay) */}
      <Animated name="fadeInUp" delayMs={180} durationMs={380} className="lg:col-span-2">
        <section className="flex h-full flex-col rounded-2xl border border-border bg-card p-4 shadow-xs">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertOctagon className="h-4 w-4 text-red-600" />
              <h3 className="text-sm font-extrabold text-foreground">
                {t('overview.attentionTitle')}
              </h3>
              <StatusBadge variant={attentionItems.length > 0 ? 'danger' : 'neutral'}>
                {attentionItems.length} {t('overview.contractsShort')}
              </StatusBadge>
              <button
                type="button"
                onClick={() => setRuleOpen(true)}
                title={t('overview.attentionRuleTooltip')}
                className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-border bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
              >
                <HelpCircle className="h-3.5 w-3.5" />
              </button>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('history')}
              className="inline-flex items-center gap-1 text-xs font-bold text-primary hover:underline"
            >
              {t('overview.viewHistory')}
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {loading && attentionItems.length === 0 ? (
            <div className="space-y-2">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="h-9 rounded-lg bg-muted/40 animate-pulse" />
              ))}
            </div>
          ) : attentionItems.length === 0 ? (
            <EmptyState
              icon={AlertOctagon}
              title={t('overview.attentionEmptyTitle')}
              description={t('overview.attentionEmptyDesc')}
            />
          ) : (
            <DataTable
              maxHeightClass="max-h-[340px]"
              className="overflow-x-hidden"
              tableClassName="table-fixed"
              headers={
                <tr>
                  <th className="w-[100px] px-2.5 py-2">{t('overview.colSoHd')}</th>
                  <th className="w-[125px] px-2.5 py-2">{t('overview.colEmployee')}</th>
                  <th className="w-[82px] px-2.5 py-2">{t('overview.colRx')}</th>
                  <th className="w-[155px] px-2.5 py-2">{t('overview.colPriorityGroup')}</th>
                  <th className="px-2.5 py-2">{t('overview.colActionWarning')}</th>
                  <th className="w-[110px] px-2.5 py-2">{t('overview.colTime')}</th>
                </tr>
              }
            >
              {attentionItems.map((it) => {
                const lvl = getRxLevel(it.cong_suat_thu)
                const priVariant =
                  it.priority === 1
                    ? 'danger'
                    : it.priority === 2
                      ? 'warning'
                      : it.priority === 3
                        ? 'info'
                        : 'neutral'
                return (
                  <tr
                    key={it.so_hd}
                    onClick={() =>
                      setSelectedItem({
                        so_hd: it.so_hd,
                        run_at: it.thoi_gian,
                        status: it.status || 'ok',
                        xu_ly_loi_tu_dong: it.xu_ly_loi_tu_dong,
                        can_xu_ly: it.can_xu_ly,
                        canh_bao: it.canh_bao,
                        error: it.error,
                        cong_suat_thu: it.cong_suat_thu ?? '—',
                        cong_suat_phat: it.cong_suat_phat ?? '—',
                        so_lan_rot: it.so_lan_rot,
                        loai_modem: it.loai_modem,
                        mo_hinh_mang: it.mo_hinh_mang,
                        phien_ban_pm: it.phien_ban_pm,
                        dns_wan: it.dns_wan,
                        doi_chieu_rot_mang: it.doi_chieu_rot_mang,
                        doi_chieu_tap_diem: it.doi_chieu_tap_diem,
                        phan_tich_client: it.phan_tich_client,
                      })
                    }
                    title={t('overview.clickToDetail')}
                    className="cursor-pointer hover:bg-muted/50 transition-colors"
                  >
                    <td className="px-2.5 py-2 font-extrabold text-blue-700 dark:text-blue-400">
                      {it.so_hd}
                    </td>
                    <td className="px-2.5 py-2 text-xs truncate">{it.nhan_vien}</td>
                    <td className={cn('px-2.5 py-2 text-xs tabular-nums', rxClass(lvl))}>
                      {it.cong_suat_thu !== null && it.cong_suat_thu !== undefined
                        ? `${it.cong_suat_thu} dBm`
                        : '—'}
                    </td>
                    <td className="px-2.5 py-2">
                      <StatusBadge variant={priVariant}>
                        {lang === 'en'
                          ? PRIORITY_LABELS_EN[it.priority] || it.group_label
                          : it.group_label}
                      </StatusBadge>
                    </td>
                    <td className="px-2.5 py-2 text-xs text-muted-foreground whitespace-normal break-words">
                      {formatAttentionText(
                        it.can_xu_ly !== '—' ? it.can_xu_ly : it.canh_bao,
                        lang
                      )}
                    </td>
                    <td className="px-2.5 py-2 text-[11px] text-muted-foreground tabular-nums">
                      {it.thoi_gian}
                    </td>
                  </tr>
                )
              })}
            </DataTable>
          )}
        </section>
      </Animated>

      {/* Lịch tự động hôm nay */}
      <Animated name="fadeInUp" delayMs={220} durationMs={380}>
        <section className="flex h-full flex-col rounded-2xl border border-border bg-card p-4 shadow-xs">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarClock className="h-4 w-4 text-primary" />
              <h3 className="text-sm font-extrabold text-foreground">
                {t('overview.todaySchedulesTitle')}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('flow')}
              className="inline-flex items-center gap-1 text-xs font-bold text-primary hover:underline"
            >
              {t('overview.fullFlowLink')}
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {todaySchedules.length === 0 ? (
            <EmptyState
              icon={CalendarClock}
              title={t('overview.todaySchedulesEmptyTitle')}
              description={t('overview.todaySchedulesEmptyDesc')}
            />
          ) : (
            <div className="space-y-2.5 overflow-y-auto max-h-[340px] pr-0.5">
              {todaySchedules.map((sch, idx) => {
                const sid = sch.id || ''
                const isRunningThis = Boolean(flowState?.running && flowState.schedule_id === sid)
                const lastMatches = Boolean(sid && flowState?.last?.schedule_id === sid)
                const isError =
                  (lastMatches && flowState?.last?.ok === false) || sch.last_status === 'error'
                const isOk =
                  (lastMatches && flowState?.last?.ok === true) || sch.last_status === 'ok'

                return (
                  <div
                    key={sid || idx}
                    className="flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/25 px-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-extrabold text-foreground tabular-nums">
                          {sch.time}
                        </span>
                        <StatusBadge variant={sch.enabled ? 'info' : 'neutral'}>
                          {sch.chi_nhanh || 'SG01'}
                        </StatusBadge>
                        {!sch.enabled && (
                          <StatusBadge variant="neutral">{t('overview.scheduleOff')}</StatusBadge>
                        )}
                      </div>
                      <div className="mt-0.5 truncate text-[11px] text-muted-foreground">
                        {sch.captain
                          ? t('overview.teamPrefix', { name: sch.captain })
                          : t('overview.allEmployees')}
                        {sch.last_run
                          ? ` • ${t('overview.lastRunPrefix', { time: sch.last_run })}`
                          : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {isRunningThis ? (
                        <StatusBadge variant="warning">{t('overview.scheduleRunning')}</StatusBadge>
                      ) : isError ? (
                        <>
                          <StatusBadge variant="danger">{t('overview.statusError')}</StatusBadge>
                          {sid && (
                            <button
                              type="button"
                              disabled={retryingId === sid}
                              onClick={() => onRetrySchedule(sid)}
                              className="inline-flex items-center gap-1 rounded-lg bg-red-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-red-700 disabled:opacity-50"
                            >
                              <RotateCw
                                className={cn('h-3 w-3', retryingId === sid && 'animate-spin')}
                              />
                              {t('common.retry')}
                            </button>
                          )}
                        </>
                      ) : isOk ? (
                        <StatusBadge variant="success">{t('overview.scheduleDone')}</StatusBadge>
                      ) : (
                        <StatusBadge variant="neutral">{t('overview.scheduleWaiting')}</StatusBadge>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </section>
      </Animated>
    </div>

    <SingleDetailDialog item={selectedItem} onClose={() => setSelectedItem(null)} />

    <DialogPrimitive.Root open={ruleOpen} onOpenChange={setRuleOpen}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs" />
        <DialogPrimitive.Content className="fixed left-1/2 top-1/2 z-50 w-[95vw] max-w-md -translate-x-1/2 -translate-y-1/2 focus:outline-none">
          <div className="rounded-2xl border border-border bg-card p-5 shadow-2xl animate__animated animate__zoomIn animate__faster">
          <div className="flex items-center justify-between border-b border-border pb-3">
            <div className="flex items-center gap-2">
              <HelpCircle className="h-5 w-5 text-red-600" />
              <DialogPrimitive.Title className="text-sm font-extrabold text-foreground">
                {t('overview.ruleModalTitle')}
              </DialogPrimitive.Title>
            </div>
            <DialogPrimitive.Close className="rounded-lg p-1 text-muted-foreground hover:bg-muted">
              <X className="h-4 w-4" />
            </DialogPrimitive.Close>
          </div>

          <div className="mt-3.5 space-y-2.5 text-xs">
            <p className="text-muted-foreground">
              {t('overview.ruleModalIntroPrefix')}{' '}
              <strong>{t('overview.ruleModalIntroCount')}</strong>{' '}
              {t('overview.ruleModalIntroSuffix')}
            </p>
            <ul className="space-y-2">
              <li className="rounded-xl border border-red-200 bg-red-50/70 dark:border-red-900 dark:bg-red-950/30 px-3 py-2 font-semibold text-red-800 dark:text-red-300">
                {t('overview.rule1')}
              </li>
              <li className="rounded-xl border border-amber-200 bg-amber-50/70 dark:border-amber-900 dark:bg-amber-950/30 px-3 py-2 font-semibold text-amber-800 dark:text-amber-300">
                {t('overview.rule2')}
              </li>
              <li className="rounded-xl border border-sky-200 bg-sky-50/70 dark:border-sky-900 dark:bg-sky-950/30 px-3 py-2 font-semibold text-sky-800 dark:text-sky-300">
                {t('overview.rule3')}
              </li>
            </ul>
          </div>

          <div className="mt-4 flex justify-end border-t border-border pt-3">
            <DialogPrimitive.Close className="rounded-lg bg-primary px-4 py-1.5 text-xs font-bold text-primary-foreground hover:bg-primary/90">
              {t('common.close')}
            </DialogPrimitive.Close>
          </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
    </>
  )
}

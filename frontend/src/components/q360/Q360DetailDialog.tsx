import React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Crosshair, X, Signal, Network, GitBranch, Wifi, Lightbulb } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'
import type { BhvItem, BhvOverall } from '@/types/q360'

/**
 * Component nhỏ hiển thị giá trị Rx trong modal chi tiết — giữ trung tính (#94a3b8) y bản cũ.
 * Tách riêng để sau này đổi chỉ cần sửa một chỗ.
 */
export const RxText: React.FC<{ rx?: string | number | null }> = ({ rx }) => {
  return <span className="text-[#94a3b8] tabular-nums">Rx: {rx ?? '—'} dBm</span>
}

export function BhvOverallBadge({ overall, score }: { overall: BhvOverall; score: number | null }) {
  const { t } = useLanguage()
  const map: Record<
    BhvOverall,
    { icon: string; text: string; bg: string; color: string; border: string }
  > = {
    rat_tot: { icon: '🌟', text: t('q360.overallRatTot'), bg: '#dcfce7', color: '#15803d', border: '#86efac' },
    dat: { icon: '✅', text: t('q360.overallDat'), bg: '#dbeafe', color: '#1d4ed8', border: '#93c5fd' },
    canh_bao: { icon: '⚠️', text: t('q360.overallCanhBao'), bg: '#fef3c7', color: '#b45309', border: '#fcd34d' },
    chua_dat: { icon: '❌', text: t('q360.overallChuaDat'), bg: '#ffedd5', color: '#c2410c', border: '#fdba74' },
    khan_cap: { icon: '🚨', text: t('q360.overallKhanCap'), bg: '#fee2e2', color: '#b91c1c', border: '#fca5a5' },
    chua_doi_chieu: {
      icon: '🔍',
      text: t('q360.overallChuaDoiChieu'),
      bg: '#ede9fe',
      color: '#7c3aed',
      border: '#c4b5fd',
    },
  }
  const m = map[overall] || {
    icon: '❓',
    text: overall,
    bg: '#f3f4f6',
    color: '#6b7280',
    border: '#d1d5db',
  }
  const sc = score === null || score === undefined ? '' : ` (${score}/4)`
  return (
    <span
      style={{ backgroundColor: m.bg, color: m.color, borderColor: m.border }}
      className="inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-bold whitespace-nowrap tabular-nums"
    >
      {m.icon} {m.text}
      {sc}
    </span>
  )
}

interface Q360DetailDialogProps {
  item: BhvItem | null
  onClose: () => void
}

export const Q360DetailDialog: React.FC<Q360DetailDialogProps> = ({ item, onClose }) => {
  const { t } = useLanguage()
  const metrics = [
    { key: 'suy_hao', label: t('q360.metricSuyHao'), icon: Signal },
    { key: 'ket_noi', label: t('q360.metricKetNoi'), icon: Network },
    { key: 'mo_hinh', label: t('q360.metricMoHinh'), icon: GitBranch },
    { key: 'wifi_kem', label: t('q360.metricWifiKem'), icon: Wifi },
  ]

  return (
    <DialogPrimitive.Root
      open={!!item}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950/50 backdrop-blur-xs" />
        <DialogPrimitive.Content
          id="bhvDetailModal"
          className="fixed left-1/2 top-1/2 z-50 w-full max-w-4xl -translate-x-1/2 -translate-y-1/2 focus:outline-none"
        >
          <div className="max-h-[88vh] overflow-y-auto rounded-2xl border border-border bg-card shadow-2xl animate__animated animate__zoomIn animate__faster">
          {item && (
            <>
              <div className="flex items-center justify-between border-b border-border bg-gradient-to-r from-violet-50 to-purple-50 dark:from-violet-950/50 dark:to-purple-950/40 px-6 py-4">
                <div>
                  <DialogPrimitive.Title className="flex items-center gap-2 text-base font-extrabold text-violet-900 dark:text-violet-200">
                    <Crosshair className="h-4 w-4 text-violet-600" />
                    {t('q360.detailTitle')}
                  </DialogPrimitive.Title>
                  <DialogPrimitive.Description
                    id="bhvModalSubtitle"
                    className="mt-1 text-xs font-medium text-muted-foreground"
                  >
                    {t('q360.detailSubtitle', { shd: item.so_hd, emp: item.nhan_vien })}
                  </DialogPrimitive.Description>
                </div>
                <button
                  type="button"
                  onClick={onClose}
                  aria-label={t('q360.closeDetailAria')}
                  className="rounded-lg border border-border bg-card p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div id="bhvModalBody" className="p-6 space-y-4">
                {/* Trước BT vs Sau BT */}
                <div className="flex flex-wrap gap-3">
                  {item.before && (
                    <div className="flex-1 min-w-[220px] rounded-xl border border-orange-200 bg-orange-50/70 dark:border-orange-800 dark:bg-orange-950/30 p-3.5">
                      <div className="text-[11px] font-bold uppercase text-orange-700 dark:text-orange-300">
                        {t('q360.beforeMaint')}
                      </div>
                      <div className="mt-1 text-sm font-bold text-foreground tabular-nums">
                        {item.before.timestamp || '—'}
                      </div>
                      <div className="mt-1 text-xs text-[#94a3b8]">
                        {t('q360.empShort')} {item.before.nhan_vien || '—'} | <RxText rx={item.before.rx} /> |{' '}
                        {item.before.mo_hinh_mang || '—'}
                      </div>
                    </div>
                  )}

                  {item.after && (
                    <div className="flex-1 min-w-[220px] rounded-xl border border-emerald-200 bg-emerald-50/70 dark:border-emerald-800 dark:bg-emerald-950/30 p-3.5">
                      <div className="text-[11px] font-bold uppercase text-emerald-700 dark:text-emerald-300">
                        {t('q360.afterMaint')}
                      </div>
                      <div className="mt-1 text-sm font-bold text-foreground tabular-nums">
                        {item.after.timestamp || '—'}
                      </div>
                      <div className="mt-1 text-xs text-[#94a3b8]">
                        {t('q360.empShort')} {item.after.nhan_vien || '—'} | <RxText rx={item.after.rx} /> |{' '}
                        {item.after.mo_hinh_mang || '—'}
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex justify-center">
                  <BhvOverallBadge overall={item.overall} score={item.score} />
                </div>

                {item.overall === 'chua_doi_chieu' && (
                  <div className="rounded-xl border-2 border-violet-300 bg-violet-50/70 dark:border-violet-800 dark:bg-violet-950/30 px-4 py-3 text-center text-xs">
                    <Lightbulb className="mr-1.5 inline h-4 w-4 text-violet-600" />
                    <strong className="text-violet-900 dark:text-violet-200">{t('q360.suggestionLabel')}</strong>{' '}
                    <span className="text-violet-700 dark:text-violet-300">
                      {t('q360.suggestionPrefix')} <strong>{t('q360.suggestionBold')}</strong>{' '}
                      {t('q360.suggestionSuffix')}
                    </span>
                  </div>
                )}

                {/* 4 tiêu chí */}
                <div className="space-y-2.5">
                  {metrics.map(({ key, label, icon: Icon }) => {
                    const c = item.criteria?.[key]
                    if (!c) return null
                    return (
                      <div
                        key={key}
                        className="rounded-xl border border-border bg-muted/25 p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs font-bold text-foreground">
                            <Icon className="h-4 w-4 text-violet-600" />
                            <span>{label}</span>
                          </div>
                          <span
                            className={cn(
                              'rounded-full px-3 py-0.5 text-[11px] font-bold',
                              c.pass
                                ? 'bg-[#dcfce7] text-[#15803d]'
                                : 'bg-[#fee2e2] text-[#b91c1c]'
                            )}
                          >
                            {c.pass ? t('q360.passBadge') : `❌ ${String(c.label || '').replace(/\bTB\b/g, 'thiết bị')}`}
                          </span>
                        </div>
                        <p className="mt-1.5 text-xs text-muted-foreground break-words">
                          {c.detail || ''}
                        </p>
                        {!c.pass && c.action && (
                          <div className="mt-2 rounded-lg border border-orange-200 bg-orange-50 px-3 py-1.5 text-xs font-semibold text-orange-800 dark:border-orange-800 dark:bg-orange-950/40 dark:text-orange-300">
                            ➜ {c.action}
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>
              </div>
            </>
          )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

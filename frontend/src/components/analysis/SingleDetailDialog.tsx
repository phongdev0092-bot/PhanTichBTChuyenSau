import React from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { FileText, X } from 'lucide-react'
import { StatusBadge } from '@/components/common/StatusBadge'
import { useLanguage } from '@/contexts/LanguageContext'
import { formatAttentionText } from '@/lib/bypassDisplay'
import type { SingleAnalyzeLogItem } from '@/types/analysis'

interface SingleDetailDialogProps {
  item: SingleAnalyzeLogItem | null
  onClose: () => void
}

interface DetailSectionProps {
  title: string
  accentClass: string
  rows: Array<[string, unknown]>
}

const DetailSection: React.FC<DetailSectionProps> = ({ title, accentClass, rows }) => (
  <div className={`rounded-xl border border-border border-l-4 ${accentClass} bg-card p-3.5`}>
    <div className="mb-2 text-xs font-extrabold uppercase tracking-wide text-foreground">
      {title}
    </div>
    <div className="grid grid-cols-1 sm:grid-cols-[180px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
      {rows.map(([label, val]) => {
        const text =
          val === undefined || val === null || String(val).trim() === '' ? '—' : String(val)
        return (
          <React.Fragment key={label}>
            <div className="font-semibold text-muted-foreground">{label}:</div>
            <div className="break-words text-foreground">{text}</div>
          </React.Fragment>
        )
      })}
    </div>
  </div>
)

export const SingleDetailDialog: React.FC<SingleDetailDialogProps> = ({ item, onClose }) => {
  const { lang, t } = useLanguage()
  const isErr = item?.status === 'error'
  const rotValue =
    item?.so_lan_rot_ket_noi ?? item?.so_lan_rot ?? item?.doi_chieu_rot_mang ?? '—'

  return (
    <DialogPrimitive.Root
      open={item !== null}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs" />
        <DialogPrimitive.Content
          id="singleDetailModal"
          className="fixed left-1/2 top-1/2 z-50 w-[96vw] max-w-3xl -translate-x-1/2 -translate-y-1/2 focus:outline-none"
        >
          <div className="flex max-h-[88vh] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl animate__animated animate__zoomIn animate__faster">
          {/* Header */}
          <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/40 px-5 py-3.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <FileText className="h-5 w-5 text-primary" />
              <DialogPrimitive.Title
                id="singleDetailTitle"
                className="text-base font-extrabold text-foreground"
              >
                {t('contractDetail.title', {
                  soHd: item?.so_hd || '—',
                  runAt: item?.run_at || '',
                })}
              </DialogPrimitive.Title>
              <span id="singleDetailBadge">
                {isErr ? (
                  <StatusBadge variant="danger">{t('contractDetail.badgeError')}</StatusBadge>
                ) : (
                  <StatusBadge variant="success">{t('contractDetail.badgeDoneFull')}</StatusBadge>
                )}
              </span>
            </div>
            <DialogPrimitive.Close className="rounded-lg p-1 text-muted-foreground hover:bg-muted transition-colors">
              <X className="h-4 w-4" />
            </DialogPrimitive.Close>
          </div>

          {/* Body */}
          <div id="singleDetailBody" className="flex-1 space-y-3 overflow-y-auto p-5">
            {item && (
              <>
                <DetailSection
                  title={t('contractDetail.secDiagnostic')}
                  accentClass="border-l-blue-600"
                  rows={[
                    [
                      t('contractDetail.autoFix'),
                      formatAttentionText(String(item.xu_ly_loi_tu_dong || '—'), lang),
                    ],
                    [
                      t('contractDetail.needAction'),
                      formatAttentionText(String(item.can_xu_ly || '—'), lang),
                    ],
                    [
                      t('contractDetail.warning'),
                      formatAttentionText(String(item.canh_bao || '—'), lang),
                    ],
                    [t('contractDetail.errorIfAny'), item.error],
                  ]}
                />
                <DetailSection
                  title={t('contractDetail.secSystemModem')}
                  accentClass="border-l-teal-600"
                  rows={[
                    [
                      t('contractDetail.rxTxPower'),
                      `${item.cong_suat_thu ?? '—'} dBm / ${item.cong_suat_phat ?? '—'} dBm`,
                    ],
                    [
                      t('contractDetail.disconnectCount'),
                      formatAttentionText(String(rotValue), lang),
                    ],
                    [
                      t('contractDetail.modemFw'),
                      `${item.loai_modem || '—'} / ${item.phien_ban_pm || '—'}`,
                    ],
                    [t('contractDetail.networkModel'), item.mo_hinh_mang],
                    [t('contractDetail.dnsWan'), item.dns_wan],
                  ]}
                />
                <DetailSection
                  title={t('contractDetail.secDeepCheck')}
                  accentClass="border-l-violet-600"
                  rows={[
                    [
                      t('contractDetail.checkDisconnect'),
                      formatAttentionText(String(item.doi_chieu_rot_mang || '—'), lang),
                    ],
                    [
                      t('contractDetail.checkSplitter'),
                      formatAttentionText(String(item.doi_chieu_tap_diem || '—'), lang),
                    ],
                    [
                      t('contractDetail.clientAnalysis'),
                      formatAttentionText(String(item.phan_tich_client || '—'), lang),
                    ],
                  ]}
                />
              </>
            )}
          </div>

          {/* Footer */}
          <div className="flex justify-end border-t border-border bg-muted/40 px-5 py-3">
            <DialogPrimitive.Close className="rounded-lg bg-primary px-4 py-1.5 text-xs font-bold text-primary-foreground hover:bg-primary/90">
              {t('common.close')}
            </DialogPrimitive.Close>
          </div>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}

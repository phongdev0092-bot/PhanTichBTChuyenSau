import React, { useEffect, useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { Eye, FileText, UserCheck, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { getRxLevel } from '@/lib/formatters'
import { StatusBadge } from '@/components/common/StatusBadge'
import { DataTable } from '@/components/common/DataTable'
import { EmptyState } from '@/components/common/EmptyState'
import { SingleDetailDialog } from '@/components/analysis/SingleDetailDialog'
import { useLanguage } from '@/contexts/LanguageContext'
import { formatAttentionText } from '@/lib/bypassDisplay'
import type { SingleAnalyzeLogItem } from '@/types/analysis'

interface EmployeeContractItem extends SingleAnalyzeLogItem {
  branch?: string
  nhan_vien?: string
  tg_hoan_tat?: string
  c1_wifi?: boolean
  c2_suy_hao?: boolean
  c3_rot?: boolean
  c4_uptime?: boolean
}

interface EmployeeContractsDialogProps {
  employee: { nhan_vien: string; branch: string } | null
  dateFrom: string
  dateTo: string
  onClose: () => void
}

function rxColorClass(val: string | number | undefined): string {
  const lvl = getRxLevel(val)
  if (lvl === 'bad') return 'text-red-600 dark:text-red-400 font-bold'
  if (lvl === 'warn') return 'text-amber-600 dark:text-amber-400 font-bold'
  if (lvl === 'ok') return 'text-emerald-600 dark:text-emerald-400 font-semibold'
  return 'text-muted-foreground'
}

export const EmployeeContractsDialog: React.FC<EmployeeContractsDialogProps> = ({
  employee,
  dateFrom,
  dateTo,
  onClose,
}) => {
  const { lang, t } = useLanguage()
  const [loading, setLoading] = useState(false)
  const [contracts, setContracts] = useState<EmployeeContractItem[]>([])
  const [detailItem, setDetailItem] = useState<SingleAnalyzeLogItem | null>(null)

  useEffect(() => {
    if (!employee) return
    setLoading(true)
    const controller = new AbortController()
    const params = new URLSearchParams({ nhan_vien: employee.nhan_vien })
    if (employee.branch) params.set('branch', employee.branch)
    if (dateFrom) params.set('date_from', dateFrom)
    if (dateTo) params.set('date_to', dateTo)

    fetch('/api/analytics/employee_contracts?' + params.toString(), {
      signal: controller.signal,
    })
      .then((r) => r.json())
      .then((d) => {
        if (d.success) {
          setContracts(d.contracts || [])
        }
      })
      .catch(() => {})
      .finally(() => setLoading(false))

    return () => controller.abort()
  }, [employee, dateFrom, dateTo])

  return (
    <>
      <DialogPrimitive.Root
        open={employee !== null}
        onOpenChange={(open) => {
          if (!open) onClose()
        }}
      >
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs" />
          <DialogPrimitive.Content className="fixed left-1/2 top-1/2 z-50 w-[96vw] max-w-5xl -translate-x-1/2 -translate-y-1/2 focus:outline-none">
            <div className="flex max-h-[88vh] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl animate__animated animate__zoomIn animate__faster">
            {/* Header */}
            <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/40 px-5 py-3.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <UserCheck className="h-5 w-5 text-primary" />
                <DialogPrimitive.Title className="text-base font-extrabold text-foreground">
                  {t('analytics.dialogTitle', { name: employee?.nhan_vien || '—' })}
                </DialogPrimitive.Title>
                {employee?.branch && <StatusBadge variant="success">🏢 {employee.branch}</StatusBadge>}
                <StatusBadge variant="info">
                  {t('analytics.dialogTurns', { count: contracts.length })}
                </StatusBadge>
              </div>
              <DialogPrimitive.Close className="rounded-lg p-1 text-muted-foreground hover:bg-muted">
                <X className="h-4 w-4" />
              </DialogPrimitive.Close>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto p-5">
              {loading ? (
                <div className="space-y-2">
                  {[1, 2, 3, 4].map((i) => (
                    <div key={i} className="h-10 rounded-lg bg-muted/50 animate-pulse" />
                  ))}
                </div>
              ) : contracts.length === 0 ? (
                <EmptyState
                  icon={FileText}
                  title={t('analytics.dialogEmpty')}
                />
              ) : (
                <DataTable
                  maxHeightClass="max-h-[560px]"
                  className="overflow-x-hidden"
                  tableClassName="table-fixed"
                  headers={
                    <tr>
                      <th className="w-9 px-2 py-2 text-center">#</th>
                      <th className="w-[100px] px-2 py-2">{t('analytics.dialogColSoHd')}</th>
                      <th className="w-[110px] px-2 py-2">{t('analytics.dialogColTime')}</th>
                      <th className="w-[84px] px-2 py-2">{t('analytics.dialogColRx')}</th>
                      <th className="w-[165px] px-2 py-2">{t('analytics.dialogColErrorCriteria')}</th>
                      <th className="px-2 py-2">{t('analytics.dialogColWarningAction')}</th>
                      <th className="w-12 px-2 py-2 text-center">{t('analytics.dialogColView')}</th>
                    </tr>
                  }
                >
                  {contracts.map((c, idx) => {
                    const msg =
                      c.can_xu_ly && c.can_xu_ly !== '—' ? c.can_xu_ly : c.canh_bao || '—'
                    return (
                      <tr
                        key={`${c.so_hd}-${c.run_at}-${idx}`}
                        onClick={() => setDetailItem(c)}
                        title={t('analytics.dialogRowTitle')}
                        className="cursor-pointer hover:bg-muted/50 transition-colors align-top"
                      >
                        <td className="px-2 py-2 text-center text-muted-foreground tabular-nums">
                          {idx + 1}
                        </td>
                        <td className="px-2 py-2 font-extrabold text-blue-700 dark:text-blue-400">
                          {c.so_hd || '—'}
                        </td>
                        <td className="px-2 py-2 text-[11px] text-muted-foreground tabular-nums">
                          {c.run_at || '—'}
                        </td>
                        <td
                          className={cn(
                            'px-2 py-2 text-xs tabular-nums',
                            rxColorClass(c.cong_suat_thu)
                          )}
                        >
                          {c.cong_suat_thu !== null && c.cong_suat_thu !== undefined
                            ? `${c.cong_suat_thu} dBm`
                            : '—'}
                        </td>
                        <td className="px-2 py-2">
                          <div className="flex flex-wrap gap-1">
                            {c.c1_wifi && <StatusBadge variant="info">{t('analytics.badgeWifi')}</StatusBadge>}
                            {c.c2_suy_hao && <StatusBadge variant="danger">{t('analytics.badgeSuyHao')}</StatusBadge>}
                            {c.c3_rot && <StatusBadge variant="warning">{t('analytics.badgeRotKn')}</StatusBadge>}
                            {c.c4_uptime && <StatusBadge variant="neutral">{t('analytics.badgeTatMo')}</StatusBadge>}
                            {!c.c1_wifi && !c.c2_suy_hao && !c.c3_rot && !c.c4_uptime && (
                              <StatusBadge variant="success">{t('analytics.badgeDat')}</StatusBadge>
                            )}
                          </div>
                        </td>
                        <td className="px-2 py-2 text-xs text-muted-foreground whitespace-normal break-words">
                          {formatAttentionText(msg, lang)}
                        </td>
                        <td className="px-2 py-2 text-center">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              setDetailItem(c)
                            }}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-muted"
                          >
                            <Eye className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </DataTable>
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

      <SingleDetailDialog item={detailItem} onClose={() => setDetailItem(null)} />
    </>
  )
}

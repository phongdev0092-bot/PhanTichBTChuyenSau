import React, { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  AlertCircle,
  ExternalLink,
  FlaskConical,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { useLanguage } from '@/contexts/LanguageContext'
import { mobileAppApi } from './api'
import { RequestsView } from './RequestsView'
import { TasksView } from './TasksView'
import { useRequestHistory } from './useRequestHistory'
import {
  DEFAULT_MOBILE_APP_SECTION,
  MOBILE_APP_SECTIONS,
  isValidMobileAppSection,
  type MobileAppSectionId,
} from './sections'
import type { MobileAppMeta } from './types'

const MobileAppTool: React.FC = () => {
  const { t } = useLanguage()
  const [searchParams, setSearchParams] = useSearchParams()
  const [meta, setMeta] = useState<MobileAppMeta | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [dryRun, setDryRun] = useState(false)
  const requestHistory = useRequestHistory(meta?.user.email ?? '')

  const rawSection = searchParams.get('section')
  const activeSection: MobileAppSectionId =
    isValidMobileAppSection(rawSection) && rawSection !== 'net-tools'
      ? rawSection
      : DEFAULT_MOBILE_APP_SECTION

  const navigateSection = useCallback(
    (sectionId: MobileAppSectionId) => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          next.set('section', sectionId)
          return next
        },
        { replace: true }
      )
    },
    [setSearchParams]
  )

  const loadMeta = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await mobileAppApi.getMeta()
      setMeta(res)
      // Máy chủ quyết định trạng thái dry-run mặc định; chỉ cho chọn thử khi server không ép
      setDryRun(Boolean(res.dry_run_default))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Không thể tải cấu hình MobileAPP')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadMeta()
  }, [loadMeta])

  // Tự động kiểm tra ngay khi người dùng mở/chuyển sang tab Yêu cầu nếu có yêu cầu đang chờ
  useEffect(() => {
    if (activeSection === 'requests' && meta && requestHistory.pendingLiveCount > 0) {
      void requestHistory.refreshAllPending({ silent: true })
    }
  }, [activeSection, meta, requestHistory.pendingLiveCount, requestHistory.refreshAllPending])

  return (
    <div className="space-y-3">
      {/* Thanh sub-nav mật độ cao + nút Chế độ thử (Dry-run) + Mở Cổng Web */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card px-2 py-1.5">
        <div
          role="tablist"
          aria-label="MobileAPP sections"
          className="flex flex-wrap items-center gap-1"
        >
          {MOBILE_APP_SECTIONS.map((sec) => {
            const Icon = sec.icon
            const isSelected = sec.id === activeSection
            const isDisabled = Boolean(sec.disabled)
            return (
              <button
                key={sec.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                aria-disabled={isDisabled}
                disabled={isDisabled}
                onClick={() => {
                  if (!isDisabled) navigateSection(sec.id)
                }}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isDisabled
                    ? 'cursor-not-allowed text-muted-foreground/60 opacity-70'
                    : isSelected
                      ? 'bg-primary text-primary-foreground shadow-xs'
                      : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{t(sec.labelKey)}</span>
                {sec.id === 'requests' && requestHistory.pendingLiveCount > 0 && (
                  <Badge
                    variant={isSelected ? 'secondary' : 'outline'}
                    className="h-4 px-1.5 text-[9.5px] font-semibold tabular-nums leading-none"
                  >
                    {requestHistory.pendingLiveCount}
                  </Badge>
                )}
                {sec.badgeKey && (
                  <Badge
                    variant="secondary"
                    className="h-4 px-1.5 text-[9.5px] font-semibold leading-none"
                  >
                    {t(sec.badgeKey)}
                  </Badge>
                )}
              </button>
            )
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Nút bật/tắt Chế độ thử (Dry-run) — máy chủ quyết định mặc định & ép buộc */}
          <button
            type="button"
            onClick={() => {
              if (!meta?.dry_run_default) setDryRun((v) => !v)
            }}
            disabled={Boolean(meta?.dry_run_default)}
            title={
              meta?.dry_run_default
                ? t('mobileApp.dryRunServerForcedTooltip')
                : t('mobileApp.dryRunTooltip')
            }
            className={cn(
              'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-[11.5px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              dryRun
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
              meta?.dry_run_default && 'cursor-not-allowed opacity-85'
            )}
          >
            <FlaskConical className="h-3.5 w-3.5 shrink-0" />
            <span>
              {meta?.dry_run_default
                ? t('mobileApp.modeDryRunForced')
                : dryRun
                  ? t('mobileApp.modeDryRun')
                  : t('mobileApp.modeLive')}
            </span>
          </button>

          {/* Mở Cổng Web ở tab mới (thay thế PortalWebView) */}
          {meta?.web_portal_url && (
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 px-2.5 text-xs"
              asChild
            >
              <a
                href={meta.web_portal_url}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span>{t('mobileApp.openWebPortal')}</span>
              </a>
            </Button>
          )}
        </div>
      </div>

      {/* Banner chung hiển thị trên MỌI tab khi Dry-run bật hoặc thiếu MOBILE_APP_GAS_URL */}
      {!loading && !error && dryRun && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-800 dark:text-amber-300"
        >
          <FlaskConical className="h-4 w-4 shrink-0" />
          <span>{t('mobileApp.dryRunBanner')}</span>
        </div>
      )}

      {!loading && !error && !dryRun && meta && !meta.gas_configured && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs font-medium text-destructive"
        >
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{t('mobileApp.gasMissingBanner')}</span>
        </div>
      )}

      {/* Nội dung khung Chặng 1 */}
      {loading ? (
        <div className="space-y-3" role="status" aria-busy="true">
          <Skeleton className="h-12 w-full rounded-xl" />
          <Skeleton className="h-56 w-full rounded-xl" />
        </div>
      ) : error ? (
        <div className="flex flex-col items-start gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
          <div className="flex items-center gap-2 font-semibold">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
          <Button size="sm" variant="outline" onClick={() => void loadMeta()}>
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
            {t('common.refresh')}
          </Button>
        </div>
      ) : activeSection === 'tasks' && meta ? (
        <TasksView
          meta={meta}
          dryRun={dryRun}
          onRequestCreated={requestHistory.addRequest}
          onGoToRequests={() => navigateSection('requests')}
        />
      ) : activeSection === 'requests' && meta ? (
        <RequestsView
          userEmail={meta.user.email}
          dryRun={dryRun}
          items={requestHistory.items}
          refreshingId={requestHistory.refreshingId}
          refreshingAll={requestHistory.refreshingAll}
          lastError={requestHistory.lastError}
          lastSyncedAt={requestHistory.lastSyncedAt}
          onSetError={requestHistory.setLastError}
          onAddRequest={requestHistory.addRequest}
          onRefreshOne={requestHistory.refreshOne}
          onRefreshAll={() => requestHistory.refreshAllPending()}
          onRemoveOne={requestHistory.removeRequest}
          onClearAll={requestHistory.clearAll}
          onLookupById={requestHistory.lookupExistingById}
        />
      ) : (
        <div className="rounded-xl border border-border bg-card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-3">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-primary" />
              <h2 className="text-sm font-semibold text-foreground">
                {t(`mobileApp.sec${activeSection.charAt(0).toUpperCase()}${activeSection.slice(1)}`)}
              </h2>
              <Badge variant="outline" className="text-[10.5px]">
                {meta?.user.email} • {meta?.user.role}
              </Badge>
            </div>
            <Badge
              variant={dryRun ? 'secondary' : 'default'}
              className="text-[10.5px]"
            >
              {dryRun ? t('mobileApp.modeDryRun') : t('mobileApp.modeLive')}
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t('mobileApp.scaffoldReadyDesc')}
          </p>
          <div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => navigateSection('requests')}
            >
              {t('mobileApp.goToRequests')}
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}

export default MobileAppTool

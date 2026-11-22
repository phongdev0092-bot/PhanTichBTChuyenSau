import React, { useCallback, useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Animated } from '@/components/ui/Animated'
import { DispatcherBar } from '@/components/flow/DispatcherBar'
import { LogDrawer } from '@/components/flow/LogDrawer'
import { FlowStepper } from '@/components/flow/FlowStepper'
import { SchedulePanel } from '@/components/flow/SchedulePanel'
import { HistoryPage } from '@/components/history/HistoryPage'
import { Q360Page } from '@/components/q360/Q360Page'
import { ImportPage } from '@/components/import/ImportPage'
import { AnalysisPage } from '@/components/analysis/AnalysisPage'
import { AnalyticsPage } from '@/components/analytics/AnalyticsPage'
import { OverviewPage } from '@/components/overview/OverviewPage'
import { AutoNotePage } from '@/components/autonote/AutoNotePage'
import { BypassPage } from '@/components/bypass/BypassPage'
import { EmptyState } from '@/components/common/EmptyState'
import { StatusBadge } from '@/components/common/StatusBadge'
import { useLanguage } from '@/contexts/LanguageContext'
import { useCoordinator } from '@/hooks/useCoordinator'
import { useFlowStatus } from '@/hooks/useFlowStatus'
import { useSchedules } from '@/hooks/useSchedules'
import {
  COMING_SOON_TAB_IDS,
  MYBAE_DEFAULT_TAB,
  MYBAE_TAB_GROUPS,
  findGroupForTab,
  isValidMybaeTab,
  type MybaeGroupId,
  type MybaeTabId,
} from './navGroups'

/**
 * Màn hình Toàn trình tự động — chỉ mount khi activeTab === 'flow'
 * để toàn bộ polling timer tự động dọn sạch khi rời tab.
 */
function FlowWorkspace() {
  const { coordinator, loading: coordLoading } = useCoordinator()
  const { flowState, loading: flowLoading, pollFlow, retrySchedule } = useFlowStatus()
  const {
    schedules,
    branches,
    captainsByBranch,
    loading: schedLoading,
    saving,
    savePulseKey,
    addScheduleRow,
    updateSchedule,
    removeScheduleRow,
    saveSchedules,
    runScheduleNow,
  } = useSchedules(pollFlow)
  const [drawerOpen, setDrawerOpen] = useState(false)

  return (
    <div className="space-y-4">
      <Animated name="fadeInUp" delayMs={0} durationMs={260}>
        <DispatcherBar
          coordinator={coordinator}
          loading={coordLoading}
          onOpenLogs={() => setDrawerOpen(true)}
        />
      </Animated>

      <LogDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        logs={coordinator?.logs ?? []}
      />

      <Animated name="fadeInUp" delayMs={50} durationMs={280}>
        <FlowStepper
          flowState={flowState}
          loading={flowLoading}
          onRetry={retrySchedule}
        />
      </Animated>

      <Animated name="fadeInUp" delayMs={100} durationMs={280}>
        <SchedulePanel
          schedules={schedules}
          branches={branches}
          captainsByBranch={captainsByBranch}
          loading={schedLoading}
          saving={saving}
          savePulseKey={savePulseKey}
          onAddRow={() => addScheduleRow()}
          onChangeRow={updateSchedule}
          onRemoveRow={removeScheduleRow}
          onSave={() => saveSchedules()}
          onRunNow={runScheduleNow}
        />
      </Animated>
    </div>
  )
}

const MybaeAutoTool: React.FC = () => {
  const { t } = useLanguage()
  const [searchParams, setSearchParams] = useSearchParams()

  // Hỗ trợ deep-link ?tab= cả trước hash (link cũ) lẫn sau hash (#/qa-qs/mybae-auto?tab=...)
  useEffect(() => {
    try {
      const legacyParams = new URLSearchParams(window.location.search)
      const legacyTab = legacyParams.get('tab')
      if (isValidMybaeTab(legacyTab)) {
        legacyParams.delete('tab')
        const remainingSearch = legacyParams.toString()
        const cleanUrl = `${window.location.pathname}${remainingSearch ? `?${remainingSearch}` : ''}${window.location.hash}`
        window.history.replaceState(null, '', cleanUrl)
        setSearchParams(
          (prev) => {
            const next = new URLSearchParams(prev)
            next.set('tab', legacyTab)
            return next
          },
          { replace: true }
        )
      }
    } catch {
      // ignore URL errors
    }
  }, [setSearchParams])

  const hashTab = searchParams.get('tab')
  const activeTab: MybaeTabId = isValidMybaeTab(hashTab)
    ? hashTab
    : MYBAE_DEFAULT_TAB

  const activeGroup = findGroupForTab(activeTab)

  const navigateTab = useCallback(
    (id: string) => {
      if (!isValidMybaeTab(id)) return
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev)
          next.set('tab', id)
          return next
        },
        { replace: true }
      )
    },
    [setSearchParams]
  )

  // Giữ nguyên custom event 'mybae:navigate-tab' cho các component nội bộ
  useEffect(() => {
    const onNavEvent = (e: Event) => {
      const target = (e as CustomEvent<string>).detail
      if (target) navigateTab(target)
    }
    window.addEventListener('mybae:navigate-tab', onNavEvent)
    return () => window.removeEventListener('mybae:navigate-tab', onNavEvent)
  }, [navigateTab])

  const handleSelectGroup = (groupId: MybaeGroupId) => {
    const group = MYBAE_TAB_GROUPS.find((g) => g.id === groupId)
    if (!group) return
    if (group.id === activeGroup.id) return
    const firstEnabled = group.items.find((item) => !item.disabled) ?? group.items[0]
    if (firstEnabled) navigateTab(firstEnabled.id)
  }

  return (
    <div className="space-y-3">
      {/* Sub-navigation 2 tầng gọn nhẹ, mật độ cao */}
      <div className="overflow-hidden rounded-xl border border-border bg-card">
        {/* Tầng 1: Các nhóm chức năng đồng cấp */}
        <div
          role="tablist"
          aria-label="MYBAE AUTO groups"
          className={cn(
            'flex flex-wrap items-center gap-1 px-2 py-1',
            activeGroup.items.length > 1 && 'border-b border-border/80'
          )}
        >
          {MYBAE_TAB_GROUPS.map((group) => {
            const GroupIcon = group.icon
            const isSelected = group.id === activeGroup.id
            return (
              <button
                key={group.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                onClick={() => handleSelectGroup(group.id)}
                className={cn(
                  'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  isSelected
                    ? 'bg-primary text-primary-foreground shadow-xs'
                    : 'text-muted-foreground hover:bg-muted hover:text-foreground'
                )}
              >
                <GroupIcon className="h-3.5 w-3.5 shrink-0" />
                <span>{t(group.labelKey)}</span>
              </button>
            )
          })}
        </div>

        {/* Tầng 2: Các tab con trong nhóm đang chọn (chỉ hiện khi nhóm có > 1 tab) */}
        {activeGroup.items.length > 1 && (
          <div
            role="tablist"
            aria-label={t(activeGroup.labelKey)}
            className="flex flex-wrap items-center gap-1 bg-muted/35 px-2 py-1"
          >
            {activeGroup.items.map((item) => {
              const ItemIcon = item.icon
              const isActive = item.id === activeTab
              const isDisabled = Boolean(item.disabled)
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-disabled={isDisabled}
                  disabled={isDisabled}
                  onClick={() => {
                    if (!isDisabled) navigateTab(item.id)
                  }}
                  className={cn(
                    'inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    isDisabled
                      ? 'cursor-not-allowed text-muted-foreground/60 opacity-70'
                      : isActive
                        ? 'bg-card font-semibold text-primary shadow-xs ring-1 ring-border'
                        : 'text-muted-foreground hover:bg-card/70 hover:text-foreground'
                  )}
                >
                  <ItemIcon className="h-3.5 w-3.5 shrink-0" />
                  <span>{t(item.labelKey)}</span>
                  {item.comingSoon && (
                    <Badge
                      variant="secondary"
                      className="h-4 px-1.5 text-[9.5px] font-semibold leading-none"
                    >
                      {t('nav.comingSoon')}
                    </Badge>
                  )}
                </button>
              )
            })}
          </div>
        )}
      </div>

      {/* Nội dung màn hình nghiệp vụ — giữ nguyên 100% logic/hook/API */}
      <div role="tabpanel" className="min-w-0">
        {activeTab === 'overview' ? (
          <OverviewPage onNavigate={navigateTab} />
        ) : activeTab === 'analysis' ? (
          <AnalysisPage />
        ) : activeTab === 'analytics' ? (
          <AnalyticsPage />
        ) : activeTab === 'autonote' ? (
          <AutoNotePage onNavigate={(tab) => navigateTab(tab)} />
        ) : activeTab === 'bypass' ? (
          <BypassPage />
        ) : COMING_SOON_TAB_IDS.has(activeTab) ? (
          <div className="rounded-xl border border-border bg-card p-6 space-y-4">
            <div className="flex items-center justify-center gap-2">
              <h2 className="text-base font-bold text-foreground">
                {t(`nav.${activeTab}`)}
              </h2>
              <StatusBadge variant="warning">{t('nav.comingSoon')}</StatusBadge>
            </div>
            <EmptyState
              title={t('comingSoon.titleTemplate', { name: t(`nav.${activeTab}`) })}
              description={t('comingSoon.description')}
            />
            <div className="flex justify-center">
              <Button size="sm" onClick={() => navigateTab('bypass')}>
                {t('comingSoon.backToBypass')}
              </Button>
            </div>
          </div>
        ) : activeTab === 'flow' ? (
          <FlowWorkspace />
        ) : activeTab === 'history' ? (
          <HistoryPage />
        ) : activeTab === 'behavior' ? (
          <Q360Page />
        ) : (
          <ImportPage />
        )}
      </div>
    </div>
  )
}

export default MybaeAutoTool

import { useEffect, useState } from 'react'
import { AppShell } from '@/components/layout/AppShell'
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
import { BranchProvider, useBranch } from '@/contexts/BranchContext'
import { DashboardFilterProvider } from '@/contexts/DashboardFilterContext'
import { LanguageProvider, useLanguage } from '@/contexts/LanguageContext'
import { useCoordinator } from '@/hooks/useCoordinator'
import { useFlowStatus } from '@/hooks/useFlowStatus'
import { useSchedules } from '@/hooks/useSchedules'
import { AuthGuard } from '@/components/auth/AuthGuard'
import type { AppUser } from '@/types/auth'

type ReactTabId =
  | 'overview'
  | 'analysis'
  | 'analytics'
  | 'autonote'
  | 'bypass'
  | 'audit_verify'
  | 'audit_deploy'
  | 'audit_maint'
  | 'audit_cll'
  | 'flow'
  | 'history'
  | 'behavior'
  | 'import'

const DEFAULT_TAB: ReactTabId = 'overview'
const REACT_TABS: ReactTabId[] = [
  'overview',
  'analysis',
  'analytics',
  'autonote',
  'bypass',
  'audit_verify',
  'audit_deploy',
  'audit_maint',
  'audit_cll',
  'flow',
  'history',
  'behavior',
  'import',
]

const COMING_SOON_TITLES: Record<string, string> = {
  audit_verify: 'Xác Minh Thông Tin',
  audit_deploy: 'Hoàn tất Triển Khai',
  audit_maint: 'Hoàn Tất Bảo Trì',
  audit_cll: 'CLL - CLPS',
}

function getInitialTab(): ReactTabId {
  try {
    const queryTab = new URLSearchParams(window.location.search).get('tab')
    const hashTab = window.location.hash.replace(/^#/, '')
    const candidate = (queryTab || hashTab) as ReactTabId
    if (REACT_TABS.includes(candidate)) return candidate
  } catch {
    // ignore URL errors
  }
  return DEFAULT_TAB
}

const LEGACY_TAB_MAP: Record<string, string> = {}

/**
 * Màn hình Toàn trình tự động — chỉ mount khi tab === 'flow'
 * để các timer polling tự động dọn sạch khi rời trang.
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
    <>
      <Animated name="fadeInUp" delayMs={0} durationMs={380}>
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

      <Animated name="fadeInUp" delayMs={80} durationMs={400}>
        <FlowStepper
          flowState={flowState}
          loading={flowLoading}
          onRetry={retrySchedule}
        />
      </Animated>

      <Animated name="fadeInUp" delayMs={160} durationMs={400}>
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
    </>
  )
}

function AppInner({
  appUser,
  onAppLogout,
  onOpenChangePassword,
}: {
  appUser: AppUser
  onAppLogout: () => void
  onOpenChangePassword: () => void
}) {
  const [activeTab, setActiveTab] = useState<ReactTabId>(getInitialTab)
  const { currentSelectedBranch } = useBranch()
  const { t } = useLanguage()

  const navigateTab = (id: string) => {
    if (REACT_TABS.includes(id as ReactTabId)) {
      setActiveTab(id as ReactTabId)
      return
    }
    const legacyTab = LEGACY_TAB_MAP[id]
    window.location.href = legacyTab ? `/legacy?tab=${encodeURIComponent(legacyTab)}` : '/legacy'
  }

  useEffect(() => {
    const onNavEvent = (e: Event) => {
      const target = (e as CustomEvent<string>).detail
      if (target) navigateTab(target)
    }
    window.addEventListener('mybae:navigate-tab', onNavEvent)
    return () => window.removeEventListener('mybae:navigate-tab', onNavEvent)
  }, [])

  const breadcrumb =
    activeTab === 'overview'
      ? { group: t('nav.groupDashboard'), current: t('nav.overview') }
      : activeTab === 'analysis'
        ? { group: t('nav.groupAnalysis'), current: t('nav.analysis') }
        : activeTab === 'analytics'
          ? { group: t('nav.groupDashboard'), current: t('nav.analytics') }
          : activeTab === 'autonote'
            ? { group: t('nav.groupAutomation'), current: t('nav.autonote') }
            : activeTab === 'bypass'
              ? { group: t('nav.groupAudit'), current: t('nav.bypass') }
              : activeTab in COMING_SOON_TITLES
                ? { group: t('nav.groupAudit'), current: t(`nav.${activeTab}`) }
                : activeTab === 'history'
                  ? { group: t('nav.groupData'), current: t('nav.history') }
                  : activeTab === 'behavior'
                    ? { group: t('nav.groupQuality'), current: t('nav.behavior') }
                    : activeTab === 'import'
                      ? { group: t('nav.groupData'), current: t('nav.import') }
                      : { group: t('nav.groupAutomation'), current: t('nav.flow') }

  return (
    <AppShell
      activeId={activeTab}
      branchName={currentSelectedBranch || 'SG01'}
      breadcrumbGroup={breadcrumb.group}
      breadcrumbCurrent={breadcrumb.current}
      onSelectLegacyTab={navigateTab}
      appUser={appUser}
      onAppLogout={onAppLogout}
      onOpenChangePassword={onOpenChangePassword}
    >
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
      ) : activeTab in COMING_SOON_TITLES ? (
        <div className="rounded-2xl border border-border bg-card p-8 shadow-sm space-y-4">
          <div className="flex items-center justify-center gap-2">
            <h2 className="text-lg font-extrabold text-foreground">
              {t(`nav.${activeTab}`)}
            </h2>
            <StatusBadge variant="warning">{t('nav.comingSoon')}</StatusBadge>
          </div>
          <EmptyState
            title={t('comingSoon.titleTemplate', { name: t(`nav.${activeTab}`) })}
            description={t('comingSoon.description')}
          />
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => navigateTab('bypass')}
              className="rounded-xl bg-primary px-4 py-2 text-xs font-bold text-primary-foreground hover:bg-primary/90"
            >
              {t('comingSoon.backToBypass')}
            </button>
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
    </AppShell>
  )
}

export function App() {
  return (
    <LanguageProvider>
      <AuthGuard>
        {({ user, onLogout, onOpenChangePassword }) => (
          <BranchProvider>
            <DashboardFilterProvider>
              <AppInner
                appUser={user}
                onAppLogout={onLogout}
                onOpenChangePassword={onOpenChangePassword}
              />
            </DashboardFilterProvider>
          </BranchProvider>
        )}
      </AuthGuard>
    </LanguageProvider>
  )
}

export default App

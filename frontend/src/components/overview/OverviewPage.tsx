import React from 'react'
import { useBranch } from '@/contexts/BranchContext'
import { useOverview } from '@/hooks/useOverview'
import { OverviewHeader } from './OverviewHeader'
import { OverviewKpiGrid } from './OverviewKpiGrid'
import { OverviewChartsRow } from './OverviewChartsRow'
import { OverviewMiddleRow } from './OverviewMiddleRow'
import { OverviewBottomRow } from './OverviewBottomRow'

interface OverviewPageProps {
  onNavigate: (tab: string) => void
}

export const OverviewPage: React.FC<OverviewPageProps> = ({ onNavigate }) => {
  const { currentSelectedBranch } = useBranch()
  const ov = useOverview()

  return (
    <div id="overview-tab" className="space-y-4">
      <OverviewHeader
        range={ov.range}
        dateFrom={ov.dateFrom}
        dateTo={ov.dateTo}
        onRangeChange={ov.handleRangeChange}
        onDateFromChange={ov.setDateFrom}
        onDateToChange={ov.setDateTo}
        onRefresh={ov.handleRefresh}
        refreshing={ov.refreshing}
        branchName={currentSelectedBranch}
        lastUpdatedAt={ov.lastUpdatedAt}
        overview={ov.overview}
        coordinator={ov.coordinator}
      />

      <OverviewKpiGrid overview={ov.overview} loading={ov.loading} />

      <OverviewChartsRow
        trend={ov.overview?.error_trend || []}
        groups={ov.overview?.error_groups || []}
        loading={ov.loading}
      />

      <OverviewMiddleRow
        attentionItems={ov.overview?.attention_items || []}
        schedules={ov.schedules}
        flowState={ov.flowState}
        retryingId={ov.retryingId}
        loading={ov.loading}
        onNavigate={onNavigate}
        onRetrySchedule={(sid) => void ov.retrySchedule(sid)}
      />

      <OverviewBottomRow
        topEmployees={ov.overview?.top_employees || []}
        bypassSummary={ov.overview?.bypass_summary}
        recentActivities={ov.overview?.recent_activities || []}
        onNavigate={onNavigate}
      />
    </div>
  )
}

import React, { useEffect, useRef, useState } from 'react'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import {
  AlertTriangle,
  BookOpen,
  Building2,
  CheckCircle2,
  ChevronDown,
  Clock,
  CloudUpload,
  ExternalLink,
  FileSpreadsheet,
  History,
  Hourglass,
  Inbox,
  ListChecks,
  Loader2,
  Play,
  PlugZap,
  RotateCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  X,
  Zap,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'
import { useBypass } from '@/hooks/useBypass'
import { DataTable } from '@/components/common/DataTable'
import { EmptyState } from '@/components/common/EmptyState'
import { ConfirmDialog } from '@/components/common/ConfirmDialog'
import { PaginationBar } from '@/components/common/PaginationBar'
import { BypassWebhookDialog } from './BypassWebhookDialog'
import type { BypassFilterStatus } from '@/types/bypass'

const SHEET_URL =
  'https://docs.google.com/spreadsheets/d/1Sw-qSbLzvVdcW4rj7ywEZBEzKI6w5M82EQeYJUpdx7M/edit?gid=0#gid=0'

function renderHauKiemBadge(hauKiem: string | undefined, t: (k: string) => string) {
  if (!hauKiem) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 text-[11px] font-bold text-slate-600 whitespace-nowrap">
        <Hourglass className="h-3 w-3" />
        {t('bypass.pendingBadge')}
      </span>
    )
  }
  if (hauKiem.includes('ĐẠT') && !hauKiem.includes('KHÔNG')) {
    return (
      <span
        style={{ backgroundColor: '#dcfce7', color: '#15803d', borderColor: '#86efac' }}
        className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap"
      >
        <CheckCircle2 className="h-3 w-3" />
        {t('bypass.datBadge')}
      </span>
    )
  }
  if (hauKiem.includes('KHÔNG')) {
    return (
      <span
        style={{ backgroundColor: '#fee2e2', color: '#b91c1c', borderColor: '#fca5a5' }}
        className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap"
      >
        {t('bypass.khongDatBadge')}
      </span>
    )
  }
  return (
    <span
      style={{ backgroundColor: '#fef2f2', color: '#dc2626', borderColor: '#fecaca' }}
      className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap"
    >
      <AlertTriangle className="h-3 w-3" />
      {hauKiem}
    </span>
  )
}

function renderSuyHaoBadge(suyHao: string | undefined, t: (k: string) => string) {
  if (!suyHao) return <span className="text-muted-foreground">—</span>
  const lower = suyHao.toLowerCase()
  if (lower.includes('hạ tầng đối tác')) {
    return (
      <span
        style={{ backgroundColor: '#ede9fe', color: '#6d28d9', borderColor: '#c4b5fd' }}
        className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap"
      >
        <Building2 className="h-3 w-3" />
        {t('bypass.partnerInfra')}
      </span>
    )
  }
  if (lower.includes('mất tín hiệu')) {
    return (
      <span
        style={{ backgroundColor: '#ffedd5', color: '#c2410c', borderColor: '#fed7aa' }}
        className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-bold whitespace-nowrap"
      >
        <AlertTriangle className="h-3 w-3" />
        {t('bypass.signalLost')}
      </span>
    )
  }
  return (
    <span className="inline-block rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-mono text-[11px] font-bold text-emerald-800 whitespace-nowrap">
      {suyHao}
    </span>
  )
}

function renderTapDiemBadge(tapDiem: string | undefined, t: (k: string) => string) {
  if (!tapDiem) return <span className="text-muted-foreground">—</span>
  const isHb = /\/\s*hb(?:\b|[-_/\s]|$)/i.test(tapDiem)
  if (isHb) {
    return (
      <span
        title={t('bypass.hbTooltip')}
        style={{ backgroundColor: '#f5f3ff', color: '#6d28d9', borderColor: '#ddd6fe' }}
        className="inline-block rounded-md border px-2 py-0.5 font-mono text-[11px] font-bold whitespace-nowrap"
      >
        {tapDiem}
      </span>
    )
  }
  return <span className="font-mono text-[11px] font-semibold text-foreground">{tapDiem}</span>
}

export const BypassPage: React.FC = () => {
  const { t } = useLanguage()
  const bp = useBypass()
  const [webhookModalOpen, setWebhookModalOpen] = useState(false)
  const [ruleModalOpen, setRuleModalOpen] = useState(false)
  const [freqModalOpen, setFreqModalOpen] = useState(false)
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false)
  const actionsMenuRef = useRef<HTMLDivElement>(null)
  const [confirmStartBypass, setConfirmStartBypass] = useState(false)
  const [confirmStop, setConfirmStop] = useState(false)
  const [confirmAutoRun, setConfirmAutoRun] = useState(false)
  const [confirmReviewFailed, setConfirmReviewFailed] = useState(false)

  useEffect(() => {
    if (!actionsMenuOpen) return
    const onDocClick = (e: MouseEvent) => {
      if (actionsMenuRef.current && !actionsMenuRef.current.contains(e.target as Node)) {
        setActionsMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [actionsMenuOpen])

  const targetBypassCount =
    bp.selectedRowNums.size > 0 ? bp.selectedRowNums.size : bp.stats.total

  const isRunning = Boolean(bp.runState?.is_running)
  const pct = bp.runState?.percent || 0
  const autoEnabled = Boolean(bp.autoState?.enabled)
  const autoInterval = bp.autoState?.interval_minutes || 60
  const remSec = bp.autoState?.remaining_seconds || 0
  const remMin = Math.floor(remSec / 60)
  const remS = remSec % 60

  const allOnPageSelected =
    bp.pagedRows.length > 0 && bp.pagedRows.every((r) => bp.selectedRowNums.has(r.row_num))

  return (
    <div id="bypass-tab" className="space-y-4">
      {/* CARD 1: HEADER, KPI, AUTO & CONTROLS */}
      <section className="overflow-hidden rounded-2xl border-2 border-blue-500/80 bg-card shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-gradient-to-r from-blue-50 to-sky-100/70 dark:from-slate-900 dark:to-sky-950/40 px-5 py-3.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <ShieldCheck className="h-5 w-5 text-blue-600" />
            <h2 className="text-base font-extrabold text-blue-900 dark:text-blue-200">
              {t('bypass.title')}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setRuleModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-white dark:bg-card dark:border-blue-800 px-3 py-1.5 text-xs font-bold text-blue-700 dark:text-blue-300 hover:bg-blue-50"
            >
              <BookOpen className="h-3.5 w-3.5" />
              {t('bypass.ruleBtn')}
            </button>
            <button
              type="button"
              onClick={() => setFreqModalOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-white dark:bg-card dark:border-blue-800 px-3 py-1.5 text-xs font-bold text-blue-700 dark:text-blue-300 hover:bg-blue-50"
            >
              <Clock className="h-3.5 w-3.5" />
              {t('bypass.freqBtn')}
            </button>

            <div ref={actionsMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setActionsMenuOpen((o) => !o)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-white dark:bg-card dark:border-blue-800 px-3 py-1.5 text-xs font-bold text-blue-700 dark:text-blue-300 hover:bg-blue-50"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                {t('bypass.actionsBtn')}
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
              {actionsMenuOpen && (
                <div className="absolute right-0 z-30 mt-1.5 w-52 rounded-xl border border-border bg-card p-1.5 shadow-xl">
                  <a
                    href={SHEET_URL}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => setActionsMenuOpen(false)}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold text-foreground hover:bg-muted"
                  >
                    <ExternalLink className="h-3.5 w-3.5 text-blue-600" />
                    {t('bypass.openOriginSheet')}
                  </a>
                  <button
                    type="button"
                    disabled={bp.loading}
                    onClick={() => {
                      setActionsMenuOpen(false)
                      void bp.loadBypassData()
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-50"
                  >
                    <RotateCw className={cn('h-3.5 w-3.5 text-emerald-600', bp.loading && 'animate-spin')} />
                    {t('bypass.reloadData')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActionsMenuOpen(false)
                      setWebhookModalOpen(true)
                    }}
                    className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-semibold text-foreground hover:bg-muted"
                  >
                    <PlugZap className="h-3.5 w-3.5 text-amber-600" />
                    {t('bypass.configWebhook')}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-4 p-5">
          <div className="text-xs leading-relaxed text-muted-foreground">
            {t('bypass.subtitlePrefix')}{' '}
            <strong className="text-foreground">{t('bypass.subtitleBold')}</strong>{' '}
            {t('bypass.subtitleSuffix')}
          </div>

          {/* WARNING BANNER NẾU CHƯA CẤU HÌNH WEBHOOK */}
          {!bp.hasWebhook && (
            <div
              id="bpWebhookWarningBanner"
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-amber-400 bg-amber-50 dark:bg-amber-950/30 px-4 py-3"
            >
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-600">
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <div>
                  <div className="text-xs font-extrabold text-amber-900 dark:text-amber-300">
                    {t('bypass.webhookWarnTitle')}
                  </div>
                  <div className="text-xs text-amber-800 dark:text-amber-200">
                    {t('bypass.webhookWarnDescPrefix')}{' '}
                    <strong>{t('bypass.webhookWarnDescBold')}</strong>{' '}
                    {t('bypass.webhookWarnDescSuffix')}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setWebhookModalOpen(true)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-amber-700"
              >
                <PlugZap className="h-3.5 w-3.5" />
                {t('bypass.setupWebhookNow')}
              </button>
            </div>
          )}

          {/* 4 KPI CHÍNH + NHÓM CON CỦA KHÔNG ĐẠT */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="flex flex-col justify-center rounded-xl border border-border bg-muted/30 p-3.5 text-center">
              <div className="text-[11px] font-bold uppercase text-muted-foreground">
                {t('bypass.kpiTotal')}
              </div>
              <div
                id="bpStatTotal"
                className="mt-1 text-2xl font-extrabold text-foreground tabular-nums"
              >
                {bp.stats.total}
              </div>
            </div>

            <div className="flex flex-col justify-center rounded-xl border border-blue-200 bg-blue-50/70 dark:border-blue-900 dark:bg-blue-950/30 p-3.5 text-center">
              <div className="text-[11px] font-bold uppercase text-blue-700 dark:text-blue-300">
                {t('bypass.kpiEmpty')}
              </div>
              <div
                id="bpStatEmpty"
                className="mt-1 text-2xl font-extrabold text-blue-600 tabular-nums"
              >
                {bp.stats.empty_count}
              </div>
            </div>

            <div className="flex flex-col justify-center rounded-xl border border-emerald-200 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/30 p-3.5 text-center">
              <div className="text-[11px] font-bold uppercase text-emerald-700 dark:text-emerald-300">
                {t('bypass.kpiDat')}
              </div>
              <div
                id="bpStatDat"
                className="mt-1 text-2xl font-extrabold text-emerald-600 tabular-nums"
              >
                {bp.stats.dat_count}
              </div>
            </div>

            <div className="flex flex-col justify-between rounded-xl border border-red-200 bg-red-50/70 dark:border-red-900 dark:bg-red-950/30 p-3.5 text-center">
              <div>
                <div className="text-[11px] font-bold uppercase text-red-700 dark:text-red-300">
                  {t('bypass.kpiKhongDat')}
                </div>
                <div
                  id="bpStatKhongDat"
                  className="mt-1 text-2xl font-extrabold text-red-600 tabular-nums"
                >
                  {bp.stats.khong_dat_count}
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-center gap-1.5 border-t border-red-200/80 dark:border-red-900/60 pt-2 text-[11px]">
                <span className="inline-flex items-center gap-1 rounded-md bg-orange-100/90 dark:bg-orange-950/60 px-2 py-0.5 font-bold text-orange-700 dark:text-orange-300">
                  {t('bypass.kpiSignalLost')}{' '}
                  <strong id="bpStatMatTinHieu" className="tabular-nums">
                    {bp.stats.mat_tin_hieu_count}
                  </strong>
                </span>
                <span className="inline-flex items-center gap-1 rounded-md bg-violet-100/90 dark:bg-violet-950/60 px-2 py-0.5 font-bold text-violet-700 dark:text-violet-300">
                  {t('bypass.kpiPartnerInfra')}{' '}
                  <strong id="bpStatHaTangDoiTac" className="tabular-nums">
                    {bp.stats.ha_tang_doi_tac_count}
                  </strong>
                </span>
              </div>
            </div>
          </div>

          {/* AUTO BYPASS & REVIEW 24H CARD */}
          <div className="rounded-xl border-2 border-emerald-500/80 bg-gradient-to-br from-emerald-50/80 to-teal-50/40 dark:from-emerald-950/30 dark:to-slate-900 p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300">
                  <RotateCw className={cn('h-5 w-5', autoEnabled && 'animate-spin')} />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="text-sm text-emerald-900 dark:text-emerald-200">
                      {t('bypass.autoTitle')}
                    </strong>
                    <span
                      id="bpAutoStatusBadge"
                      className={cn(
                        'rounded-full px-2.5 py-0.5 text-[11px] font-bold',
                        autoEnabled
                          ? 'bg-emerald-600 text-white'
                          : 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
                      )}
                    >
                      {autoEnabled ? t('bypass.autoOn', { min: autoInterval }) : t('bypass.autoOff')}
                    </span>
                  </div>
                  <div className="mt-0.5 text-xs text-emerald-800 dark:text-emerald-300">
                    {t('bypass.autoNextScan')}{' '}
                    <strong id="bpAutoNextRun" className="font-mono">
                      {autoEnabled ? bp.autoState?.next_run || '--:--:--' : t('bypass.autoDisabled')}
                    </strong>
                    {autoEnabled && remSec > 0 && (
                      <span>
                        {' '}
                        {t('bypass.autoRemaining', {
                          time: `${remMin}p ${remS < 10 ? '0' : ''}${remS}s`,
                        })}
                      </span>
                    )}
                    <span className="mx-1.5 text-muted-foreground">|</span>
                    {t('bypass.autoLastScan')}{' '}
                    <span className="text-muted-foreground">
                      {bp.autoState?.last_run || t('bypass.autoNeverRun')}
                    </span>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-emerald-200 bg-card px-3 py-1.5 text-xs font-bold text-emerald-800 dark:text-emerald-300">
                  {t('bypass.autoToggleLabel')}
                  <input
                    type="checkbox"
                    id="bpAutoToggle"
                    checked={autoEnabled}
                    onChange={(e) => void bp.toggleAutoBypass(e.target.checked, autoInterval)}
                    className="h-4 w-4 accent-emerald-600 cursor-pointer"
                  />
                </label>

                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-semibold text-emerald-900 dark:text-emerald-200">
                    {t('bypass.autoIntervalLabel')}
                  </span>
                  <select
                    id="bpAutoInterval"
                    value={String(autoInterval)}
                    onChange={(e) =>
                      void bp.toggleAutoBypass(autoEnabled, parseInt(e.target.value, 10))
                    }
                    className="h-8 rounded-lg border border-emerald-300 bg-card px-2 text-xs font-bold text-foreground focus:outline-none"
                  >
                    <option value="60">{t('bypass.interval60')}</option>
                    <option value="30">{t('bypass.interval30')}</option>
                    <option value="15">{t('bypass.interval15')}</option>
                    <option value="120">{t('bypass.interval120')}</option>
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => setConfirmAutoRun(true)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-emerald-600 px-3 text-xs font-bold text-white hover:bg-emerald-700"
                >
                  <Zap className="h-3.5 w-3.5" />
                  {t('bypass.scanNowBtn')}
                </button>
              </div>
            </div>

            <div className="border-t border-dashed border-emerald-300 pt-2 text-xs text-muted-foreground">
              {t('bypass.autoLastLog')}{' '}
              <strong id="bpAutoLastResultText" className="text-foreground">
                {bp.autoState?.last_result || t('bypass.autoNoRunYet')}
              </strong>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-dashed border-emerald-300 pt-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5 text-muted-foreground">
                <History className="h-3.5 w-3.5 text-blue-600" />
                <strong className="text-blue-800 dark:text-blue-300">
                  {t('bypass.review24hTitle')}
                </strong>
                <span>
                  {t('bypass.reviewNext')}{' '}
                  <strong className="font-mono text-blue-800 dark:text-blue-300">
                    {bp.autoState?.next_review_24h || '--:--:--'}
                  </strong>
                </span>
                <span>|</span>
                <span>
                  {t('bypass.reviewLast', {
                    time: bp.autoState?.last_review_24h || t('bypass.autoNeverRun'),
                  })}
                </span>
                <span>|</span>
                <strong className="text-foreground">
                  {bp.autoState?.last_review_24h_result || t('bypass.reviewDefaultDesc')}
                </strong>
              </div>
              <button
                type="button"
                onClick={() => setConfirmReviewFailed(true)}
                className="inline-flex items-center gap-1 rounded-lg bg-blue-700 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-blue-800"
              >
                <RotateCw className="h-3 w-3" />
                {t('bypass.reviewNowShort')}
              </button>
            </div>
          </div>

          {/* ACTION CONTROLS BAR */}
          <div className="flex flex-wrap items-center gap-2 border-t border-border pt-3.5">
            {!isRunning ? (
              <button
                type="button"
                id="btnStartBypass"
                onClick={() => setConfirmStartBypass(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-xs font-bold text-white hover:bg-blue-700 shadow-xs"
              >
                <Play className="h-3.5 w-3.5" />
                {t('bypass.startBypassBtn')}
              </button>
            ) : (
              <button
                type="button"
                id="btnStopBypass"
                onClick={() => setConfirmStop(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-red-600 px-4 text-xs font-bold text-white hover:bg-red-700 shadow-xs"
              >
                <Square className="h-3.5 w-3.5" />
                {t('bypass.stopProcessBtn')}
              </button>
            )}

            <button
              type="button"
              onClick={() => setConfirmReviewFailed(true)}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-600 px-4 text-xs font-bold text-white hover:bg-amber-700 shadow-xs"
            >
              <Clock className="h-3.5 w-3.5" />
              {t('bypass.reviewAllFailedBtn')}
            </button>

            <button
              type="button"
              onClick={() => window.open('/api/bypass/export_excel', '_blank')}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50 px-3 text-xs font-bold text-emerald-800 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              {t('bypass.exportExcelBtn')}
            </button>

            <div className="ml-auto flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                <input
                  type="checkbox"
                  id="bpOnlyEmpty"
                  checked={bp.onlyEmpty}
                  onChange={(e) => bp.setOnlyEmpty(e.target.checked)}
                  className="h-4 w-4 cursor-pointer accent-primary"
                />
                {t('bypass.onlyEmptyLabel')}
              </label>

              <select
                id="bpFilterStatus"
                value={bp.filterStatus}
                onChange={(e) => bp.setFilterStatus(e.target.value as BypassFilterStatus)}
                className="h-8 rounded-lg border border-border bg-background px-2 text-xs font-bold text-foreground"
              >
                <option value="all">{t('bypass.filterAll')}</option>
                <option value="pending">{t('bypass.filterPending')}</option>
                <option value="dat">{t('bypass.filterDat')}</option>
                <option value="khong_dat">{t('bypass.filterKhongDat')}</option>
                <option value="mat_tin_hieu">{t('bypass.filterSignalLost')}</option>
                <option value="ha_tang_doi_tac">{t('bypass.filterPartnerInfra')}</option>
              </select>

              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-muted-foreground" />
                <input
                  type="text"
                  id="bpSearchInput"
                  value={bp.search}
                  onChange={(e) => bp.setSearch(e.target.value)}
                  placeholder={t('bypass.searchPlaceholder')}
                  className="h-8 w-48 rounded-lg border border-border bg-background pl-8 pr-2.5 text-xs focus:border-primary focus:outline-none"
                />
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* LIVE PROGRESS TRACKER BANNER */}
      {(isRunning || Boolean(bp.runState?.end_time)) && (
        <div
          id="bpProgressBox"
          className="rounded-2xl border-2 border-blue-500 bg-card p-4 shadow-sm space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold text-blue-700 dark:text-blue-300">
              {isRunning && <Loader2 className="h-4 w-4 animate-spin" />}
              <span id="bpCurrentStep">{bp.runState?.current_step || t('common.processing')}</span>
            </div>
            <div className="flex items-center gap-2 text-xs font-bold tabular-nums">
              <span id="bpProgressCounter" className="text-muted-foreground">
                {bp.runState?.completed || 0} / {bp.runState?.total || 0}
              </span>
              <span
                id="bpProgressPercent"
                className="rounded-md bg-blue-50 px-2 py-0.5 text-blue-600 dark:bg-blue-950/50 dark:text-blue-300"
              >
                {pct}%
              </span>
            </div>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
            <div
              id="bpProgressBar"
              style={{ width: `${pct}%` }}
              className="h-full bg-blue-600 transition-all duration-300"
            />
          </div>
        </div>
      )}

      {/* DATA TABLE */}
      <section className="rounded-2xl border border-border bg-card p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ListChecks className="h-4 w-4 text-blue-600" />
            <h3 className="text-sm font-extrabold text-foreground">
              {t('bypass.tableTitlePrefix')} (<span className="text-blue-600">{bp.filteredCount}</span>{' '}
              {t('bypass.tableTitleSuffix')})
            </h3>
            <span className="rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-[11px] font-bold text-blue-700 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300">
              {t('bypass.pageOf', { cur: bp.currentPage, total: bp.totalPages })}
            </span>
          </div>

          <button
            type="button"
            disabled={bp.syncing}
            onClick={() => void bp.syncSelectedRows(() => setWebhookModalOpen(true))}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {bp.syncing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <CloudUpload className="h-3.5 w-3.5" />
            )}
            {t('bypass.syncSelectedBtn', { count: bp.selectedRowNums.size })}
          </button>
        </div>

        {bp.loading ? (
          <div className="space-y-2">
            {[1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="h-10 rounded-lg bg-muted/50 animate-pulse" />
            ))}
          </div>
        ) : bp.loadError ? (
          <EmptyState
            icon={AlertTriangle}
            title={t('bypass.loadErrTitle', { err: bp.loadError })}
            description={t('bypass.loadErrDesc')}
          />
        ) : bp.pagedRows.length === 0 ? (
          <EmptyState icon={Inbox} title={t('bypass.emptyFiltered')} />
        ) : (
          <DataTable
            maxHeightClass="max-h-[560px]"
            headers={
              <tr>
                <th className="w-9 px-2 py-2.5 text-center">
                  <input
                    type="checkbox"
                    id="bpSelectAll"
                    checked={allOnPageSelected}
                    onChange={(e) => bp.toggleSelectAllOnPage(e.target.checked)}
                    title={t('bypass.selectAllTitle')}
                  />
                </th>
                <th className="w-11 px-2 py-2.5 text-center">ID</th>
                <th className="px-2.5 py-2.5 whitespace-nowrap">{t('bypass.colShd')}</th>
                <th className="px-2.5 py-2.5 whitespace-nowrap">{t('bypass.colInside')}</th>
                <th className="px-2 py-2.5 text-center">{t('bypass.colMsnv')}</th>
                <th className="min-w-[170px] px-2.5 py-2.5">{t('bypass.colReason')}</th>
                <th className="px-2.5 py-2.5 whitespace-nowrap">{t('bypass.colUpdatedAt')}</th>
                <th className="px-2.5 py-2.5 text-center">{t('bypass.colActionCol')}</th>
                <th className="px-2.5 py-2.5 text-center">{t('bypass.colAudit')}</th>
                <th className="px-2.5 py-2.5 text-center">{t('bypass.colRxAudit')}</th>
                <th className="px-2.5 py-2.5 text-center">{t('bypass.colSplitter')}</th>
                <th className="px-2.5 py-2.5 text-center">{t('bypass.colSync')}</th>
                <th className="px-2.5 py-2.5 text-center">{t('bypass.colActions')}</th>
              </tr>
            }
          >
            {bp.pagedRows.map((r) => (
              <tr key={r.row_num} className="hover:bg-muted/40 align-top">
                <td className="px-2 py-2 text-center">
                  <input
                    type="checkbox"
                    checked={bp.selectedRowNums.has(r.row_num)}
                    onChange={() => bp.toggleSelectRow(r.row_num)}
                  />
                </td>
                <td className="px-2 py-2 text-center font-semibold text-muted-foreground tabular-nums">
                  {r.id}
                </td>
                <td className="px-2.5 py-2 font-mono font-bold text-blue-700 dark:text-blue-400 whitespace-nowrap">
                  {r.shd}
                </td>
                <td className="px-2.5 py-2 font-semibold whitespace-nowrap">
                  {r.account_inside || '—'}
                </td>
                <td className="px-2.5 py-2 text-center text-muted-foreground whitespace-nowrap">
                  {r.msnv || '—'}
                </td>
                <td className="px-2.5 py-2 text-xs whitespace-normal break-words">
                  {r.nguyen_nhan_1 || r.nguyen_nhan_2 ? (
                    <>
                      <div className="font-semibold">{r.nguyen_nhan_1}</div>
                      {r.nguyen_nhan_2 && r.nguyen_nhan_2 !== r.nguyen_nhan_1 && (
                        <div className="mt-0.5 text-[11px] text-muted-foreground">
                          {r.nguyen_nhan_2}
                        </div>
                      )}
                    </>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="px-2.5 py-2 text-xs text-muted-foreground whitespace-nowrap">
                  {r.ngay_cap_nhat || '—'}
                </td>
                <td className="px-2.5 py-2 text-center whitespace-nowrap">
                  <span className="rounded bg-muted px-2 py-0.5 text-[11px] font-semibold">
                    {r.thao_tac || '—'}
                  </span>
                </td>
                <td className="px-2.5 py-2 text-center">{renderHauKiemBadge(r.hau_kiem, t)}</td>
                <td className="px-2.5 py-2 text-center">{renderSuyHaoBadge(r.suy_hao, t)}</td>
                <td className="px-2.5 py-2 text-center">{renderTapDiemBadge(r.tap_diem, t)}</td>
                <td className="px-2.5 py-2 text-center whitespace-nowrap text-[11px]">
                  {r.synced || r.sync_status === 'synced' ? (
                    <span className="font-bold text-emerald-700 dark:text-emerald-400">
                      {t('bypass.synced')}
                    </span>
                  ) : (
                    <span className="text-muted-foreground" title={r.sync_msg || ''}>
                      {r.sync_msg || t('bypass.notSynced')}
                    </span>
                  )}
                </td>
                <td className="px-2.5 py-2 text-center whitespace-nowrap">
                  <button
                    type="button"
                    disabled={bp.checkingRowNum === r.row_num}
                    onClick={() => void bp.checkSingleRow(r)}
                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-bold text-foreground hover:bg-muted disabled:opacity-50"
                  >
                    {bp.checkingRowNum === r.row_num ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Play className="h-3 w-3" />
                    )}
                    {t('bypass.checkRowBtn')}
                  </button>
                </td>
              </tr>
            ))}
          </DataTable>
        )}

        <PaginationBar
          currentPage={bp.currentPage}
          totalItems={bp.filteredCount}
          rowsPerPage={bp.pageSize}
          pageSizeOptions={[5, 10, 20, 50, 100]}
          onPageChange={bp.setCurrentPage}
          onRowsPerPageChange={bp.setPageSize}
          unitLabel={t('bypass.unitContracts')}
        />
      </section>

      {/* Popup Rule Đánh Giá */}
      <DialogPrimitive.Root open={ruleModalOpen} onOpenChange={setRuleModalOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs" />
          <DialogPrimitive.Content className="fixed left-1/2 top-1/2 z-50 w-[95vw] max-w-xl -translate-x-1/2 -translate-y-1/2 focus:outline-none">
            <div className="rounded-2xl border border-border bg-card p-5 shadow-2xl animate__animated animate__zoomIn animate__faster">
              <div className="flex items-center justify-between border-b border-border pb-3">
                <div className="flex items-center gap-2">
                  <BookOpen className="h-5 w-5 text-blue-600" />
                  <DialogPrimitive.Title className="text-sm font-extrabold uppercase text-foreground">
                    {t('bypass.ruleModalTitle')}
                  </DialogPrimitive.Title>
                </div>
                <DialogPrimitive.Close className="rounded-lg p-1 text-muted-foreground hover:bg-muted">
                  <X className="h-4 w-4" />
                </DialogPrimitive.Close>
              </div>

              <div className="mt-3.5 space-y-4 text-xs">
                <p className="text-muted-foreground">
                  {t('bypass.ruleModalIntro')}
                </p>

                <div className="overflow-hidden rounded-xl border border-border">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-border bg-muted/60 text-left">
                        <th className="px-3 py-2.5 font-bold">{t('bypass.ruleColCond')}</th>
                        <th className="px-3 py-2.5 font-bold">{t('bypass.ruleColRes')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      <tr>
                        <td className="px-3 py-2.5 font-semibold">{t('bypass.ruleCond1')}</td>
                        <td className="px-3 py-2.5">
                          <span
                            style={{ backgroundColor: '#dcfce7', color: '#15803d' }}
                            className="inline-block rounded-md px-2.5 py-0.5 font-bold"
                          >
                            {t('bypass.ruleRes1')}
                          </span>
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-2.5 font-semibold">{t('bypass.ruleCond2')}</td>
                        <td className="px-3 py-2.5">
                          <span
                            style={{ backgroundColor: '#fee2e2', color: '#b91c1c' }}
                            className="inline-block rounded-md px-2.5 py-0.5 font-bold"
                          >
                            {t('bypass.ruleRes2')}
                          </span>
                        </td>
                      </tr>
                      <tr>
                        <td className="px-3 py-2.5 font-semibold">
                          {t('bypass.ruleCond3')}
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            style={{ backgroundColor: '#ffedd5', color: '#c2410c' }}
                            className="inline-block rounded-md px-2.5 py-0.5 font-bold"
                          >
                            {t('bypass.ruleRes3')}
                          </span>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <div className="rounded-xl border border-violet-200 bg-violet-50/70 dark:border-violet-900 dark:bg-violet-950/30 p-3.5 space-y-1">
                  <div className="font-extrabold uppercase text-violet-800 dark:text-violet-300">
                    {t('bypass.ruleInfraTitle')}
                  </div>
                  <p className="leading-relaxed text-violet-900 dark:text-violet-200">
                    {t('bypass.ruleInfraDescPrefix')}{' '}
                    <strong>{t('bypass.ruleInfraDescBold')}</strong>.
                  </p>
                </div>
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

      {/* Popup Tần Suất Đánh Giá */}
      <DialogPrimitive.Root open={freqModalOpen} onOpenChange={setFreqModalOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs" />
          <DialogPrimitive.Content className="fixed left-1/2 top-1/2 z-50 w-[95vw] max-w-md -translate-x-1/2 -translate-y-1/2 focus:outline-none">
            <div className="rounded-2xl border border-border bg-card p-5 shadow-2xl animate__animated animate__zoomIn animate__faster">
              <div className="flex items-center justify-between border-b border-border pb-3">
                <div className="flex items-center gap-2">
                  <Clock className="h-5 w-5 text-blue-600" />
                  <DialogPrimitive.Title className="text-sm font-extrabold uppercase text-foreground">
                    {t('bypass.freqModalTitle')}
                  </DialogPrimitive.Title>
                </div>
                <DialogPrimitive.Close className="rounded-lg p-1 text-muted-foreground hover:bg-muted">
                  <X className="h-4 w-4" />
                </DialogPrimitive.Close>
              </div>

              <div className="mt-3.5 space-y-3 text-xs">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 dark:border-emerald-900 dark:bg-emerald-950/30 p-3.5 space-y-1">
                  <div className="font-extrabold text-emerald-800 dark:text-emerald-300">
                    {t('bypass.freq1Title')}
                  </div>
                  <div className="text-emerald-900 dark:text-emerald-200">
                    • {t('bypass.freqStatusNow')}{' '}
                    <strong>{autoEnabled ? t('bypass.freqOn') : t('bypass.freqOff')}</strong>
                    <br />• {t('bypass.freqCycle')}{' '}
                    <strong>{t('bypass.freqMinPerRun', { min: autoInterval })}</strong>
                    <br />• {t('bypass.freqNextScan')}{' '}
                    <strong className="font-mono">
                      {autoEnabled ? bp.autoState?.next_run || '--:--:--' : t('bypass.autoDisabled')}
                    </strong>
                  </div>
                </div>

                <div className="rounded-xl border border-blue-200 bg-blue-50/70 dark:border-blue-900 dark:bg-blue-950/30 p-3.5 space-y-1">
                  <div className="font-extrabold text-blue-800 dark:text-blue-300">
                    {t('bypass.freq2Title')}
                  </div>
                  <div className="text-blue-900 dark:text-blue-200">
                    • {t('bypass.freq2Cycle')} <strong>{t('bypass.freq2Hours')}</strong>
                    <br />• {t('bypass.freq2Next')}{' '}
                    <strong className="font-mono">
                      {bp.autoState?.next_review_24h || '--:--:--'}
                    </strong>
                  </div>
                </div>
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

      {/* Modal Cấu Hình Webhook */}
      <BypassWebhookDialog
        open={webhookModalOpen}
        onOpenChange={setWebhookModalOpen}
        onSaved={() => void bp.loadBypassConfig()}
      />

      {/* 3 ConfirmDialogs giữ nguyên câu hỏi cũ */}
      <ConfirmDialog
        open={confirmStartBypass}
        onOpenChange={setConfirmStartBypass}
        title={t('bypass.confirmStartTitle')}
        description={t('bypass.confirmStartDesc', { count: targetBypassCount })}
        confirmLabel={t('bypass.confirmStartBtn')}
        onConfirm={async () => {
          await bp.startBypassCheck()
          setConfirmStartBypass(false)
        }}
      />

      <ConfirmDialog
        open={confirmStop}
        onOpenChange={setConfirmStop}
        title={t('bypass.confirmStopTitle')}
        description={t('bypass.confirmStopDesc')}
        confirmLabel={t('bypass.stopProcessBtn')}
        destructive
        loading={bp.confirmBusy}
        onConfirm={async () => {
          await bp.cancelBypassCheck()
          setConfirmStop(false)
        }}
      />

      <ConfirmDialog
        open={confirmAutoRun}
        onOpenChange={setConfirmAutoRun}
        title={t('bypass.confirmAutoTitle')}
        description={t('bypass.confirmAutoDesc')}
        confirmLabel={t('common.runNow')}
        loading={bp.confirmBusy}
        onConfirm={async () => {
          await bp.triggerAutoBypassNow()
          setConfirmAutoRun(false)
        }}
      />

      <ConfirmDialog
        open={confirmReviewFailed}
        onOpenChange={setConfirmReviewFailed}
        title={t('bypass.confirmReviewTitle')}
        description={t('bypass.confirmReviewDesc', { count: bp.stats.khong_dat_count })}
        confirmLabel={t('bypass.confirmReviewBtn')}
        destructive
        loading={bp.confirmBusy}
        onConfirm={async () => {
          await bp.triggerReviewFailedNow()
          setConfirmReviewFailed(false)
        }}
      />
    </div>
  )
}

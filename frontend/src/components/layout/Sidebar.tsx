import React, { useState } from 'react'
import {
  Activity,
  LayoutDashboard,
  PieChart,
  Cpu,
  Bot,
  Workflow,
  Crosshair,
  ShieldCheck,
  Database,
  History,
  ChevronDown,
  PanelLeftClose,
  PanelLeftOpen,
  Rocket,
  UserCheck,
  Wrench,
  X,
} from 'lucide-react'
import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import { cn } from '@/lib/utils'
import { useLanguage } from '@/contexts/LanguageContext'

interface SidebarItem {
  id: string
  labelKey: string
  icon: React.ComponentType<{ className?: string }>
  badgeKey?: string
  runningDot?: boolean
}

interface SidebarGroup {
  id: string
  titleKey: string
  items: SidebarItem[]
}

const SIDEBAR_GROUPS: SidebarGroup[] = [
  {
    id: 'dashboard',
    titleKey: 'nav.groupDashboard',
    items: [
      { id: 'overview', labelKey: 'nav.overview', icon: LayoutDashboard },
      { id: 'analytics', labelKey: 'nav.analytics', icon: PieChart },
    ],
  },
  {
    id: 'analysis',
    titleKey: 'nav.groupAnalysis',
    items: [{ id: 'analysis', labelKey: 'nav.analysis', icon: Cpu }],
  },
  {
    id: 'automation',
    titleKey: 'nav.groupAutomation',
    items: [
      { id: 'autonote', labelKey: 'nav.autonote', icon: Bot },
      { id: 'flow', labelKey: 'nav.flow', icon: Workflow, runningDot: true },
    ],
  },
  {
    id: 'quality',
    titleKey: 'nav.groupQuality',
    items: [{ id: 'behavior', labelKey: 'nav.behavior', icon: Crosshair }],
  },
  {
    id: 'nextsu_audit',
    titleKey: 'nav.groupAudit',
    items: [
      { id: 'bypass', labelKey: 'nav.bypass', icon: ShieldCheck },
      { id: 'audit_verify', labelKey: 'nav.audit_verify', icon: UserCheck, badgeKey: 'nav.comingSoon' },
      { id: 'audit_deploy', labelKey: 'nav.audit_deploy', icon: Rocket, badgeKey: 'nav.comingSoon' },
      { id: 'audit_maint', labelKey: 'nav.audit_maint', icon: Wrench, badgeKey: 'nav.comingSoon' },
      { id: 'audit_cll', labelKey: 'nav.audit_cll', icon: Activity, badgeKey: 'nav.comingSoon' },
    ],
  },
  {
    id: 'data',
    titleKey: 'nav.groupData',
    items: [
      { id: 'import', labelKey: 'nav.import', icon: Database },
      { id: 'history', labelKey: 'nav.history', icon: History },
    ],
  },
]

interface SidebarProps {
  collapsed: boolean
  onToggleCollapse: () => void
  mobileOpen: boolean
  onCloseMobile: () => void
  activeId: string
  onSelectTab: (id: string) => void
  flowRunning?: boolean
  branchName?: string
  userName?: string
  isLoggedIn?: boolean
}

export const Sidebar: React.FC<SidebarProps> = ({
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  activeId,
  onSelectTab,
  flowRunning = false,
  branchName = 'SG01',
  userName = '',
  isLoggedIn = true,
}) => {
  const { t } = useLanguage()
  const [closedGroups, setClosedGroups] = useState<Record<string, boolean>>({})
  const displayUser = userName.trim() || 'User'
  const userInitials = displayUser
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p.charAt(0).toUpperCase())
    .join('') || 'U'

  const toggleGroup = (gid: string) => {
    setClosedGroups((prev) => ({ ...prev, [gid]: !prev[gid] }))
  }

  const content = (
    <TooltipPrimitive.Provider delayDuration={150}>
      <div className="flex h-full flex-col bg-card border-r border-border select-none">
        {/* Scrollable menu */}
        <div className="flex-1 overflow-y-auto px-2.5 py-3 space-y-3">
          {SIDEBAR_GROUPS.map((grp, gIdx) => {
            const isClosed = !!closedGroups[grp.id]
            return (
              <div
                key={grp.id}
                style={{ animationDelay: `${gIdx * 50}ms` }}
                className="animate__animated animate__fadeInLeft animate__faster"
              >
                {!collapsed && (
                  <button
                    type="button"
                    onClick={() => toggleGroup(grp.id)}
                    aria-expanded={!isClosed}
                    className="w-full flex items-center justify-between px-2.5 py-1.5 text-[11px] font-bold tracking-wider text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <span>{t(grp.titleKey)}</span>
                    <ChevronDown
                      className={cn(
                        'h-3.5 w-3.5 transition-transform duration-200',
                        isClosed && '-rotate-90'
                      )}
                    />
                  </button>
                )}

                {(!isClosed || collapsed) && (
                  <div className="mt-0.5 space-y-0.5">
                    {grp.items.map((item) => {
                      const Icon = item.icon
                      const isActive = activeId === item.id
                      const btn = (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => {
                            onSelectTab(item.id)
                            onCloseMobile()
                          }}
                          aria-current={isActive ? 'page' : undefined}
                          className={cn(
                            'group relative w-full flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition-all duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary',
                            isActive
                              ? 'bg-primary/10 text-primary font-semibold animate__animated animate__pulse animate__faster'
                              : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                            collapsed && 'justify-center px-2'
                          )}
                        >
                          {isActive && (
                            <span
                              aria-hidden="true"
                              className="absolute left-0 top-1.5 bottom-1.5 w-[3px] rounded-r-full bg-primary"
                            />
                          )}
                          <Icon className="h-4 w-4 shrink-0" />
                          {!collapsed && (
                            <div className="flex-1 min-w-0 text-left">
                              <div className="leading-snug">{t(item.labelKey)}</div>
                              {item.badgeKey && (
                                <span className="mt-0.5 inline-block rounded-full bg-amber-100 dark:bg-amber-950/60 px-1.5 py-0.5 text-[9.5px] font-bold text-amber-700 dark:text-amber-300">
                                  {t(item.badgeKey)}
                                </span>
                              )}
                            </div>
                          )}
                          {item.runningDot && flowRunning && (
                            <span
                              title={t('nav.running')}
                              className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse shrink-0"
                            />
                          )}
                        </button>
                      )

                      if (collapsed) {
                        return (
                          <TooltipPrimitive.Root key={item.id}>
                            <TooltipPrimitive.Trigger asChild>{btn}</TooltipPrimitive.Trigger>
                            <TooltipPrimitive.Portal>
                              <TooltipPrimitive.Content
                                side="right"
                                sideOffset={8}
                                className="z-50 rounded-md bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white shadow-md dark:bg-slate-800"
                              >
                                {t(item.labelKey)}
                              </TooltipPrimitive.Content>
                            </TooltipPrimitive.Portal>
                          </TooltipPrimitive.Root>
                        )
                      }
                      return btn
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>

        {/* Collapse control */}
        <div className="border-t border-border p-2">
          <button
            type="button"
            onClick={onToggleCollapse}
            title={t('nav.collapseTitle')}
            className={cn(
              'w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground transition-colors',
              collapsed && 'justify-center'
            )}
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <>
                <PanelLeftClose className="h-4 w-4" />
                <span className="flex-1 text-left">{t('nav.collapseLabel')}</span>
                <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 text-[10px] font-mono">
                  Ctrl+B
                </kbd>
              </>
            )}
          </button>
        </div>

        {/* User Footer */}
        <div className="border-t border-border p-2.5">
          <div
            className={cn(
              'flex items-center gap-2.5 rounded-xl bg-muted/60 p-2',
              collapsed && 'justify-center p-1.5'
            )}
            title={`${displayUser} | ${t('header.branchPrefix')} ${branchName}`}
          >
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-xs font-extrabold text-primary-foreground">
              {userInitials}
            </div>
            {!collapsed && (
              <div className="min-w-0 flex-1">
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate text-xs font-bold text-foreground">{displayUser}</span>
                  <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-bold text-primary">
                    {t('header.branchPrefix')} {branchName}
                  </span>
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                  <span
                    className={cn(
                      'h-1.5 w-1.5 rounded-full',
                      isLoggedIn ? 'bg-emerald-500' : 'bg-amber-500'
                    )}
                  />
                  <span className="truncate">
                    {isLoggedIn ? t('nav.footerLoggedIn') : t('nav.footerNotLoggedIn')}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </TooltipPrimitive.Provider>
  )

  return (
    <>
      {/* Desktop sidebar */}
      <aside
        className={cn(
          'hidden md:block shrink-0 transition-[width] duration-200 ease-out',
          collapsed ? 'w-[68px]' : 'w-[252px]'
        )}
      >
        {content}
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs"
            onClick={onCloseMobile}
          />
          <aside className="relative z-10 w-[264px] max-w-[85vw] h-full shadow-2xl animate__animated animate__slideInLeft animate__faster">
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Đóng menu"
              className="absolute right-2 top-2.5 z-20 rounded-md p-1 text-muted-foreground hover:bg-muted"
            >
              <X className="h-4 w-4" />
            </button>
            {content}
          </aside>
        </div>
      )}
    </>
  )
}

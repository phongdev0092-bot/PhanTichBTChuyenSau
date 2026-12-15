import React, { Suspense, lazy } from 'react'
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { Skeleton } from '@/components/ui/skeleton'
import { AppShellLayout } from './AppShellLayout'
import type { AppUser } from '@/types/auth'

const TaskModule = lazy(() => import('@/modules/task'))
const FlowActionModule = lazy(() => import('@/modules/flow-action'))
const QaQsModule = lazy(() => import('@/modules/qa-qs'))
const MailModule = lazy(() => import('@/modules/mail'))
const DashboardModule = lazy(() => import('@/modules/dashboard'))
const AutoCenterModule = lazy(() => import('@/modules/auto'))

function ModuleFallback() {
  return (
    <div className="space-y-3 p-2" role="status" aria-busy="true">
      <Skeleton className="h-10 w-64 rounded-lg" />
      <Skeleton className="h-48 w-full rounded-xl" />
    </div>
  )
}

interface AppRoutesProps {
  appUser: AppUser
  onAppLogout: () => void
  onOpenChangePassword: () => void
}

export const AppRoutes: React.FC<AppRoutesProps> = ({
  appUser,
  onAppLogout,
  onOpenChangePassword,
}) => {
  return (
    <HashRouter>
      <Routes>
        <Route
          element={
            <AppShellLayout
              appUser={appUser}
              onAppLogout={onAppLogout}
              onOpenChangePassword={onOpenChangePassword}
            />
          }
        >
          <Route index element={<Navigate to="/qa-qs/mybae-auto" replace />} />
          <Route
            path="task"
            element={<Navigate to="/task/mobile-app" replace />}
          />
          <Route
            path="task/:toolId"
            element={
              <Suspense fallback={<ModuleFallback />}>
                <TaskModule />
              </Suspense>
            }
          />
          <Route
            path="flow-action"
            element={<Navigate to="/flow-action/giao-viec" replace />}
          />
          <Route
            path="flow-action/:toolId"
            element={
              <Suspense fallback={<ModuleFallback />}>
                <FlowActionModule />
              </Suspense>
            }
          />
          <Route
            path="qa-qs"
            element={<Navigate to="/qa-qs/mybae-auto" replace />}
          />
          <Route
            path="qa-qs/:toolId"
            element={
              <Suspense fallback={<ModuleFallback />}>
                <QaQsModule />
              </Suspense>
            }
          />
          <Route
            path="mail"
            element={<Navigate to="/mail/zalo" replace />}
          />
          <Route
            path="mail/:toolId"
            element={
              <Suspense fallback={<ModuleFallback />}>
                <MailModule appUser={appUser} />
              </Suspense>
            }
          />
          <Route
            path="dashboard"
            element={<Navigate to="/dashboard/kpis-tong-quan" replace />}
          />
          <Route
            path="dashboard/:toolId"
            element={
              <Suspense fallback={<ModuleFallback />}>
                <DashboardModule />
              </Suspense>
            }
          />
          <Route
            path="auto"
            element={
              <Suspense fallback={<ModuleFallback />}>
                <AutoCenterModule />
              </Suspense>
            }
          />
          <Route path="*" element={<Navigate to="/qa-qs/mybae-auto" replace />} />
        </Route>
      </Routes>
    </HashRouter>
  )
}

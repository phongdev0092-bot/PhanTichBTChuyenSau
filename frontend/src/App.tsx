import { TooltipProvider } from '@/components/ui/tooltip'
import { AuthGuard } from '@/components/auth/AuthGuard'
import { BranchProvider } from '@/contexts/BranchContext'
import { DashboardFilterProvider } from '@/contexts/DashboardFilterContext'
import { LanguageProvider } from '@/contexts/LanguageContext'
import { AppRoutes } from '@/app/routes'

export function App() {
  return (
    <LanguageProvider>
      <AuthGuard>
        {({ user, onLogout, onOpenChangePassword }) => (
          <BranchProvider>
            <DashboardFilterProvider>
              <TooltipProvider delayDuration={150}>
                <AppRoutes
                  appUser={user}
                  onAppLogout={onLogout}
                  onOpenChangePassword={onOpenChangePassword}
                />
              </TooltipProvider>
            </DashboardFilterProvider>
          </BranchProvider>
        )}
      </AuthGuard>
    </LanguageProvider>
  )
}

export default App

import { createFileRoute } from '@tanstack/react-router'

import { ClockifyWidget } from '../components/ClockifyWidget'
import { GitHubWidget } from '../components/GitHubWidget'
import { LinearWidget } from '../components/LinearWidget'
import { QuickTimersWidget } from '../components/QuickTimersWidget'
import { DashboardTimersProvider } from '../hooks/useDashboardTimers'

export const Route = createFileRoute('/_app/dashboard')({
  component: DashboardScreen,
})

function DashboardScreen() {
  return (
    <section className="mx-auto grid w-full max-w-6xl gap-4">
      <DashboardTimersProvider>
        <ClockifyWidget />
        <QuickTimersWidget />
        <GitHubWidget />
        <LinearWidget />
      </DashboardTimersProvider>
    </section>
  )
}

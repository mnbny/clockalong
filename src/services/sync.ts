import type { QueryFilters } from '@tanstack/react-query'

import { onlineManager } from '@tanstack/react-query'

import { queryClient, queryKeys } from '../lib/query-client'
import { refreshClockifySummaries } from './clockify/summary-reports'
import { activeClockifyScope, refreshClockifyRunningEntry } from './clockify/sync'

const syncGroups: Array<QueryFilters & { name: string }> = [
  { name: 'Clockify entries', queryKey: queryKeys.clockify.entrySync(), type: 'active' },
  { name: 'Linear tickets', queryKey: queryKeys.linear.ticketSync, type: 'active' },
  { name: 'GitHub work items', queryKey: queryKeys.github.workItemSync(), type: 'active' },
]

let pendingSync: ReturnType<typeof syncAllProviders> | undefined

export function syncProviders() {
  pendingSync ??= syncAllProviders().finally(() => {
    pendingSync = undefined
  })
  return pendingSync
}

async function syncAllProviders() {
  const scope = activeClockifyScope()
  const tasks = syncGroups.flatMap(group => {
    const queries = queryClient
      .getQueryCache()
      .findAll(group)
      .filter(query => !query.isDisabled())
    if (!queries.length) return []

    async function run() {
      // Paused requests wait for window focus. Explicit sync must also work while the app is hidden.
      await queryClient.cancelQueries({ ...group, predicate: query => query.state.fetchStatus === 'paused' })
      await queryClient.refetchQueries(group, { cancelRefetch: false })
      if (queries.some(query => query.state.status === 'error' || query.state.fetchStatus === 'paused')) {
        throw new Error('Sync failed or paused')
      }
    }
    return [{ name: group.name, run }]
  })
  if ((scope || tasks.length) && !onlineManager.isOnline()) throw new Error('Sync unavailable while offline')
  if (scope) {
    const running = refreshClockifyRunningEntry(scope)
    tasks.splice(
      1,
      0,
      { name: 'Clockify running timer', run: () => running },
      { name: 'Clockify summaries', run: () => running.then(() => refreshClockifySummaries(scope)) },
    )
  }
  const results = await Promise.allSettled(tasks.map(task => task.run()))
  const failures = tasks.filter((_, index) => results[index].status === 'rejected')
  if (failures.length) {
    throw new Error(`Sync failed: ${failures.map(task => task.name).join(', ')}. Try refreshing again.`)
  }
  return { synced: tasks.map(task => task.name) }
}

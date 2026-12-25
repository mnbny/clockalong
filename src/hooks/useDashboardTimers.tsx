import type { StoppedTimer } from '../services/tracking/stopped'
import type { PropsWithChildren } from 'react'

import { skipToken, useQueries, useQuery } from '@tanstack/react-query'
import { createContext, useCallback, useContext, useMemo } from 'react'

import { queryKeys } from '../lib/query-client'
import { clockify } from '../services/clockify/client'
import { useClockifySync } from '../services/clockify/sync'
import { readTrackedTimers } from '../services/tracking/store'
import { getLiveTimers, hasActiveTimer } from '../utils/live-timers'
import { useClockifyProjects } from './useClockifyDefaults'
import { useDexieQuery } from './useDexieQuery'
import { TimerClockProvider } from './useTimerNow'

const emptyStops: StoppedTimer[] = []

function useTimerData() {
  const {
    queries: { userQuery, workspacesQuery },
    selectedWorkspace,
    runningEntry,
  } = useClockifySync()
  const user = userQuery.data
  const userId = user?.id
  const workspaceId = selectedWorkspace?.id
  const clockifyProjectsQuery = useClockifyProjects(workspaceId)
  const { data: stops = emptyStops } = useQuery<StoppedTimer[]>({
    queryKey: queryKeys.clockify.stoppedTimers({ userId, workspaceId }),
    queryFn: skipToken,
  })
  const read = useCallback(() => (userId ? readTrackedTimers(userId) : Promise.resolve([])), [userId])
  const trackedTimers = useDexieQuery(read, userId)
  // The project picker only loads its first page. Timers can also reference archived projects.
  const missingProjects = useMemo(() => {
    if (!workspaceId || !clockifyProjectsQuery.isFetched) return []
    const ids = new Set<string>()
    if (runningEntry?.projectId) ids.add(runningEntry.projectId)
    for (const stop of stops) {
      const id = stop.entry.projectId ?? stop.internal?.body.projectId
      if (id) ids.add(id)
    }
    for (const timer of trackedTimers.data ?? []) {
      if (
        timer.workspaceId === workspaceId &&
        timer.mode === 'internal' &&
        timer.state !== 'failed' &&
        timer.body.projectId
      )
        ids.add(timer.body.projectId)
    }
    for (const project of clockifyProjectsQuery.data ?? []) {
      if (project.id) ids.delete(project.id)
    }
    return [...ids]
  }, [
    workspaceId,
    runningEntry,
    stops,
    trackedTimers.data,
    clockifyProjectsQuery.data,
    clockifyProjectsQuery.isFetched,
  ])
  const additionalProjects = useQueries({
    queries: missingProjects.map(projectId => ({
      queryKey: queryKeys.clockify.projects({ params: { workspaceId }, other: [projectId] }),
      queryFn: () => clockify.getProject({ params: { workspaceId: workspaceId!, projectId } }),
      staleTime: 5 * 60_000,
    })),
    combine: results => results.flatMap(result => (result.data ? [result.data] : [])),
  })
  const timers = useMemo(
    () =>
      getLiveTimers(
        user,
        selectedWorkspace,
        [...(clockifyProjectsQuery.data ?? []), ...additionalProjects],
        runningEntry,
        trackedTimers.data ?? [],
        stops,
      ),
    [user, selectedWorkspace, clockifyProjectsQuery.data, additionalProjects, runningEntry, trackedTimers.data, stops],
  )
  return {
    userQuery,
    workspacesQuery,
    selectedWorkspace,
    clockifyProjectsQuery,
    userId,
    workspaceId,
    runningEntry,
    trackedTimers,
    timers,
    stops,
  }
}

const DashboardTimers = createContext<ReturnType<typeof useTimerData> | null>(null)

export function DashboardTimersProvider(props: PropsWithChildren) {
  const { children } = props
  const data = useTimerData()
  // The concurrent list also shows the user's timers in other workspaces.
  const active =
    hasActiveTimer(data.timers) ||
    !!data.trackedTimers.data?.some(timer => timer.mode === 'internal' && timer.state === 'active' && !timer.endedAt)
  return (
    <DashboardTimers.Provider value={data}>
      <TimerClockProvider active={active}>{children}</TimerClockProvider>
    </DashboardTimers.Provider>
  )
}

export function useDashboardTimers() {
  const data = useContext(DashboardTimers)
  if (!data) throw new Error('Dashboard timers require DashboardTimersProvider')
  return data
}

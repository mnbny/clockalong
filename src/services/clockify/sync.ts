import type { ClockifyScope, StoredClockifyTimeEntry } from './entry-cache'
import type { TimeEntryWithRatesDtoV1, UserDtoV1, WorkspaceDtoV1 } from './generated/clockify'
import type { PropsWithChildren } from 'react'

import { onlineManager, skipToken, useQuery } from '@tanstack/react-query'
import { createContext, createElement, useCallback, useContext, useEffect, useMemo } from 'react'

import { useAppAuth } from '../../hooks/useAppAuth'
import { queryClient, queryKeys } from '../../lib/query-client'
import { getErrorMessage } from '../../utils/errors'
import { parseInternalRefs } from '../../utils/templates'
import { useStorage } from '../storage/useStorage'
import { rememberStop, retireRunningEntry } from '../tracking/stopped'
import { readClockifyTimer } from '../tracking/store'
import { clockify } from './client'
import { clockifyEntryCache } from './entry-cache'
import { getInvoicedClockifyEntryIds } from './invoicing'
import { formatClockifyEntryFilterDate } from './ranges'
import { refreshClockifySummaries } from './summary-reports'
import { clockifyEntrySyncDays, getClockifyEntrySyncIntervalMilliseconds } from './sync-settings'
import { getRunningClockifyTimeEntries } from './time-entries'
import { selectClockifyWorkspace } from './workspaces'

const clockifyEntrySyncPageSize = 100
export type SyncedClockifyTimeEntry = {
  entry: StoredClockifyTimeEntry
  id: string
  startedAt: string
  syncedAt: string
  userId: string
  workspaceId: string
}

type ClockifyEntrySyncOptions = {
  workspaceId: string
  userId: string
  start?: Date
}

type ClockifyEntrySyncResult = {
  invoiceStatusFailed: boolean
  entriesDeleted: number
  entriesFetched: number
  entriesStored: number
  entriesInserted: number
  entriesUpdated: number
  githubRefEntriesFetched: number
  linearRefEntriesFetched: number
  pagesFetched: number
  skippedEntries: number
  start: string
  syncedAt: string
}

function useClockifySyncData() {
  const authState = useAppAuth()
  const [clockifyEntrySyncInterval] = useStorage('clockifyEntrySyncInterval')
  const clockifyAuthenticated = authState.value.clockifyAuthenticated && !authState.loading
  const userQuery = useQuery({
    queryKey: queryKeys.clockify.loggedUser,
    queryFn: () => clockify.getLoggedUser(),
    enabled: clockifyAuthenticated,
    retry: 1,
    staleTime: 5 * 60_000,
  })
  const workspacesQuery = useQuery({
    queryKey: queryKeys.clockify.workspaces,
    queryFn: () => clockify.getWorkspacesOfUser(),
    enabled: clockifyAuthenticated,
    retry: 1,
    staleTime: 5 * 60_000,
  })
  const selectedWorkspace = useMemo(() => {
    const user = userQuery.data
    const workspaces = workspacesQuery.data

    if (!user || !workspaces?.length) {
      return null
    }

    return selectClockifyWorkspace(user, workspaces)
  }, [userQuery.data, workspacesQuery.data])
  const userId = userQuery.data?.id
  const workspaceId = selectedWorkspace?.id
  const syncEnabled = Boolean(clockifyAuthenticated && userId && workspaceId)
  const runningQuery = useQuery<TimeEntryWithRatesDtoV1[]>({
    queryKey: queryKeys.clockify.runningEntry({ params: syncEnabled ? { userId, workspaceId } : {} }),
    queryFn: skipToken,
  })
  const runningEntry = useMemo(
    () =>
      runningQuery.data?.find(
        entry =>
          (!entry.userId || entry.userId === userId) &&
          (!entry.workspaceId || entry.workspaceId === workspaceId) &&
          !entry.timeInterval?.end,
      ) ?? null,
    [runningQuery.data, userId, workspaceId],
  )

  useEffect(() => {
    if (!syncEnabled) return
    refreshTimerDisplay()
    const interval = window.setInterval(() => {
      if (!document.hidden) refreshTimerDisplay()
    }, 15 * 60_000)
    window.addEventListener('online', refreshTimerDisplay)
    return () => {
      window.clearInterval(interval)
      window.removeEventListener('online', refreshTimerDisplay)
    }
  }, [syncEnabled, userId, workspaceId])

  const syncQuery = useQuery({
    queryKey: queryKeys.clockify.entrySync({ params: { userId, workspaceId } }),
    queryFn: () => syncClockifyEntries({ userId: userId!, workspaceId: workspaceId! }),
    enabled: syncEnabled,
    refetchInterval: getClockifyEntrySyncIntervalMilliseconds(clockifyEntrySyncInterval),
    staleTime: 60_000,
  })
  const syncNow = useCallback(() => syncQuery.refetch(), [syncQuery])

  return {
    lastSyncResult: syncQuery.data ?? null,
    syncNow,
    queries: { syncQuery, userQuery, workspacesQuery },
    runningEntry,
    selectedWorkspace,
    syncing: syncQuery.isFetching,
  }
}

type ClockifySyncContext = ReturnType<typeof useClockifySyncData>
const ClockifySyncContext = createContext<ClockifySyncContext | null>(null)

export function ClockifySyncProvider(props: PropsWithChildren) {
  const data = useClockifySyncData()

  return createElement(ClockifySyncContext.Provider, { value: data }, props.children)
}

export function useClockifySync() {
  const context = useContext(ClockifySyncContext)
  if (!context) throw new Error('useClockifySync must be used within a ClockifySyncProvider')
  return context
}

export async function clearSyncedClockifyTimeEntries() {
  return clockifyEntryCache.clear()
}

export function activeClockifyScope() {
  const user = queryClient.getQueryData<UserDtoV1>(queryKeys.clockify.loggedUser)
  const workspaces = queryClient.getQueryData<WorkspaceDtoV1[]>(queryKeys.clockify.workspaces)
  const workspace = selectClockifyWorkspace(user, workspaces)
  if (!user?.id || !workspace?.id) return
  const scope = { userId: user.id, workspaceId: workspace.id }
  const queryKey = queryKeys.clockify.runningEntry({ params: scope })
  if (queryClient.getQueryCache().find({ queryKey })?.getObserversCount()) return scope
}

export function refreshTimerDisplay() {
  const scope = activeClockifyScope()
  if (!scope || !onlineManager.isOnline()) return
  void refreshClockifyTimers(scope, 'visible').catch(error =>
    console.warn('[clockify sync] Could not refresh timers:', error),
  )
}

/** Resolve external stops before requesting reports that may already include their time. */
export async function refreshClockifyTimers(scope: ClockifyScope, reports: 'all' | 'visible' = 'all') {
  await refreshClockifyRunningEntry(scope)
  const summaryKey = queryKeys.clockify.summaryReport({ params: { ...scope, period: 'today' } })
  if (reports === 'all' || queryClient.getQueryCache().find({ queryKey: summaryKey })?.getObserversCount()) {
    await refreshClockifySummaries(scope)
  }
}

export async function refreshClockifyRunningEntry(scope: ClockifyScope) {
  const { userId, workspaceId } = scope
  const lifecycle = clockifyEntryCache.getLifecycle()
  function assertCurrent() {
    if (lifecycle !== clockifyEntryCache.getLifecycle()) throw new Error('Clockify account changed during refresh')
  }

  const key = queryKeys.clockify.runningEntry({ params: scope })
  const previous = queryClient.getQueryData<TimeEntryWithRatesDtoV1[]>(key)?.[0]
  const running = await queryClient.fetchQuery({
    queryKey: queryKeys.clockify.runningEntry({ params: scope, other: ['list'] }),
    queryFn: () => getRunningClockifyTimeEntries(userId, workspaceId),
    gcTime: 0,
    networkMode: 'always',
  })
  assertCurrent()
  const { clockifyEntries } = clockifyEntryCache.database
  const next = running[0]
  let current = next
  if (previous?.id && previous.id !== next?.id) {
    const id = previous.id
    const row = await clockifyEntries.get([userId, workspaceId, id])
    assertCurrent()
    if (row?.entry.timeInterval?.end) retireRunningEntry(scope, row.entry)
    else {
      const entry = await queryClient.fetchQuery({
        queryKey: queryKeys.clockify.runningEntry({ params: scope, other: ['entry', id] }),
        queryFn: () => readClockifyTimer(clockify, id, workspaceId),
        gcTime: 0,
        networkMode: 'always',
      })
      assertCurrent()
      // Clockify's running list can lag both a confirmed start and a switch.
      if (entry?.timeInterval?.end) await cacheClockifyEntryResult(entry, previous, lifecycle)
      else if (entry && !next) current = previous
      else if (entry && next?.timeInterval?.start) {
        rememberStop(scope, {
          ...previous,
          timeInterval: { ...previous.timeInterval, end: next.timeInterval.start },
        })
      }
    }
  }
  const cached = current?.id ? await clockifyEntries.get([userId, workspaceId, current.id]) : undefined
  assertCurrent()
  if (cached?.entry.timeInterval?.end) retireRunningEntry(scope, cached.entry)
  queryClient.setQueryData(key, current && !cached?.entry.timeInterval?.end ? [current] : [])
}

export async function syncClockifyEntries(options: ClockifyEntrySyncOptions) {
  const { userId, workspaceId, start: requestedStart } = options
  const generation = clockifyEntryCache.beginSync()
  const now = new Date()
  const initialRevision = await clockifyEntryCache.getRevision()
  const startDate = requestedStart ?? getClockifyEntrySyncStart(clockifyEntrySyncDays, now)
  const start = startDate.toISOString()
  const timeZone = queryClient.getQueryData<UserDtoV1>(queryKeys.clockify.loggedUser)?.settings?.timeZone
  const queryStart = formatClockifyEntryFilterDate(startDate, timeZone)
  const syncedAt = new Date().toISOString()
  const refCounts = {
    github: 0,
    linear: 0,
  }
  const entriesToSync: TimeEntryWithRatesDtoV1[] = []
  let page = 1
  let entriesFetched = 0
  let entriesInserted = 0
  let entriesStored = 0
  let entriesUpdated = 0
  let pagesFetched = 0
  let skippedEntries = 0

  clockifySyncLog('entry sync start', {
    start,
    syncDays: clockifyEntrySyncDays,
    syncedAt,
    userId,
    workspaceId,
  })

  try {
    while (true) {
      const entries = await clockify.getTimeEntries({
        params: { workspaceId, userId },
        queries: {
          hydrated: true,
          page,
          'page-size': clockifyEntrySyncPageSize,
          start: queryStart,
        },
      })
      const pageRefCounts = getClockifyEntryRefCounts(entries)

      pagesFetched += 1
      entriesFetched += entries.length
      refCounts.github += pageRefCounts.github
      refCounts.linear += pageRefCounts.linear

      entriesToSync.push(...entries)

      clockifySyncLog('entry sync page fetched', {
        entriesFetched: entries.length,
        page,
        refCounts: pageRefCounts,
        sample: entries.slice(0, 5).map(getClockifyEntrySyncLog),
      })

      if (entries.length < clockifyEntrySyncPageSize) {
        break
      }

      page += 1
    }

    let invoicedIds: Set<string> | undefined
    try {
      invoicedIds = await getInvoicedClockifyEntryIds({ userId, workspaceId }, startDate, now, timeZone)
    } catch (error) {
      console.warn('[clockify sync] Invoice status is unavailable:', error)
    }
    const currentUser = queryClient.getQueryData<UserDtoV1>(queryKeys.clockify.loggedUser)
    const currentWorkspaces = queryClient.getQueryData<WorkspaceDtoV1[]>(queryKeys.clockify.workspaces)
    const currentWorkspace = selectClockifyWorkspace(currentUser, currentWorkspaces)
    if (
      (currentUser?.id && currentUser.id !== userId) ||
      (currentWorkspace?.id && currentWorkspace.id !== workspaceId)
    ) {
      throw new Error('Clockify account or workspace changed during sync')
    }
    const upsertResult = await clockifyEntryCache.reconcile(
      { userId, workspaceId },
      entriesToSync.map(entry => ({
        ...entry,
        invoiced:
          invoicedIds &&
          entry.id &&
          Date.parse(entry.timeInterval?.start ?? '') >= startDate.getTime() &&
          Date.parse(entry.timeInterval?.end ?? '') <= now.getTime()
            ? invoicedIds.has(entry.id)
            : undefined,
      })),
      start,
      now.toISOString(),
      syncedAt,
      generation,
      initialRevision,
    )
    const scope = { userId, workspaceId }
    const current = queryClient.getQueryData<TimeEntryWithRatesDtoV1[]>(
      queryKeys.clockify.runningEntry({ params: scope }),
    )?.[0]
    if (current?.id && entriesToSync.some(entry => entry.id === current.id && entry.timeInterval?.end)) {
      const stored = await clockifyEntryCache.database.clockifyEntries.get([userId, workspaceId, current.id])
      if (stored?.entry.timeInterval?.end) {
        retireRunningEntry(scope, stored.entry)
        refreshTimerDisplay()
      }
    }
    entriesInserted += upsertResult.inserted
    entriesStored += upsertResult.stored
    entriesUpdated += upsertResult.updated
    skippedEntries += upsertResult.skipped
    const entriesDeleted = upsertResult.deleted

    const result = {
      entriesDeleted,
      invoiceStatusFailed: !invoicedIds,
      entriesFetched,
      entriesInserted,
      entriesStored,
      entriesUpdated,
      githubRefEntriesFetched: refCounts.github,
      linearRefEntriesFetched: refCounts.linear,
      pagesFetched,
      skippedEntries,
      start,
      syncedAt,
    } satisfies ClockifyEntrySyncResult

    clockifySyncLog('entry sync complete', result)

    return result
  } catch (error) {
    clockifySyncLog('entry sync failed', {
      error: getErrorMessage(error),
      page,
      start,
      syncedAt,
      userId,
      workspaceId,
    })
    throw error
  }
}

export async function cacheClockifyEntryResult(
  response: TimeEntryWithRatesDtoV1,
  fallback: TimeEntryWithRatesDtoV1 = {},
  lifecycle = clockifyEntryCache.getLifecycle(),
) {
  const entry = {
    ...fallback,
    ...response,
    timeInterval: { ...fallback.timeInterval, ...response.timeInterval },
  }
  const currentUserId = queryClient.getQueryData<UserDtoV1>(queryKeys.clockify.loggedUser)?.id
  const userId = entry.userId ?? currentUserId
  if (!entry.id || !userId || !entry.workspaceId) return false
  if (currentUserId && currentUserId !== userId) return false
  const result = await clockifyEntryCache.upsert(
    entry,
    { userId, workspaceId: entry.workspaceId },
    undefined,
    lifecycle,
  )
  if (result.stored && entry.timeInterval.end && lifecycle === clockifyEntryCache.getLifecycle()) {
    retireRunningEntry({ userId, workspaceId: entry.workspaceId }, entry)
  }
  return result.stored > 0
}

function getClockifyEntrySyncStart(days: number, now: Date) {
  const start = new Date(now)
  start.setDate(start.getDate() - days)
  return start
}

export async function refreshClockifyEntriesAfterChanges(scope: ClockifyScope, start: Date) {
  // A background retry must finish before it can supersede the post-write refresh.
  await queryClient
    .getQueryCache()
    .find({
      queryKey: queryKeys.clockify.entrySync({ params: scope }),
      exact: true,
    })
    ?.promise?.catch(() => {})
  const activeScope = activeClockifyScope()
  const refreshed = await Promise.allSettled([
    syncClockifyEntries({ ...scope, start }),
    activeScope && refreshClockifyTimers(activeScope),
  ])
  for (const refresh of refreshed) {
    if (refresh.status === 'rejected') console.warn('[clockify sync] Could not refresh after changes:', refresh.reason)
  }
  return {
    entriesRefreshed: refreshed[0].status === 'fulfilled',
    refreshFailed: refreshed.some(refresh => refresh.status === 'rejected'),
  }
}

function getClockifyEntryRefCounts(entries: TimeEntryWithRatesDtoV1[]) {
  let github = 0
  let linear = 0

  for (const entry of entries) {
    const refs = parseInternalRefs(entry.description)

    if (refs.some(ref => ref.provider === 'github')) {
      github += 1
    }

    if (refs.some(ref => ref.provider === 'linear')) {
      linear += 1
    }
  }

  return { github, linear }
}

function getClockifyEntrySyncLog(entry: TimeEntryWithRatesDtoV1) {
  return {
    description: truncateLogText(entry.description),
    end: entry.timeInterval?.end,
    hasEnd: Boolean(entry.timeInterval?.end),
    id: entry.id,
    refs: parseInternalRefs(entry.description).map(ref => ref.provider),
    start: entry.timeInterval?.start,
    userId: entry.userId,
    workspaceId: entry.workspaceId,
  }
}

function truncateLogText(value: string | undefined, maxLength = 180) {
  if (!value) {
    return value
  }

  return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value
}

function clockifySyncLog(message: string, details?: unknown) {
  if (details === undefined) {
    console.info(`[clockify sync] ${message}`)
    return
  }

  console.info(`[clockify sync] ${message}`, details)
}

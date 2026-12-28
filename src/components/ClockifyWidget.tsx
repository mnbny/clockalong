import type { TimeEntryWithRatesDtoV1 } from '../services/clockify/generated/clockify'
import type { ClockifySummary } from '../services/clockify/summary-reports'

import { formatCurrency } from '@automattic/format-currency'
import { useHotkeys, useLongPress } from '@mantine/hooks'
import {
  IconArrowsJoin,
  IconBrandGithub,
  IconCalendarDue,
  IconCalendarMonth,
  IconCalendarWeek,
  IconClockPlay,
  IconEye,
  IconEyeOff,
  IconPencil,
  IconPlayerPlay,
  IconPlayerStop,
  IconSortAscending,
  IconSortDescending,
  IconTrash,
  IconWand,
} from '@tabler/icons-react'
import { queryOptions, skipToken, useMutation, useQueries } from '@tanstack/react-query'
import { useCallback, useEffect, useId, useMemo, useReducer, useRef, useState } from 'react'

import { useDashboardTimers } from '../hooks/useDashboardTimers'
import { useDexieQuery } from '../hooks/useDexieQuery'
import { queryClient, queryKeys } from '../lib/query-client'
import { clockify } from '../services/clockify/client'
import { getClockifyCollapseGroups } from '../services/clockify/collapse'
import { clockifyCollapseOperationId, collapseClockifyMonthEntries } from '../services/clockify/collapse-entries'
import { applyClockifyDeletions, deleteClockifyEntries } from '../services/clockify/delete-entries'
import { clockifyEntryCache } from '../services/clockify/entry-cache'
import { clockifyEntriesInRange } from '../services/clockify/entry-queries'
import { fixClockifyMonthOverlaps } from '../services/clockify/overlap-repair'
import { hasCompletedClockifyTimeEntryOverlap } from '../services/clockify/overlaps'
import { getClockifyPeriodRange } from '../services/clockify/ranges'
import { cacheClockifyEntryResult, refreshTimerDisplay, type SyncedClockifyTimeEntry } from '../services/clockify/sync'
import {
  createClockifyTimeEntryFromEntry,
  getClockifyTimeEntryTitle,
  getClockifyTimeEntryUpdateBody,
  stopClockifyTimeEntry,
} from '../services/clockify/time-entries'
import { db } from '../services/db'
import { useStorage } from '../services/storage/useStorage'
import { invalidateTracking } from '../services/tracking/coordinator'
import { releaseStops } from '../services/tracking/stopped'
import {
  type ClockifyGroupRow,
  type ClockifyGroupSort,
  type ClockifyWorkGroup,
  groupClockifyEntriesByWork,
  orderClockifyWorkGroups,
} from '../utils/clockify-entry-groups'
import { getErrorMessage } from '../utils/errors'
import { hasActiveTimer, timersInPeriod } from '../utils/live-timers'
import { appToast } from './AppToaster'
import { ClockifyEntryTimeDialog } from './ClockifyEntryTimeDialog'
import { ConcurrentTimers } from './ConcurrentTimers'
import { ClockifyIcon } from './icons/ClockifyIcon'
import { LinearIcon } from './icons/LinearIcon'
import { RunningAmount } from './RollingAmount'
import { formatShortDuration, RunningTimerElapsed } from './RunningTimerElapsed'

const clockifyReportPeriods = [
  { id: 'today', label: 'Today', icon: IconCalendarDue },
  { id: 'week', label: 'Week', icon: IconCalendarWeek },
  { id: 'month', label: 'Month', icon: IconCalendarMonth },
] as const
const clockifyEntryViews = [...clockifyReportPeriods, { id: 'grouped', label: 'Grouped' }] as const
type ClockifyEntryView = (typeof clockifyEntryViews)[number]['id']

const emptyClockifyEntries: SyncedClockifyTimeEntry[] = []
const clockifyEntryPageSize = 15

export function ClockifyWidget() {
  const [clockifyDefaultProject] = useStorage('clockifyDefaultProject')
  const [clockifyOverrideProject, setClockifyOverrideProject] = useStorage('clockifyOverrideProject')
  const [clockifyOverrideProjectVisibility] = useStorage('clockifyOverrideProjectVisibility')
  const [, setQuickTimersActiveEntry] = useStorage('quickTimersActiveEntry')
  const [collapseThresholdMinutes] = useStorage('clockifyCollapseThresholdMinutes')
  const [collapseChunkMinutes] = useStorage('clockifyCollapseChunkMinutes')
  const [collapseExcludeInvoiced] = useStorage('clockifyCollapseExcludeInvoiced')
  const [entriesVisible, setEntriesVisible] = useState(false)
  const [entryView, setEntryView] = useState<ClockifyEntryView>('today')
  const [groupSort, setGroupSort] = useState<ClockifyGroupSort>({ by: 'recency', direction: 'desc' })
  const [editingEntry, setEditingEntry] = useState<TimeEntryWithRatesDtoV1 | null>(null)
  const [manualEntry, setManualEntry] = useState<TimeEntryWithRatesDtoV1 | null>(null)
  const {
    userQuery,
    workspacesQuery,
    selectedWorkspace,
    clockifyProjectsQuery,
    runningEntry,
    timers,
    stops,
    userId,
    workspaceId,
    trackedTimers,
  } = useDashboardTimers()
  const clockifyProjectOptions = useMemo(() => {
    if (!selectedWorkspace?.id) {
      return []
    }

    const workspaceId = selectedWorkspace.id

    return (clockifyProjectsQuery.data ?? []).flatMap(project => {
      if (!project.id || !project.name) {
        return []
      }

      return {
        projectId: project.id,
        projectName: project.name,
        workspaceId,
        workspaceName: selectedWorkspace.name ?? 'Clockify workspace',
      }
    })
  }, [clockifyProjectsQuery.data, selectedWorkspace])
  const clockifyOverrideProjectValue = clockifyOverrideProject
    ? `${clockifyOverrideProject.workspaceId}:${clockifyOverrideProject.projectId}`
    : ''
  const selectedClockifyOverrideProjectLoaded = clockifyProjectOptions.some(
    project => `${project.workspaceId}:${project.projectId}` === clockifyOverrideProjectValue,
  )
  const clockifyTimerProject = clockifyOverrideProject ?? clockifyDefaultProject
  const settings = userQuery.data?.settings
  const [day, refreshDay] = useReducer(day => day + 1, 0)
  const ranges = useMemo(() => {
    const now = new Date()
    return {
      today: getClockifyPeriodRange('today', now, settings?.timeZone, settings?.weekStart),
      week: getClockifyPeriodRange('week', now, settings?.timeZone, settings?.weekStart),
      month: getClockifyPeriodRange('month', now, settings?.timeZone, settings?.weekStart),
    }
  }, [day, settings?.timeZone, settings?.weekStart])
  const midnight = ranges.today.end.getTime()
  useEffect(() => {
    let refreshed = false
    function checkDay() {
      if (refreshed || Date.now() < midnight) return
      refreshed = true
      refreshDay()
    }
    const timeout = window.setTimeout(checkDay, midnight - Date.now() + 1)
    window.addEventListener('focus', checkDay)
    document.addEventListener('visibilitychange', checkDay)
    return () => {
      window.clearTimeout(timeout)
      window.removeEventListener('focus', checkDay)
      document.removeEventListener('visibilitychange', checkDay)
    }
  }, [midnight])

  const reports = useQueries({
    queries: clockifyReportPeriods.map(period =>
      queryOptions<ClockifySummary>({
        queryKey: queryKeys.clockify.summaryReport({ params: { period: period.id, userId, workspaceId } }),
        queryFn: skipToken,
      }),
    ),
    combine: results => results.map(result => result.data),
  })
  useEffect(() => {
    if (!userId || !workspaceId) return
    // Reports can expire while the user is on another route. Startup already refreshes the running timer.
    if (!queryClient.getQueryData(queryKeys.clockify.runningEntry({ params: { userId, workspaceId } }))) return
    const stale = clockifyReportPeriods.some(period => {
      const key = queryKeys.clockify.summaryReport({ params: { period: period.id, userId, workspaceId } })
      const report = queryClient.getQueryState<ClockifySummary>(key)
      return (
        report?.data?.periodStart !== ranges[period.id].start.getTime() || Date.now() - report.dataUpdatedAt >= 60_000
      )
    })
    if (stale) refreshTimerDisplay()
  }, [userId, workspaceId, ranges])
  const reportedThrough = Math.min(...reports.map(report => report?.through ?? 0))
  useEffect(() => {
    if (!userId || !workspaceId || !stops.length || !reportedThrough) return
    if (
      stops.some(stop => stop.internal && trackedTimers.data?.some(timer => timer.timerId === stop.internal?.timerId))
    )
      return
    void releaseStops({ userId, workspaceId }, reportedThrough).catch(error =>
      console.warn('[clockify sync] Could not clear saved estimates:', error),
    )
  }, [userId, workspaceId, reportedThrough, stops, trackedTimers.data])
  const entryTableRange = ranges[entryView === 'grouped' ? 'month' : entryView]
  const entryTableEntriesQuery = useSyncedClockifyEntriesForRange(entryTableRange, { userId, workspaceId })
  const monthEntriesQuery = useSyncedClockifyEntriesForRange({ start: ranges.month.start }, { userId, workspaceId })
  const monthSyncedEntries = monthEntriesQuery.data ?? emptyClockifyEntries
  const entryTableSyncedEntries = useMemo(
    () => entryTableEntriesQuery.data?.slice().reverse() ?? emptyClockifyEntries,
    [entryTableEntriesQuery.data],
  )
  const readPendingCollapse = useCallback(
    () =>
      userQuery.data?.id && selectedWorkspace?.id
        ? db.clockifyCollapses.get(
            clockifyCollapseOperationId({ userId: userQuery.data.id, workspaceId: selectedWorkspace.id }),
          )
        : Promise.resolve(undefined),
    [userQuery.data?.id, selectedWorkspace?.id],
  )
  const pendingCollapseQuery = useDexieQuery(
    readPendingCollapse,
    JSON.stringify([userQuery.data?.id, selectedWorkspace?.id]),
  )
  const entryQueries = [monthEntriesQuery, entryTableEntriesQuery, pendingCollapseQuery]
  const entryReadError = entryQueries.find(query => query.error)?.error
  const hasMonthOverlap = useMemo(
    () => hasCompletedClockifyTimeEntryOverlap(monthSyncedEntries.map(row => row.entry)),
    [monthSyncedEntries],
  )
  const collapseGroups = useMemo(
    () =>
      getClockifyCollapseGroups(
        monthSyncedEntries.map(row => row.entry),
        {
          thresholdMinutes: collapseThresholdMinutes,
          chunkMinutes: collapseChunkMinutes,
          excludeInvoiced: collapseExcludeInvoiced,
        },
      ),
    [monthSyncedEntries, collapseThresholdMinutes, collapseChunkMinutes, collapseExcludeInvoiced],
  )
  const currency =
    selectedWorkspace?.currencies?.find(item => item.isDefault)?.code ??
    selectedWorkspace?.hourlyRate?.currency ??
    'USD'
  const periodStats = useMemo(
    () =>
      clockifyReportPeriods.map((period, index) => {
        const report = reports[index]
        const start = ranges[period.id].start.getTime()
        const totals = report?.periodStart === start ? (report.totals ?? []) : []
        const seconds = totals.reduce((total, entryTotal) => total + (entryTotal.totalTime ?? 0), 0)
        const amount = totals.reduce((total, entryTotal) => {
          const earned = entryTotal.amounts?.find(entryAmount => entryAmount.type === 'EARNED')
          return total + (earned?.value ?? 0) / 100
        }, 0)
        const active = timersInPeriod(timers, start, report?.through)
        return { label: period.label, Icon: period.icon, amount, seconds, active }
      }),
    [reports, ranges, timers],
  )
  useEffect(() => {
    clockifyWidgetLog('synced entries live query', {
      month: summarizeSyncedEntryLog(monthSyncedEntries),
      userId: userQuery.data?.id,
      workspaceId: selectedWorkspace?.id,
    })
  }, [monthSyncedEntries, selectedWorkspace?.id, userQuery.data?.id])
  const fixOverlapMutation = useMutation({
    mutationFn: () => {
      if (!userQuery.data?.id || !selectedWorkspace?.id) throw new Error('Clockify is not ready.')
      return fixClockifyMonthOverlaps(
        { userId: userQuery.data.id, workspaceId: selectedWorkspace.id },
        userQuery.data.settings?.timeZone,
      )
    },
    onError: error => {
      appToast.error('Could not fix Clockify overlaps', {
        description: getErrorMessage(error),
      })
    },
    onSuccess: result => {
      const { updatedCount, refreshFailed } = result
      appToast.success(
        updatedCount === 0
          ? 'No Clockify overlaps this month'
          : updatedCount === 1
            ? 'Fixed 1 Clockify entry'
            : `Fixed ${updatedCount} Clockify entries`,
      )
      if (refreshFailed) appToast.warning('Could not refresh Clockify after the repair. Sync to update the display.')
    },
  })
  const collapseMutation = useMutation({
    mutationFn: () => {
      if (!userQuery.data?.id || !selectedWorkspace?.id) throw new Error('Clockify is not ready.')
      return collapseClockifyMonthEntries(
        { userId: userQuery.data.id, workspaceId: selectedWorkspace.id },
        userQuery.data.settings?.timeZone,
      )
    },
    onError: error => {
      appToast.error('Could not collapse Clockify entries', { description: getErrorMessage(error) })
    },
    onSuccess: result => {
      const { createdCount, deletedCount, refreshFailed } = result
      appToast.success(
        createdCount
          ? 'Collapsed ' + deletedCount + ' entries into ' + createdCount
          : 'No Clockify entries to collapse this month',
      )
      if (refreshFailed)
        appToast.warning('Could not refresh Clockify after collapsing entries. Sync to update the display.')
    },
  })
  const resumeClockifyEntryMutation = useMutation({
    mutationFn: (entry: TimeEntryWithRatesDtoV1) => createClockifyTimeEntryFromEntry(entry, clockifyTimerProject),
    onError: error => {
      appToast.error('Could not resume Clockify timer', {
        description: getErrorMessage(error),
      })
    },
    onSuccess: () => {
      appToast.success('Resumed Clockify timer')
      invalidateTracking()
    },
  })
  const stopRunningEntryMutation = useMutation({
    mutationFn: stopClockifyTimeEntry,
    onMutate: () => clockifyEntryCache.getLifecycle(),
    onError: error => {
      appToast.error('Could not stop Clockify timer', {
        description: getErrorMessage(error),
      })
    },
    onSuccess: async (response, original, lifecycle) => {
      try {
        await cacheClockifyEntryResult(response, original, lifecycle)
      } catch (error) {
        console.warn('[clockify sync] Could not cache stopped entry:', error)
        appToast.warning('Timer stopped, but the local cache could not be updated.')
      }
      void setQuickTimersActiveEntry(current => (current?.entryId === original.id ? null : current))
      appToast.success('Stopped Clockify timer')
      invalidateTracking()
    },
  })

  return (
    <>
      <section className="card card-border bg-base-200/10 dark:bg-base-200/40 min-w-0">
        <div className="card-body gap-0 p-0">
          <header className="border-base-content/5 flex min-w-0 items-center justify-between gap-4 border-b px-4 py-3">
            <div className="flex min-w-0 items-center gap-4">
              <ClockifyIcon className="text-primary size-6" />
              <div className="min-w-0">
                <h2 className="card-title text-base leading-6">Clockify</h2>
                <p className="text-base-content/60 truncate text-sm">Time tracker</p>
              </div>
            </div>
            <div className="card-actions min-w-0 items-center justify-end gap-2">
              {clockifyOverrideProjectVisibility && (
                <div className="flex min-w-0 items-center gap-2">
                  <select
                    aria-label="Clockify project override"
                    className="select select-bordered select-sm max-w-52 min-w-0"
                    disabled={
                      userQuery.isLoading ||
                      workspacesQuery.isLoading ||
                      clockifyProjectsQuery.isLoading ||
                      userQuery.isError ||
                      workspacesQuery.isError ||
                      clockifyProjectsQuery.isError ||
                      !clockifyProjectOptions.length
                    }
                    title="Project override"
                    value={clockifyOverrideProjectValue}
                    onChange={event => {
                      const selectedProject = clockifyProjectOptions.find(
                        project => `${project.workspaceId}:${project.projectId}` === event.currentTarget.value,
                      )

                      void setClockifyOverrideProject(selectedProject ?? null)
                    }}>
                    <option value="">Use default project</option>
                    {!!clockifyOverrideProject && !selectedClockifyOverrideProjectLoaded && (
                      <option value={clockifyOverrideProjectValue}>
                        {`${clockifyOverrideProject.workspaceName} / ${clockifyOverrideProject.projectName}`}
                      </option>
                    )}
                    {clockifyProjectOptions.map(project => (
                      <option
                        key={`${project.workspaceId}:${project.projectId}`}
                        value={`${project.workspaceId}:${project.projectId}`}>
                        {`${project.workspaceName} / ${project.projectName}`}
                      </option>
                    ))}
                  </select>
                  {clockifyProjectsQuery.isFetching && <span className="loading loading-spinner loading-xs" />}
                </div>
              )}
              <button
                className="btn btn-square btn-ghost btn-sm"
                type="button"
                aria-label={entriesVisible ? 'Hide Clockify entries' : 'Show Clockify entries'}
                title={entriesVisible ? 'Hide Clockify entries' : 'Show Clockify entries'}
                onClick={() => {
                  clockifyWidgetLog('entries visibility toggled', {
                    nextVisible: !entriesVisible,
                    entries: summarizeSyncedEntryLog(entryTableSyncedEntries),
                    userId: userQuery.data?.id,
                    workspaceId: selectedWorkspace?.id,
                  })
                  setEntriesVisible(current => !current)
                }}>
                {entriesVisible ? <IconEyeOff className="size-4" /> : <IconEye className="size-4" />}
              </button>
              {(!!collapseGroups.length || !!pendingCollapseQuery.data) && (
                <button
                  className="badge badge-primary badge-sm cursor-pointer gap-1 border-0 tracking-normal normal-case disabled:cursor-not-allowed"
                  type="button"
                  aria-label="Collapse entries this month"
                  title="Collapse entries this month"
                  disabled={collapseMutation.isPending || !userQuery.data?.id || !selectedWorkspace?.id}
                  onClick={() => collapseMutation.mutate()}>
                  {collapseMutation.isPending ? (
                    <span className="loading loading-spinner loading-xs" />
                  ) : (
                    <IconArrowsJoin className="size-3" />
                  )}
                  {pendingCollapseQuery.data && !collapseMutation.isPending ? 'Resume collapse' : 'Collapse entries'}
                </button>
              )}
              {hasMonthOverlap && (
                <button
                  className="badge badge-error badge-sm cursor-pointer gap-1 border-0 tracking-normal normal-case disabled:cursor-not-allowed"
                  type="button"
                  aria-label="Fix overlaps this month"
                  title="Fix overlaps this month"
                  disabled={fixOverlapMutation.isPending || !userQuery.data?.id || !selectedWorkspace?.id}
                  onClick={() => fixOverlapMutation.mutate()}>
                  {fixOverlapMutation.isPending ? (
                    <span className="loading loading-spinner loading-xs" />
                  ) : (
                    <IconWand className="size-3" />
                  )}
                  Fix overlaps
                </button>
              )}
              {hasActiveTimer(timers) ? (
                <span className="badge badge-success motion-safe:animate-pulse">Running</span>
              ) : (
                <span className="badge badge-error">Not Running</span>
              )}
            </div>
          </header>

          <div className="divide-base-content/5 grid divide-y lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.4fr)] lg:divide-x lg:divide-y-0">
            <div className="grid min-h-44 grid-cols-1 content-center gap-2 px-4 py-3">
              {runningEntry ? (
                <RunningTimerView
                  key={runningEntry.id ?? runningEntry.timeInterval?.start ?? 'running-entry'}
                  entry={runningEntry}
                  stopping={stopRunningEntryMutation.isPending}
                  onStop={entry => stopRunningEntryMutation.mutate(entry)}
                />
              ) : (
                <>
                  <div className="text-base-content/60 flex items-center gap-2 text-xs font-medium tracking-wide uppercase">
                    <IconClockPlay className="size-4" />
                    Timer
                  </div>
                  <div className="text-3xl leading-none font-semibold tabular-nums">0s</div>
                  <div className="text-base-content/60 text-sm">No Clockify timer running</div>
                </>
              )}
              <ConcurrentTimers />
            </div>

            <div className="stats stats-vertical sm:stats-horizontal rounded-none sm:grid-cols-3">
              {periodStats.map(stat => (
                <div
                  key={stat.label}
                  className="stat border-base-content/5 min-h-44 content-center gap-2 border-solid px-4 py-3">
                  <div className="stat-title flex min-w-0 items-center gap-2 font-medium tracking-wide uppercase">
                    <stat.Icon aria-hidden="true" className="size-4" />
                    {stat.label}
                  </div>
                  <div className="stat-value text-xl leading-7 font-semibold tabular-nums">
                    {stat.active.length ? (
                      <RunningTimerElapsed timers={stat.active} completedMs={stat.seconds * 1000} />
                    ) : (
                      formatShortDuration(stat.seconds * 1000)
                    )}
                  </div>
                  <div className="stat-desc text-sm tabular-nums">
                    {stat.active.some(timer => timer.rate?.currency === currency) ? (
                      <RunningAmount
                        key={selectedWorkspace?.id}
                        amount={stat.amount}
                        currency={currency}
                        timers={stat.active}
                      />
                    ) : (
                      formatCurrency(stat.amount, currency)
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {!!entryReadError && (
            <div role="alert" className="text-error px-4 py-2">
              Could not read Clockify entries: {getErrorMessage(entryReadError)}{' '}
              <button type="button" className="btn btn-sm" onClick={() => entryQueries.forEach(query => query.retry())}>
                Retry
              </button>
            </div>
          )}
          {entriesVisible &&
            !entryReadError &&
            (entryTableEntriesQuery.data ? (
              <ClockifyEntries
                key={JSON.stringify([userQuery.data?.id, selectedWorkspace?.id, entryView, entryTableRange])}
                activeEntryId={runningEntry?.id ?? null}
                entries={entryTableSyncedEntries}
                monthStart={ranges.month.start.getTime()}
                view={entryView}
                groupSort={groupSort}
                onGroupSortChange={setGroupSort}
                pending={entryTableEntriesQuery.isPending}
                timeZone={userQuery.data?.settings?.timeZone}
                onEdit={setEditingEntry}
                onAddTime={setManualEntry}
                onViewChange={setEntryView}
                onResume={entry => resumeClockifyEntryMutation.mutate(entry)}
                onStop={entry => stopRunningEntryMutation.mutate(entry)}
                resumingEntryId={
                  resumeClockifyEntryMutation.isPending ? resumeClockifyEntryMutation.variables?.id : null
                }
                stoppingEntryId={stopRunningEntryMutation.isPending ? stopRunningEntryMutation.variables?.id : null}
              />
            ) : (
              <p className="px-4 py-2">Loading Clockify entries…</p>
            ))}
        </div>
      </section>

      {!!editingEntry && (
        <ClockifyEntryTimeDialog
          description={getClockifyTimeEntryTitle(editingEntry)}
          entry={editingEntry}
          onCancel={() => setEditingEntry(null)}
          onSave={interval => {
            const { start, end } = interval
            if (!editingEntry.id || !editingEntry.workspaceId)
              throw new Error('Clockify entry is missing its ID or workspace.')
            return clockify.updateTimeEntry(
              getClockifyTimeEntryUpdateBody(editingEntry, new Date(start), new Date(end)),
              {
                params: { id: editingEntry.id, workspaceId: editingEntry.workspaceId },
              },
            )
          }}
        />
      )}
      {!!manualEntry && (
        <ClockifyEntryTimeDialog
          description={getClockifyTimeEntryTitle(manualEntry)}
          workspaceId={clockifyTimerProject?.workspaceId ?? manualEntry.workspaceId}
          onCancel={() => setManualEntry(null)}
          onSave={interval => createClockifyTimeEntryFromEntry(manualEntry, clockifyTimerProject, interval)}
        />
      )}
    </>
  )
}

type EntryRange = { start: Date; end?: Date }
type EntryScope = { userId?: string; workspaceId?: string }

function useSyncedClockifyEntriesForRange(range: EntryRange, scope: EntryScope) {
  const { userId, workspaceId } = scope
  const rangeStart = range.start.toISOString()
  const rangeEnd = range.end?.toISOString()
  const read = useCallback(
    () =>
      userId && workspaceId
        ? clockifyEntriesInRange(db, { userId, workspaceId }, rangeStart, rangeEnd ?? new Date().toISOString())
        : Promise.resolve([]),
    [userId, workspaceId, rangeStart, rangeEnd],
  )
  return useDexieQuery(read, JSON.stringify([userId, workspaceId]))
}

function summarizeSyncedEntryLog(entries: SyncedClockifyTimeEntry[]) {
  return {
    count: entries.length,
    sample: entries.slice(0, 5).map(entry => ({
      description: truncateLogText(entry.entry.description),
      end: entry.entry.timeInterval?.end,
      id: entry.id,
      startedAt: entry.startedAt,
      syncedAt: entry.syncedAt,
      userId: entry.userId,
      workspaceId: entry.workspaceId,
    })),
  }
}

function truncateLogText(value: string | undefined, maxLength = 140) {
  if (!value) {
    return value
  }

  return value.length > maxLength ? `${value.slice(0, maxLength)}...` : value
}

type ClockifyEntryControls = {
  activeEntryId: string | null
  timeZone?: string
  onEdit: (entry: TimeEntryWithRatesDtoV1) => void
  onAddTime: (entry: TimeEntryWithRatesDtoV1) => void
  onResume: (entry: TimeEntryWithRatesDtoV1) => void
  onStop: (entry: TimeEntryWithRatesDtoV1) => void
  resumingEntryId: string | null | undefined
  stoppingEntryId: string | null | undefined
}

type ClockifyEntriesProps = ClockifyEntryControls & {
  monthStart: number
  entries: SyncedClockifyTimeEntry[]
  view: ClockifyEntryView
  groupSort: ClockifyGroupSort
  onGroupSortChange: (sort: ClockifyGroupSort) => void
  pending: boolean
  onViewChange: (view: ClockifyEntryView) => void
}

export function ClockifyEntries(props: ClockifyEntriesProps) {
  const { entries, view, groupSort, onGroupSortChange, pending, onViewChange, monthStart, ...actions } = props
  const { activeEntryId } = actions
  const deletion = useEntryDeletion(entries, activeEntryId)
  const controls = { ...actions, deletion: deletion.controls }
  const { timers } = useDashboardTimers()
  // A pending range read can still contain rows from the previous view.
  const workGroups = useMemo(
    () =>
      view === 'grouped' && !pending
        ? groupClockifyEntriesByWork(entries, activeEntryId, timersInPeriod(timers, monthStart))
        : null,
    [entries, view, pending, activeEntryId, timers, monthStart],
  )
  const { groups, nextChangeAt } = workGroups ? orderClockifyWorkGroups(workGroups, groupSort) : { groups: null }
  const [, refreshOrder] = useReducer(value => value + 1, 0)
  useEffect(() => {
    if (nextChangeAt === undefined) return
    const timer = window.setTimeout(refreshOrder, Math.min(nextChangeAt - Date.now(), 2_147_483_647))
    return () => window.clearTimeout(timer)
  }, [nextChangeAt])

  const [page, setPage] = useState(0)
  const paginated = view === 'week' || view === 'month'
  const lastPage = paginated ? Math.max(0, Math.ceil(entries.length / clockifyEntryPageSize) - 1) : 0
  const currentPage = Math.min(page, lastPage)
  const visibleEntries = paginated
    ? entries.slice(currentPage * clockifyEntryPageSize, (currentPage + 1) * clockifyEntryPageSize)
    : entries
  useEffect(() => {
    if (page > lastPage) setPage(lastPage)
  }, [page, lastPage])

  return (
    <div className="border-base-content/5 grid grid-cols-1 gap-3 border-t px-4 py-3" aria-busy={pending}>
      <div className="flex flex-wrap items-center justify-end gap-3">
        {view === 'grouped' && <ClockifyGroupSortControls sort={groupSort} onChange={onGroupSortChange} />}
        <div className="join" role="group" aria-label="Clockify entry view">
          {clockifyEntryViews.map(option => (
            <button
              key={option.id}
              className={view === option.id ? 'btn btn-primary btn-sm join-item' : 'btn btn-sm join-item'}
              type="button"
              aria-pressed={view === option.id}
              onClick={() => onViewChange(option.id)}>
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {view === 'grouped' && pending ? (
        <p role="status" className="text-base-content/60 py-2">
          Loading this month’s entries…
        </p>
      ) : groups?.length ? (
        <div className="divide-base-content/10 divide-y">
          {groups.map(group => (
            <ClockifyWorkSection key={group.key} group={group} controls={controls} />
          ))}
        </div>
      ) : (
        <ClockifyEntriesTable {...controls} entries={visibleEntries} includeDate={view !== 'today'} />
      )}
      {!!deletion.dialog && <ClockifyEntryDeleteDialog {...deletion.dialog} timeZone={actions.timeZone} />}
      {paginated && lastPage > 0 && (
        <div className="join justify-self-end" role="group" aria-label="Clockify entry pages">
          <button
            className="btn btn-sm join-item"
            type="button"
            disabled={pending || currentPage === 0}
            onClick={() => setPage(currentPage - 1)}>
            Previous
          </button>
          <button
            className="btn btn-sm join-item"
            type="button"
            disabled={pending || currentPage === lastPage}
            onClick={() => setPage(currentPage + 1)}>
            Next
          </button>
        </div>
      )}
    </div>
  )
}

type ClockifyGroupSortControlsProps = {
  sort: ClockifyGroupSort
  onChange: (sort: ClockifyGroupSort) => void
}

function ClockifyGroupSortControls(props: ClockifyGroupSortControlsProps) {
  const { sort, onChange } = props
  const descending = sort.direction === 'desc'
  const SortIcon = descending ? IconSortDescending : IconSortAscending
  const action = descending ? 'Sort groups ascending' : 'Sort groups descending'

  return (
    <div className="flex items-center gap-1" role="group" aria-label="Work item sorting">
      <select
        aria-label="Sort work items by"
        className="select select-sm w-36"
        value={sort.by}
        onChange={event => onChange({ ...sort, by: event.currentTarget.value as ClockifyGroupSort['by'] })}>
        <option value="recency">Recency</option>
        <option value="entries">Entries</option>
        <option value="duration">Duration</option>
      </select>
      <button
        type="button"
        className="btn btn-square btn-ghost btn-sm"
        aria-label={action}
        title={action}
        onClick={() => onChange({ ...sort, direction: descending ? 'asc' : 'desc' })}>
        <SortIcon aria-hidden="true" className="size-4" />
      </button>
    </div>
  )
}

type ClockifyRowControls = ClockifyEntryControls & {
  deletion: ReturnType<typeof useEntryDeletion>['controls']
}

type ClockifyWorkSectionProps = {
  group: ClockifyWorkGroup
  controls: ClockifyRowControls
}

function ClockifyWorkSection(props: ClockifyWorkSectionProps) {
  const { group, controls } = props
  const { provider, title, entries, completedMs, running } = group
  const [expanded, setExpanded] = useState(false)
  const Icon = provider === 'linear' ? LinearIcon : provider === 'github' ? IconBrandGithub : ClockifyIcon

  return (
    <details
      className="collapse-arrow group collapse rounded-none"
      onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className="collapse-title group-open:bg-base-content/5 hover:bg-base-content/5 after:text-base-content/60 flex items-center gap-3 rounded-md py-3 ps-10 pe-3 after:start-4 after:end-auto">
        <Icon aria-hidden="true" className="text-primary size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-sm font-medium" title={title}>
          {title}
        </span>
        <span className="text-base-content/60 text-xs tabular-nums">
          {entries.length} {entries.length === 1 ? 'entry' : 'entries'}
        </span>
        <span className="flex w-32 items-center justify-end gap-2 font-semibold tabular-nums">
          {running.length ? (
            <>
              <span className="status status-success" aria-label="Running" role="status" />
              <RunningTimerElapsed timers={running} completedMs={completedMs} />
            </>
          ) : (
            formatShortDuration(completedMs)
          )}
        </span>
      </summary>
      <div className="collapse-content px-0 pb-0">
        {expanded && <ClockifyEntriesTable {...controls} entries={entries} includeDate />}
      </div>
    </details>
  )
}

type ClockifyEntriesTableProps = ClockifyRowControls & {
  entries: ClockifyGroupRow[]
  includeDate: boolean
}

function ClockifyEntriesTable(props: ClockifyEntriesTableProps) {
  const {
    activeEntryId,
    entries,
    includeDate,
    timeZone,
    onEdit,
    deletion,
    onAddTime,
    onResume,
    onStop,
    resumingEntryId,
    stoppingEntryId,
  } = props

  return (
    <div className="overflow-x-auto">
      <table className="table-zebra table-sm table w-full table-fixed">
        <colgroup>
          <col className="w-12" />
          <col className="w-full" />
          <col className={includeDate ? 'w-56' : 'w-48'} />
          <col className="w-24" />
          <col className="w-24" />
        </colgroup>
        <thead>
          <tr>
            <th className="w-12 min-w-12 text-center">
              <span className="sr-only">Track time</span>
            </th>
            <th className="w-full min-w-0">Entry</th>
            <th className="whitespace-nowrap">{includeDate ? 'Date & time' : 'Time'}</th>
            <th className="whitespace-nowrap">Duration</th>
            <th className="w-24 min-w-24 text-center">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {entries.length ? (
            entries.map(syncedEntry =>
              'estimate' in syncedEntry ? (
                <tr key={syncedEntry.id}>
                  <td className="text-center">
                    {!syncedEntry.entry.timeInterval?.end && (
                      <span role="status" aria-label="Running" className="status status-success" />
                    )}
                  </td>
                  <td className="truncate" title={getClockifyTimeEntryTitle(syncedEntry.entry)}>
                    {getClockifyTimeEntryTitle(syncedEntry.entry)}
                  </td>
                  <td className="text-base-content/60">
                    {syncedEntry.entry.timeInterval?.end
                      ? 'Saving…'
                      : syncedEntry.internal
                        ? 'Concurrent timer'
                        : 'Clockify timer'}
                  </td>
                  <td className="whitespace-nowrap tabular-nums">
                    {syncedEntry.entry.timeInterval?.end ? (
                      formatEntryDuration(syncedEntry.entry)
                    ) : (
                      <RunningTimerElapsed start={syncedEntry.startedAt} />
                    )}
                  </td>
                  <td />
                </tr>
              ) : (
                <tr key={syncedEntry.id}>
                  <td className="w-12 min-w-12 text-center">
                    <ClockifyEntryTrackingButton
                      active={syncedEntry.id === activeEntryId}
                      entry={syncedEntry.entry}
                      onAddTime={onAddTime}
                      onResume={onResume}
                      onStop={onStop}
                      resuming={resumingEntryId === syncedEntry.id}
                      stopping={stoppingEntryId === syncedEntry.id}
                    />
                  </td>
                  <td className="w-full min-w-0" title={getClockifyTimeEntryTitle(syncedEntry.entry)}>
                    <div className="truncate">{getClockifyTimeEntryTitle(syncedEntry.entry)}</div>
                  </td>
                  <td className="whitespace-nowrap tabular-nums">
                    {formatEntryTimeRange(
                      syncedEntry.entry.timeInterval?.start,
                      syncedEntry.entry.timeInterval?.end,
                      includeDate,
                      timeZone,
                    )}
                  </td>
                  <td className="whitespace-nowrap tabular-nums">
                    {syncedEntry.entry.timeInterval?.end ? (
                      formatEntryDuration(syncedEntry.entry)
                    ) : syncedEntry.id === activeEntryId ? (
                      <RunningTimerElapsed start={syncedEntry.entry.timeInterval?.start} />
                    ) : (
                      'n/a'
                    )}
                  </td>
                  <td className="w-24 min-w-24 text-center">
                    {isCompletedEntry(syncedEntry, activeEntryId) && (
                      <div className="inline-flex items-center gap-1" role="group" aria-label="Entry actions">
                        <button
                          className="btn btn-square btn-ghost text-primary hover:bg-primary/10 btn-sm"
                          type="button"
                          aria-label={`Edit ${getClockifyTimeEntryTitle(syncedEntry.entry)}`}
                          title="Edit entry"
                          disabled={!syncedEntry.entry.id || !syncedEntry.entry.workspaceId}
                          onClick={() => onEdit(syncedEntry.entry)}>
                          <IconPencil className="size-4" />
                        </button>
                        <ClockifyEntryDeleteButton row={syncedEntry} deletion={deletion} />
                      </div>
                    )}
                  </td>
                </tr>
              ),
            )
          ) : (
            <tr>
              <td className="text-base-content/60" colSpan={5}>
                No synced Clockify entries for the selected range.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}

function isCompletedEntry(row: SyncedClockifyTimeEntry, activeEntryId: string | null) {
  const { id, entry } = row
  return id !== activeEntryId && !!entry.timeInterval?.end
}

function useEntryDeletion(entries: SyncedClockifyTimeEntry[], activeEntryId: string | null) {
  const [selectedIds, setSelectedIds] = useState(() => new Set<string>())
  const [target, setTarget] = useState<'selection' | { id: string } | null>(null)
  const selected = useMemo(
    () =>
      selectedIds.size ? entries.filter(row => selectedIds.has(row.id) && isCompletedEntry(row, activeEntryId)) : [],
    [entries, selectedIds, activeEntryId],
  )
  useEffect(() => {
    if (selected.length !== selectedIds.size) setSelectedIds(new Set(selected.map(row => row.id)))
  }, [selected, selectedIds])

  function toggle(id: string) {
    setSelectedIds(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const cancelSelection = useCallback(() => setSelectedIds(new Set()), [])
  useHotkeys(
    [
      [
        'Escape',
        () => {
          if (selected.length && !document.querySelector('dialog[open]')) cancelSelection()
        },
        { preventDefault: false },
      ],
    ],
    ['INPUT', 'TEXTAREA'],
  )

  const toastId = useRef<string | number>(undefined)
  const selecting = selected.length > 0
  const selectedDuration = useMemo(() => formatTotalEntryDuration(selected), [selected])
  useEffect(() => {
    if (!selecting) return
    return () => {
      if (toastId.current) appToast.dismiss(toastId.current)
      toastId.current = undefined
    }
  }, [selecting])
  useEffect(() => {
    if (!selected.length) return
    toastId.current = appToast.error(`${selected.length} ${selected.length === 1 ? 'entry' : 'entries'} selected`, {
      ...(toastId.current && { id: toastId.current }),
      duration: Infinity,
      // Keep the rightmost column of trash buttons reachable.
      position: 'bottom-center',
      icon: <IconTrash className="size-5" />,
      description: `${selectedDuration} total`,
      action: { label: 'Delete', onClick: () => setTarget('selection') },
      onCancel: cancelSelection,
    })
  }, [selected.length, selectedDuration, cancelSelection])

  const mutation = useMutation({
    mutationFn: deleteClockifyEntries,
    // Never queue a confirmed deletion for a later connection.
    networkMode: 'always',
    onError(error, requested) {
      appToast.error(requested.length === 1 ? 'Could not delete Clockify entry' : 'Could not delete Clockify entries', {
        description: getErrorMessage(error),
      })
    },
    async onSuccess(result, requested) {
      const { deletedIds, refreshFailed } = await applyClockifyDeletions(result)
      const failure = result.failedBatch?.message
      if (!result.failedBatch) invalidateTracking()
      setSelectedIds(current => new Set([...current].filter(id => !deletedIds.has(id))))
      if (deletedIds.size === requested.length) {
        appToast.success(
          requested.length === 1 ? 'Clockify entry deleted' : `Deleted ${requested.length} Clockify entries`,
        )
      } else if (requested.length === 1) {
        appToast.error('Could not confirm deletion of the Clockify entry', { description: failure })
      } else {
        const message = refreshFailed
          ? `Clockify confirmed ${deletedIds.size} of ${requested.length} deletions`
          : `Deleted ${deletedIds.size} of ${requested.length} Clockify entries`
        appToast.error(message, { description: failure })
      }
      if (refreshFailed) appToast.warning('Could not refresh Clockify after deletion. Sync to update the display.')
    },
    onSettled() {
      setTarget(null)
    },
  })
  const targets = mutation.isPending
    ? mutation.variables
    : target === 'selection'
      ? selected
      : target
        ? entries.filter(row => row.id === target.id && isCompletedEntry(row, activeEntryId))
        : []
  useEffect(() => {
    if (target && !targets.length) setTarget(null)
  }, [target, targets.length])
  return {
    controls: { selectedIds, toggle, open: (id: string) => setTarget({ id }) },
    dialog: targets.length
      ? {
          entries: targets,
          pending: mutation.isPending,
          onCancel: () => setTarget(null),
          onConfirm: () => {
            if (!mutation.isPending) mutation.mutate(targets)
          },
        }
      : null,
  }
}

type ClockifyEntryDeleteButtonProps = {
  row: SyncedClockifyTimeEntry
  deletion: ClockifyRowControls['deletion']
}

function ClockifyEntryDeleteButton(props: ClockifyEntryDeleteButtonProps) {
  const { row, deletion } = props
  const selecting = deletion.selectedIds.size > 0
  const selected = deletion.selectedIds.has(row.id)
  const held = useRef(false)
  const press = useLongPress(
    () => {
      held.current = true
      deletion.toggle(row.id)
    },
    { threshold: 500, cancelOnMove: true },
  )
  const action = selecting ? (selected ? 'Deselect' : 'Select') : 'Delete'
  return (
    <button
      {...press}
      type="button"
      className={`btn btn-square btn-sm ${selected ? 'btn-error' : 'btn-ghost text-error hover:bg-error/10'}`}
      aria-label={`${action} ${getClockifyTimeEntryTitle(row.entry)}`}
      aria-pressed={selecting ? selected : undefined}
      title={selecting ? `${action} entry` : 'Delete entry · Hold or press Shift+F10 to select multiple entries'}
      onPointerDown={() => {
        held.current = false
      }}
      onMouseDown={event => {
        if (!selecting && event.button === 0 && !event.ctrlKey) press.onMouseDown?.(event)
      }}
      onTouchStart={selecting ? undefined : press.onTouchStart}
      onKeyDown={event => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault()
          if (!event.repeat) deletion.toggle(row.id)
        }
      }}
      onClick={event => {
        // The release after a long press also dispatches a click.
        if (held.current && event.detail !== 0) return
        if (selecting) deletion.toggle(row.id)
        else deletion.open(row.id)
      }}>
      <IconTrash className="size-4" />
    </button>
  )
}

type ClockifyEntryDeleteDialogProps = {
  entries: SyncedClockifyTimeEntry[]
  timeZone?: string
  pending: boolean
  onCancel: () => void
  onConfirm: () => void
}

function ClockifyEntryDeleteDialog(props: ClockifyEntryDeleteDialogProps) {
  const { entries, timeZone, pending, onCancel, onConfirm } = props
  const entry = entries.length === 1 ? entries[0].entry : null
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    dialogRef.current?.showModal()
  }, [])

  return (
    <dialog
      ref={dialogRef}
      className="modal"
      aria-labelledby={titleId}
      onClose={onCancel}
      onCancel={event => {
        if (pending) event.preventDefault()
      }}>
      <div className="modal-box grid max-w-lg gap-5 rounded-lg">
        <div className="grid gap-1">
          <h3 id={titleId} className="text-lg leading-7 font-semibold">
            {entry ? 'Delete Clockify entry?' : `Delete ${entries.length} Clockify entries?`}
          </h3>
          <p className="text-base-content/60 text-sm">
            {entry
              ? 'This permanently deletes the entry from Clockify.'
              : `This permanently deletes ${formatTotalEntryDuration(entries)} of tracked time from Clockify.`}
          </p>
        </div>
        {!!entry && (
          <div className="grid gap-1">
            <p className="text-sm wrap-anywhere">{getClockifyTimeEntryTitle(entry)}</p>
            <p className="text-base-content/60 text-xs tabular-nums">
              {formatEntryTimeRange(entry.timeInterval?.start, entry.timeInterval?.end, true, timeZone)} ·{' '}
              {formatEntryDuration(entry)}
            </p>
          </div>
        )}
        <div className="modal-action mt-0">
          <button className="btn btn-ghost" type="button" autoFocus disabled={pending} onClick={onCancel}>
            Cancel
          </button>
          <button className="btn btn-error" type="button" disabled={pending} onClick={onConfirm}>
            {pending && <span className="loading loading-spinner loading-xs" />}
            {pending ? 'Deleting…' : entry ? 'Delete entry' : `Delete ${entries.length} entries`}
          </button>
        </div>
      </div>
      <form className="modal-backdrop" method="dialog">
        <button type="submit" aria-label="Cancel deletion" disabled={pending} />
      </form>
    </dialog>
  )
}

type ClockifyEntryTrackingButtonProps = {
  active: boolean
  entry: TimeEntryWithRatesDtoV1
  onAddTime: (entry: TimeEntryWithRatesDtoV1) => void
  onResume: (entry: TimeEntryWithRatesDtoV1) => void
  onStop: (entry: TimeEntryWithRatesDtoV1) => void
  resuming: boolean
  stopping: boolean
}

function ClockifyEntryTrackingButton(props: ClockifyEntryTrackingButtonProps) {
  const { active, entry, onAddTime, onResume, onStop, resuming, stopping } = props
  const entryTitle = getClockifyTimeEntryTitle(entry)

  if (active) {
    return (
      <button
        aria-label={`Stop Clockify timer for ${entryTitle}`}
        className="time-tracking-action-button btn btn-square btn-ghost text-error hover:bg-error/10 size-10 min-h-10"
        data-time-tracking-action={entry.id}
        title={`Stop Clockify timer for ${entryTitle}`}
        type="button"
        disabled={stopping}
        onClick={() => onStop(entry)}>
        {stopping ? (
          <span className="loading loading-spinner loading-xs" />
        ) : (
          <IconPlayerStop className="pointer-events-none size-5" />
        )}
      </button>
    )
  }

  return (
    <button
      aria-label={`Resume Clockify timer for ${entryTitle}`}
      className="time-tracking-action-button btn btn-square btn-ghost text-primary hover:bg-primary/10 size-10 min-h-10"
      data-time-tracking-action={entry.id}
      title={`Resume Clockify timer for ${entryTitle} · Right-click or Shift+F10 to add time`}
      type="button"
      disabled={resuming}
      onContextMenu={event => {
        event.preventDefault()
        onAddTime(entry)
      }}
      onKeyDown={event => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault()
          onAddTime(entry)
        }
      }}
      onClick={() => onResume(entry)}>
      {resuming ? (
        <span className="loading loading-spinner loading-xs" />
      ) : (
        <IconPlayerPlay className="pointer-events-none size-5" />
      )}
    </button>
  )
}

type RunningTimerViewProps = {
  entry: TimeEntryWithRatesDtoV1
  onStop: (entry: TimeEntryWithRatesDtoV1) => void
  stopping: boolean
}

function RunningTimerView(props: RunningTimerViewProps) {
  const { entry, onStop, stopping } = props
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
      <div className="grid min-w-0 gap-2">
        <div className="text-base-content/60 flex items-center gap-2 text-xs font-medium tracking-wide uppercase">
          <IconClockPlay className="size-4" />
          Timer
        </div>
        <div className="text-3xl leading-none font-semibold tabular-nums">
          <RunningTimerElapsed start={entry.timeInterval?.start} />
        </div>
        <div className="text-base-content/60 truncate text-sm">{getClockifyTimeEntryTitle(entry)}</div>
      </div>

      <button
        aria-label="Stop Clockify timer"
        className="time-tracking-action-button btn btn-square btn-ghost text-error hover:bg-error/10 size-10 min-h-10"
        title="Stop Clockify timer"
        type="button"
        disabled={stopping}
        onClick={() => onStop(entry)}>
        {stopping ? (
          <span className="loading loading-spinner loading-xs" />
        ) : (
          <IconPlayerStop className="pointer-events-none size-5" />
        )}
      </button>
    </div>
  )
}

function parseDate(value: string | undefined) {
  if (!value) {
    return null
  }

  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function formatEntryTimeRange(
  startValue: string | undefined,
  endValue: string | undefined,
  includeDate: boolean,
  timeZone?: string,
) {
  const formatter = new Intl.DateTimeFormat(undefined, {
    day: includeDate ? '2-digit' : undefined,
    month: includeDate ? '2-digit' : undefined,
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  })
  return [startValue, endValue]
    .map(value => {
      const date = parseDate(value)
      return date ? formatter.format(date) : 'n/a'
    })
    .join(' - ')
}

function entryDurationMs(entry: TimeEntryWithRatesDtoV1) {
  const start = parseDate(entry.timeInterval?.start)
  const end = parseDate(entry.timeInterval?.end)
  if (!start || !end) return null
  return Math.max(0, end.getTime() - start.getTime())
}

function formatEntryDuration(entry: TimeEntryWithRatesDtoV1) {
  const duration = entryDurationMs(entry)
  return duration === null ? 'n/a' : formatShortDuration(duration)
}

function formatTotalEntryDuration(entries: SyncedClockifyTimeEntry[]) {
  const totalMs = entries.reduce((sum, row) => sum + (entryDurationMs(row.entry) ?? 0), 0)
  return formatShortDuration(totalMs)
}

function clockifyWidgetLog(message: string, details?: unknown) {
  if (details === undefined) {
    console.info(`[clockify widget] ${message}`)
    return
  }

  console.info(`[clockify widget] ${message}`, details)
}

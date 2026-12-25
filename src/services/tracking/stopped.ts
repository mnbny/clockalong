import type { ClockifyScope } from '../clockify/entry-cache'
import type { TimeEntryWithRatesDtoV1 } from '../clockify/generated/clockify'
import type { TrackedTimer } from './store'

import { queryClient, queryKeys } from '../../lib/query-client'
import { db } from '../db'

/** Reports omit entry IDs, so a report can replace only stops known before its request began. */
export type StoppedTimer = {
  entry: TimeEntryWithRatesDtoV1
  internal?: TrackedTimer
  revision: number
}

let revision = 0
export function stopRevision() {
  return revision
}

export function rememberStop(scope: ClockifyScope, entry: TimeEntryWithRatesDtoV1, internal?: TrackedTimer) {
  if (!entry.id || !entry.timeInterval?.end) return
  const key = queryKeys.clockify.stoppedTimers(scope)
  queryClient.setQueryData<StoppedTimer[]>(key, (previous = []) => {
    if (previous.some(stop => stop.entry.id === entry.id)) return previous
    return [...previous, { entry, internal, revision: ++revision }]
  })
}

export async function releaseStops(scope: ClockifyScope, through: number) {
  const key = queryKeys.clockify.stoppedTimers(scope)
  const stops = queryClient.getQueryData<StoppedTimer[]>(key)
  const reported = stops?.filter(stop => stop.revision <= through)
  if (!reported?.length) return
  const rows = await db.clockifyEntries.bulkGet(reported.map(stop => [scope.userId, scope.workspaceId, stop.entry.id!]))
  const ready = new Set(reported.filter((_, i) => rows[i]?.entry.timeInterval?.end).map(stop => stop.revision))
  if (ready.size)
    queryClient.setQueryData<StoppedTimer[]>(key, current => current?.filter(stop => !ready.has(stop.revision)))
}

export function retireRunningEntry(scope: ClockifyScope, completed: TimeEntryWithRatesDtoV1) {
  const key = queryKeys.clockify.runningEntry({ params: scope })
  const running = queryClient.getQueryData<TimeEntryWithRatesDtoV1[]>(key)
  const original = running?.find(entry => entry.id === completed.id)
  if (!running || !original || !completed.timeInterval?.end) return
  rememberStop(scope, {
    ...original,
    ...completed,
    timeInterval: { ...original.timeInterval, ...completed.timeInterval },
  })
  queryClient.setQueryData(
    key,
    running.filter(entry => entry.id !== completed.id),
  )
}

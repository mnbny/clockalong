import type { SyncedClockifyTimeEntry } from '../services/clockify/sync'

import { getClockifyTimeEntryTitle } from '../services/clockify/time-entries'
import { formatInternalRef, type InternalRef, normalizeInternalRef, parseInternalRefs } from './templates'

export type ClockifyWorkGroup = {
  key: string
  title: string
  provider?: InternalRef['provider']
  entries: SyncedClockifyTimeEntry[]
  completedMs: number
  runningSince?: string
}

export type ClockifyGroupSort = {
  by: 'recency' | 'entries' | 'duration'
  direction: 'asc' | 'desc'
}

export function groupClockifyEntriesByWork(entries: SyncedClockifyTimeEntry[], activeEntryId: string | null) {
  const groups = new Map<string, ClockifyWorkGroup>()

  // The table supplies newest first, so a renamed work item keeps its latest title.
  for (const row of entries) {
    const { entry } = row
    const ref = parseInternalRefs(entry.description)[0]
    const reference = ref && formatInternalRef(ref)
    const key = reference
      ? normalizeInternalRef(reference)
      : JSON.stringify([entry.projectId, entry.taskId, entry.description?.trim() || ''])
    let group = groups.get(key)
    if (!group) {
      const title = getClockifyTimeEntryTitle(entry)
      group = {
        key,
        title: reference ? title.replace(`[${reference}]`, '').trim() || title : title,
        provider: ref?.provider,
        entries: [],
        completedMs: 0,
      }
      groups.set(key, group)
    }
    group.entries.push(row)

    const { start, end } = entry.timeInterval ?? {}
    if (start && end) {
      const duration = Date.parse(end) - Date.parse(start)
      if (duration > 0) group.completedMs += duration
    } else if (row.id === activeEntryId) {
      group.runningSince = start
    }
  }

  return [...groups.values()]
}

export function orderClockifyWorkGroups(groups: ClockifyWorkGroup[], sort: ClockifyGroupSort, now = Date.now()) {
  const { by, direction } = sort
  if (by === 'recency') return { groups: direction === 'asc' ? groups.slice().reverse() : groups }

  const order = direction === 'asc' ? 1 : -1
  if (by === 'entries') {
    return { groups: groups.slice().sort((a, b) => order * (a.entries.length - b.entries.length)) }
  }

  const running = groups.find(group => group.runningSince)
  const start = running?.runningSince ? Date.parse(running.runningSince) : NaN
  const elapsed = Number.isFinite(start) ? Math.max(0, now - start) : 0
  function duration(group: ClockifyWorkGroup) {
    return group.completedMs + (group === running ? elapsed : 0)
  }
  const ordered = groups.slice().sort((a, b) => order * (duration(a) - duration(b)))

  if (running && Number.isFinite(start)) {
    // Refresh just after the totals tie so the running group has passed its neighbor.
    const next = ordered[ordered.indexOf(running) + order]
    if (next) return { groups: ordered, nextChangeAt: start + next.completedMs - running.completedMs + 1 }
  }
  return { groups: ordered }
}

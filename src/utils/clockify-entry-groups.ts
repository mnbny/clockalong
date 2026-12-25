import type { TimeEntryWithRatesDtoV1 } from '../services/clockify/generated/clockify'
import type { SyncedClockifyTimeEntry } from '../services/clockify/sync'

import { getClockifyTimeEntryTitle } from '../services/clockify/time-entries'
import { type LiveTimer, timerEntry } from './live-timers'
import { formatInternalRef, type InternalRef, normalizeInternalRef, parseInternalRefs } from './templates'

/** Only cached entries support editing, resuming and deletion. */
export type ClockifyGroupRow =
  | SyncedClockifyTimeEntry
  | {
      estimate: true
      internal: boolean
      id: string
      startedAt: string
      entry: TimeEntryWithRatesDtoV1
    }

export type ClockifyWorkGroup = {
  key: string
  title: string
  provider?: InternalRef['provider']
  entries: ClockifyGroupRow[]
  completedMs: number
  running: { start: number }[]
}

export type ClockifyGroupSort = {
  by: 'recency' | 'entries' | 'duration'
  direction: 'asc' | 'desc'
}

export function groupClockifyEntriesByWork(
  entries: SyncedClockifyTimeEntry[],
  activeEntryId: string | null,
  timers: LiveTimer[] = [],
) {
  const groups = new Map<string, ClockifyWorkGroup>()
  const estimates: ClockifyGroupRow[] = []
  const replaced = new Set<string>()
  const cached = new Map(entries.map(row => [row.id, row]))
  for (const timer of timers) {
    const { internal, start, end } = timer
    const entry = timerEntry(timer)
    if (!entry.id) continue
    const row = cached.get(entry.id)
    if (row && (row.entry.timeInterval?.end || end === undefined)) continue
    if (row) replaced.add(row.id)
    const startedAt = new Date(start).toISOString()
    estimates.push({
      estimate: true,
      internal: !!internal,
      id: entry.id,
      startedAt,
      entry: {
        ...entry,
        timeInterval: { start: startedAt, end: end === undefined ? undefined : new Date(end).toISOString() },
      },
    })
  }
  const rows = estimates.length
    ? [...entries.filter(row => !replaced.has(row.id)), ...estimates].sort((a, b) =>
        b.startedAt.localeCompare(a.startedAt),
      )
    : entries
  for (const row of rows) {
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
        running: [],
      }
      groups.set(key, group)
    }
    group.entries.push(row)

    const { start, end } = entry.timeInterval ?? {}
    if (start && end) {
      const duration = Date.parse(end) - Date.parse(start)
      if (duration > 0) group.completedMs += duration
    } else if (start && ('estimate' in row || row.id === activeEntryId)) {
      const time = Date.parse(start)
      if (Number.isFinite(time)) group.running.push({ start: time })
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

  let nextChangeAt: number | undefined
  const ordered = groups
    .map(group => {
      let duration = group.completedMs
      let active = 0
      for (const { start } of group.running) {
        if (start > now) {
          nextChangeAt = Math.min(nextChangeAt ?? Infinity, start)
          continue
        }
        duration += now - start
        active++
      }
      return { group, duration, active }
    })
    .sort((a, b) => order * (a.duration - b.duration))

  // Each live interval adds one second per second. Re-sort only when adjacent groups cross.
  for (let i = 1; i < ordered.length; i++) {
    const [shorter, longer] = order === 1 ? [ordered[i - 1], ordered[i]] : [ordered[i], ordered[i - 1]]
    const gain = shorter.active - longer.active
    if (gain <= 0) continue
    const changeAt = now + Math.floor((longer.duration - shorter.duration) / gain) + 1
    nextChangeAt = Math.min(nextChangeAt ?? Infinity, changeAt)
  }
  return { groups: ordered.map(row => row.group), nextChangeAt }
}

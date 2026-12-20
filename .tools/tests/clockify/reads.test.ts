import type { TimeEntryWithRatesDtoV1 } from '../../../src/services/clockify/generated/clockify'
import type { SyncedClockifyTimeEntry } from '../../../src/services/clockify/sync'

import { expect, test } from 'vitest'

import {
  getCompletedClockifyTimeEntryOverlapFixes,
  hasCompletedClockifyTimeEntryOverlap,
} from '../../../src/services/clockify/overlaps'
import { getClockifyPeriodRange } from '../../../src/services/clockify/ranges'
import { buildMcpSnapshot } from '../../../src/services/mcp/snapshot'
import { groupClockifyEntriesByWork, orderClockifyWorkGroups } from '../../../src/utils/clockify-entry-groups'

function row(
  id: string,
  start: string,
  end?: string,
  description = id,
  userId = 'user',
  workspaceId = 'workspace',
): SyncedClockifyTimeEntry {
  return {
    id,
    userId,
    workspaceId,
    startedAt: start,
    syncedAt: start,
    entry: { id, userId, workspaceId, description, timeInterval: { start, end } },
  }
}

test.each([
  ['week', '2026-03-11T20:00:00Z', 'SUNDAY', '2026-03-08T08:00:00.000Z', '2026-03-15T07:00:00.000Z'],
  ['week', '2026-03-11T20:00:00Z', 'MONDAY', '2026-03-09T07:00:00.000Z', '2026-03-16T07:00:00.000Z'],
  ['month', '2026-01-01T00:30:00Z', 'MONDAY', '2025-12-01T08:00:00.000Z', '2026-01-01T08:00:00.000Z'],
] as const)(
  'calendar %s ranges follow the profile timezone and week start at %s (%s)',
  (period, instant, weekStart, start, end) => {
    const range = getClockifyPeriodRange(period, new Date(instant), 'America/Los_Angeles', weekStart)
    expect([range.start.toISOString(), range.end.toISOString()]).toEqual([start, end])
  },
)

test('the monthly list combines renamed work, keeps repositories distinct and counts each entry once', () => {
  const entries = [
    row('new', '2026-03-08T09:45:00Z', '2026-03-08T10:15:00Z', 'New title [ref:linear:dev:ENG-7]'),
    row('review', '2026-03-07T14:00:00Z', '2026-03-07T14:20:00Z', 'Review [ref:github:dev/app:pr:7]'),
    row('other', '2026-03-06T11:00:00Z', '2026-03-06T11:15:00Z', 'Review [ref:github:dev/api:pr:7]'),
    row('old', '2026-03-05T11:00:00Z', '2026-03-05T12:00:00Z', 'Old [ref:linear:DEV:eng-7] [ref:github:dev/app:pr:7]'),
    row('pr', '2026-03-02T11:00:00Z', '2026-03-02T11:10:00Z', 'Fixes [ref:github:Dev/App:pr:7]'),
  ]

  const groups = groupClockifyEntriesByWork(entries, null)
  expect(groups.map(group => [group.title, group.completedMs, group.entries.map(item => item.id)])).toEqual([
    ['New title', 5_400_000, ['new', 'old']],
    ['Review', 1_800_000, ['review', 'pr']],
    ['Review', 900_000, ['other']],
  ])

  const byCount = orderClockifyWorkGroups(groups, { by: 'entries', direction: 'asc' })
  expect(byCount.groups.map(group => group.entries[0].id)).toEqual(['other', 'new', 'review'])
  const oldest = orderClockifyWorkGroups(groups, { by: 'recency', direction: 'asc' })
  expect(oldest.groups.map(group => group.entries.map(item => item.id))).toEqual([
    ['other'],
    ['review', 'pr'],
    ['new', 'old'],
  ])
})

test('unlinked entries group by description within a project and task, and only the active timer accrues time', () => {
  const active = row('active', '2026-03-05T13:00:00Z', undefined, '  Review  ')
  const stale = row('stale', '2026-03-05T12:00:00Z', undefined, 'Review')
  const task = row('task', '2026-03-05T10:00:00Z', '2026-03-05T10:10:00Z', 'Review')
  task.entry.taskId = 'task'
  const project = row('project', '2026-03-05T09:00:00Z', '2026-03-05T09:15:00Z', 'Review')
  project.entry.projectId = 'other'
  const done = row('done', '2026-03-04T09:00:00Z', '2026-03-04T09:05:00Z', 'Review')

  const groups = groupClockifyEntriesByWork([active, stale, task, project, done], active.id)
  expect(groups.map(group => group.entries.map(item => item.id))).toEqual([
    ['active', 'stale', 'done'],
    ['task'],
    ['project'],
  ])
  expect(groups[0]).toMatchObject({ completedMs: 300_000, runningSince: active.startedAt })

  const now = Date.parse('2026-03-05T13:08:00Z')
  const duration = { by: 'duration', direction: 'desc' } as const
  const order = orderClockifyWorkGroups(groups, duration, now)
  expect(order.groups.map(group => group.entries[0].id)).toEqual(['project', 'active', 'task'])
  expect(order.nextChangeAt).toBeLessThan(Date.parse('2026-03-05T13:10:01Z'))
  const updated = orderClockifyWorkGroups(groups, duration, order.nextChangeAt)
  expect(updated.groups.map(group => group.entries[0].id)).toEqual(['active', 'project', 'task'])
  expect(updated.nextChangeAt).toBeUndefined()
})

test('overlap detection excludes running and adjacent entries and cascades shifted fixes preserving durations', () => {
  const rows: TimeEntryWithRatesDtoV1[] = [
    row('a', '2026-01-01T10:00:00Z', '2026-01-01T11:00:00Z').entry,
    row('adjacent', '2026-01-01T11:00:00Z', '2026-01-01T12:00:00Z').entry,
    row('running', '2026-01-01T10:30:00Z').entry,
  ]
  expect(hasCompletedClockifyTimeEntryOverlap(rows)).toBe(false)
  const overlap = row('overlap', '2026-01-01T10:30:00Z', '2026-01-01T11:30:00Z').entry
  expect(hasCompletedClockifyTimeEntryOverlap([...rows, overlap])).toBe(true)
  expect(
    getCompletedClockifyTimeEntryOverlapFixes([...rows, overlap]).map(fix => ({
      id: fix.entry.id,
      start: fix.start.toISOString(),
      end: fix.end.toISOString(),
    })),
  ).toEqual([
    { id: 'overlap', start: '2026-01-01T11:00:00.000Z', end: '2026-01-01T12:00:00.000Z' },
    { id: 'adjacent', start: '2026-01-01T12:00:00.000Z', end: '2026-01-01T13:00:00.000Z' },
  ])
})

test('MCP recent periods use half-open local day ranges, scope and completed entries only', () => {
  const previous = process.env.TZ
  process.env.TZ = 'America/Los_Angeles'
  try {
    const now = new Date('2025-03-10T19:00:00Z')
    const rows = [
      row('today-start', '2025-03-10T07:00:00Z', '2025-03-10T08:00:00Z'),
      row('three-start', '2025-03-08T08:00:00Z', '2025-03-08T09:00:00Z'),
      row('seven-start', '2025-03-04T08:00:00Z', '2025-03-04T09:00:00Z'),
      row('before-seven', '2025-03-04T07:59:59Z', '2025-03-04T08:30:00Z'),
      row('future-end', '2025-03-11T07:00:00Z', '2025-03-11T08:00:00Z'),
      row('running', '2025-03-10T09:00:00Z'),
      row('other', '2025-03-10T09:00:00Z', '2025-03-10T10:00:00Z', 'other', 'other'),
    ]
    const snapshot = buildMcpSnapshot({
      clockifyConnected: true,
      clockifyUserId: 'user',
      clockifyWorkspaceId: 'workspace',
      syncedClockifyEntries: rows,
      now,
    })
    expect(snapshot.recentEntries['1'].map(entry => entry.entryId)).toEqual(['today-start'])
    expect(snapshot.recentEntries['3'].map(entry => entry.entryId)).toEqual(['today-start', 'three-start'])
    expect(snapshot.recentEntries['7'].map(entry => entry.entryId)).toEqual([
      'today-start',
      'three-start',
      'seven-start',
    ])
  } finally {
    if (previous === undefined) delete process.env.TZ
    else process.env.TZ = previous
  }
})

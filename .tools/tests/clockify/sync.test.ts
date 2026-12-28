import type { TimeEntryWithRatesDtoV1 } from '../../../src/services/clockify/generated/clockify'
import type { ClockifySummary } from '../../../src/services/clockify/summary-reports'

import { QueryObserver } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'

import { queryClient, queryKeys } from '../../../src/lib/query-client'
import { clockify, clockifyReports } from '../../../src/services/clockify/client'
import { applyClockifyDeletions, deleteClockifyEntries } from '../../../src/services/clockify/delete-entries'
import { clockifyEntryCache } from '../../../src/services/clockify/entry-cache'
import {
  cacheClockifyEntryResult,
  clearSyncedClockifyTimeEntries,
  refreshClockifyTimers,
  syncClockifyEntries,
} from '../../../src/services/clockify/sync'
import { db } from '../../../src/services/db'
import { releaseStops, type StoppedTimer, stopRevision } from '../../../src/services/tracking/stopped'
import { getLiveTimers, liveSeconds, timersInPeriod } from '../../../src/utils/live-timers'

const scope = { userId: 'user', workspaceId: 'workspace' }
function entry(id: string | undefined, overrides: Partial<TimeEntryWithRatesDtoV1> = {}): TimeEntryWithRatesDtoV1 {
  return {
    id,
    userId: 'user',
    workspaceId: 'workspace',
    description: `Entry ${id}`,
    timeInterval: {
      start: new Date(Date.now() - 86400000).toISOString(),
      end: new Date(Date.now() - 82800000).toISOString(),
    },
    ...overrides,
  }
}
async function store(value: TimeEntryWithRatesDtoV1) {
  await cacheClockifyEntryResult(value)
}

beforeEach(() => {
  vi.spyOn(clockifyReports, 'generateSummaryReport').mockResolvedValue({ totals: [{ totalTime: 3600 }] })
  vi.spyOn(clockifyReports, 'generateDetailedReport').mockImplementation(async () => ({ totals: [], timeentries: [] }))
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  queryClient.clear()
  await clearSyncedClockifyTimeEntries()
})

test('saving a completed entry retires only its matching running timer before reports refresh', async () => {
  const key = queryKeys.clockify.runningEntry({ params: scope })
  const active = entry('active', { timeInterval: { start: new Date(Date.now() - 86400000).toISOString() } })
  queryClient.setQueryData(key, [active])
  const before = stopRevision()
  const today = queryKeys.clockify.summaryReport({ params: { ...scope, period: 'today' } })
  let finish!: () => void
  vi.spyOn(clockify, 'getTimeEntries').mockResolvedValueOnce([active]).mockResolvedValue([])
  vi.mocked(clockifyReports.generateSummaryReport).mockImplementationOnce(
    () =>
      new Promise(resolve => {
        finish = () => resolve({ totals: [{ totalTime: 0 }] })
      }),
  )
  const staleReport = refreshClockifyTimers(scope)
  await vi.waitFor(() => expect(finish).toBeDefined())
  await store(entry('other'))
  expect(queryClient.getQueryData(key)).toEqual([active])
  await store(entry('active'))
  expect(queryClient.getQueryData(key)).toEqual([])
  const stoppedKey = queryKeys.clockify.stoppedTimers(scope)
  const stops = queryClient.getQueryData<StoppedTimer[]>(stoppedKey)
  const timers = getLiveTimers({ id: 'user' }, { id: 'workspace' }, [], null, [], stops)
  expect(liveSeconds(timersInPeriod(timers, 0, before), Date.now() + 10000)).toBe(3600)
  expect(liveSeconds(timersInPeriod(timers, 0, stopRevision()), Date.now() + 10000)).toBe(0)
  await releaseStops(scope, before)
  expect(queryClient.getQueryData(stoppedKey)).toHaveLength(1)
  await refreshClockifyTimers(scope)
  await releaseStops(scope, stopRevision())
  expect(queryClient.getQueryData(stoppedKey)).toEqual([])
  finish()
  await staleReport
  expect(queryClient.getQueryData<ClockifySummary>(today)?.totals?.[0]?.totalTime).toBe(3600)
})

test.each([false, true])(
  'a report refresh resolves an external stop before counting the next timer (switched: %s)',
  async switched => {
    const key = queryKeys.clockify.runningEntry({ params: scope })
    const saved = entry('previous')
    const previous = { ...saved, timeInterval: { start: saved.timeInterval!.start } }
    const next = switched ? [entry('next', { timeInterval: { start: saved.timeInterval!.end } })] : []
    await store(previous)
    queryClient.setQueryData(key, [previous])
    vi.spyOn(clockify, 'getTimeEntries').mockResolvedValue(next)
    vi.spyOn(clockify, 'getTimeEntry').mockResolvedValue(saved)
    await refreshClockifyTimers(scope)
    expect(queryClient.getQueryData(key)).toEqual(next)
    expect((await db.clockifyEntries.get(['user', 'workspace', 'previous']))?.entry.timeInterval).toEqual(
      saved.timeInterval,
    )
    const stops = queryClient.getQueryData<StoppedTimer[]>(queryKeys.clockify.stoppedTimers(scope))
    const timers = getLiveTimers({ id: 'user' }, { id: 'workspace' }, [], next[0] ?? null, [], stops)
    const now = Date.parse(saved.timeInterval!.end!) + 10_000
    expect(liveSeconds(timers, now)).toBe(switched ? 3610 : 3600)
    for (const period of ['today', 'week', 'month']) {
      const report = queryClient.getQueryData<ClockifySummary>(
        queryKeys.clockify.summaryReport({ params: { ...scope, period } }),
      )
      const live = liveSeconds(timersInPeriod(timers, 0, report?.through), now)
      expect((report?.totals?.[0]?.totalTime ?? 0) + live).toBe(switched ? 3610 : 3600)
    }
  },
)

test('entry sync retires an externally stopped timer even when the running list still returns it', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  const key = queryKeys.clockify.runningEntry({ params: scope })
  const saved = entry('ended')
  const previous = { ...saved, timeInterval: { start: saved.timeInterval!.start } }
  queryClient.setQueryData(key, [previous])
  vi.spyOn(clockify, 'getTimeEntries').mockResolvedValueOnce([saved]).mockResolvedValue([previous])
  await syncClockifyEntries(scope)
  expect(queryClient.getQueryData(key)).toEqual([])
  await refreshClockifyTimers(scope)
  expect(queryClient.getQueryData(key)).toEqual([])
})

test('a lagging entry lookup keeps a timer switch visible without writing an estimated stop into history', async () => {
  const key = queryKeys.clockify.runningEntry({ params: scope })
  const previous = entry('previous', { timeInterval: { start: '2026-05-15T10:00:00Z' } })
  const next = entry('next', { timeInterval: { start: '2026-05-15T11:00:00Z' } })
  await store(previous)
  queryClient.setQueryData(key, [previous])
  vi.spyOn(clockify, 'getTimeEntries').mockResolvedValueOnce([]).mockResolvedValueOnce([next])
  vi.spyOn(clockify, 'getTimeEntry').mockResolvedValue(previous)
  await refreshClockifyTimers(scope)
  expect(queryClient.getQueryData(key)).toEqual([previous])
  await refreshClockifyTimers(scope)
  expect(queryClient.getQueryData(key)).toEqual([next])
  expect(queryClient.getQueryData(queryKeys.clockify.stoppedTimers(scope))).toMatchObject([
    { entry: { id: previous.id, timeInterval: { end: next.timeInterval?.start } } },
  ])
  expect((await db.clockifyEntries.get(['user', 'workspace', 'previous']))?.entry.timeInterval?.end).toBeUndefined()
})

test('changing the selected account while a fetch is in flight prevents the old result from being stored', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  queryClient.setQueryData(queryKeys.clockify.loggedUser, { id: 'user', activeWorkspace: 'workspace' })
  queryClient.setQueryData(queryKeys.clockify.workspaces, [{ id: 'workspace' }, { id: 'new-workspace' }])
  let release!: (rows: TimeEntryWithRatesDtoV1[]) => void
  let started = false
  vi.spyOn(clockify, 'getTimeEntries').mockImplementation(() => {
    started = true
    return new Promise(resolve => {
      release = resolve
    })
  })
  const pending = syncClockifyEntries(scope)
  await vi.waitFor(() => expect(started).toBe(true))
  queryClient.setQueryData(queryKeys.clockify.loggedUser, { id: 'other', activeWorkspace: 'new-workspace' })
  release([entry('late')])
  await expect(pending).rejects.toThrow('account or workspace changed')
  expect(await db.clockifyEntries.count()).toBe(0)
})

test('a full paginated sync commits compact rows and preserves entries inserted during pagination', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  await store(entry('stale'))
  await cacheClockifyEntryResult(entry('other', { userId: 'other', workspaceId: 'other-workspace' }))
  const firstPage = Array.from({ length: 100 }, (_, i) => ({
    ...entry(`p1-${i}`),
    unusedProviderPayload: 'not stored',
  }))
  vi.spyOn(clockify, 'getTimeEntries').mockImplementation(async request => {
    if (request.queries?.page === 1) return firstPage
    await store(entry('concurrent'))
    return [entry('final'), entry(undefined)]
  })
  const result = await syncClockifyEntries(scope)
  expect(result).toMatchObject({ pagesFetched: 2, entriesFetched: 102, skippedEntries: 1, entriesDeleted: 1 })
  expect(await db.clockifyEntries.get(['user', 'workspace', 'stale'])).toBeUndefined()
  expect(await db.clockifyEntries.get(['user', 'workspace', 'concurrent'])).toBeDefined()
  expect(await db.clockifyEntries.get(['other', 'other-workspace', 'other'])).toBeDefined()
  expect(await db.clockifyEntries.get(['user', 'workspace', 'final'])).toBeDefined()
  expect((await db.clockifyEntries.get(['user', 'workspace', 'p1-0']))?.entry).not.toHaveProperty(
    'unusedProviderPayload',
  )
})

test('sync paginates invoiced IDs for the same user and local date range and retains collapse metadata', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-08T20:00:00Z'))
  vi.spyOn(console, 'info').mockImplementation(() => {})
  const start = new Date('2026-11-01T07:00:00Z')
  queryClient.setQueryData(queryKeys.clockify.loggedUser, { id: 'user', settings: { timeZone: 'America/Los_Angeles' } })
  const completed = { start: '2026-11-02T18:00:00Z', end: '2026-11-02T18:00:05Z' }
  vi.spyOn(clockify, 'getTimeEntries').mockResolvedValue([
    entry('invoiced', { timeInterval: completed }),
    entry('available', {
      timeInterval: completed,
      customFieldValues: [{ customFieldId: 'field', value: { selection: 'value' } }],
      costRate: { amount: 300, currency: 'USD' },
      isLocked: true,
    }),
    entry('running', { timeInterval: { start: completed.start } }),
    entry('outside', { timeInterval: { start: '2026-10-01T00:00:00Z', end: '2026-10-01T00:00:05Z' } }),
  ])
  vi.mocked(clockifyReports.generateDetailedReport).mockImplementation(async (body, request) => {
    if (
      request.params.workspaceId !== 'workspace' ||
      body.dateRangeStart !== '2026-11-01T00:00:00.000' ||
      body.dateRangeEnd?.endsWith('Z') ||
      body.timeZone !== 'America/Los_Angeles' ||
      body.invoicingState !== 'INVOICED' ||
      body.rounding !== false ||
      body.users?.ids?.[0] !== 'user'
    ) {
      throw new Error('Unexpected detailed report filter')
    }
    if (body.detailedFilter?.page === 1) {
      return { totals: [], timeentries: Array.from({ length: 100 }, (_, i) => ({ _id: 'other-' + i })) }
    }
    if (body.detailedFilter?.page === 2) {
      return { totals: [], timeentries: [{ _id: 'invoiced' }] }
    }
    return { totals: [], timeentries: [] }
  })
  expect(await syncClockifyEntries({ ...scope, start })).toMatchObject({ invoiceStatusFailed: false })
  const cached = async (id: string) => (await db.clockifyEntries.get(['user', 'workspace', id]))?.entry
  expect((await cached('invoiced'))?.invoiced).toBe(true)
  expect(await cached('available')).toMatchObject({
    invoiced: false,
    customFieldValues: [{ customFieldId: 'field', value: { selection: 'value' } }],
    costRate: { amount: 300, currency: 'USD' },
    isLocked: true,
  })
  expect((await cached('running'))?.invoiced).toBeUndefined()
  expect((await cached('outside'))?.invoiced).toBeUndefined()
})

test('failed or malformed invoice pages leave statuses unknown while completing the entry sync', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const original = entry('original')
  await clockifyEntryCache.upsert({ ...original, invoiced: false }, scope)
  vi.spyOn(clockify, 'getTimeEntries').mockResolvedValue([original])
  const reports = vi
    .mocked(clockifyReports.generateDetailedReport)
    .mockImplementationOnce(async () => ({
      totals: [],
      timeentries: Array.from({ length: 100 }, () => ({ _id: 'original' })),
    }))
    .mockRejectedValueOnce(new Error('Reports unavailable'))
  expect(await syncClockifyEntries(scope)).toMatchObject({ invoiceStatusFailed: true, entriesStored: 1 })
  expect((await db.clockifyEntries.get(['user', 'workspace', 'original']))?.entry.invoiced).toBeUndefined()
  reports.mockResolvedValueOnce({ totals: [] })
  expect(await syncClockifyEntries(scope)).toMatchObject({ invoiceStatusFailed: true, entriesStored: 1 })
  expect((await db.clockifyEntries.get(['user', 'workspace', 'original']))?.entry.invoiced).toBeUndefined()
})

test('a direct edit made while a page is in flight is neither deleted nor overwritten', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  await store(entry('omitted', { description: 'before' }))
  await store(entry('returned', { description: 'before' }))
  let release!: (rows: TimeEntryWithRatesDtoV1[]) => void
  let started = false
  vi.spyOn(clockify, 'getTimeEntries').mockImplementation(() => {
    started = true
    return new Promise(resolve => {
      release = resolve
    })
  })
  const sync = syncClockifyEntries(scope)
  await vi.waitFor(() => expect(started).toBe(true))
  await store(entry('omitted', { description: 'new omission' }))
  await store(entry('returned', { description: 'new payload' }))
  release([entry('returned', { description: 'old payload' })])
  await sync
  expect((await db.clockifyEntries.get(['user', 'workspace', 'omitted']))?.entry.description).toBe('new omission')
  expect((await db.clockifyEntries.get(['user', 'workspace', 'returned']))?.entry.description).toBe('new payload')
})

test('a lost delete response on a later batch reconciles the selected range, including day one of a 31-day month', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-31T19:00:00Z'))
  const originals = Array.from({ length: 27 }, (_, i) =>
    entry(String(i).padStart(2, '0'), {
      timeInterval: { start: '2026-12-01T08:00:00Z', end: '2026-12-01T09:00:00Z' },
    }),
  )
  for (const value of originals) await store(value)
  const rows = await db.clockifyEntries.toArray()
  const remote = new Map(originals.map(value => [value.id!, value]))
  vi.spyOn(clockify, 'deleteMany').mockImplementation(async (_, request) => {
    const ids = request.queries['time-entry-ids']
    if (ids.length > 25) throw new Error('Request too large')
    for (const id of ids) {
      remote.delete(id)
      if (id === '25') throw new Error('Connection lost')
    }
    return ids.map(id => ({ id }))
  })
  vi.spyOn(clockify, 'getTimeEntries').mockImplementation(async () => [...remote.values()])

  const deletion = await deleteClockifyEntries(rows)
  const { deletedIds } = await applyClockifyDeletions(deletion)
  expect(deletedIds.size).toBe(26)
  expect(deletedIds.has('26')).toBe(false)
  expect((await db.clockifyEntries.toArray()).map(row => row.id)).toEqual(['26'])
})

test('an incomplete delete receipt keeps unconfirmed entries when refresh fails and leaves later batches alone', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  const originals = Array.from({ length: 26 }, (_, i) => entry('row-' + i))
  for (const value of originals) await store(value)
  const rows = await db.clockifyEntries.toArray()
  vi.spyOn(clockify, 'deleteMany').mockImplementation(async (_, request) =>
    request.queries['time-entry-ids'].filter(id => id !== 'row-0').map(id => ({ id })),
  )
  vi.spyOn(clockify, 'getTimeEntries').mockRejectedValue(new Error('Offline'))

  const deletion = await deleteClockifyEntries(rows)
  const { deletedIds, refreshFailed } = await applyClockifyDeletions(deletion)
  expect(refreshFailed).toBe(true)
  expect(deletedIds.size).toBe(24)
  expect((await db.clockifyEntries.toArray()).map(row => row.id)).toEqual(['row-0', rows[25].id])
})

test('a final single delete with a lost reply is confirmed by entry sync even if the summary report fails', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  queryClient.setQueryData(queryKeys.clockify.loggedUser, { id: scope.userId, activeWorkspace: scope.workspaceId })
  queryClient.setQueryData(queryKeys.clockify.workspaces, [{ id: scope.workspaceId }])
  const observer = new QueryObserver(queryClient, {
    queryKey: queryKeys.clockify.runningEntry({ params: scope }),
    enabled: false,
    initialData: [],
  })
  onTestFinished(observer.subscribe(() => {}))
  await store(entry('last'))
  const rows = await db.clockifyEntries.toArray()
  vi.spyOn(clockify, 'deleteTimeEntry').mockRejectedValue(new Error('Lost response'))
  vi.spyOn(clockify, 'getTimeEntries').mockResolvedValue([])
  vi.mocked(clockifyReports.generateSummaryReport).mockRejectedValue(new Error('Report unavailable'))

  const deletion = await deleteClockifyEntries(rows)
  const { deletedIds, refreshFailed } = await applyClockifyDeletions(deletion)
  expect(deletedIds).toEqual(new Set(['last']))
  expect(refreshFailed).toBe(true)
  expect(await db.clockifyEntries.count()).toBe(0)
})

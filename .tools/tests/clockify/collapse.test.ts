import type { StoredClockifyTimeEntry } from '../../../src/services/clockify/entry-cache'

import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { queryClient, queryKeys } from '../../../src/lib/query-client'
import { clockify, clockifyReports } from '../../../src/services/clockify/client'
import { defaultClockifyCollapseOptions, getClockifyCollapseGroups } from '../../../src/services/clockify/collapse'
import { collapseClockifyMonthEntries } from '../../../src/services/clockify/collapse-entries'
import { clockifyEntryCache } from '../../../src/services/clockify/entry-cache'
import { db } from '../../../src/services/db'
import { storage } from '../../../src/services/storage/config'

vi.mock('../../../src/services/clockify/auth', () => ({
  getTauriClockifyApiKey: async () => ({ apiKey: 'test-key' }),
}))

const scope = { userId: 'user', workspaceId: 'workspace' }
function entry(
  id: string,
  time = '10:17',
  seconds = 5,
  overrides: Partial<StoredClockifyTimeEntry> = {},
): StoredClockifyTimeEntry {
  const start = new Date('2026-11-02T' + time + ':00Z')
  return {
    id,
    ...scope,
    description: 'Task ref:linear:acme:TASK-1',
    projectId: 'project',
    taskId: 'task',
    billable: true,
    tagIds: ['tag'],
    type: 'REGULAR',
    invoiced: false,
    timeInterval: { start: start.toISOString(), end: new Date(start.getTime() + seconds * 1000).toISOString() },
    ...overrides,
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-08T20:00:00Z'))
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(storage, 'get').mockImplementation(async key => storage.config[key].default)
  queryClient.setQueryData(queryKeys.clockify.loggedUser, {
    id: 'user',
    activeWorkspace: 'workspace',
    settings: { timeZone: 'UTC' },
  })
  queryClient.setQueryData(queryKeys.clockify.workspaces, [{ id: 'workspace' }])
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  queryClient.clear()
  await clockifyEntryCache.clear()
  await db.clockifyCollapses.clear()
})

async function server(initial = [entry('a'), entry('b', '10:40', 17)]) {
  for (const value of initial) await clockifyEntryCache.upsert(value, scope)
  const entries = new Map(initial.map(value => [value.id!, value]))
  const reads = vi.spyOn(clockify, 'getTimeEntries').mockImplementation(async () => [...entries.values()])
  vi.spyOn(clockifyReports, 'generateDetailedReport').mockImplementation(async () => ({
    totals: [],
    timeentries: [...entries.values()].filter(value => value.invoiced).map(value => ({ _id: value.id })),
  }))
  let replacements = 0
  const create = vi.spyOn(clockify, 'createTimeEntry').mockImplementation(async body => {
    const id = ++replacements === 1 ? 'replacement' : 'replacement-' + replacements
    const value = entry(id, '10:17', 22, {
      ...body,
      tagIds: body.tagIds ? [...body.tagIds] : undefined,
      customFieldValues: body.customFields?.map(field => ({ ...field })),
      timeInterval: { start: body.start, end: body.end },
    })
    entries.set(value.id!, value)
    return value
  })
  const remove = vi.spyOn(clockify, 'deleteMany').mockImplementation(async (_body, request) => {
    const ids = request.queries['time-entry-ids']
    if (ids.length > 25) throw new Error('Clockify allows at most 25 IDs per deleteMany')
    return ids.flatMap(id => {
      const value = entries.get(id)
      entries.delete(id)
      return value ? [value] : []
    })
  })
  return { entries, reads, create, remove, createdCount: () => replacements }
}

test('chunks start at the first eligible entry, do not slide, and preserve the exact sum above the threshold', () => {
  const groups = getClockifyCollapseGroups(
    [
      entry('next', '11:17', 5),
      entry('a', '10:17', 300),
      entry('b', '10:50', 17),
      entry('too-long', '10:20', 301),
      entry('c', '11:16', 120),
      entry('next-2', '11:20', 5),
    ],
    defaultClockifyCollapseOptions,
  )
  expect(groups.map(group => group.entries.map(value => value.id))).toEqual([
    ['a', 'b', 'c'],
    ['next', 'next-2'],
  ])
  expect(groups[0]).toMatchObject({ start: '2026-11-02T10:17:00.000Z', end: '2026-11-02T10:24:17.000Z' })
  expect(
    getClockifyCollapseGroups([entry('a'), entry('b', '10:46'), entry('c', '10:47')], {
      ...defaultClockifyCollapseOptions,
      chunkMinutes: 30,
    })[0].entries.map(value => value.id),
  ).toEqual(['a', 'b'])
})

test('invoice protection applies including zero-second entries, can be disabled, and excludes running or negative entries', () => {
  const entries = [
    entry('a'),
    entry('b', '10:20', 0, { invoiced: true }),
    entry('c', '10:30', 0, { invoiced: undefined }),
  ]
  expect(getClockifyCollapseGroups(entries, defaultClockifyCollapseOptions)).toEqual([])
  expect(
    getClockifyCollapseGroups(entries, { ...defaultClockifyCollapseOptions, excludeInvoiced: false })[0].entries,
  ).toHaveLength(3)
  expect(
    getClockifyCollapseGroups(
      [
        entry('a'),
        entry('running', '10:20', 5, { timeInterval: { start: '2026-11-02T10:20:00Z' } }),
        entry('negative', '10:30', -1),
      ],
      { ...defaultClockifyCollapseOptions, excludeInvoiced: false },
    ),
  ).toEqual([])
})

test('entries with different tracking or billing details stay in separate groups', () => {
  const variants: Array<Partial<StoredClockifyTimeEntry>> = [
    { projectId: 'other' },
    { taskId: 'other' },
    { description: 'Other notes' },
    { billable: false },
    { tagIds: ['other'] },
    { hourlyRate: { amount: 500, currency: 'USD' } },
    { customFieldValues: [{ customFieldId: 'field', value: { value: 'other' } }] },
  ]
  for (const overrides of variants) {
    const groups = getClockifyCollapseGroups(
      [entry('a'), entry('b'), entry('c', '10:20', 5, overrides), entry('d', '10:21', 5, overrides)],
      defaultClockifyCollapseOptions,
    )
    expect(groups.map(group => group.entries.map(value => value.id))).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ])
  }
})

test('large groups create each replacement with combined metadata before deleting originals in bounded batches', async () => {
  const originals = Array.from({ length: 27 }, (_, index) => entry('entry-' + index, '10:' + (17 + index)))
  const fixture = await server([...originals, entry('next-a', '11:30', 5), entry('next-b', '11:40', 17)])
  const remove = fixture.remove.getMockImplementation()!
  fixture.remove.mockImplementation(async (body, request) => {
    const nextGroup = request.queries['time-entry-ids'].includes('next-a')
    expect(fixture.entries.has(nextGroup ? 'replacement-2' : 'replacement')).toBe(true)
    return remove(body, request)
  })

  await expect(collapseClockifyMonthEntries(scope, 'UTC')).resolves.toEqual({
    createdCount: 2,
    deletedCount: 29,
    refreshFailed: false,
  })
  expect([...fixture.entries.keys()]).toEqual(['replacement', 'replacement-2'])
  expect(fixture.entries.get('replacement-2')).toMatchObject({
    projectId: 'project',
    taskId: 'task',
    billable: true,
    tagIds: ['tag'],
    timeInterval: { start: '2026-11-02T11:30:00.000Z', end: '2026-11-02T11:30:22.000Z' },
  })
  expect((await db.clockifyEntries.toArray()).map(row => row.id).sort()).toEqual(['replacement', 'replacement-2'])
  expect(await db.clockifyCollapses.count()).toBe(0)
})

test('a lost bulk delete response uses resync to recover partial deletions and retries only remaining originals', async () => {
  const fixture = await server()
  fixture.remove.mockImplementationOnce(async () => {
    fixture.entries.delete('a')
    throw new Error('Response lost')
  })
  await expect(collapseClockifyMonthEntries(scope, 'UTC')).rejects.toThrow('Response lost')
  expect((await db.clockifyCollapses.toArray())[0].groups[0].deletedIds).toEqual(['a'])

  const retriedIds: string[] = []
  const remove = fixture.remove.getMockImplementation()!
  fixture.remove.mockImplementationOnce(async (body, request) => {
    retriedIds.push(...request.queries['time-entry-ids'])
    return remove(body, request)
  })
  await expect(collapseClockifyMonthEntries(scope, 'UTC')).resolves.toEqual({
    createdCount: 1,
    deletedCount: 2,
    refreshFailed: false,
  })
  expect(retriedIds).toEqual(['b'])
  expect(fixture.createdCount()).toBe(1)
  expect([...fixture.entries.keys()]).toEqual(['replacement'])
  expect(await db.clockifyCollapses.count()).toBe(0)
})

test('resuming aborts without deleting originals if the saved replacement disappeared or an original was edited', async () => {
  const fixture = await server()
  fixture.remove.mockRejectedValueOnce(new Error('Connection lost'))
  await expect(collapseClockifyMonthEntries(scope, 'UTC')).rejects.toThrow('Connection lost')
  await db.clockifyEntries.delete(['user', 'workspace', 'replacement'])
  await expect(collapseClockifyMonthEntries(scope, 'UTC')).rejects.toThrow('replacement is missing or changed')
  expect([...fixture.entries.keys()].sort()).toEqual(['a', 'b', 'replacement'])

  await db.clockifyCollapses.clear()
  await clockifyEntryCache.clear()
  const edited = await server()
  edited.remove.mockRejectedValueOnce(new Error('Connection lost'))
  await expect(collapseClockifyMonthEntries(scope, 'UTC')).rejects.toThrow('Connection lost')
  await clockifyEntryCache.upsert(entry('a', '10:17', 120), scope)
  await expect(collapseClockifyMonthEntries(scope, 'UTC')).rejects.toThrow('original entries are missing or changed')
  expect([...edited.entries.keys()].sort()).toEqual(['a', 'b', 'replacement'])
})

test('disconnect after creating a replacement stops deletion and prevents an old-account resync', async () => {
  const fixture = await server()
  const create = fixture.create.getMockImplementation()!
  fixture.create.mockImplementationOnce(async (body, request) => {
    const result = await create(body, request)
    await clockifyEntryCache.clear()
    return result
  })
  await expect(collapseClockifyMonthEntries(scope, 'UTC')).rejects.toThrow('account changed')
  expect([...fixture.entries.keys()].sort()).toEqual(['a', 'b', 'replacement'])
  expect(await db.clockifyEntries.count()).toBe(0)
})

test('a lost create response is reconciled before deleting originals without creating a duplicate, including zero-second entries', async () => {
  const fixture = await server([entry('a', '10:17', 0), entry('b', '10:40', 0)])
  const start = '2026-11-02T10:17:00.000Z'
  const create = fixture.create.getMockImplementation()!
  fixture.create.mockImplementationOnce(async (body, request) => {
    await create(body, request)
    throw new Error('Response lost')
  })
  await expect(collapseClockifyMonthEntries(scope, 'UTC')).rejects.toThrow('Response lost')
  expect([...fixture.entries.keys()].sort()).toEqual(['a', 'b', 'replacement'])
  await expect(collapseClockifyMonthEntries(scope, 'UTC')).resolves.toEqual({
    createdCount: 1,
    deletedCount: 2,
    refreshFailed: false,
  })
  expect(fixture.createdCount()).toBe(1)
  expect([...fixture.entries.keys()]).toEqual(['replacement'])
  expect((await db.clockifyEntries.toArray()).map(row => row.entry.timeInterval)).toEqual([{ start, end: start }])
  expect(await db.clockifyCollapses.count()).toBe(0)
})

test('an unconfirmed create is not blindly retried when no replacement can be identified', async () => {
  const fixture = await server()
  fixture.create.mockRejectedValueOnce(new Error('Timed out'))
  await expect(collapseClockifyMonthEntries(scope, 'UTC')).rejects.toThrow('Timed out')
  await expect(collapseClockifyMonthEntries(scope, 'UTC')).rejects.toThrow('could not be confirmed')
  expect(fixture.createdCount()).toBe(0)
  expect([...fixture.entries.keys()].sort()).toEqual(['a', 'b'])
})

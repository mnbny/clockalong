import type { AssignedIssueNode } from '../../../src/services/linear/tickets'

import { PaginationOrderBy } from '@linear/sdk'
import { afterEach, expect, test, vi } from 'vitest'

import { db } from '../../../src/services/db'
import {
  clearSyncedLinearTickets,
  fetchClosedLinearTicketsPage,
  syncLinearTickets,
  withLinearSessionChange,
} from '../../../src/services/linear/sync'
import { createLinearTicketCache, linearTicketCache } from '../../../src/services/linear/ticket-cache'
import * as linearApi from '../../../src/services/linear/tickets'

function ticket(id: string, title = id, stateType = 'unstarted'): AssignedIssueNode {
  return {
    id,
    identifier: `APP-${id}`,
    title,
    url: `https://linear.app/acme/issue/APP-${id}`,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
    state: { id: stateType, name: stateType, type: stateType, position: 1, color: '#fff' },
    assignee: {
      id: 'viewer',
      name: 'Name',
      displayName: 'Display',
      initials: 'D',
      avatarUrl: null,
      avatarBackgroundColor: '#fff',
    },
  }
}
function page(viewerId: string, nodes: AssignedIssueNode[], hasNextPage = false, endCursor: string | null = null) {
  return {
    data: { viewer: { id: viewerId, assignedIssues: { nodes, pageInfo: { hasNextPage, endCursor } } } },
    status: 200,
  } as unknown as Awaited<ReturnType<typeof linearApi.requestAssignedIssuesPage>>
}
async function put(id: string, viewerId = 'viewer', title = id) {
  const cache = createLinearTicketCache(db)
  await cache.replace(viewerId, [ticket(id, title)], cache.beginSync(), 'before')
}
afterEach(async () => {
  vi.restoreAllMocks()
  linearTicketCache.resume()
  await clearSyncedLinearTickets()
})

test('a complete fetch follows every page, deletes missing viewer rows, and leaves other viewers untouched', async () => {
  const log = vi.spyOn(console, 'info').mockImplementation(() => {})
  await put('older')
  await put('other', 'other-viewer')
  const read = vi.spyOn(linearApi, 'requestAssignedIssuesPage').mockImplementation(async input => {
    expect(await db.linearTickets.get(['viewer', 'older'])).toBeDefined()
    expect(await db.linearTickets.get(['viewer', 'first'])).toBeUndefined()
    if (!input.after) return page('viewer', [ticket('first')], true, 'cursor-1')
    if (input.after === 'cursor-1') return page('viewer', [ticket('second')], true, 'cursor-2')
    return page('viewer', [ticket('last')])
  })
  const result = await syncLinearTickets()
  expect(read.mock.calls.map(([input]) => [input.first, input.after, input.orderBy, input.filter])).toEqual([
    [50, null, PaginationOrderBy.CreatedAt, linearApi.linearOpenIssuesFilter],
    [50, 'cursor-1', PaginationOrderBy.CreatedAt, linearApi.linearOpenIssuesFilter],
    [50, 'cursor-2', PaginationOrderBy.CreatedAt, linearApi.linearOpenIssuesFilter],
  ])
  expect(result).toMatchObject({
    viewerId: 'viewer',
    pagesFetched: 3,
    ticketsFetched: 3,
    ticketsStored: 3,
    ticketsDeleted: 1,
  })
  expect(await db.linearTickets.get(['viewer', 'older'])).toBeUndefined()
  expect(await db.linearTickets.get(['other-viewer', 'other'])).toBeDefined()
  expect(await db.linearTickets.get(['viewer', 'first'])).toMatchObject({
    viewerId: 'viewer',
    ticket: {
      identifier: 'APP-first',
      state: { type: 'unstarted', position: 1 },
      assignee: { displayName: 'Display' },
    },
  })
  expect(log).toHaveBeenCalledWith(
    '[linear tickets] sync complete',
    expect.objectContaining({ pagesFetched: 3, ticketsDeleted: 1, ticketsFetched: 3, ticketsStored: 3 }),
  )
})

test('a thrown later page preserves previous rows and deletes nothing', async () => {
  await put('saved')
  vi.spyOn(linearApi, 'requestAssignedIssuesPage')
    .mockResolvedValueOnce(page('viewer', [ticket('first')], true, 'next'))
    .mockRejectedValueOnce(new Error('page failed'))
  await expect(syncLinearTickets()).rejects.toThrow('page failed')
  expect((await db.linearTickets.toArray()).map(row => row.id)).toEqual(['saved'])
})

test('a malformed ticket on a later page prevents all fetched writes and deletes nothing', async () => {
  await put('saved')
  vi.spyOn(linearApi, 'requestAssignedIssuesPage')
    .mockResolvedValueOnce(page('viewer', [ticket('first')], true, 'next'))
    .mockResolvedValueOnce(
      page('viewer', [
        { ...ticket('bad'), state: { ...ticket('bad').state, position: 'bad' } } as unknown as AssignedIssueNode,
      ]),
    )
  await expect(syncLinearTickets()).rejects.toThrow('Invalid Linear')
  expect((await db.linearTickets.toArray()).map(row => row.id)).toEqual(['saved'])
})

test('a valid empty response establishes the viewer, deletes all viewer rows, and bumps revision', async () => {
  await put('saved')
  await put('other', 'other-viewer')
  const before = await db.linearCacheMeta.get('state')
  vi.spyOn(linearApi, 'requestAssignedIssuesPage').mockResolvedValue(page('viewer', []))
  expect(await syncLinearTickets()).toMatchObject({
    viewerId: 'viewer',
    ticketsFetched: 0,
    ticketsStored: 0,
    ticketsDeleted: 1,
  })
  expect(linearTicketCache.getViewer()).toBe('viewer')
  expect(await db.linearTickets.get(['viewer', 'saved'])).toBeUndefined()
  expect(await db.linearTickets.get(['other-viewer', 'other'])).toBeDefined()
  expect((await db.linearCacheMeta.get('state'))?.revision).toBe((before?.revision ?? 0) + 1)
})

test('a different viewer on a later page rejects the entire fetch', async () => {
  await put('saved')
  vi.spyOn(linearApi, 'requestAssignedIssuesPage')
    .mockResolvedValueOnce(page('viewer', [ticket('first')], true, 'next'))
    .mockResolvedValueOnce(page('other-viewer', [ticket('foreign')]))
  await expect(syncLinearTickets()).rejects.toThrow('viewer changed')
  expect((await db.linearTickets.toArray()).map(row => row.id)).toEqual(['saved'])
  expect(linearTicketCache.getViewer()).toBeNull()
})

test('GraphQL data plus errors fails without reconciling', async () => {
  await put('saved')
  const response = {
    ...page('viewer', [ticket('first')]),
    errors: [{ message: 'partial error' }],
  } as unknown as Awaited<ReturnType<typeof linearApi.requestAssignedIssuesPage>>
  vi.spyOn(linearApi, 'requestAssignedIssuesPage').mockResolvedValue(response)
  await expect(syncLinearTickets()).rejects.toThrow('Invalid Linear')
  expect((await db.linearTickets.toArray()).map(row => row.id)).toEqual(['saved'])
})

test('disconnect cleanup prevents an in-flight fetch from restoring rows', async () => {
  await put('saved')
  let release!: (result: Awaited<ReturnType<typeof linearApi.requestAssignedIssuesPage>>) => void
  const read = vi.spyOn(linearApi, 'requestAssignedIssuesPage').mockReturnValue(
    new Promise(resolve => {
      release = resolve
    }),
  )
  const pending = syncLinearTickets()
  await vi.waitFor(() => expect(read).toHaveBeenCalled())
  await clearSyncedLinearTickets()
  release(page('viewer', [ticket('late')]))
  await expect(pending).rejects.toThrow('superseded')
  expect(await db.linearTickets.count()).toBe(0)
  expect(linearTicketCache.getViewer()).toBeNull()
})

test('an older fetch cannot supersede a newer sync', async () => {
  let release!: (result: Awaited<ReturnType<typeof linearApi.requestAssignedIssuesPage>>) => void
  const read = vi
    .spyOn(linearApi, 'requestAssignedIssuesPage')
    .mockReturnValueOnce(
      new Promise(resolve => {
        release = resolve
      }),
    )
    .mockResolvedValueOnce(page('viewer', [ticket('newer')]))
  const older = syncLinearTickets()
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1))
  await syncLinearTickets()
  release(page('viewer', [ticket('older')]))
  await expect(older).rejects.toThrow('superseded')
  expect((await db.linearTickets.toArray()).map(row => row.id)).toEqual(['newer'])
})

test('an offline failure preserves the verified viewer while an unexpected account change hides it', async () => {
  const read = vi
    .spyOn(linearApi, 'requestAssignedIssuesPage')
    .mockResolvedValueOnce(page('viewer', [ticket('saved')]))
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(page('other-viewer', [ticket('foreign')]))
  await syncLinearTickets()
  await expect(syncLinearTickets()).rejects.toThrow('offline')
  expect(linearTicketCache.getViewer()).toBe('viewer')
  await expect(syncLinearTickets()).rejects.toThrow('viewer changed')
  expect(linearTicketCache.getViewer()).toBeNull()
  expect(await db.linearTickets.get(['viewer', 'saved'])).toBeDefined()
  expect(await db.linearTickets.get(['other-viewer', 'foreign'])).toBeUndefined()
  expect(read).toHaveBeenCalledTimes(3)
})

test('a repeated or missing continuation cursor rejects the complete sync', async () => {
  await put('saved')
  const read = vi
    .spyOn(linearApi, 'requestAssignedIssuesPage')
    .mockResolvedValueOnce(page('viewer', [ticket('one')], true, 'next'))
    .mockResolvedValueOnce(page('viewer', [ticket('two')], true, 'next'))
  await expect(syncLinearTickets()).rejects.toThrow('pagination cursor')
  expect((await db.linearTickets.toArray()).map(row => row.id)).toEqual(['saved'])
  read.mockReset().mockResolvedValue(page('viewer', [ticket('one')], true, null))
  await expect(syncLinearTickets()).rejects.toThrow('pagination cursor')
  expect((await db.linearTickets.toArray()).map(row => row.id)).toEqual(['saved'])
})

test('a failed account operation resumes sync without restoring the old viewer or accepting an old response', async () => {
  const errorMessage = 'Account operation cancelled'
  const read = vi.spyOn(linearApi, 'requestAssignedIssuesPage').mockResolvedValueOnce(page('viewer', [ticket('saved')]))
  await syncLinearTickets()
  let release!: (result: Awaited<ReturnType<typeof linearApi.requestAssignedIssuesPage>>) => void
  read.mockReturnValueOnce(
    new Promise(resolve => {
      release = resolve
    }),
  )
  const old = syncLinearTickets()
  const rejection = expect(old).rejects.toThrow('superseded')
  await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2))
  await expect(
    withLinearSessionChange(async () => {
      throw new Error(errorMessage)
    }),
  ).rejects.toThrow(errorMessage)
  expect(linearTicketCache.getViewer()).toBeNull()
  release(page('viewer', [ticket('late')]))
  await rejection
  expect(await db.linearTickets.get(['viewer', 'late'])).toBeUndefined()
  read.mockResolvedValueOnce(page('viewer', [ticket('fresh')]))
  await syncLinearTickets()
  expect(linearTicketCache.getViewer()).toBe('viewer')
  expect(await db.linearTickets.get(['viewer', 'fresh'])).toBeDefined()
})

test('overlapping account operations keep sync suspended until both settle', async () => {
  let release!: () => void
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  const pending = withLinearSessionChange(() => gate)
  await withLinearSessionChange(async () => {})
  expect(() => linearTicketCache.beginSync()).toThrow('account is changing')
  release()
  await pending
  expect(() => linearTicketCache.beginSync()).not.toThrow()
})

test('closed issue fetch queries non-open states live without storing rows in Dexie', async () => {
  const read = vi
    .spyOn(linearApi, 'requestAssignedIssuesPage')
    .mockResolvedValueOnce(page('viewer', [ticket('closed-1', 'Done', 'completed')], true, 'cursor-1'))
    .mockResolvedValueOnce(page('other-viewer', [ticket('foreign', 'Done', 'completed')]))
  const result = await fetchClosedLinearTicketsPage({ after: null, viewerId: 'viewer' })
  expect(read).toHaveBeenCalledWith({
    after: null,
    filter: linearApi.linearClosedIssuesFilter,
    first: linearApi.linearClosedIssuesPageSize,
    orderBy: PaginationOrderBy.UpdatedAt,
  })
  expect(result).toMatchObject({
    nodes: [expect.objectContaining({ id: 'closed-1', title: 'Done' })],
    pageInfo: { endCursor: 'cursor-1', hasNextPage: true },
    viewerId: 'viewer',
  })
  expect(await db.linearTickets.count()).toBe(0)
  await expect(fetchClosedLinearTicketsPage({ after: 'cursor-1', viewerId: 'viewer' })).rejects.toThrow(
    'viewer changed',
  )
})

import type { AssignedIssueNode } from '../../../src/services/linear/tickets'

import { afterEach, expect, test, vi } from 'vitest'

import { db } from '../../../src/services/db'
import { clearSyncedLinearTickets, syncLinearTickets } from '../../../src/services/linear/sync'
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
  vi.spyOn(console, 'info').mockImplementation(() => {})
  await put('older')
  await put('other', 'other-viewer')
  vi.spyOn(linearApi, 'requestAssignedIssuesPage').mockImplementation(async input => {
    expect(await db.linearTickets.get(['viewer', 'older'])).toBeDefined()
    expect(await db.linearTickets.get(['viewer', 'first'])).toBeUndefined()
    if (!input.after) return page('viewer', [ticket('first')], true, 'cursor-1')
    if (input.after === 'cursor-1') return page('viewer', [ticket('second')], true, 'cursor-2')
    return page('viewer', [ticket('last')])
  })
  const result = await syncLinearTickets()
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
  let started = false
  vi.spyOn(linearApi, 'requestAssignedIssuesPage').mockImplementation(() => {
    started = true
    return new Promise(resolve => {
      release = resolve
    })
  })
  const pending = syncLinearTickets()
  await vi.waitFor(() => expect(started).toBe(true))
  await clearSyncedLinearTickets()
  release(page('viewer', [ticket('late')]))
  await expect(pending).rejects.toThrow('superseded')
  expect(await db.linearTickets.count()).toBe(0)
  expect(linearTicketCache.getViewer()).toBeNull()
})

test('an offline failure preserves the verified viewer while an unexpected account change hides it', async () => {
  vi.spyOn(linearApi, 'requestAssignedIssuesPage')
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
})

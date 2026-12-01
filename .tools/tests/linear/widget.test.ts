// @vitest-environment happy-dom
import type * as LinearSync from '../../../src/services/linear/sync'
import type { AssignedIssueNode } from '../../../src/services/linear/tickets'
import type { Root } from 'react-dom/client'

import { PaginationOrderBy } from '@linear/sdk'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, createElement, Profiler, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'

import { LinearWidget } from '../../../src/components/LinearWidget'
import { cacheClockifyEntryResult, clearSyncedClockifyTimeEntries } from '../../../src/services/clockify/sync'
import { db } from '../../../src/services/db'
import { clearSyncedLinearTickets } from '../../../src/services/linear/sync'
import { createLinearTicketCache, linearTicketCache } from '../../../src/services/linear/ticket-cache'
import * as linearApi from '../../../src/services/linear/tickets'

let currentViewerId: string | null = 'viewer'

vi.mock('../../../src/hooks/useAppAuth', () => ({
  useAppAuth: () => ({ loading: false, value: { linearAuthenticated: true } }),
}))
vi.mock('../../../src/hooks/useClockifyTimerProject', () => ({ useClockifyTimerProject: () => null }))
vi.mock('../../../src/services/linear/sync', async original => ({
  ...(await original<typeof LinearSync>()),
  useLinearSync: () => ({
    viewerId: currentViewerId,
    syncNow: vi.fn(),
    queries: {
      syncQuery: {
        isSuccess: true,
        isLoading: false,
        isError: false,
      },
    },
  }),
}))
vi.mock('../../../src/services/clockify/client', () => ({
  clockify: {
    getLoggedUser: async () => ({ id: 'user', activeWorkspace: 'workspace' }),
    getWorkspacesOfUser: async () => [{ id: 'workspace' }],
    getTimeEntries: async () => [],
  },
}))
vi.mock('../../../src/services/storage/useStorage', () => ({
  useStorage: (key: string) => {
    const defaults: Record<string, unknown> = {
      linearTicketSortOrder: 'custom',
      clockifyBillable: true,
    }
    const [value, setValue] = useState(defaults[key])
    return [value, async (next: unknown) => setValue(next), async () => {}]
  },
}))

const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
let root: Root | undefined
let container: HTMLDivElement | undefined
let rowCommits: number[] = []
function ticket(id: string, title: string, type: string, day: number): AssignedIssueNode {
  const date = `2026-01-0${day}T00:00:00Z`
  return {
    id,
    identifier: `APP-${id}`,
    title,
    url: `https://linear.app/acme/issue/APP-${id}`,
    createdAt: date,
    updatedAt: date,
    assignee: null,
    state: { id: type, type, name: type, position: 1, color: '#fff' },
  }
}
function closedPage(
  viewerId: string,
  nodes: AssignedIssueNode[],
  hasNextPage = false,
  endCursor: string | null = null,
) {
  return {
    data: { viewer: { id: viewerId, assignedIssues: { nodes, pageInfo: { hasNextPage, endCursor } } } },
    status: 200,
  } as unknown as Awaited<ReturnType<typeof linearApi.requestAssignedIssuesPage>>
}
afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  currentViewerId = 'viewer'
  client.clear()
  rowCommits = []
  vi.restoreAllMocks()
  await clearSyncedLinearTickets()
  await clearSyncedClockifyTimeEntries()
})

test('widget displays current viewer open tickets without pagination and updates live', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  const tickets = Array.from({ length: 56 }, (_, index) =>
    ticket(
      String(index).padStart(2, '0'),
      index === 0 ? 'Zulu' : index === 1 ? 'Alpha' : `Title ${String(index).padStart(2, '0')}`,
      'started',
      1,
    ),
  )
  await linearTicketCache.replace('viewer', tickets, linearTicketCache.beginSync(), 'now')
  const other = createLinearTicketCache(db)
  await other.replace('other-viewer', [ticket('foreign', 'Foreign', 'started', 1)], other.beginSync(), 'now')
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () =>
    root?.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          Profiler,
          { id: 'linear', onRender: () => rowCommits.push(container!.querySelectorAll('tbody tr').length) },
          createElement(LinearWidget),
        ),
      ),
    ),
  )
  const button = (name: string) =>
    [...container!.querySelectorAll('button')].find(item => item.textContent?.trim() === name)
  const rowCount = () => container!.querySelectorAll('tbody tr').length
  await vi.waitFor(() => expect(rowCount()).toBe(56))
  expect(container!.querySelector('tbody')!.textContent).not.toContain('Foreign')
  expect(button('Next')).toBeUndefined()
  expect(button('Previous')).toBeUndefined()
  rowCommits = []
  const select = container!.querySelector<HTMLSelectElement>('select[aria-label="Ticket sort order"]')!
  await act(async () => {
    select.value = 'alphabetical'
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
  await vi.waitFor(() => expect(container!.querySelector('tbody tr')!.textContent).toContain('Alpha'))
  await act(async () =>
    linearTicketCache.replace(
      'viewer',
      [{ ...tickets[0], title: 'Updated live' }, ...tickets.slice(1)],
      linearTicketCache.beginSync(),
      'later',
    ),
  )
  await vi.waitFor(() => expect(container!.textContent).toContain('Updated live'))
  expect(rowCount()).toBe(56)
  expect(rowCommits.every(count => count > 0)).toBe(true)
})

test('Show Closed fetches read-only closed issues live with Clockify totals, pagination, and retry', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  await linearTicketCache.replace(
    'viewer',
    [ticket('1', 'Open task', 'started', 1)],
    linearTicketCache.beginSync(),
    'now',
  )
  await cacheClockifyEntryResult({
    id: 'entry-closed-1',
    userId: 'user',
    workspaceId: 'workspace',
    description: 'ref:linear:acme:APP-c1',
    timeInterval: { start: '2026-01-02T10:00:00Z', end: '2026-01-02T11:30:00Z' },
  })
  const read = vi
    .spyOn(linearApi, 'requestAssignedIssuesPage')
    .mockResolvedValueOnce(closedPage('viewer', [ticket('c1', 'Closed One', 'completed', 2)], true, 'cursor-1'))
    .mockRejectedValueOnce(new Error('Closed page failed'))
    .mockResolvedValueOnce(closedPage('viewer', [ticket('c2', 'Closed Two', 'canceled', 3)], false, null))
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  const renderWidget = () =>
    act(async () => root?.render(createElement(QueryClientProvider, { client }, createElement(LinearWidget))))
  await renderWidget()
  const tableText = () => container!.querySelector('tbody')!.textContent ?? ''
  const button = (name: string) =>
    [...container!.querySelectorAll('button')].find(item => item.textContent?.trim() === name)
  const showClosedToggle = () =>
    container!.querySelector<HTMLInputElement>('input[aria-label="Show Closed Linear tickets"]')!
  await vi.waitFor(() => expect(tableText()).toContain('Open task'))
  expect(container!.querySelector('[data-time-tracking-action="APP-1"]')).not.toBeNull()
  expect(read).not.toHaveBeenCalled()

  await act(async () => showClosedToggle().click())
  await vi.waitFor(() => expect(tableText()).toContain('Closed One'))
  expect(tableText()).not.toContain('Open task')
  expect(container!.querySelector('select[aria-label="Ticket sort order"]')).toBeNull()
  expect(container!.querySelector('[data-time-tracking-action]')).toBeNull()
  expect(container!.querySelector('a[aria-label="Open APP-c1 in Linear"]')).not.toBeNull()
  await vi.waitFor(() => expect(tableText()).toContain('1h 30m'))
  expect(await db.linearTickets.get(['viewer', 'c1'])).toBeUndefined()
  expect(read).toHaveBeenCalledWith({
    after: null,
    filter: linearApi.linearClosedIssuesFilter,
    first: linearApi.linearClosedIssuesPageSize,
    orderBy: PaginationOrderBy.UpdatedAt,
  })
  expect(button('Previous')?.disabled).toBe(true)
  expect(button('Next')?.disabled).toBe(false)

  await act(async () => button('Next')!.click())
  await vi.waitFor(() => expect(container!.textContent).toContain('Closed page failed'))
  expect(tableText()).toContain('Closed One')

  await act(async () => button('Retry')!.click())
  await vi.waitFor(() => expect(tableText()).toContain('Closed Two'))
  expect(button('Previous')?.disabled).toBe(false)
  expect(button('Next')?.disabled).toBe(true)
  expect(read).toHaveBeenCalledTimes(3)

  await act(async () => button('Previous')!.click())
  await vi.waitFor(() => expect(tableText()).toContain('Closed One'))
  expect(read).toHaveBeenCalledTimes(3)

  await act(async () => button('Next')!.click())
  await vi.waitFor(() => expect(tableText()).toContain('Closed Two'))
  expect(read).toHaveBeenCalledTimes(3)

  await act(async () => showClosedToggle().click())
  await vi.waitFor(() => expect(tableText()).toContain('Open task'))
  expect(container!.querySelector('select[aria-label="Ticket sort order"]')).not.toBeNull()

  await act(async () => showClosedToggle().click())
  await vi.waitFor(() => expect(tableText()).toContain('Closed One'))

  await act(async () => button('Next')!.click())
  await vi.waitFor(() => expect(tableText()).toContain('Closed Two'))

  read.mockResolvedValueOnce(closedPage('viewer-2', [ticket('v2-c1', 'Other Account Closed', 'completed', 4)]))
  currentViewerId = 'viewer-2'
  await renderWidget()
  await vi.waitFor(() => expect(tableText()).toContain('Other Account Closed'))
  expect(tableText()).not.toContain('Closed Two')
  expect(read).toHaveBeenLastCalledWith({
    after: null,
    filter: linearApi.linearClosedIssuesFilter,
    first: linearApi.linearClosedIssuesPageSize,
    orderBy: PaginationOrderBy.UpdatedAt,
  })
})

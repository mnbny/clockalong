import type { SyncedGithubWorkItem } from '../../../src/services/github/sync'

import { QueryObserver } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'

import { queryClient, queryKeys } from '../../../src/lib/query-client'
import { queryClockifySummaries } from '../../../src/services/clockify/entry-queries'
import { db } from '../../../src/services/db'
import { githubWorkItemCache } from '../../../src/services/github/work-item-cache'
import {
  getGithubWorkItemInternalRef,
  resolveGithubClockifyEntryOwners,
} from '../../../src/services/github/work-item-summaries'
import { clearSyncedLinearTickets } from '../../../src/services/linear/sync'
import { linearTicketCache } from '../../../src/services/linear/ticket-cache'
import { publishMcpSnapshot } from '../../../src/services/mcp/refresh'
import { listMcpWork } from '../../../src/services/mcp/work-list'
import { storage } from '../../../src/services/storage/config'
import { mcp } from '../../../src/services/tauri/mcp-client'

const scope = { repositories: ['owner/repo'] }
const viewer = { avatarUrl: null, id: 1, login: 'viewer' }
const repo = {
  fullName: 'owner/repo',
  id: 1,
  name: 'repo',
  owner: 'owner',
  private: false,
  url: 'https://github.com/owner/repo',
}

function pullRequest(index: number, overrides: Partial<SyncedGithubWorkItem> = {}): SyncedGithubWorkItem {
  return {
    id: `owner/repo:pullRequest:${index}`,
    type: 'pullRequest',
    number: index,
    title: index === 1 ? 'deep needle' : `pull request ${index}`,
    url: `https://github.com/owner/repo/pull/${index}`,
    repositoryFullName: 'owner/repo',
    repositoryOwner: 'owner',
    repositoryUrl: 'https://github.com/owner/repo',
    author: null,
    authorAvatarUrl: null,
    baseBranch: 'main',
    headBranch: `feat-${index}`,
    state: index === 2 ? 'closed' : 'open',
    updatedAt: '2026-01-01',
    syncedAt: '2026-01-01',
    item: { labels: [] },
    ...overrides,
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  queryClient.clear()
  await githubWorkItemCache.clear()
  await clearSyncedLinearTickets()
})

test('list searches beyond the output limit, excludes closed items, respects scope and combines sources in order', async () => {
  vi.spyOn(storage, 'get').mockImplementation(async key =>
    key === 'githubSelectedRepositories' ? [repo] : storage.config[key].default,
  )
  await githubWorkItemCache.replace(
    Array.from({ length: 250 }, (_, i) => pullRequest(i + 1)),
    githubWorkItemCache.beginSync(scope.repositories),
    scope,
    viewer,
  )
  const observer = new QueryObserver(queryClient, {
    queryKey: queryKeys.linear.ticketSync,
    initialData: { viewerId: 'viewer' },
    staleTime: Infinity,
    queryFn: async () => ({ viewerId: 'viewer' }),
  })
  onTestFinished(observer.subscribe(() => {}))
  await linearTicketCache.replace(
    'viewer',
    [
      {
        id: 'linear',
        identifier: 'LIN-1',
        title: 'linear',
        url: 'https://linear.app/team/issue/LIN-1',
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
        assignee: null,
        state: { id: 'open', name: 'open', type: 'unstarted', position: 0, color: '#fff' },
      },
    ],
    linearTicketCache.beginSync(),
    '',
  )
  vi.spyOn(mcp, 'publishSnapshot').mockResolvedValue()
  const input = {
    githubConnected: true,
    linearConnected: true,
    quickTimersEnabled: true,
    quickTimers: [{ id: 'quick', name: 'quick', icon: '', descriptionTemplate: 'quick' }],
  }
  const snapshot = await publishMcpSnapshot(input)
  const args = {
    capturedAt: snapshot.capturedAt,
    source: null,
    query: null,
    limit: 2,
  }
  const mixed = await listMcpWork(args, input, Date.now() + 5000)
  expect(mixed.rows.map(row => row.source)).toEqual(['linear', 'github'])
  expect(mixed.truncated).toBe(true)
  expect(mixed.rows.every(row => !('isClosed' in row))).toBe(true)
  const match = await listMcpWork({ ...args, source: 'github', query: 'NEEDLE', limit: 1 }, input, Date.now() + 5000)
  expect(match.rows.map(row => row.id)).toEqual(['owner/repo:pullRequest:1'])
  expect(match.truncated).toBe(false)
  const closedSearch = await listMcpWork(
    { ...args, source: 'github', query: 'pull request 2', limit: 200 },
    input,
    Date.now() + 5000,
  )
  expect(closedSearch.rows.some(row => row.id === 'owner/repo:pullRequest:2')).toBe(false)
  const controller = new AbortController()
  controller.abort()
  await expect(listMcpWork(args, input, Date.now() + 5000, controller.signal)).rejects.toThrow('cancelled')
  await expect(listMcpWork(args, input, Date.now() - 1)).rejects.toThrow('timed out')
})

test('GitHub multi-ref attribution keeps closed evicted PR #1 time off open PR #2 while skipping invalid or out-of-scope first refs', async () => {
  const { cacheClockifyEntryResult, clearSyncedClockifyTimeEntries } =
    await import('../../../src/services/clockify/sync')
  vi.spyOn(storage, 'get').mockImplementation(async key =>
    key === 'githubSelectedRepositories' ? [repo] : storage.config[key].default,
  )
  vi.spyOn(mcp, 'publishSnapshot').mockResolvedValue()
  queryClient.setQueryData(queryKeys.clockify.loggedUser, { id: 'user', activeWorkspace: 'workspace' })
  queryClient.setQueryData(queryKeys.clockify.workspaces, [{ id: 'workspace' }])

  // PR #1 closed and was evicted from Dexie; only open PR #2 remains cached.
  const closedPr1 = pullRequest(1, { state: 'closed', title: 'Closed PR 1' })
  const openPr2 = pullRequest(2, { state: 'open', title: 'Open PR 2' })
  await githubWorkItemCache.replace([openPr2], githubWorkItemCache.beginSync(scope.repositories), scope, viewer)

  // Two valid in-scope PR refs: closed PR #1 followed by open PR #2 -> PR #1 keeps the entry.
  await cacheClockifyEntryResult({
    id: 'time',
    userId: 'user',
    workspaceId: 'workspace',
    description: 'ref:github:owner/repo:pr:1 ref:github:owner/repo:pr:2',
    timeInterval: { start: '2026-01-01T10:00:00Z', end: '2026-01-01T11:00:00Z' },
  })
  // Invalid legacy issue ref, invalid PR #0, and out-of-scope repo PR #3 before open PR #2 -> falls through to PR #2.
  await cacheClockifyEntryResult({
    id: 'invalid-and-out-of-scope-first',
    userId: 'user',
    workspaceId: 'workspace',
    description:
      'ref:github:owner/repo:issue:999 ref:github:owner/repo:pr:0 ref:github:other/repo:pr:3 ref:github:owner/repo:pr:2',
    timeInterval: { start: '2026-01-01T11:00:00Z', end: '2026-01-01T11:10:00Z' },
  })

  const input = { clockifyConnected: true, githubConnected: true }
  try {
    const snapshot = await publishMcpSnapshot(input)
    const args = {
      capturedAt: snapshot.capturedAt,
      source: 'github' as const,
      query: null,
      limit: 10,
    }
    const openList = await listMcpWork(args, input, Date.now() + 5000)
    expect(openList.rows).toHaveLength(1)
    expect(openList.rows[0]).toMatchObject({ id: openPr2.id, totalTrackedSeconds: 600 })

    const filtered = await listMcpWork({ ...args, query: 'Open PR 2', limit: 1 }, input, Date.now() + 5000)
    expect(filtered.rows).toHaveLength(1)
    expect(filtered.rows[0]).toMatchObject({ id: openPr2.id, totalTrackedSeconds: 600 })

    // Live Show Closed summary resolution still attributes the 3600s entry to unstored closed PR #1.
    const closedSummaries = await queryClockifySummaries(
      db,
      { userId: 'user', workspaceId: 'workspace' },
      [closedPr1],
      item => item.id,
      getGithubWorkItemInternalRef,
      [],
      new Date(),
      Infinity,
      undefined,
      async entries => resolveGithubClockifyEntryOwners(entries, scope),
    )
    expect(closedSummaries[closedPr1.id]?.totalTrackedSeconds).toBe(3600)
  } finally {
    await clearSyncedClockifyTimeEntries()
  }
})

test('concurrent GitHub reconciliation invalidates stale capture revision and retries cleanly', async () => {
  vi.spyOn(storage, 'get').mockImplementation(async key =>
    key === 'githubSelectedRepositories' ? [repo] : storage.config[key].default,
  )
  vi.spyOn(mcp, 'publishSnapshot').mockResolvedValue()
  const pr1 = pullRequest(1, { state: 'open', title: 'PR 1' })
  const pr2 = pullRequest(2, { state: 'open', title: 'PR 2' })
  await githubWorkItemCache.replace([pr1, pr2], githubWorkItemCache.beginSync(scope.repositories), scope, viewer)

  const input = { githubConnected: true }
  const snapshot = await publishMcpSnapshot(input)
  // Concurrent reconciliation removes merged PR #1 and bumps GitHub revision.
  await githubWorkItemCache.replace([pr2], githubWorkItemCache.beginSync(scope.repositories), scope, viewer)

  const list = await listMcpWork(
    { capturedAt: snapshot.capturedAt, source: 'github', query: null, limit: 10 },
    input,
    Date.now() + 5000,
  )
  expect(list.capturedAt).not.toBe(snapshot.capturedAt)
  expect(list.rows.map(row => row.id)).toEqual([pr2.id])
})

test('Linear-only cached list works without GitHub and attributes time before list filtering', async () => {
  const { cacheClockifyEntryResult, clearSyncedClockifyTimeEntries } =
    await import('../../../src/services/clockify/sync')
  const ticket = (id: string) => ({
    id,
    identifier: `LIN-${id}`,
    title: `Ticket ${id}`,
    url: `https://linear.app/team/issue/LIN-${id}`,
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
    assignee: null,
    state: { id: 'open', name: 'Open', type: 'unstarted', position: 0, color: '#fff' },
  })
  await linearTicketCache.replace('viewer', [ticket('1'), ticket('2')], linearTicketCache.beginSync(), 'now')
  queryClient.setQueryData(queryKeys.clockify.loggedUser, { id: 'user', activeWorkspace: 'workspace' })
  queryClient.setQueryData(queryKeys.clockify.workspaces, [{ id: 'workspace' }])
  await cacheClockifyEntryResult({
    id: 'entry',
    userId: 'user',
    workspaceId: 'workspace',
    description: 'ref:linear:team:LIN-1 ref:linear:team:LIN-2',
    timeInterval: { start: '2026-01-01T10:00:00Z', end: '2026-01-01T11:00:00Z' },
  })
  vi.spyOn(mcp, 'publishSnapshot').mockResolvedValue()
  const input = { linearConnected: true, githubConnected: false, clockifyConnected: true }
  try {
    const snapshot = await publishMcpSnapshot(input)
    const args = {
      capturedAt: snapshot.capturedAt,
      source: 'linear' as const,
      query: null,
      limit: 10,
    }
    const all = await listMcpWork(args, input, Date.now() + 5000)
    expect(all.rows.find(row => row.id === '1')?.totalTrackedSeconds).toBe(3600)
    const filtered = await listMcpWork({ ...args, query: 'Ticket 2', limit: 1 }, input, Date.now() + 5000)
    expect(filtered.rows).toHaveLength(1)
    expect(filtered.rows[0].totalTrackedSeconds ?? 0).toBe(0)
  } finally {
    await clearSyncedClockifyTimeEntries()
  }
})

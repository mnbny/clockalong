import type { AssignedIssueNode } from '../../../src/services/linear/tickets'

import { AxiosError, AxiosHeaders } from 'axios'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { queryClient, queryKeys } from '../../../src/lib/query-client'
import * as clockifyAuth from '../../../src/services/clockify/auth'
import * as clockifyClient from '../../../src/services/clockify/client'
import { clockify } from '../../../src/services/clockify/client'
import { clearSyncedClockifyTimeEntries } from '../../../src/services/clockify/sync'
import { db } from '../../../src/services/db'
import { githubWorkItemCache } from '../../../src/services/github/work-item-cache'
import { clearSyncedLinearTickets } from '../../../src/services/linear/sync'
import { createLinearTicketCache, linearTicketCache } from '../../../src/services/linear/ticket-cache'
import { executeMcpCommand, type ExecuteMcpCommandContext } from '../../../src/services/mcp/commands'
import { storage } from '../../../src/services/storage/config'

const context = {
  clockifyConnected: true,
  githubConnected: true,
  githubViewerId: 1,
  linearConnected: false,
  clockifyTimerProject: {
    projectId: 'project',
    projectName: 'Project',
    workspaceId: 'workspace',
    workspaceName: 'Workspace',
  },
  linearViewerId: null,
  runningEntry: { id: 'running-entry', timeInterval: { start: '2026-10-12T20:00:00Z' } },
} satisfies ExecuteMcpCommandContext

function linearTicket(id: string): AssignedIssueNode {
  const date = '2026-01-01T10:00:00Z'
  return {
    id,
    identifier: `APP-${id}`,
    title: `Ticket ${id}`,
    url: `https://linear.app/acme/issue/APP-${id}`,
    createdAt: date,
    updatedAt: date,
    assignee: null,
    state: { id: 's', name: 'Todo', type: 'unstarted', position: 1, color: '#fff' },
  }
}

beforeEach(() => {
  vi.spyOn(clockifyAuth, 'getTauriClockifyApiKey').mockResolvedValue({ apiKey: 'test-key' })
  vi.spyOn(clockifyClient, 'createClockifyClient').mockReturnValue(clockify)
  vi.spyOn(clockify, 'getTimeEntries').mockResolvedValue([])
})

afterEach(async () => {
  vi.restoreAllMocks()
  queryClient.clear()
  await db.trackedTimers.clear()
  await clearSyncedClockifyTimeEntries()
  await clearSyncedLinearTickets()
})

test('GitHub commands require reconciled open in-scope PRs and reject closed, legacy, or stale cached rows', async () => {
  queryClient.setQueryData(queryKeys.clockify.loggedUser, { id: 'user' })
  const viewer = { avatarUrl: null, id: 1, login: 'viewer' }
  const openPr = {
    id: 'owner/repo:pullRequest:7',
    type: 'pullRequest' as const,
    number: 7,
    title: 'Fix PR',
    url: 'https://github.com/owner/repo/pull/7',
    repositoryFullName: 'owner/repo',
    repositoryOwner: 'owner',
    repositoryUrl: 'https://github.com/owner/repo',
    author: null,
    authorAvatarUrl: null,
    baseBranch: 'main',
    headBranch: 'fix-pr',
    state: 'open',
    updatedAt: '2026-01-01',
    syncedAt: '2026-01-01',
    item: { labels: [] },
  }
  const closedPr = {
    ...openPr,
    id: 'owner/repo:pullRequest:8',
    number: 8,
    state: 'closed',
    title: 'Closed PR',
  }
  const repo = {
    fullName: 'owner/repo',
    id: 1,
    name: 'repo',
    owner: 'owner',
    private: false,
    url: 'https://github.com/owner/repo',
  }
  vi.spyOn(storage, 'get').mockImplementation(async key =>
    key === 'githubSelectedRepositories' ? [repo] : storage.config[key].default,
  )
  vi.spyOn(queryClient, 'invalidateQueries').mockImplementation(async () => {})
  vi.spyOn(clockify, 'createTimeEntry').mockImplementation(async body => ({
    id: 'new-entry',
    billable: body.billable,
    description: body.description,
    timeInterval: { start: body.start, end: body.end },
  }))
  try {
    await db.githubWorkItems.put(openPr)
    const preReconcile = await executeMcpCommand(
      { tool: 'start_timer', requestId: 'stale', arguments: { source: 'github', id: openPr.id } },
      context,
    )
    expect(preReconcile).toMatchObject({ ok: false, error: { code: 'unknown_target' } })
    expect(await db.trackedTimers.count()).toBe(0)

    await githubWorkItemCache.replace(
      [openPr, closedPr],
      githubWorkItemCache.beginSync(['owner/repo']),
      { repositories: ['owner/repo'] },
      viewer,
    )
    await db.githubWorkItems.put({
      ...openPr,
      id: 'owner/repo:issue:9',
      type: 'issue' as unknown as 'pullRequest',
    })

    for (const command of [
      { tool: 'start_timer' as const, requestId: 'missing', arguments: { source: 'github' as const, id: 'missing' } },
      {
        tool: 'start_timer' as const,
        requestId: 'closed-start',
        arguments: { source: 'github' as const, id: closedPr.id },
      },
      {
        tool: 'add_time_entry' as const,
        requestId: 'closed-add',
        arguments: { source: 'github' as const, id: closedPr.id, durationMinutes: 15 },
      },
      {
        tool: 'start_timer' as const,
        requestId: 'legacy-issue',
        arguments: { source: 'github' as const, id: 'owner/repo:issue:9' },
      },
    ]) {
      expect(await executeMcpCommand(command, context)).toMatchObject({
        ok: false,
        error: { code: 'unknown_target' },
      })
    }

    vi.mocked(storage.get)
      .mockImplementationOnce(async () => true)
      .mockImplementationOnce(async () => [])
    const excluded = await executeMcpCommand(
      { tool: 'start_timer', requestId: 'excluded', arguments: { source: 'github', id: openPr.id } },
      context,
    )
    expect(excluded).toMatchObject({ ok: false, error: { code: 'unknown_target' } })
    expect(await db.trackedTimers.count()).toBe(0)

    const found = await executeMcpCommand(
      { tool: 'start_timer', requestId: 'found', arguments: { source: 'github', id: openPr.id } },
      context,
    )
    expect(found).toMatchObject({
      ok: true,
      result: { description: expect.stringContaining('ref:github:owner/repo:pr:7') },
    })
    expect(await db.trackedTimers.count()).toBe(1)
  } finally {
    await githubWorkItemCache.clear()
  }
})

test('Linear timer commands resolve only IDs owned by the current viewer', async () => {
  queryClient.setQueryData(queryKeys.clockify.loggedUser, { id: 'user' })
  await linearTicketCache.replace('viewer', [linearTicket('1')], linearTicketCache.beginSync(), 'now')
  const other = createLinearTicketCache(db)
  await other.replace('other', [linearTicket('2')], other.beginSync(), 'now')
  vi.spyOn(storage, 'get').mockImplementation(async key => storage.config[key].default)
  vi.spyOn(queryClient, 'invalidateQueries').mockResolvedValue()
  vi.spyOn(clockify, 'createTimeEntry').mockImplementation(async body => ({
    id: 'clockify',
    description: body.description,
    timeInterval: { start: '2026-01-01T10:00:00Z' },
  }))
  const linearContext: ExecuteMcpCommandContext = {
    ...context,
    githubConnected: false,
    linearConnected: true,
    linearViewerId: 'viewer',
    runningEntry: null,
  }
  const command = (id: string) => ({
    tool: 'start_timer' as const,
    requestId: 'request',
    arguments: { source: 'linear' as const, id },
  })
  expect(await executeMcpCommand(command('missing'), linearContext)).toMatchObject({
    ok: false,
    error: { code: 'unknown_target' },
  })
  expect(await executeMcpCommand(command('2'), linearContext)).toMatchObject({
    ok: false,
    error: { code: 'unknown_target' },
  })
  expect(await db.trackedTimers.count()).toBe(0)
  expect(await executeMcpCommand(command('1'), linearContext)).toMatchObject({
    ok: true,
    result: { description: expect.stringContaining('ref:linear:acme:APP-1') },
  })
  expect(await db.trackedTimers.count()).toBe(1)
})

test('stop_timer recovers without the original timerId and never guesses between running timers', async () => {
  await seedRealTimer()
  queryClient.setQueryData(queryKeys.clockify.workspaces, [{ id: 'workspace' }])
  vi.spyOn(queryClient, 'invalidateQueries').mockImplementation(async () => {})
  vi.spyOn(storage, 'set').mockImplementation(async () => {})
  const stopped = new Set<string>()
  const remote = (id: string) => ({
    id,
    userId: 'user',
    workspaceId: 'workspace',
    description: id,
    timeInterval: { start: '2026-01-01T10:00:00Z' },
  })
  vi.mocked(clockify.getTimeEntry).mockImplementation(async ({ params }) => {
    if (params.id === 'missing') throw new AxiosError('Not found', '404', undefined, undefined, notFound)
    return remote(params.id)
  })
  const update = vi.spyOn(clockify, 'updateTimeEntry').mockImplementation(async (body, { params }) => {
    stopped.add(params.id)
    return { ...remote(params.id), timeInterval: { start: body.start, end: body.end } }
  })
  vi.mocked(clockify.getTimeEntries).mockImplementation(async () => (stopped.has('manual') ? [] : [remote('manual')]))
  const stop = (arguments_: Record<string, string>) =>
    executeMcpCommand({ tool: 'stop_timer', requestId: 'stop', arguments: arguments_ }, context)

  expect(await stop({})).toMatchObject({
    ok: false,
    error: { message: expect.stringMatching(/Several timers.*"timerId":"tracked".*"entryId":"manual"/) },
  })
  expect(stopped.size).toBe(0)
  expect(await stop({ entryId: 'manual' })).toMatchObject({ ok: true, result: { timerId: null, entryId: 'manual' } })
  expect(await stop({})).toMatchObject({ ok: true, result: { timerId: 'tracked', entryId: 'timer' } })
  expect(await stop({})).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('No timer is running') },
  })
  update.mockRejectedValueOnce(new AxiosError('Rejected', '400', undefined, undefined, { ...notFound, status: 400 }))
  expect(await stop({ entryId: 'other' })).toMatchObject({ ok: false, error: { message: 'Rejected' } })
  expect(await stop({ timerId: 'missing' })).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('get_tracking_status') },
  })
  await seedRealTimer()
  expect(await stop({ timerId: 'timer' })).toMatchObject({ ok: true, result: { timerId: 'tracked', entryId: 'timer' } })
  await seedRealTimer()
  expect(await stop({ timerId: 'tracked', entryId: 'manual' })).toMatchObject({
    ok: false,
    error: { message: expect.stringContaining('different timers') },
  })
  expect(await stop({ timerId: 'tracked', entryId: 'timer' })).toMatchObject({
    ok: true,
    result: { timerId: 'tracked' },
  })
})

test('a timer response received after disconnect cannot repopulate the local cache', async () => {
  await seedRealTimer()
  vi.spyOn(queryClient, 'invalidateQueries').mockImplementation(async () => {})
  vi.spyOn(storage, 'set').mockImplementation(async () => {})
  let finish!: (value: { timeInterval: { end: string } }) => void
  let started = false
  vi.spyOn(clockify, 'updateTimeEntry').mockImplementation(() => {
    started = true
    return new Promise(resolve => {
      finish = resolve
    })
  })
  const pending = executeMcpCommand(
    { tool: 'stop_timer', requestId: 'late-stop', arguments: { timerId: 'tracked' } },
    {
      ...context,
      runningEntry: {
        id: 'timer',
        userId: 'user',
        workspaceId: 'workspace',
        timeInterval: { start: '2026-01-01T10:00:00Z' },
      },
    },
  )
  await vi.waitFor(() => expect(started).toBe(true))
  await clearSyncedClockifyTimeEntries()
  finish({ timeInterval: { end: '2026-01-01T11:00:00Z' } })
  expect((await pending).ok).toBe(true)
  expect(await db.clockifyEntries.count()).toBe(0)
})

const notFound = { status: 404, data: {}, statusText: '', headers: {}, config: { headers: new AxiosHeaders() } }

async function seedRealTimer() {
  queryClient.setQueryData(queryKeys.clockify.loggedUser, { id: 'user' })
  const entry = {
    id: 'timer',
    userId: 'user',
    workspaceId: 'workspace',
    description: 'Tracked',
    timeInterval: { start: '2026-01-01T10:00:00Z' },
  }
  vi.spyOn(clockify, 'getTimeEntry').mockResolvedValue(entry)
  await db.trackedTimers.put({
    timerId: 'tracked',
    userId: 'user',
    workspaceId: 'workspace',
    projectName: 'Project',
    callerId: null,
    source: 'quick_timer',
    sourceId: 'preset',
    mode: 'clockify',
    body: { start: entry.timeInterval.start, description: 'Tracked' },
    entryId: 'timer',
    startedAt: entry.timeInterval.start,
    endedAt: null,
    state: 'active',
    uncertain: false,
    error: null,
  })
}

import type { McpSnapshot } from '../../../src/services/mcp/snapshot'
import type { TrackedTimer } from '../../../src/services/tracking/store'

import { QueryObserver } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'

import { queryClient, queryKeys } from '../../../src/lib/query-client'
import * as clockifyAuth from '../../../src/services/clockify/auth'
import * as clockifyClient from '../../../src/services/clockify/client'
import { clockify } from '../../../src/services/clockify/client'
import { cacheClockifyEntryResult, clearSyncedClockifyTimeEntries } from '../../../src/services/clockify/sync'
import { db } from '../../../src/services/db'
import { githubWorkItemCache } from '../../../src/services/github/work-item-cache'
import { clearSyncedLinearTickets } from '../../../src/services/linear/sync'
import { linearTicketCache } from '../../../src/services/linear/ticket-cache'
import { executeMcpCommand } from '../../../src/services/mcp/commands'
import { getMcpCapture, publishMcpSnapshot, refreshMcpSnapshot } from '../../../src/services/mcp/refresh'
import { listMcpWork } from '../../../src/services/mcp/work-list'
import { storage } from '../../../src/services/storage/config'
import { mcp } from '../../../src/services/tauri/mcp-client'

afterEach(async () => {
  vi.restoreAllMocks()
  queryClient.clear()
  await clearSyncedClockifyTimeEntries()
  await clearSyncedLinearTickets()
  await githubWorkItemCache.clear()
  await db.trackedTimers.clear()
})

test('status lists every stored timer with stop arguments, even when the running cache omits it', async () => {
  const scope = { userId: 'user', workspaceId: 'workspace' }
  const startedAt = new Date().toISOString()
  queryClient.setQueryData(queryKeys.clockify.loggedUser, { id: 'user', activeWorkspace: 'workspace' })
  queryClient.setQueryData(queryKeys.clockify.workspaces, [{ id: 'workspace' }])
  queryClient.setQueryData(queryKeys.clockify.runningEntry({ params: scope }), [
    { ...scope, id: 'running-entry', timeInterval: { start: startedAt } },
  ])
  queryClient.setQueryData(queryKeys.clockify.runningEntry({ params: { ...scope, workspaceId: 'other' } }), [
    { ...scope, workspaceId: 'other', id: 'other-entry', timeInterval: { start: startedAt } },
  ])
  const timer: TrackedTimer = {
    ...scope,
    timerId: 'running',
    entryId: 'running-entry',
    mode: 'clockify',
    state: 'active',
    projectName: 'Project',
    callerId: null,
    source: 'quick_timer',
    sourceId: 'preset',
    body: { start: startedAt },
    startedAt,
    endedAt: null,
    uncertain: false,
    error: null,
  }
  await db.trackedTimers.bulkPut([
    timer,
    { ...timer, timerId: 'other-running', workspaceId: 'other', entryId: 'other-entry' },
    { ...timer, timerId: 'stale', entryId: 'stopped-entry' },
    { ...timer, timerId: 'phantom', entryId: 'deleted-entry', state: 'failed', endedAt: startedAt },
    { ...timer, timerId: 'unconfirmed', entryId: null, state: 'failed', uncertain: true },
    { ...timer, timerId: 'internal', mode: 'internal', entryId: null, state: 'failed', endedAt: startedAt },
  ])
  vi.spyOn(mcp, 'publishSnapshot').mockResolvedValue()
  const snapshot = await publishMcpSnapshot({ clockifyConnected: true })
  expect(snapshot.trackingStatus.timers.map(timer => timer.stopArguments.timerId).sort()).toEqual([
    'internal',
    'other-running',
    'phantom',
    'running',
    'stale',
    'unconfirmed',
  ])
  expect(snapshot.trackingStatus.running?.stopArguments).toEqual({ timerId: 'running' })
  await db.trackedTimers.delete('running')
  const untracked = await publishMcpSnapshot({ clockifyConnected: true })
  expect(untracked.trackingStatus.running?.stopArguments).toEqual({ entryId: 'running-entry' })
})

test('refreshed GitHub list uses the Clockify state captured after sync and rebuilds when cache revision changes', async () => {
  const item = {
    id: 'owner/repo:pullRequest:1',
    type: 'pullRequest' as const,
    number: 1,
    title: 'Fresh PR',
    url: 'https://github.com/owner/repo/pull/1',
    repositoryFullName: 'owner/repo',
    repositoryOwner: 'owner',
    repositoryUrl: 'https://github.com/owner/repo',
    author: null,
    authorAvatarUrl: null,
    baseBranch: 'main',
    headBranch: 'feature',
    state: 'open',
    updatedAt: '2026-01-01',
    syncedAt: '2026-01-01',
    item: { labels: [] },
  }
  const scope = { repositories: ['owner/repo'] }
  const viewer = { avatarUrl: null, id: 1, login: 'viewer' }
  const ref = 'ref:github:owner/repo:pr:1'
  const completedStart = new Date(Date.now() - 1_200_000).toISOString()
  const completedEnd = new Date(Date.now() - 600_000).toISOString()
  const runningStart = new Date(Date.now() - 60_000).toISOString()
  vi.spyOn(storage, 'get').mockImplementation(async key =>
    key === 'githubSelectedRepositories'
      ? [
          {
            fullName: 'owner/repo',
            id: 1,
            name: 'repo',
            owner: 'owner',
            private: false,
            url: 'https://github.com/owner/repo',
          },
        ]
      : storage.config[key].default,
  )
  queryClient.setQueryData(queryKeys.clockify.loggedUser, { id: 'user', activeWorkspace: 'workspace' })
  queryClient.setQueryData(queryKeys.clockify.workspaces, [{ id: 'workspace' }])
  const observer = new QueryObserver(queryClient, {
    queryKey: queryKeys.clockify.entrySync({ params: { userId: 'user', workspaceId: 'workspace' } }),
    initialData: {},
    staleTime: Infinity,
    retry: false,
    queryFn: async () => {
      await cacheClockifyEntryResult({
        id: 'completed',
        userId: 'user',
        workspaceId: 'workspace',
        description: ref,
        timeInterval: { start: completedStart, end: completedEnd },
      })
      queryClient.setQueryData(
        queryKeys.clockify.runningEntry({ params: { userId: 'user', workspaceId: 'workspace' } }),
        [
          {
            id: 'running',
            userId: 'user',
            workspaceId: 'workspace',
            description: ref,
            timeInterval: { start: runningStart },
          },
        ],
      )
      return {}
    },
  })
  onTestFinished(observer.subscribe(() => {}))
  let published!: McpSnapshot
  vi.spyOn(mcp, 'publishSnapshot').mockImplementation(async (_capturedAt, snapshot) => {
    published = snapshot as typeof published
  })
  const stale = {
    clockifyConnected: true,
    githubConnected: true,
    runningEntry: null,
    syncedClockifyEntries: [],
    quickTimersEnabled: true,
    quickTimers: [{ id: 'quick', name: 'Coffee', icon: '', descriptionTemplate: 'Coffee' }],
  }
  await githubWorkItemCache.replace([item], githubWorkItemCache.beginSync(scope.repositories), scope, viewer)
  const refresh = await refreshMcpSnapshot(() => stale)
  const list = await listMcpWork(
    { capturedAt: published.capturedAt, source: null, query: null, limit: 10 },
    stale,
    Date.now() + 5000,
  )
  const github = list.rows.find(row => row.source === 'github')!
  const runningSeconds = Math.round((Date.parse(published.capturedAt) - Date.parse(runningStart)) / 1000)
  expect(github).toMatchObject({ id: item.id, isRunning: true, totalTrackedSeconds: 600 + runningSeconds })
  expect(list.rows.map(row => row.source)).toEqual(['github', 'quick_timer'])
  expect(list.capturedAt).toBe(refresh.capturedAt)
  await cacheClockifyEntryResult({
    id: 'later',
    userId: 'user',
    workspaceId: 'workspace',
    description: ref,
    timeInterval: { start: new Date(Date.now() - 300_000).toISOString(), end: new Date().toISOString() },
  })
  const rebuilt = await listMcpWork(
    { capturedAt: list.capturedAt, source: null, query: null, limit: 10 },
    stale,
    Date.now() + 5000,
  )
  expect(rebuilt.capturedAt).not.toBe(list.capturedAt)
  expect(rebuilt.rows.find(row => row.id === item.id)?.totalTrackedSeconds).toBe(
    900 + Math.round((Date.parse(rebuilt.capturedAt) - Date.parse(runningStart)) / 1000),
  )
})

test('a running PR timer and recent completed PR entry keep attribution and remain stoppable after the PR merges and is evicted', async () => {
  const scope = { userId: 'user', workspaceId: 'workspace' }
  const startedAt = new Date(Date.now() - 120_000).toISOString()
  const completedStart = new Date(Date.now() - 600_000).toISOString()
  const completedEnd = new Date(Date.now() - 300_000).toISOString()
  const prId = 'owner/repo:pullRequest:42'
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
  vi.spyOn(mcp, 'publishSnapshot').mockResolvedValue()
  vi.spyOn(clockifyAuth, 'getTauriClockifyApiKey').mockResolvedValue({ apiKey: 'test-key' })
  vi.spyOn(clockifyClient, 'createClockifyClient').mockReturnValue(clockify)
  queryClient.setQueryData(queryKeys.clockify.loggedUser, { id: 'user', activeWorkspace: 'workspace' })
  queryClient.setQueryData(queryKeys.clockify.workspaces, [{ id: 'workspace' }])

  await githubWorkItemCache.replace(
    [],
    githubWorkItemCache.beginSync(['owner/repo']),
    { repositories: ['owner/repo'] },
    { avatarUrl: null, id: 1, login: 'viewer' },
  )
  await cacheClockifyEntryResult({
    description: 'PR#42: Merged work [ref:github:owner/repo:pr:42]',
    id: 'completed-pr-42',
    timeInterval: { end: completedEnd, start: completedStart },
    userId: 'user',
    workspaceId: 'workspace',
  })
  queryClient.setQueryData(queryKeys.clockify.runningEntry({ params: scope }), [
    {
      ...scope,
      description: 'Custom description without ref',
      id: 'running-owned',
      timeInterval: { start: startedAt },
    },
  ])
  await db.trackedTimers.put({
    ...scope,
    body: { description: 'Custom description without ref', start: startedAt },
    callerId: 'agent',
    endedAt: null,
    entryId: 'running-owned',
    error: null,
    mode: 'clockify',
    projectName: 'Project',
    source: 'github',
    sourceId: prId,
    startedAt,
    state: 'active',
    timerId: 'pr-timer',
    uncertain: false,
  })
  const ownedSnapshot = await publishMcpSnapshot({ clockifyConnected: true, githubConnected: true })
  expect(ownedSnapshot.trackingStatus.running).toMatchObject({
    entryId: 'running-owned',
    source: 'github',
    sourceId: prId,
    stopArguments: { timerId: 'pr-timer' },
  })
  expect(ownedSnapshot.recentEntries['1']).toEqual([
    expect.objectContaining({ entryId: 'completed-pr-42', source: 'github', sourceId: prId }),
  ])

  vi.spyOn(clockify, 'getTimeEntry').mockResolvedValue({
    ...scope,
    description: 'Custom description without ref',
    id: 'running-owned',
    timeInterval: { start: startedAt },
  })
  vi.spyOn(clockify, 'updateTimeEntry').mockResolvedValue({
    ...scope,
    description: 'Custom description without ref',
    id: 'running-owned',
    timeInterval: { end: new Date().toISOString(), start: startedAt },
  })
  const stopContext = {
    clockifyConnected: true,
    clockifyTimerProject: {
      projectId: 'project',
      projectName: 'Project',
      workspaceId: 'workspace',
      workspaceName: 'Workspace',
    },
    githubConnected: true,
    githubViewerId: 1,
    linearConnected: false,
    linearViewerId: null,
    runningEntry: null,
  }
  const stopOwned = await executeMcpCommand(
    { arguments: { timerId: 'pr-timer' }, requestId: 'stop-owned', tool: 'stop_timer' },
    stopContext,
  )
  expect(stopOwned).toMatchObject({ ok: true, result: { entryId: 'running-owned', timerId: 'pr-timer' } })

  await db.trackedTimers.clear()
  queryClient.setQueryData(queryKeys.clockify.runningEntry({ params: scope }), [
    {
      ...scope,
      description: 'PR#42 [ref:github:owner/repo:pr:42]',
      id: 'running-unowned',
      timeInterval: { start: startedAt },
    },
  ])
  const unownedSnapshot = await publishMcpSnapshot({ clockifyConnected: true, githubConnected: true })
  expect(unownedSnapshot.trackingStatus.running).toMatchObject({
    entryId: 'running-unowned',
    source: 'github',
    sourceId: prId,
    stopArguments: { entryId: 'running-unowned' },
  })
  vi.spyOn(clockify, 'getTimeEntry').mockResolvedValue({
    ...scope,
    description: 'PR#42 [ref:github:owner/repo:pr:42]',
    id: 'running-unowned',
    timeInterval: { start: startedAt },
  })
  vi.spyOn(clockify, 'updateTimeEntry').mockResolvedValue({
    ...scope,
    description: 'PR#42 [ref:github:owner/repo:pr:42]',
    id: 'running-unowned',
    timeInterval: { end: new Date().toISOString(), start: startedAt },
  })
  const stopUnowned = await executeMcpCommand(
    { arguments: { entryId: 'running-unowned' }, requestId: 'stop-unowned', tool: 'stop_timer' },
    stopContext,
  )
  expect(stopUnowned).toMatchObject({ ok: true, result: { entryId: 'running-unowned', timerId: null } })
})

test('an account change while a capture is queued cannot expose the previous Linear viewer', async () => {
  const ticket = {
    id: 'old',
    identifier: 'TASK-1',
    title: 'Old',
    url: 'https://linear.app/team/issue/TASK-1',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
    assignee: null,
    state: { id: 'open', name: 'Open', type: 'started', position: 0, color: '#fff' },
  }
  await linearTicketCache.replace('old', [ticket], linearTicketCache.beginSync(), 'now')
  let release!: () => void
  let started = false
  const gate = new Promise<void>(resolve => {
    release = resolve
  })
  vi.spyOn(mcp, 'publishSnapshot')
    .mockImplementationOnce(async () => {
      started = true
      await gate
    })
    .mockResolvedValue()
  const first = publishMcpSnapshot({ linearConnected: true })
  await vi.waitFor(() => expect(started).toBe(true))
  const queued = publishMcpSnapshot({ linearConnected: true })
  linearTicketCache.invalidate()
  await linearTicketCache.replace('new', [{ ...ticket, id: 'new' }], linearTicketCache.beginSync(), 'later')
  release()
  await first
  const fresh = await queued
  expect(getMcpCapture(fresh.capturedAt)?.linearViewerId).toBe('new')
})

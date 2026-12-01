import type { ClockifyScope } from '../clockify/entry-cache'
import type {
  ProjectDtoImplV1,
  TimeEntryWithRatesDtoV1,
  UserDtoV1,
  WorkspaceDtoV1,
} from '../clockify/generated/clockify'
import type { TimeEntrySummaryReportDto } from '../clockify/generated/reports'
import type { McpRefreshResult } from '../tauri/mcp-client'
import type { BuildMcpSnapshotInput, McpTrackableWorkRow, McpTrackingStatus } from './snapshot'

import { queryClient, queryKeys } from '../../lib/query-client'
import { getInternalRefKeys } from '../../utils/templates'
import { clockify } from '../clockify/client'
import { clockifyEntriesInRange } from '../clockify/entry-queries'
import { getClockifyEntryTableRange } from '../clockify/ranges'
import { selectClockifyWorkspace } from '../clockify/workspaces'
import { db } from '../db'
import { githubWorkItemCache } from '../github/work-item-cache'
import { linearTicketCache } from '../linear/ticket-cache'
import { storage } from '../storage/config'
import { syncProviders } from '../sync'
import { mcp } from '../tauri/mcp-client'
import { readTrackedTimers, retireEndedClockifyTimers } from '../tracking/store'
import { buildMcpSnapshot } from './snapshot'

type McpCapture = {
  rows: Array<McpTrackableWorkRow & { isClosed: boolean }>
  githubConnected: boolean
  githubLifecycle: number
  githubRepositories: string[]
  githubRevision: number
  githubViewerId: number | null
  linearConnected: boolean
  linearViewerId: string | null
  linearRevision: number
  linearLifecycle: number
  clockifyConnected: boolean
  activeSources: McpTrackingStatus['timers']
  runningSource: { source: string | null; sourceId: string | null } | null
  scope: ClockifyScope | null
  revision: number
  runningEntry: TimeEntryWithRatesDtoV1 | null
}
const captures = new Map<string, McpCapture>()
let lastCaptureTime = 0
let pendingPublication: Promise<unknown> = Promise.resolve()

export function getMcpCapture(capturedAt: string) {
  return captures.get(capturedAt)
}

export async function refreshMcpSnapshot(getInput: () => BuildMcpSnapshotInput): Promise<McpRefreshResult> {
  const result = await syncProviders()
  const user = queryClient.getQueryData<UserDtoV1>(queryKeys.clockify.loggedUser)
  const workspace =
    user && selectClockifyWorkspace(user, queryClient.getQueryData<WorkspaceDtoV1[]>(queryKeys.clockify.workspaces))
  if (user?.id && workspace?.id) {
    const scope = { userId: user.id, workspaceId: workspace.id }
    const running = queryClient.getQueryData<TimeEntryWithRatesDtoV1[]>(
      queryKeys.clockify.runningEntry({ params: scope }),
    )
    // Retire timers that ended outside Clockalong so agents do not see them as running.
    if (running) await retireEndedClockifyTimers(clockify, scope, running)
  }
  const snapshot = await publishMcpSnapshot(getInput())
  return { ...result, capturedAt: snapshot.capturedAt }
}

export function publishMcpSnapshot(
  input: BuildMcpSnapshotInput,
  { deadlineAt = Infinity, signal }: { deadlineAt?: number; signal?: AbortSignal } = {},
) {
  const result = pendingPublication.then(() => captureAndPublish(input, deadlineAt, signal))
  pendingPublication = result.catch(() => {})
  return result
}

async function captureAndPublish(input: BuildMcpSnapshotInput, deadlineAt: number, signal?: AbortSignal) {
  const checkDeadline = () => {
    if (signal?.aborted || Date.now() >= deadlineAt) throw new Error('MCP request timed out or cancelled')
  }
  checkDeadline()
  // React may still hold the pre-sync state, so capture the current query and collection caches.
  const user = queryClient.getQueryData<UserDtoV1>(queryKeys.clockify.loggedUser)
  const workspaces = queryClient.getQueryData<WorkspaceDtoV1[]>(queryKeys.clockify.workspaces)
  const workspace = user && selectClockifyWorkspace(user, workspaces)
  const params = { userId: user?.id, workspaceId: workspace?.id }
  const scope =
    input.clockifyConnected && user?.id && workspace?.id ? { userId: user.id, workspaceId: workspace.id } : null
  const runningEntries = queryClient.getQueryData<TimeEntryWithRatesDtoV1[]>(
    queryKeys.clockify.runningEntry({ params }),
  )
  const runningEntry = scope
    ? (runningEntries?.find(entry => entry.userId === user?.id) ?? runningEntries?.[0] ?? null)
    : null
  const linearViewerId = input.linearConnected ? linearTicketCache.getViewer() : null
  const linearLifecycle = linearTicketCache.getLifecycle()
  const githubViewerId = input.githubConnected ? (githubWorkItemCache.getViewer()?.id ?? null) : null
  const githubLifecycle = githubWorkItemCache.getLifecycle()
  const now = new Date(Math.max(Date.now(), lastCaptureTime + 1))
  lastCaptureTime = now.getTime()
  const range = getClockifyEntryTableRange(7, now)
  const { revision, recent, linearTickets, linearRevision, githubRevision } = await db.transaction(
    'r',
    [
      db.clockifyEntries,
      db.clockifyEntryRefs,
      db.clockifyCacheMeta,
      db.linearTickets,
      db.linearCacheMeta,
      db.githubCacheMeta,
    ],
    async () => {
      const revision = (await db.clockifyCacheMeta.get('revision'))?.revision ?? 0
      const recent = scope
        ? await clockifyEntriesInRange(db, scope, range.start.toISOString(), range.end.toISOString())
        : []
      const linearRevision = (await db.linearCacheMeta.get('state'))?.revision ?? 0
      const githubRevision = (await db.githubCacheMeta.get('revision'))?.revision ?? 0
      const refs = [
        ...new Set(
          [runningEntry, ...recent.map(row => row.entry)].flatMap(entry =>
            getInternalRefKeys(entry?.description, 'linear'),
          ),
        ),
      ]
      const linearTickets =
        linearViewerId && refs.length
          ? await db.linearTickets
              .where('[viewerId+refKey]')
              .anyOf(refs.map(ref => [linearViewerId, ref]))
              .toArray()
          : []
      return { revision, recent, linearTickets, linearRevision, githubRevision }
    },
  )
  const repositories = input.githubConnected
    ? await storage.get('githubSelectedRepositories', { throwOnError: true })
    : []
  const githubRepositories = repositories.map(repository => repository.fullName).sort()
  const trackedTimers = input.clockifyConnected && user?.id ? await readTrackedTimers(user.id) : []
  const snapshot = buildMcpSnapshot({
    ...input,
    trackedTimers,
    now,
    clockifyProjects: queryClient.getQueryData<ProjectDtoImplV1[]>(
      queryKeys.clockify.projects({ params: { workspaceId: workspace?.id } }),
    ),
    clockifyReports: {
      month: queryClient.getQueryData<TimeEntrySummaryReportDto>(
        queryKeys.clockify.summaryReport({ params: { ...params, period: 'month' } }),
      ),
      today: queryClient.getQueryData<TimeEntrySummaryReportDto>(
        queryKeys.clockify.summaryReport({ params: { ...params, period: 'today' } }),
      ),
      week: queryClient.getQueryData<TimeEntrySummaryReportDto>(
        queryKeys.clockify.summaryReport({ params: { ...params, period: 'week' } }),
      ),
    },
    clockifyUserId: user?.id,
    clockifyWorkspaceId: workspace?.id,
    clockifyWorkspaceName: workspace?.name ?? null,
    githubRepositories,
    linearTickets,
    linearViewerId,
    runningEntry,
    syncedClockifyEntries: recent.filter(row => row.id !== runningEntry?.id),
  })
  checkDeadline()
  if (
    input.linearConnected &&
    (linearTicketCache.getLifecycle() !== linearLifecycle || linearTicketCache.getViewer() !== linearViewerId)
  ) {
    throw new Error('Linear account changed; retry the request')
  }
  if (
    input.githubConnected &&
    (githubWorkItemCache.getLifecycle() !== githubLifecycle ||
      (githubWorkItemCache.getViewer()?.id ?? null) !== githubViewerId)
  ) {
    throw new Error('GitHub account changed; retry the request')
  }
  captures.set(snapshot.capturedAt, {
    rows: snapshot.trackableWork,
    githubConnected: snapshot.trackingStatus.githubConnected,
    githubLifecycle,
    githubRepositories,
    githubRevision,
    githubViewerId,
    linearConnected: snapshot.trackingStatus.linearConnected,
    linearViewerId,
    linearRevision,
    linearLifecycle,
    clockifyConnected: snapshot.trackingStatus.clockifyConnected,
    runningSource: snapshot.trackingStatus.running
      ? { source: snapshot.trackingStatus.running.source, sourceId: snapshot.trackingStatus.running.sourceId }
      : null,
    activeSources: snapshot.trackingStatus.timers.filter(timer => timer.state === 'active' && !timer.endedAt),
    scope,
    revision,
    runningEntry: runningEntry
      ? {
          id: runningEntry.id,
          description: runningEntry.description,
          timeInterval: runningEntry.timeInterval,
          hourlyRate: runningEntry.hourlyRate,
        }
      : null,
  })
  while (captures.size > 20) captures.delete(captures.keys().next().value!)
  try {
    await mcp.publishSnapshot(snapshot.capturedAt, { ...snapshot, githubTracking: [] })
    checkDeadline()
  } catch (error) {
    captures.delete(snapshot.capturedAt)
    throw error
  }
  return snapshot
}

import type { BuildMcpSnapshotInput, McpTrackableWorkRow } from './snapshot'

import { queryClient, queryKeys } from '../../lib/query-client'
import { queryClockifySummaries } from '../clockify/entry-queries'
import { selectClockifyWorkspace } from '../clockify/workspaces'
import { db } from '../db'
import { githubWorkItemCache, normalizeGithubScopeSignature } from '../github/work-item-cache'
import { readGithubWorkItems } from '../github/work-item-queries'
import { getGithubWorkItemInternalRef, resolveGithubClockifyEntryOwners } from '../github/work-item-summaries'
import { linearTicketCache } from '../linear/ticket-cache'
import { queryLinearMcpRows, queryLinearSummaries } from '../linear/ticket-queries'
import { storage } from '../storage/config'
import { getMcpCapture, publishMcpSnapshot } from './refresh'
import { buildGithubWorkRows, buildLinearWorkRows } from './snapshot'

export type McpListWorkArguments = {
  capturedAt: string
  source: 'github' | 'linear' | 'quick_timer' | null
  query: string | null
  limit: number
}

export async function listMcpWork(
  arguments_: McpListWorkArguments,
  input: BuildMcpSnapshotInput,
  deadlineAt: number,
  signal?: AbortSignal,
) {
  let capturedAt = arguments_.capturedAt
  for (let attempt = 0; attempt < 3; attempt++) {
    if (signal?.aborted || Date.now() >= deadlineAt) throw new Error('MCP request timed out or cancelled')
    let capture = getMcpCapture(capturedAt)
    const user = queryClient.getQueryData<{ id?: string; activeWorkspace?: string; defaultWorkspace?: string }>(
      queryKeys.clockify.loggedUser,
    )
    const workspaces = queryClient.getQueryData<Array<{ id?: string }>>(queryKeys.clockify.workspaces)
    const workspace = selectClockifyWorkspace(user, workspaces)
    const scopeChanged =
      input.clockifyConnected && user?.id && workspace?.id
        ? capture?.scope?.userId !== user.id || capture?.scope?.workspaceId !== workspace.id
        : Boolean(capture?.scope)
    const currentGithubRepositories = input.githubConnected
      ? (await storage.get('githubSelectedRepositories', { throwOnError: true }))
          .map(repository => repository.fullName)
          .sort()
      : []
    if (
      !capture ||
      capture.githubConnected !== Boolean(input.githubConnected) ||
      capture.clockifyConnected !== Boolean(input.clockifyConnected) ||
      capture.linearConnected !== Boolean(input.linearConnected) ||
      scopeChanged ||
      capture.linearLifecycle !== linearTicketCache.getLifecycle() ||
      (input.linearConnected && capture.linearViewerId !== linearTicketCache.getViewer()) ||
      capture.githubLifecycle !== githubWorkItemCache.getLifecycle() ||
      (input.githubConnected && capture.githubViewerId !== (githubWorkItemCache.getViewer()?.id ?? null)) ||
      (input.githubConnected && !areStringArraysEqual(capture.githubRepositories, currentGithubRepositories))
    ) {
      capturedAt = (await publishMcpSnapshot(input, { deadlineAt, signal })).capturedAt
      capture = getMcpCapture(capturedAt)!
    }
    const wantsLinear = Boolean(input.linearConnected && (!arguments_.source || arguments_.source === 'linear'))
    if (wantsLinear && !capture.linearViewerId) throw new Error('Linear viewer is not ready; refresh and retry')
    const wantsGithub = Boolean(input.githubConnected && (!arguments_.source || arguments_.source === 'github'))
    const githubScopeSignature = normalizeGithubScopeSignature(capture.githubRepositories)
    if (
      wantsGithub &&
      capture.githubRepositories.length > 0 &&
      (!capture.githubViewerId || !githubWorkItemCache.matchesCommitted(githubScopeSignature, capture.githubViewerId))
    ) {
      throw new Error('GitHub sync is not ready; refresh and retry')
    }
    const otherRows = capture.rows.filter(row => {
      if (arguments_.source && row.source !== arguments_.source) return false
      if (row.isClosed) return false
      const text = arguments_.query?.toLowerCase()
      return !text || [row.title, row.identifier, row.repository].some(value => value?.toLowerCase().includes(text))
    })
    const githubScope = { repositories: capture.githubRepositories }
    const result = await db.transaction(
      'r',
      [
        db.clockifyEntries,
        db.clockifyEntryRefs,
        db.clockifyCacheMeta,
        db.linearTickets,
        db.linearCacheMeta,
        db.githubWorkItems,
        db.githubWorkItemIndex,
        db.githubCacheMeta,
      ],
      async () => {
        if (
          ((await db.clockifyCacheMeta.get('revision'))?.revision ?? 0) !== capture.revision ||
          ((await db.linearCacheMeta.get('state'))?.revision ?? 0) !== capture.linearRevision ||
          ((await db.githubCacheMeta.get('revision'))?.revision ?? 0) !== capture.githubRevision ||
          capture.githubLifecycle !== githubWorkItemCache.getLifecycle() ||
          (input.githubConnected && capture.githubViewerId !== (githubWorkItemCache.getViewer()?.id ?? null)) ||
          (wantsGithub &&
            capture.githubRepositories.length > 0 &&
            !githubWorkItemCache.matchesCommitted(githubScopeSignature, capture.githubViewerId))
        )
          return null
        const running = capture.runningEntry ? [capture.runningEntry] : []
        const linear =
          wantsLinear && capture.linearViewerId
            ? await queryLinearMcpRows(
                db,
                capture.linearViewerId,
                arguments_.limit,
                arguments_.query,
                deadlineAt,
                signal,
              )
            : []
        const linearSummaries =
          capture.scope && capture.linearViewerId && linear.length
            ? await queryLinearSummaries(
                db,
                capture.linearViewerId,
                capture.scope,
                linear,
                running,
                new Date(capturedAt),
                deadlineAt,
                signal,
              )
            : {}
        const githubPage =
          wantsGithub && capture.githubRepositories.length > 0
            ? await readGithubWorkItems(db, {
                scope: githubScope,
                showAll: true,
                search: arguments_.query ?? undefined,
                limit: arguments_.limit + 1,
                deadlineAt,
                signal,
              })
            : null
        const githubSummaries =
          capture.scope && githubPage?.rows.length
            ? await queryClockifySummaries(
                db,
                capture.scope,
                githubPage.rows,
                item => item.id,
                getGithubWorkItemInternalRef,
                running,
                new Date(capturedAt),
                deadlineAt,
                signal,
                async entries => {
                  if (signal?.aborted || Date.now() >= deadlineAt) throw new Error('MCP request timed out or cancelled')
                  return resolveGithubClockifyEntryOwners(entries, githubScope)
                },
              )
            : {}
        return { linear, linearSummaries, githubPage, githubSummaries }
      },
    )
    const latestGithubRepositories = input.githubConnected
      ? (await storage.get('githubSelectedRepositories', { throwOnError: true }))
          .map(repository => repository.fullName)
          .sort()
      : []
    if (
      !result ||
      capture.linearLifecycle !== linearTicketCache.getLifecycle() ||
      (input.linearConnected && capture.linearViewerId !== linearTicketCache.getViewer()) ||
      capture.githubLifecycle !== githubWorkItemCache.getLifecycle() ||
      (input.githubConnected && capture.githubViewerId !== (githubWorkItemCache.getViewer()?.id ?? null)) ||
      (input.githubConnected && !areStringArraysEqual(capture.githubRepositories, latestGithubRepositories))
    ) {
      capturedAt = (await publishMcpSnapshot(input, { deadlineAt, signal })).capturedAt
      continue
    }
    if (signal?.aborted || Date.now() >= deadlineAt) throw new Error('MCP request timed out or cancelled')
    const running = capture.runningSource
    const linearRows = buildLinearWorkRows(
      result.linear,
      result.linearSummaries,
      running?.source === 'linear' ? running.sourceId : null,
    )
    const githubRows = result.githubPage
      ? buildGithubWorkRows(
          result.githubPage.rows,
          result.githubSummaries,
          running?.source === 'github' ? running.sourceId : null,
        )
      : []
    const rows: Array<McpTrackableWorkRow & { isClosed: boolean }> = [
      ...linearRows,
      ...githubRows,
      ...otherRows.filter(row => row.source === 'quick_timer'),
    ]
    return {
      capturedAt,
      truncated: Boolean(result.githubPage?.hasMore) || rows.length > arguments_.limit,
      rows: rows.slice(0, arguments_.limit).map(({ isClosed: _isClosed, ...row }) => ({
        ...row,
        isRunning:
          row.isRunning ||
          capture.activeSources.some(timer => timer.source === row.source && timer.sourceId === row.id),
      })),
    }
  }
  throw new Error('Tracking data changed during capture; retry the request')
}

function areStringArraysEqual(left: readonly string[], right: readonly string[]) {
  return left.length === right.length && left.every((value, index) => value === right[index])
}

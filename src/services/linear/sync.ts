import type { PropsWithChildren } from 'react'

import { PaginationOrderBy } from '@linear/sdk'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { createContext, createElement, useCallback, useContext, useSyncExternalStore } from 'react'

import { useAppAuth } from '../../hooks/useAppAuth'
import { queryClient, queryKeys } from '../../lib/query-client'
import { useStorage } from '../storage/useStorage'
import { linearTicketCache } from './ticket-cache'
import { getLinearTicketSyncIntervalMilliseconds, type LinearTicketSyncIntervalOption } from './ticket-settings'
import {
  type AssignedIssueNode,
  AssignedIssuesPageSchema,
  linearClosedIssuesFilter,
  linearClosedIssuesPageSize,
  linearOpenIssuesFilter,
  linearOpenIssuesPageSize,
  requestAssignedIssuesPage,
} from './tickets'

function useLinearSyncData() {
  const authState = useAppAuth()
  const [linearTicketSyncInterval] = useStorage('linearTicketSyncInterval')
  const linearAuthenticated = authState.value.linearAuthenticated && !authState.loading
  const syncQuery = useQuery(
    linearTicketSyncQueryOptions({
      enabled: linearAuthenticated,
      interval: linearTicketSyncInterval,
    }),
  )
  const syncNow = useCallback(() => syncQuery.refetch(), [syncQuery])
  const viewerId = useSyncExternalStore(
    linearTicketCache.subscribe,
    linearTicketCache.getViewer,
    linearTicketCache.getViewer,
  )

  return {
    lastSyncResult: syncQuery.data ?? null,
    viewerId,
    syncNow,
    queries: {
      syncQuery,
    },
    syncing: syncQuery.isFetching,
  }
}

export function linearTicketSyncQueryOptions({
  enabled,
  interval,
}: {
  enabled: boolean
  interval: LinearTicketSyncIntervalOption
}) {
  return queryOptions({
    queryKey: queryKeys.linear.ticketSync,
    queryFn: () => syncLinearTickets(),
    enabled,
    refetchInterval: getLinearTicketSyncIntervalMilliseconds(interval),
    staleTime: 60_000,
  })
}

type LinearSyncContext = ReturnType<typeof useLinearSyncData>
const LinearSyncContext = createContext<LinearSyncContext | null>(null)

export function LinearSyncProvider(props: PropsWithChildren) {
  const data = useLinearSyncData()

  return createElement(LinearSyncContext.Provider, { value: data }, props.children)
}

export function useLinearSync() {
  const context = useContext(LinearSyncContext)
  if (!context) throw new Error('useLinearSync must be used within a LinearSyncProvider')
  return context
}

let sessionChanges = 0

export async function withLinearSessionChange<T>(operation: () => Promise<T>) {
  sessionChanges++
  linearTicketCache.suspend()
  queryClient.removeQueries({ queryKey: queryKeys.linear.all })
  try {
    return await operation()
  } finally {
    sessionChanges--
    if (sessionChanges === 0) {
      linearTicketCache.resume()
      void queryClient.invalidateQueries({ queryKey: queryKeys.linear.all })
    }
  }
}

export async function clearSyncedLinearTickets() {
  const count = await linearTicketCache.clear()
  queryClient.removeQueries({ queryKey: queryKeys.linear.all })
  return count
}

export async function syncLinearTickets() {
  const generation = linearTicketCache.beginSync()
  const syncedAt = new Date().toISOString()
  const ticketsToSync: AssignedIssueNode[] = []
  let after: string | null = null
  let pagesFetched = 0
  let viewerId: string | null = null
  const cursors = new Set<string>()

  while (true) {
    const response = await requestAssignedIssuesPage({
      after,
      filter: linearOpenIssuesFilter,
      first: linearOpenIssuesPageSize,
      // createdAt is immutable, so mid-sync edits cannot shift issues across pages and cause false deletes.
      orderBy: PaginationOrderBy.CreatedAt,
    })
    linearTicketCache.requireCurrent(generation)
    if (response.errors?.length || !response.data?.viewer?.id || !response.data.viewer.assignedIssues) {
      throw new Error('Invalid Linear assigned-issues response')
    }
    const responseViewerId = response.data.viewer.id
    const page = response.data.viewer.assignedIssues
    linearTicketCache.checkViewer(responseViewerId, generation)
    if (viewerId && viewerId !== responseViewerId) {
      linearTicketCache.invalidate()
      throw new Error('Linear viewer changed during pagination')
    }
    viewerId = responseViewerId
    pagesFetched++
    const parsed = AssignedIssuesPageSchema.safeParse(page)
    if (!parsed.success || parsed.data.nodes.length > linearOpenIssuesPageSize) {
      throw new Error('Invalid Linear assigned-issues page')
    }
    ticketsToSync.push(...parsed.data.nodes)
    if (!parsed.data.pageInfo.hasNextPage) break
    const cursor = parsed.data.pageInfo.endCursor
    if (!cursor || !parsed.data.nodes.length || cursors.has(cursor)) {
      throw new Error('Invalid Linear pagination cursor')
    }
    cursors.add(cursor)
    after = cursor
  }
  if (!viewerId) throw new Error('Missing Linear viewer')
  const { deleted: ticketsDeleted, stored: ticketsStored } = await linearTicketCache.replace(
    viewerId,
    ticketsToSync,
    generation,
    syncedAt,
  )
  const result = { pagesFetched, ticketsDeleted, ticketsFetched: ticketsToSync.length, ticketsStored, viewerId }
  console.info('[linear tickets] sync complete', result)
  return result
}

export async function fetchClosedLinearTicketsPage({ after, viewerId }: { after: string | null; viewerId: string }) {
  const response = await requestAssignedIssuesPage({
    after,
    filter: linearClosedIssuesFilter,
    first: linearClosedIssuesPageSize,
    orderBy: PaginationOrderBy.UpdatedAt,
  })
  if (response.errors?.length || !response.data?.viewer?.id || !response.data.viewer.assignedIssues) {
    throw new Error('Invalid Linear assigned-issues response')
  }
  const responseViewerId = response.data.viewer.id
  if (responseViewerId !== viewerId) {
    linearTicketCache.invalidate()
    throw new Error('Linear viewer changed; reconnect to verify the account')
  }
  const parsed = AssignedIssuesPageSchema.safeParse(response.data.viewer.assignedIssues)
  if (!parsed.success || parsed.data.nodes.length > linearClosedIssuesPageSize) {
    throw new Error('Invalid Linear assigned-issues page')
  }
  const { hasNextPage, endCursor } = parsed.data.pageInfo
  if (hasNextPage && (!endCursor || !parsed.data.nodes.length || endCursor === after)) {
    throw new Error('Invalid Linear pagination cursor')
  }
  return {
    nodes: parsed.data.nodes,
    pageInfo: {
      endCursor: hasNextPage ? (endCursor ?? null) : null,
      hasNextPage,
    },
    viewerId: responseViewerId,
  }
}

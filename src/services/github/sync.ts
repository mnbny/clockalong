import type { RestEndpointMethodTypes } from '@octokit/rest'
import type { PropsWithChildren } from 'react'

import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react'

import { useAppAuth } from '../../hooks/useAppAuth'
import { queryClient, queryKeys } from '../../lib/query-client'
import { getErrorMessage } from '../../utils/errors'
import { type GithubSelectedRepository } from '../storage/config'
import { useStorage } from '../storage/useStorage'
import { createGithubClient } from './client'
import { getGithubWorkItemSyncIntervalMilliseconds, type GithubWorkItemSyncIntervalOption } from './sync-settings'
import { type GithubViewer, githubWorkItemCache, normalizeGithubScopeSignature } from './work-item-cache'
import { normalizeGithubUsername } from './work-item-filters'

export const githubOpenPullRequestsPageSize = 100
export const githubClosedPullRequestsPageSize = 15
export const githubMaxSyncPages = 100

const githubApiOrigin = 'https://api.github.com'

type GithubPullRequest = RestEndpointMethodTypes['pulls']['list']['response']['data'][number]
type GithubMentionedIssue = RestEndpointMethodTypes['issues']['list']['response']['data'][number]

export type StoredGithubPullRequestItem = {
  labels: Array<string | { name?: string }>
}

export type GithubWorkItemType = 'pullRequest'
export type GithubWorkItemInvolvementReason = 'mentioned' | 'reviewRequested'

export type GithubPullRequestWorkItem = {
  author: string | null
  authorAvatarUrl: string | null
  baseBranch: string
  draft?: boolean
  headBranch: string
  id: string
  involvementReasons?: GithubWorkItemInvolvementReason[]
  item: StoredGithubPullRequestItem
  number: number
  repositoryFullName: string
  repositoryOwner: string
  repositoryUrl: string
  state: string
  syncedAt: string
  title: string
  type: 'pullRequest'
  updatedAt: string
  url: string
}

export type SyncedGithubWorkItem = GithubPullRequestWorkItem

export type RawGithubClosedPullRequest = {
  pullRequest: GithubPullRequest
  repository: GithubSelectedRepository
}

type GithubClosedRepoState = {
  buffer: RawGithubClosedPullRequest[]
  initialized: boolean
  nextUrl: string | null
  seenNextUrls: string[]
}

export type GithubClosedPullRequestsPageParam = {
  emittedIds: string[]
  repos: Record<string, GithubClosedRepoState>
} | null

type GithubWorkItemSyncOptions = {
  maxPages?: number
  repositories: GithubSelectedRepository[]
  signal?: AbortSignal
}

type GithubWorkItemSyncResult = {
  itemsDeleted: number
  itemsStored: number
  pagesFetched: number
  pullRequestsFetched: number
  repositoriesSynced: number
  viewerId: number | null
}

export async function ensureGithubViewer(signal?: AbortSignal) {
  throwIfAborted(signal)
  if (githubWorkItemCache.isSuspended()) {
    throw new Error('GitHub account is changing')
  }
  const cached = githubWorkItemCache.getViewer()
  if (cached) {
    return cached
  }

  const lifecycle = githubWorkItemCache.getLifecycle()
  return queryClient.fetchQuery({
    queryKey: queryKeys.github.viewer({ params: { lifecycle } }),
    queryFn: async ({ signal: querySignal }) => {
      const github = await createGithubClient()
      throwIfAborted(querySignal)
      const response = await github.rest.users.getAuthenticated({
        request: { signal: querySignal },
      })
      const data = response?.data
      if (!data || typeof data.id !== 'number' || typeof data.login !== 'string' || !data.login) {
        throw new Error('Invalid GitHub viewer response')
      }
      return githubWorkItemCache.setViewer(
        {
          avatarUrl: data.avatar_url ?? null,
          id: data.id,
          login: data.login,
        },
        lifecycle,
      )
    },
    staleTime: Infinity,
  })
}

function useGithubSyncData() {
  const activeQueryClient = useQueryClient()
  const authState = useAppAuth()
  const [githubSelectedRepositories, , , repositoriesState] = useStorage('githubSelectedRepositories')
  const [githubWorkItemSyncInterval] = useStorage('githubWorkItemSyncInterval')
  const repositoriesLoaded = repositoriesState?.loaded ?? true
  const repositoriesError = repositoriesState?.error ?? null
  const githubAuthenticated = authState.value.githubAuthenticated && !authState.loading
  const wasAuthenticatedRef = useRef(false)
  const sortedRepositories = useMemo(
    () => [...githubSelectedRepositories].sort((left, right) => left.fullName.localeCompare(right.fullName)),
    [githubSelectedRepositories],
  )
  const repositorySignature = useMemo(
    () => normalizeGithubScopeSignature(sortedRepositories.map(repository => repository.fullName)),
    [sortedRepositories],
  )

  useEffect(() => {
    if (githubAuthenticated) {
      wasAuthenticatedRef.current = true
      return
    }
    if (!authState.loading && wasAuthenticatedRef.current) {
      wasAuthenticatedRef.current = false
      githubWorkItemCache.invalidate()
    }
  }, [authState.loading, githubAuthenticated])

  useEffect(() => {
    if (!githubAuthenticated || !repositoriesLoaded) {
      githubWorkItemCache.setActiveScope(null)
      return
    }
    githubWorkItemCache.setActiveScope(sortedRepositories.map(repository => repository.fullName))
    void activeQueryClient.cancelQueries({
      queryKey: queryKeys.github.workItemSync(),
      predicate: query => {
        const params = query.queryKey[2]
        return !(
          params &&
          typeof params === 'object' &&
          'repositories' in params &&
          (params as { repositories?: unknown }).repositories === repositorySignature
        )
      },
    })
  }, [activeQueryClient, githubAuthenticated, repositoriesLoaded, repositorySignature, sortedRepositories])

  const viewerQuery = useQuery({
    enabled: githubAuthenticated,
    queryKey: queryKeys.github.viewer(),
    queryFn: ({ signal }) => ensureGithubViewer(signal),
    staleTime: Infinity,
  })
  const syncQuery = useQuery(
    githubWorkItemSyncQueryOptions({
      enabled: githubAuthenticated && repositoriesLoaded,
      interval: githubWorkItemSyncInterval,
      repositories: sortedRepositories,
      repositorySignature,
    }),
  )
  const viewer = useSyncExternalStore(
    githubWorkItemCache.subscribe,
    githubWorkItemCache.getViewer,
    githubWorkItemCache.getViewer,
  )
  const syncNow = useCallback(() => syncQuery.refetch(), [syncQuery])

  return {
    lastSyncResult: syncQuery.data ?? null,
    queries: {
      syncQuery,
      viewerQuery,
    },
    repositoriesError,
    repositoriesLoaded,
    syncNow,
    syncing: syncQuery.isFetching,
    viewer,
  }
}

export function githubWorkItemSyncQueryOptions({
  enabled,
  interval,
  repositories,
  repositorySignature,
}: {
  enabled: boolean
  interval: GithubWorkItemSyncIntervalOption
  repositories: GithubSelectedRepository[]
  repositorySignature: string
}) {
  return queryOptions({
    queryKey: queryKeys.github.workItemSync({
      params: {
        repositories: repositorySignature,
      },
    }),
    queryFn: ({ signal }) =>
      syncGithubWorkItems({
        repositories,
        signal,
      }),
    enabled,
    refetchInterval: getGithubWorkItemSyncIntervalMilliseconds(interval),
    staleTime: () => (githubWorkItemCache.matchesCommitted(repositorySignature) ? 60_000 : 0),
  })
}

type GithubSyncContext = ReturnType<typeof useGithubSyncData>
const GithubSyncContext = createContext<GithubSyncContext | null>(null)

export function GithubSyncProvider(props: PropsWithChildren) {
  const data = useGithubSyncData()

  return createElement(GithubSyncContext.Provider, { value: data }, props.children)
}

export function useGithubSync() {
  const context = useContext(GithubSyncContext)
  if (!context) throw new Error('useGithubSync must be used within a GithubSyncProvider')
  return context
}

let sessionChanges = 0

export async function withGithubSessionChange<T>(operation: () => Promise<T>) {
  sessionChanges++
  githubWorkItemCache.suspend()
  await queryClient.cancelQueries({ queryKey: queryKeys.github.all })
  queryClient.removeQueries({ queryKey: queryKeys.github.all })
  try {
    return await operation()
  } finally {
    sessionChanges--
    if (sessionChanges === 0) {
      githubWorkItemCache.resume()
      void queryClient.invalidateQueries({ queryKey: queryKeys.github.all })
    }
  }
}

export async function clearSyncedGithubWorkItems() {
  const count = await githubWorkItemCache.clear()
  await queryClient.cancelQueries({ queryKey: queryKeys.github.all })
  queryClient.removeQueries({ queryKey: queryKeys.github.all })
  return count
}

export async function syncGithubWorkItems({
  maxPages = githubMaxSyncPages,
  repositories,
  signal,
}: GithubWorkItemSyncOptions) {
  throwIfAborted(signal)
  const syncedAt = new Date().toISOString()
  const repositoryFullNames = repositories.map(repository => repository.fullName)
  const syncGeneration = githubWorkItemCache.beginSync(repositoryFullNames)
  const scope = { repositories: repositoryFullNames }
  const syncedWorkItemsById = new Map<string, SyncedGithubWorkItem>()
  let totalPagesFetched = 0

  githubSyncLog('work item sync start', { repositories: repositoryFullNames })
  try {
    if (!repositories.length) {
      const currentViewer = githubWorkItemCache.getViewer()
      const persistenceResult = await githubWorkItemCache.replace([], syncGeneration, scope, currentViewer)
      const emptyResult = {
        itemsDeleted: persistenceResult.deleted,
        itemsStored: persistenceResult.stored,
        pagesFetched: 0,
        pullRequestsFetched: 0,
        repositoriesSynced: 0,
        viewerId: currentViewer?.id ?? null,
      } satisfies GithubWorkItemSyncResult

      githubSyncLog('work item sync complete', emptyResult)
      return emptyResult
    }

    const viewer = await ensureGithubViewer(signal)
    githubWorkItemCache.requireCurrent(syncGeneration, repositoryFullNames)
    const github = await createGithubClient()
    githubWorkItemCache.requireCurrent(syncGeneration, repositoryFullNames)

    for (const repository of repositories) {
      const pageResult = await readGithubPaginatedPages({
        maxPages,
        onPage: () => githubWorkItemCache.requireCurrent(syncGeneration, repositoryFullNames),
        parseItem: validateGithubPullRequest,
        requestFirstPage: pageSignal =>
          github.rest.pulls.list({
            direction: 'asc',
            owner: repository.owner,
            per_page: githubOpenPullRequestsPageSize,
            repo: repository.name,
            request: { signal: pageSignal },
            sort: 'created',
            state: 'open',
          }),
        requestNextPage: (url, pageSignal) => github.request({ method: 'GET', request: { signal: pageSignal }, url }),
        signal,
      })
      totalPagesFetched += pageResult.pagesFetched

      for (const pullRequest of pageResult.items) {
        if (pullRequest.state.toLowerCase() !== 'open') continue
        const item = toSyncedGithubPullRequest({
          involvementReasons: isViewerReviewRequested(pullRequest.requested_reviewers, viewer)
            ? ['reviewRequested']
            : [],
          pullRequest,
          repository,
          syncedAt,
        })
        const existingItem = syncedWorkItemsById.get(item.id)
        syncedWorkItemsById.set(
          item.id,
          existingItem
            ? {
                ...item,
                involvementReasons: mergeGithubWorkItemInvolvementReasons(
                  existingItem.involvementReasons,
                  item.involvementReasons,
                ),
              }
            : item,
        )
      }
    }

    const mentionsResult = await readGithubPaginatedPages({
      maxPages,
      onPage: () => githubWorkItemCache.requireCurrent(syncGeneration, repositoryFullNames),
      parseItem: validateGithubMentionedIssue,
      requestFirstPage: pageSignal =>
        github.rest.issues.list({
          direction: 'asc',
          filter: 'mentioned',
          per_page: githubOpenPullRequestsPageSize,
          request: { signal: pageSignal },
          sort: 'created',
          state: 'open',
        }),
      requestNextPage: (url, pageSignal) => github.request({ method: 'GET', request: { signal: pageSignal }, url }),
      signal,
    })
    totalPagesFetched += mentionsResult.pagesFetched

    const repositoriesByLowerFullName = new Map(
      repositories.map(repository => [repository.fullName.toLowerCase(), repository]),
    )
    for (const issue of mentionsResult.items) {
      if (!issue.pull_request) continue
      const repositoryFullName = getGithubIssueRepositoryFullName(issue)
      if (!repositoryFullName) continue
      const repository = repositoriesByLowerFullName.get(repositoryFullName.toLowerCase())
      if (!repository) continue

      const id = getGithubWorkItemId(repository.fullName, 'pullRequest', issue.number)
      const existingItem = syncedWorkItemsById.get(id)
      if (!existingItem) continue

      syncedWorkItemsById.set(id, {
        ...existingItem,
        involvementReasons: mergeGithubWorkItemInvolvementReasons(existingItem.involvementReasons, ['mentioned']),
      })
    }

    const syncedWorkItems = [...syncedWorkItemsById.values()]
    const upsertResult = await githubWorkItemCache.replace(syncedWorkItems, syncGeneration, scope, viewer)

    const result = {
      itemsDeleted: upsertResult.deleted,
      itemsStored: upsertResult.stored,
      pagesFetched: totalPagesFetched,
      pullRequestsFetched: syncedWorkItems.length,
      repositoriesSynced: repositories.length,
      viewerId: viewer.id,
    } satisfies GithubWorkItemSyncResult

    githubSyncLog('work item sync complete', result)
    return result
  } catch (error) {
    githubSyncLog('work item sync failed', {
      error: getErrorMessage(error),
      repositories: repositoryFullNames,
      database: githubWorkItemCache.database.name,
    })
    throw error
  } finally {
    githubWorkItemCache.endSync(syncGeneration)
  }
}

export async function fetchClosedGithubPullRequestsPage({
  pageParam,
  repositories,
  signal,
  viewerId,
}: {
  pageParam: GithubClosedPullRequestsPageParam
  repositories: GithubSelectedRepository[]
  signal?: AbortSignal
  viewerId: number
}) {
  throwIfAborted(signal)
  const lifecycle = githubWorkItemCache.getLifecycle()
  if (githubWorkItemCache.getViewer()?.id !== viewerId) {
    throw new Error('GitHub viewer changed; reconnect to verify the account')
  }

  const sortedRepositories = [...repositories].sort((left, right) => left.fullName.localeCompare(right.fullName))
  if (!sortedRepositories.length) {
    return {
      items: [] as RawGithubClosedPullRequest[],
      nextPageParam: undefined as GithubClosedPullRequestsPageParam | undefined,
      viewerId,
    }
  }

  const github = await createGithubClient()
  throwIfAborted(signal)

  const emittedIds = new Set(pageParam?.emittedIds ?? [])
  const repoStates = sortedRepositories.map(repository => {
    const previous = pageParam?.repos[repository.fullName]
    return {
      buffer: previous ? [...previous.buffer] : [],
      initialized: previous?.initialized ?? false,
      nextUrl: previous?.nextUrl ?? null,
      repository,
      seenNextUrls: previous ? [...previous.seenNextUrls] : [],
    }
  })

  const fetchedThisPage = new Set<string>()
  const refillRepo = async (state: (typeof repoStates)[number]) => {
    if (state.buffer.length > 0 || fetchedThisPage.has(state.repository.fullName)) return
    if (state.initialized && !state.nextUrl) return
    throwIfAborted(signal)
    if (state.seenNextUrls.length >= githubMaxSyncPages) {
      throw new Error('GitHub pagination exceeded page limit')
    }
    fetchedThisPage.add(state.repository.fullName)

    const response = state.initialized
      ? await github.request({ method: 'GET', request: { signal }, url: state.nextUrl! })
      : await github.rest.pulls.list({
          direction: 'desc',
          owner: state.repository.owner,
          per_page: githubClosedPullRequestsPageSize,
          repo: state.repository.name,
          request: { signal },
          sort: 'updated',
          state: 'closed',
        })
    throwIfAborted(signal)
    if (githubWorkItemCache.getLifecycle() !== lifecycle || githubWorkItemCache.getViewer()?.id !== viewerId) {
      throw new Error('GitHub viewer changed; reconnect to verify the account')
    }

    const pageItems = readValidatedPageItems(response, validateGithubPullRequest)
      .filter(pullRequest => pullRequest.state.toLowerCase() === 'closed')
      .map(pullRequest => ({ pullRequest, repository: state.repository }))
      .sort(compareClosedPullRequestEntries)

    const nextUrl = parseGithubNextPageUrl(getResponseLinkHeader(response))
    if (nextUrl && state.seenNextUrls.includes(nextUrl)) {
      throw new Error('Repeated GitHub pagination link')
    }

    state.buffer = pageItems
    state.initialized = true
    state.nextUrl = nextUrl
    if (nextUrl) state.seenNextUrls.push(nextUrl)
  }

  const items: RawGithubClosedPullRequest[] = []
  while (items.length < githubClosedPullRequestsPageSize) {
    for (const state of repoStates) {
      if (
        state.buffer.length === 0 &&
        !fetchedThisPage.has(state.repository.fullName) &&
        (!state.initialized || state.nextUrl !== null)
      ) {
        await refillRepo(state)
      }
    }

    let bestIndex = -1
    for (let index = 0; index < repoStates.length; index++) {
      const head = repoStates[index].buffer[0]
      if (!head) continue
      if (bestIndex === -1 || compareClosedPullRequestEntries(head, repoStates[bestIndex].buffer[0]) < 0) {
        bestIndex = index
      }
    }

    if (bestIndex === -1) break

    const nextEntry = repoStates[bestIndex].buffer.shift()!
    const entryId = getGithubWorkItemId(nextEntry.repository.fullName, 'pullRequest', nextEntry.pullRequest.number)
    if (emittedIds.has(entryId)) continue
    emittedIds.add(entryId)
    items.push(nextEntry)
  }

  if (githubWorkItemCache.getLifecycle() !== lifecycle || githubWorkItemCache.getViewer()?.id !== viewerId) {
    throw new Error('GitHub viewer changed; reconnect to verify the account')
  }

  const hasMore = repoStates.some(state => state.buffer.length > 0 || state.nextUrl !== null)
  const nextPageParam: GithubClosedPullRequestsPageParam | undefined = hasMore
    ? {
        emittedIds: [...emittedIds],
        repos: Object.fromEntries(
          repoStates.map(state => [
            state.repository.fullName,
            {
              buffer: state.buffer,
              initialized: state.initialized,
              nextUrl: state.nextUrl,
              seenNextUrls: state.seenNextUrls,
            },
          ]),
        ),
      }
    : undefined

  return { items, nextPageParam, viewerId }
}

export function toClosedGithubWorkItem(entry: RawGithubClosedPullRequest) {
  return toSyncedGithubPullRequest({
    involvementReasons: [],
    pullRequest: entry.pullRequest,
    repository: entry.repository,
    syncedAt: '',
  })
}

async function readGithubPaginatedPages<T>({
  maxPages,
  onPage,
  parseItem,
  requestFirstPage,
  requestNextPage,
  signal,
}: {
  maxPages: number
  onPage?: () => void
  parseItem: (item: unknown) => T
  requestFirstPage: (signal?: AbortSignal) => Promise<unknown>
  requestNextPage: (url: string, signal?: AbortSignal) => Promise<unknown>
  signal?: AbortSignal
}) {
  const items: T[] = []
  const seenNextUrls = new Set<string>()
  let nextUrl: string | null = null
  let pagesFetched = 0

  while (true) {
    throwIfAborted(signal)
    const response = nextUrl === null ? await requestFirstPage(signal) : await requestNextPage(nextUrl, signal)
    throwIfAborted(signal)

    items.push(...readValidatedPageItems(response, parseItem))
    pagesFetched++
    onPage?.()

    const candidateNextUrl = parseGithubNextPageUrl(getResponseLinkHeader(response))
    if (!candidateNextUrl) break
    if (seenNextUrls.has(candidateNextUrl)) throw new Error('Repeated GitHub pagination link')
    if (pagesFetched >= maxPages) throw new Error('GitHub pagination exceeded page limit')
    seenNextUrls.add(candidateNextUrl)
    nextUrl = candidateNextUrl
  }

  return { items, pagesFetched }
}

function readValidatedPageItems<T>(response: unknown, parseItem: (item: unknown) => T) {
  if (!response || typeof response !== 'object' || !('data' in response) || !Array.isArray(response.data)) {
    throw new Error('Invalid GitHub page response')
  }
  return response.data.map(parseItem)
}

function getResponseLinkHeader(response: unknown) {
  if (!response || typeof response !== 'object' || !('headers' in response)) return undefined
  const headers = (response as { headers?: Record<string, unknown> }).headers
  return headers && typeof headers === 'object' ? (headers.link ?? headers.Link) : undefined
}

function parseGithubNextPageUrl(linkHeader: unknown) {
  if (!linkHeader) return null
  if (typeof linkHeader !== 'string') throw new Error('Invalid GitHub Link header')
  const match = /<([^<>]+)>;\s*rel="next"/i.exec(linkHeader)
  if (!match) return null
  try {
    const parsedUrl = new URL(match[1])
    if (parsedUrl.origin !== githubApiOrigin) throw new Error('Invalid GitHub pagination link')
    return parsedUrl.toString()
  } catch {
    throw new Error('Invalid GitHub pagination link')
  }
}

function validateGithubPullRequest(item: unknown) {
  const pr = item as Partial<GithubPullRequest> | null | undefined
  if (
    !pr ||
    typeof pr !== 'object' ||
    typeof pr.number !== 'number' ||
    typeof pr.title !== 'string' ||
    typeof pr.state !== 'string' ||
    typeof pr.updated_at !== 'string' ||
    typeof pr.html_url !== 'string' ||
    typeof pr.base?.ref !== 'string' ||
    typeof pr.head?.ref !== 'string'
  ) {
    throw new Error('Invalid GitHub pull request response')
  }
  return pr as GithubPullRequest
}

function validateGithubMentionedIssue(item: unknown) {
  const issue = item as Partial<GithubMentionedIssue> | null | undefined
  if (!issue || typeof issue !== 'object' || typeof issue.number !== 'number') {
    throw new Error('Invalid GitHub mentioned issue response')
  }
  return issue as GithubMentionedIssue
}

function isViewerReviewRequested(requestedReviewers: GithubPullRequest['requested_reviewers'], viewer: GithubViewer) {
  if (!requestedReviewers?.length) return false
  const viewerLogin = normalizeGithubUsername(viewer.login)
  return requestedReviewers.some(
    reviewer =>
      Boolean(reviewer) &&
      (reviewer.id === viewer.id ||
        (typeof reviewer.login === 'string' && normalizeGithubUsername(reviewer.login) === viewerLogin)),
  )
}

function getGithubIssueRepositoryFullName(issue: GithubMentionedIssue) {
  if (issue.repository?.full_name) return issue.repository.full_name
  if (!issue.repository_url) return null
  try {
    const segments = new URL(issue.repository_url).pathname.split('/').filter(Boolean)
    const reposIndex = segments.indexOf('repos')
    return reposIndex >= 0 && segments.length >= reposIndex + 3
      ? `${segments[reposIndex + 1]}/${segments[reposIndex + 2]}`
      : null
  } catch {
    return null
  }
}

function compareClosedPullRequestEntries(left: RawGithubClosedPullRequest, right: RawGithubClosedPullRequest) {
  if (left.pullRequest.updated_at !== right.pullRequest.updated_at) {
    return left.pullRequest.updated_at > right.pullRequest.updated_at ? -1 : 1
  }
  const leftId = getGithubWorkItemId(left.repository.fullName, 'pullRequest', left.pullRequest.number)
  const rightId = getGithubWorkItemId(right.repository.fullName, 'pullRequest', right.pullRequest.number)
  return leftId === rightId ? 0 : leftId > rightId ? -1 : 1
}

function mergeGithubWorkItemInvolvementReasons(...reasonGroups: Array<GithubWorkItemInvolvementReason[] | undefined>) {
  const reasons = new Set(reasonGroups.flatMap(reasonGroup => reasonGroup ?? []))
  return (['reviewRequested', 'mentioned'] as const).filter(reason => reasons.has(reason))
}

function toSyncedGithubPullRequest({
  involvementReasons = [],
  pullRequest,
  repository,
  syncedAt,
}: {
  involvementReasons?: GithubWorkItemInvolvementReason[]
  pullRequest: GithubPullRequest
  repository: GithubSelectedRepository
  syncedAt: string
}) {
  const labels = (pullRequest.labels ?? []).flatMap(label => {
    const name = typeof label === 'string' ? label : label.name
    return name ? [{ name }] : []
  })

  return {
    author: pullRequest.user?.login ?? null,
    authorAvatarUrl: pullRequest.user?.avatar_url ?? null,
    baseBranch: pullRequest.base.ref,
    draft: pullRequest.draft === true,
    headBranch: pullRequest.head.ref,
    id: getGithubWorkItemId(repository.fullName, 'pullRequest', pullRequest.number),
    involvementReasons,
    item: { labels },
    number: pullRequest.number,
    repositoryFullName: repository.fullName,
    repositoryOwner: repository.owner,
    repositoryUrl: repository.url,
    state: pullRequest.state,
    syncedAt,
    title: pullRequest.title,
    type: 'pullRequest' as const,
    updatedAt: pullRequest.updated_at,
    url: pullRequest.html_url,
  }
}

export function getGithubWorkItemId(repositoryFullName: string, type: GithubWorkItemType, number: number) {
  return `${repositoryFullName}:${type}:${number}`
}

function throwIfAborted(signal?: AbortSignal) {
  if (!signal?.aborted) return
  throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError')
}

function githubSyncLog(message: string, details?: unknown) {
  if (details === undefined) {
    console.info(`[github sync] ${message}`)
    return
  }

  console.info(`[github sync] ${message}`, details)
}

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
import { type GithubSyncPage, queryClient, queryKeys } from '../../lib/query-client'
import { GithubCommentSchema } from '../../schemas/github-comment'
import { getErrorMessage } from '../../utils/errors'
import { type GithubSelectedRepository } from '../storage/config'
import { useStorage } from '../storage/useStorage'
import { auth } from '../tauri/auth-client'
import { createGithubClient } from './client'
import { commitGithubComments, disableRemovedGithubTriggers, fetchGithubCommentBatches } from './comment-triggers'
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
  const { data } = await queryClient.fetchQuery({
    queryKey: queryKeys.github.viewer({ params: { lifecycle } }),
    queryFn: async context => {
      const github = await createGithubClient()
      throwIfAborted(context.signal)
      const response = await github.rest.users.getAuthenticated({ request: { signal: context.signal } })
      const { data } = response
      if (!data || typeof data.id !== 'number' || typeof data.login !== 'string' || !data.login)
        throw new Error('Invalid GitHub viewer response')
      return response
    },
    gcTime: 0,
    staleTime: Infinity,
  })
  throwIfAborted(signal)
  return githubWorkItemCache.setViewer(
    { avatarUrl: data.avatar_url ?? null, id: data.id, login: data.login },
    lifecycle,
  )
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
    queryFn: context => ensureGithubViewer(context.signal),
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
    repositories: githubAuthenticated && repositoriesLoaded && !repositoriesError ? sortedRepositories : undefined,
    syncNow,
    syncing: syncQuery.isFetching,
    viewer,
  }
}

type GithubSyncQueryOptions = {
  enabled: boolean
  interval: GithubWorkItemSyncIntervalOption
  repositories: GithubSelectedRepository[]
  repositorySignature: string
}

export function githubWorkItemSyncQueryOptions(options: GithubSyncQueryOptions) {
  const { enabled, interval, repositories, repositorySignature } = options
  return queryOptions({
    queryKey: queryKeys.github.workItemSync({
      params: {
        repositories: repositorySignature,
      },
    }),
    queryFn: context => syncGithubWorkItems({ repositories, signal: context.signal }),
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

export function disconnectGithub() {
  return withGithubSessionChange(async () => {
    await disableRemovedGithubTriggers([])
    await auth.disconnectGithub()
    return clearSyncedGithubWorkItems()
  })
}

export async function clearSyncedGithubWorkItems() {
  const count = await githubWorkItemCache.clear()
  await queryClient.cancelQueries({ queryKey: queryKeys.github.all })
  queryClient.removeQueries({ queryKey: queryKeys.github.all })
  return count
}

export async function syncGithubWorkItems(options: GithubWorkItemSyncOptions) {
  const { maxPages = githubMaxSyncPages, repositories, signal } = options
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
    // Revalidate both lists so a cached PR page cannot cause us to skip a new comment permanently.
    const github = await createGithubClient('no-cache')
    githubWorkItemCache.requireCurrent(syncGeneration, repositoryFullNames)

    function requireCurrent() {
      throwIfAborted(signal)
      githubWorkItemCache.requireCurrent(syncGeneration, repositoryFullNames)
    }
    // Read comments first so a PR opened during this sync can be in the following snapshot.
    const comments = await fetchGithubCommentBatches({
      viewer,
      repositories,
      requireCurrent,
      async load(repository, since) {
        const page = await readGithubPaginatedPages({
          source: { generation: syncGeneration, resource: 'comments', repositoryId: repository.id },
          maxPages,
          onPage: requireCurrent,
          parseItem: item => GithubCommentSchema.parse(item),
          requestFirstPage: pageSignal =>
            github.rest.issues.listCommentsForRepo({
              owner: repository.owner,
              repo: repository.name,
              sort: 'created',
              direction: 'asc',
              per_page: 100,
              since,
              request: { signal: pageSignal },
            }),
          requestNextPage: (url, pageSignal) => github.request({ method: 'GET', request: { signal: pageSignal }, url }),
          signal,
        })
        return page.items
      },
    })
    requireCurrent()

    const observedAt = new Map<number, number>()
    for (const repository of repositories) {
      const pageResult = await readGithubPaginatedPages({
        source: { generation: syncGeneration, resource: 'pulls', repositoryId: repository.id },
        maxPages,
        onPage: requireCurrent,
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
      observedAt.set(repository.id, pageResult.observedAt ?? Date.now())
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
      source: { generation: syncGeneration, resource: 'mentions' },
      maxPages,
      onPage: requireCurrent,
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

    for (const batch of comments) {
      try {
        await commitGithubComments({
          batch,
          viewer,
          observedAt: observedAt.get(batch.repository.id) ?? Date.now(),
          findPr: number =>
            syncedWorkItemsById.get(getGithubWorkItemId(batch.repository.fullName, 'pullRequest', number)),
          requireCurrent,
          signal,
        })
      } catch {
        requireCurrent()
        console.warn('[paseo] Could not save GitHub comment progress. Retrying on the next sync.')
      }
    }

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

type GithubClosedPageOptions = {
  pageParam: GithubClosedPullRequestsPageParam
  repositories: GithubSelectedRepository[]
  signal?: AbortSignal
  viewerId: number
}

export async function fetchClosedGithubPullRequestsPage(options: GithubClosedPageOptions) {
  const { pageParam, repositories, signal, viewerId } = options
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
  type RepositoryPageState = (typeof repoStates)[number]
  async function refillRepo(state: RepositoryPageState) {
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

    const nextUrl = parseGithubNextPageUrl(getResponseHeader(response, 'link'))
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

type GithubPaginationOptions<T> = {
  source: GithubSyncPage
  maxPages: number
  onPage?: () => void
  parseItem: (item: unknown) => T
  requestFirstPage: (signal?: AbortSignal) => Promise<unknown>
  requestNextPage: (url: string, signal?: AbortSignal) => Promise<unknown>
  signal?: AbortSignal
}

async function readGithubPaginatedPages<T>(options: GithubPaginationOptions<T>) {
  const { source, maxPages, onPage, parseItem, requestFirstPage, requestNextPage, signal } = options
  const items: T[] = []
  const seenNextUrls = new Set<string>()
  let nextUrl: string | null = null
  let pagesFetched = 0
  let observedAt: number | undefined

  while (true) {
    throwIfAborted(signal)
    // The parent sync owns retries and cancellation. Discard raw pages after each read.
    const response = await queryClient.fetchQuery({
      queryKey: queryKeys.github.syncPage(source, pagesFetched + 1),
      queryFn: () => (nextUrl === null ? requestFirstPage(signal) : requestNextPage(nextUrl, signal)),
      retry: false,
      networkMode: 'always',
      gcTime: 0,
    })
    throwIfAborted(signal)

    if (!pagesFetched) {
      const date = getResponseHeader(response, 'date')
      observedAt = (typeof date === 'string' && Date.parse(date)) || Date.now()
    }
    items.push(...readValidatedPageItems(response, parseItem))
    pagesFetched++
    onPage?.()

    const candidateNextUrl = parseGithubNextPageUrl(getResponseHeader(response, 'link'))
    if (!candidateNextUrl) break
    if (seenNextUrls.has(candidateNextUrl)) throw new Error('Repeated GitHub pagination link')
    if (pagesFetched >= maxPages) throw new Error('GitHub pagination exceeded page limit')
    seenNextUrls.add(candidateNextUrl)
    nextUrl = candidateNextUrl
  }

  return { items, pagesFetched, observedAt }
}

function readValidatedPageItems<T>(response: unknown, parseItem: (item: unknown) => T) {
  if (!response || typeof response !== 'object' || !('data' in response) || !Array.isArray(response.data)) {
    throw new Error('Invalid GitHub page response')
  }
  return response.data.map(parseItem)
}

function getResponseHeader(response: unknown, name: 'link' | 'date') {
  if (!response || typeof response !== 'object' || !('headers' in response)) return undefined
  const headers = (response as { headers?: Record<string, unknown> }).headers
  if (!headers || typeof headers !== 'object') return undefined
  return headers[name] ?? headers[name === 'link' ? 'Link' : 'Date']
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

type GithubPullRequestOptions = {
  involvementReasons?: GithubWorkItemInvolvementReason[]
  pullRequest: GithubPullRequest
  repository: GithubSelectedRepository
  syncedAt: string
}

function toSyncedGithubPullRequest(options: GithubPullRequestOptions) {
  const { involvementReasons = [], pullRequest, repository, syncedAt } = options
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

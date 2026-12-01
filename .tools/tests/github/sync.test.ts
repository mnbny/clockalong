// @vitest-environment happy-dom
import type { GithubSelectedRepository } from '../../../src/services/storage/config'
import type { Root } from 'react-dom/client'

import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'

import { db } from '../../../src/services/db'
import {
  clearSyncedGithubWorkItems,
  ensureGithubViewer,
  fetchClosedGithubPullRequestsPage,
  GithubSyncProvider,
  githubWorkItemSyncQueryOptions,
  syncGithubWorkItems,
  withGithubSessionChange,
} from '../../../src/services/github/sync'
import { githubWorkItemCache } from '../../../src/services/github/work-item-cache'
import { storage } from '../../../src/services/storage/config'

const github = vi.hoisted(() => ({
  getAuthenticated: vi.fn(),
  getPull: vi.fn(),
  listIssues: vi.fn(),
  listPulls: vi.fn(),
  request: vi.fn(),
}))

const authMock = vi.hoisted(() => ({
  loading: false,
  value: { githubAuthenticated: true },
}))

vi.mock('../../../src/hooks/useAppAuth', () => ({
  useAppAuth: () => authMock,
}))

vi.mock('../../../src/services/github/client', () => ({
  createGithubClient: async () => ({
    request: github.request,
    rest: {
      issues: { list: github.listIssues },
      pulls: { get: github.getPull, list: github.listPulls },
      users: { getAuthenticated: github.getAuthenticated },
    },
  }),
}))

const viewer = { avatar_url: 'https://example.test/avatar.png', id: 42, login: 'Viewer' }

function makeRepo(name: string, id = 1): GithubSelectedRepository {
  return {
    fullName: `owner/${name}`,
    id,
    name,
    owner: 'owner',
    private: false,
    url: `https://github.com/owner/${name}`,
  }
}

function makeApiPr(
  number: number,
  overrides: Partial<{
    labels: Array<string | { name: string }>
    requested_reviewers: Array<{ id?: number; login?: string } | null>
    requested_teams: Array<{ slug: string }>
    state: string
    title: string
    updated_at: string
    user: { avatar_url?: string | null; login: string } | null
  }> = {},
) {
  return {
    base: { ref: 'main' },
    head: { ref: `branch-${number}` },
    html_url: `https://github.com/owner/repo/pull/${number}`,
    labels: [],
    number,
    requested_reviewers: [],
    requested_teams: [],
    state: 'open',
    title: `PR ${number}`,
    updated_at: `2026-01-01T00:${String(number % 60).padStart(2, '0')}:00Z`,
    user: { avatar_url: null, login: 'alice' },
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, reject, resolve }
}

let root: Root | undefined
let container: HTMLDivElement | undefined

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  authMock.loading = false
  authMock.value = { githubAuthenticated: true }
  githubWorkItemCache.resume()
  await clearSyncedGithubWorkItems()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

test('hydration guard waits for storage before syncing, survives storage load errors, and clears on explicit empty selection', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'info').mockImplementation(() => {})
  const repo = makeRepo('repo', 1)
  await githubWorkItemCache.replace(
    [
      {
        author: 'alice',
        authorAvatarUrl: null,
        baseBranch: 'main',
        headBranch: 'feat',
        id: 'owner/repo:pullRequest:1',
        item: { labels: [] },
        number: 1,
        repositoryFullName: 'owner/repo',
        repositoryOwner: 'owner',
        repositoryUrl: repo.url,
        state: 'open',
        syncedAt: '2026-01-01T00:00:00Z',
        title: 'Cached PR',
        type: 'pullRequest',
        updatedAt: '2026-01-01T00:00:00Z',
        url: `${repo.url}/pull/1`,
      },
    ],
    githubWorkItemCache.beginSync([repo.fullName]),
    { repositories: [repo.fullName] },
    { avatarUrl: viewer.avatar_url, id: viewer.id, login: viewer.login },
  )

  github.getAuthenticated.mockResolvedValue({ data: viewer })
  github.listPulls.mockResolvedValue({ data: [makeApiPr(1)], headers: {} })
  github.listIssues.mockResolvedValue({ data: [], headers: {} })

  const pendingRepos = deferred<GithubSelectedRepository[]>()
  const keyListeners = new Map<string, (value: unknown) => void>()
  vi.spyOn(storage, 'get').mockImplementation(async key => {
    if (key === 'githubSelectedRepositories') return pendingRepos.promise
    return storage.config[key].default
  })
  vi.spyOn(storage, 'onKeyChange').mockImplementation(async (key, listener) => {
    keyListeners.set(String(key), listener as (value: unknown) => void)
    return () => {
      keyListeners.delete(String(key))
    }
  })

  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await act(async () => {
    root!.render(createElement(QueryClientProvider, { client }, createElement(GithubSyncProvider)))
  })

  // Before storage resolves, cached rows must NOT be wiped.
  expect(await db.githubWorkItems.count()).toBe(1)
  expect(github.listPulls).not.toHaveBeenCalled()

  // A storage load error must NOT be treated as an empty repository selection.
  await act(async () => {
    pendingRepos.reject(new Error('store corrupted'))
    await pendingRepos.promise.catch(() => {})
  })
  expect(await db.githubWorkItems.count()).toBe(1)
  expect(github.listPulls).not.toHaveBeenCalled()

  // Once an explicit empty repository selection is loaded, the Dexie cache clears.
  await act(async () => {
    keyListeners.get('githubSelectedRepositories')?.([])
  })
  await vi.waitFor(async () => expect(await db.githubWorkItems.count()).toBe(0))
  client.clear()
})

test('101-PR multi-page scan reconciles missing PRs, detects direct review requests and GET /issues mentions', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  const repo = makeRepo('repo', 1)
  const page2Url =
    'https://api.github.com/repos/owner/repo/pulls?state=open&sort=created&direction=asc&per_page=100&page=2'
  const issuesPage2Url =
    'https://api.github.com/issues?filter=mentioned&state=open&sort=created&direction=asc&per_page=100&page=2'

  // Seed previously cached PRs that closed and should be reconciled out.
  const seeded = [102, 103, 104].map(number => ({
    author: 'alice',
    authorAvatarUrl: null,
    baseBranch: 'main',
    headBranch: `branch-${number}`,
    id: `owner/repo:pullRequest:${number}`,
    involvementReasons: ['mentioned' as const],
    item: { labels: [] },
    number,
    repositoryFullName: repo.fullName,
    repositoryOwner: repo.owner,
    repositoryUrl: repo.url,
    state: 'open',
    syncedAt: '2026-01-01T00:00:00Z',
    title: `Seeded ${number}`,
    type: 'pullRequest' as const,
    updatedAt: '2026-01-01T00:00:00Z',
    url: `${repo.url}/pull/${number}`,
  }))
  await githubWorkItemCache.replace(
    seeded,
    githubWorkItemCache.beginSync([repo.fullName]),
    { repositories: [repo.fullName] },
    { avatarUrl: viewer.avatar_url, id: viewer.id, login: viewer.login },
  )

  github.getAuthenticated.mockResolvedValue({ data: viewer })
  // Page 1 returns PRs #1..#100 (PR #1 requested by viewer id, PR #2 by case-insensitive login, PR #3 team-only ignored).
  const page1Prs = Array.from({ length: 100 }, (_, index) => {
    const number = index + 1
    if (number === 1) return makeApiPr(1, { requested_reviewers: [{ id: 42, login: 'renamed' }] })
    if (number === 2) return makeApiPr(2, { requested_reviewers: [{ id: 99, login: 'VIEWER' }] })
    if (number === 3) return makeApiPr(3, { requested_teams: [{ slug: 'core' }] })
    return makeApiPr(number)
  })
  github.listPulls.mockResolvedValue({
    data: page1Prs,
    headers: { link: `<${page2Url}>; rel="next"` },
  })
  github.request.mockImplementation(async ({ url }) => {
    if (url === page2Url) {
      return { data: [makeApiPr(105)], headers: {} }
    }
    if (url === issuesPage2Url) {
      return {
        data: [
          // Fallback repository_url matching for PR #105
          { number: 105, pull_request: {}, repository_url: 'https://api.github.com/repos/owner/repo' },
          // Non-PR issue should be skipped
          { number: 5, repository: { full_name: 'owner/repo' } },
        ],
        headers: {},
      }
    }
    throw new Error(`Unexpected URL: ${url}`)
  })
  github.listIssues.mockResolvedValue({
    data: [
      // Direct repository.full_name match on PR #1 (already reviewRequested)
      { number: 1, pull_request: {}, repository: { full_name: 'owner/repo' } },
      // Out-of-scope repo ignored
      { number: 1, pull_request: {}, repository: { full_name: 'other/repo' } },
    ],
    headers: { link: `<${issuesPage2Url}>; rel="next"` },
  })

  const result = await syncGithubWorkItems({ repositories: [repo] })
  expect(result.pullRequestsFetched).toBe(101)
  expect(result.itemsDeleted).toBe(3)
  expect(github.listPulls).toHaveBeenCalledWith(
    expect.objectContaining({
      direction: 'asc',
      owner: 'owner',
      per_page: 100,
      repo: 'repo',
      sort: 'created',
      state: 'open',
    }),
  )
  expect(github.listIssues).toHaveBeenCalledWith(
    expect.objectContaining({
      direction: 'asc',
      filter: 'mentioned',
      per_page: 100,
      sort: 'created',
      state: 'open',
    }),
  )
  expect((await db.githubWorkItems.get('owner/repo:pullRequest:1'))?.involvementReasons).toEqual([
    'reviewRequested',
    'mentioned',
  ])
  expect((await db.githubWorkItems.get('owner/repo:pullRequest:2'))?.involvementReasons).toEqual(['reviewRequested'])
  expect((await db.githubWorkItems.get('owner/repo:pullRequest:3'))?.involvementReasons).toEqual([])
  expect((await db.githubWorkItems.get('owner/repo:pullRequest:105'))?.involvementReasons).toEqual(['mentioned'])
  expect(await db.githubWorkItems.get('owner/repo:pullRequest:102')).toBeUndefined()
  expect(await db.githubWorkItems.get('owner/repo:pullRequest:103')).toBeUndefined()
  expect(await db.githubWorkItems.get('owner/repo:pullRequest:104')).toBeUndefined()
})

test('HTTP 409, later-page failure, repeated next URL, malformed page, and safety page cap leave Dexie and revision intact', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  const repo = makeRepo('repo', 1)
  github.getAuthenticated.mockResolvedValue({ data: viewer })
  github.listPulls.mockResolvedValueOnce({ data: [makeApiPr(1, { title: 'Saved PR' })], headers: {} })
  github.listIssues.mockResolvedValue({ data: [], headers: {} })

  await syncGithubWorkItems({ repositories: [repo] })
  const revisionBefore = (await db.githubCacheMeta.get('revision'))?.revision
  expect((await db.githubWorkItems.toArray()).map(row => row.title)).toEqual(['Saved PR'])

  // HTTP 409 must fail (never treated as empty final page).
  github.listPulls.mockRejectedValueOnce(Object.assign(new Error('Git Repository is empty'), { status: 409 }))
  await expect(syncGithubWorkItems({ repositories: [repo] })).rejects.toThrow('Git Repository is empty')
  expect((await db.githubWorkItems.toArray()).map(row => row.title)).toEqual(['Saved PR'])
  expect((await db.githubCacheMeta.get('revision'))?.revision).toBe(revisionBefore)

  // Later-page failure preserves Dexie and revision.
  const page2Url = 'https://api.github.com/repos/owner/repo/pulls?page=2'
  github.listPulls.mockResolvedValueOnce({ data: [makeApiPr(2)], headers: { link: `<${page2Url}>; rel="next"` } })
  github.request.mockRejectedValueOnce(new Error('network reset on page 2'))
  await expect(syncGithubWorkItems({ repositories: [repo] })).rejects.toThrow('network reset on page 2')
  expect((await db.githubWorkItems.toArray()).map(row => row.title)).toEqual(['Saved PR'])
  expect((await db.githubCacheMeta.get('revision'))?.revision).toBe(revisionBefore)

  // Repeated next URL fails cleanly.
  github.listPulls.mockResolvedValueOnce({ data: [makeApiPr(2)], headers: { link: `<${page2Url}>; rel="next"` } })
  github.request.mockResolvedValueOnce({ data: [makeApiPr(3)], headers: { link: `<${page2Url}>; rel="next"` } })
  await expect(syncGithubWorkItems({ repositories: [repo] })).rejects.toThrow('Repeated GitHub pagination link')
  expect((await db.githubWorkItems.toArray()).map(row => row.title)).toEqual(['Saved PR'])
  expect((await db.githubCacheMeta.get('revision'))?.revision).toBe(revisionBefore)

  // Malformed page response fails cleanly.
  github.listPulls.mockResolvedValueOnce({ data: [{ number: 'not-a-number' }], headers: {} })
  await expect(syncGithubWorkItems({ repositories: [repo] })).rejects.toThrow('Invalid GitHub pull request')
  expect((await db.githubWorkItems.toArray()).map(row => row.title)).toEqual(['Saved PR'])
  expect((await db.githubCacheMeta.get('revision'))?.revision).toBe(revisionBefore)

  // Hitting the safety page cap fails without deleting.
  github.listPulls.mockResolvedValueOnce({
    data: [makeApiPr(2)],
    headers: { link: '<https://api.github.com/repos/owner/repo/pulls?page=2>; rel="next"' },
  })
  github.request.mockResolvedValueOnce({
    data: [makeApiPr(3)],
    headers: { link: '<https://api.github.com/repos/owner/repo/pulls?page=3>; rel="next"' },
  })
  await expect(syncGithubWorkItems({ maxPages: 2, repositories: [repo] })).rejects.toThrow('page limit')
  expect((await db.githubWorkItems.toArray()).map(row => row.title)).toEqual(['Saved PR'])
  expect((await db.githubCacheMeta.get('revision'))?.revision).toBe(revisionBefore)
})

test('rapid A -> B -> A repo switch reconciles within staleTime and blocks superseded in-flight writes', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  const repoA = makeRepo('alpha', 1)
  const repoB = makeRepo('beta', 2)
  github.getAuthenticated.mockResolvedValue({ data: viewer })
  github.listIssues.mockResolvedValue({ data: [], headers: {} })
  github.listPulls.mockImplementation(async ({ repo }) => ({
    data: [makeApiPr(repo === 'alpha' ? 1 : 2, { title: `${repo} PR` })],
    headers: {},
  }))

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const optionsFor = (repos: GithubSelectedRepository[]) =>
    githubWorkItemSyncQueryOptions({
      enabled: true,
      interval: 'manual',
      repositories: repos,
      repositorySignature: repos
        .map(r => r.fullName)
        .sort()
        .join('|'),
    })

  try {
    // A commits -> B commits -> switch back to A within 60s staleTime must still reconcile Dexie back to A.
    await client.fetchQuery(optionsFor([repoA]))
    expect((await db.githubWorkItems.toArray()).map(row => row.id)).toEqual(['owner/alpha:pullRequest:1'])

    await client.fetchQuery(optionsFor([repoB]))
    expect((await db.githubWorkItems.toArray()).map(row => row.id)).toEqual(['owner/beta:pullRequest:2'])

    await client.fetchQuery(optionsFor([repoA]))
    expect((await db.githubWorkItems.toArray()).map(row => row.id)).toEqual(['owner/alpha:pullRequest:1'])

    // Now test in-flight B superseded when active selection switches back to A before B resolves.
    const slowB = deferred<{ data: unknown[]; headers: Record<string, string> }>()
    github.listPulls.mockImplementationOnce(async () => slowB.promise)
    githubWorkItemCache.setActiveScope([repoB.fullName])
    const pendingB = syncGithubWorkItems({ repositories: [repoB] })
    await vi.waitFor(() => expect(github.listPulls).toHaveBeenCalledTimes(4))

    // User switches active scope back to A while B is still in flight.
    githubWorkItemCache.setActiveScope([repoA.fullName])
    slowB.resolve({ data: [makeApiPr(2, { title: 'Late beta PR' })], headers: {} })
    await expect(pendingB).rejects.toThrow('superseded')
    expect((await db.githubWorkItems.toArray()).map(row => row.id)).toEqual(['owner/alpha:pullRequest:1'])
  } finally {
    client.clear()
  }
})

test('viewer lookup is shared per auth session and reset on session change', async () => {
  github.getAuthenticated.mockResolvedValue({ data: viewer })
  const [first, second] = await Promise.all([ensureGithubViewer(), ensureGithubViewer()])
  expect(first).toEqual({ avatarUrl: viewer.avatar_url, id: 42, login: 'Viewer' })
  expect(second).toEqual(first)
  expect(github.getAuthenticated).toHaveBeenCalledTimes(1)

  await withGithubSessionChange(async () => {
    expect(() => githubWorkItemCache.beginSync()).toThrow('account is changing')
  })
  expect(githubWorkItemCache.getViewer()).toBeNull()

  github.getAuthenticated.mockResolvedValueOnce({ data: { avatar_url: null, id: 99, login: 'NextUser' } })
  const nextViewer = await ensureGithubViewer()
  expect(nextViewer).toEqual({ avatarUrl: null, id: 99, login: 'NextUser' })
  expect(github.getAuthenticated).toHaveBeenCalledTimes(2)
})

test('closed PR pagination fetches 15 per page for single repo and buffers/merges newest 15 across multiple repos', async () => {
  const repoA = makeRepo('alpha', 1)
  const repoB = makeRepo('beta', 2)
  github.getAuthenticated.mockResolvedValue({ data: viewer })
  await ensureGithubViewer()

  // Single repo: 1 page = 1 request of 15.
  const singlePage1 = Array.from({ length: 15 }, (_, index) =>
    makeApiPr(30 - index, {
      state: 'closed',
      title: `Closed ${30 - index}`,
      updated_at: `2026-01-${String(30 - index).padStart(2, '0')}T00:00:00Z`,
    }),
  )
  const singlePage2Url = 'https://api.github.com/repos/owner/alpha/pulls?state=closed&per_page=15&page=2'
  github.listPulls.mockResolvedValueOnce({ data: singlePage1, headers: { link: `<${singlePage2Url}>; rel="next"` } })
  github.request.mockResolvedValueOnce({
    data: [makeApiPr(1, { state: 'closed', title: 'Closed 1', updated_at: '2026-01-01T00:00:00Z' })],
    headers: {},
  })

  const page1 = await fetchClosedGithubPullRequestsPage({
    pageParam: null,
    repositories: [repoA],
    viewerId: viewer.id,
  })
  expect(github.listPulls).toHaveBeenCalledTimes(1)
  expect(github.listPulls).toHaveBeenCalledWith(
    expect.objectContaining({ direction: 'desc', per_page: 15, sort: 'updated', state: 'closed' }),
  )
  expect(page1.items).toHaveLength(15)
  expect(page1.nextPageParam).toBeDefined()
  expect(await db.githubWorkItems.count()).toBe(0)

  const page2 = await fetchClosedGithubPullRequestsPage({
    pageParam: page1.nextPageParam!,
    repositories: [repoA],
    viewerId: viewer.id,
  })
  expect(github.request).toHaveBeenCalledTimes(1)
  expect(page2.items.map(entry => entry.pullRequest.number)).toEqual([1])
  expect(page2.nextPageParam).toBeUndefined()

  // Multi-repo merge: buffer remaining items & cursors, merge newest 15 by (updatedAt desc, id desc).
  github.listPulls.mockReset()
  github.request.mockReset()
  const alphaPage2Url = 'https://api.github.com/repos/owner/alpha/pulls?state=closed&page=2'
  const alphaPage1 = Array.from({ length: 15 }, (_, i) => {
    const rank = 40 - i * 2 // 40, 38, ..., 12
    return makeApiPr(rank, {
      state: 'closed',
      title: `A-${rank}`,
      updated_at: `2026-01-01T00:${String(rank).padStart(2, '0')}:00Z`,
    })
  })
  const betaPage1 = Array.from({ length: 15 }, (_, i) => {
    const rank = 39 - i * 2 // 39, 37, ..., 11
    return makeApiPr(rank, {
      state: 'closed',
      title: `B-${rank}`,
      updated_at: `2026-01-01T00:${String(rank).padStart(2, '0')}:00Z`,
    })
  })
  github.listPulls.mockImplementation(async ({ repo }) =>
    repo === 'alpha'
      ? { data: alphaPage1, headers: { link: `<${alphaPage2Url}>; rel="next"` } }
      : { data: betaPage1, headers: {} },
  )
  github.request.mockResolvedValueOnce({
    data: [makeApiPr(10, { state: 'closed', title: 'A-10', updated_at: '2026-01-01T00:10:00Z' })],
    headers: {},
  })

  const merged1 = await fetchClosedGithubPullRequestsPage({
    pageParam: null,
    repositories: [repoB, repoA],
    viewerId: viewer.id,
  })
  expect(github.listPulls).toHaveBeenCalledTimes(2)
  expect(merged1.items.map(entry => entry.pullRequest.title)).toEqual([
    'A-40',
    'B-39',
    'A-38',
    'B-37',
    'A-36',
    'B-35',
    'A-34',
    'B-33',
    'A-32',
    'B-31',
    'A-30',
    'B-29',
    'A-28',
    'B-27',
    'A-26',
  ])
  expect(merged1.nextPageParam).toBeDefined()

  // Page 2 uses buffered entries and refills alpha once alpha's buffer runs dry mid-page.
  const merged2 = await fetchClosedGithubPullRequestsPage({
    pageParam: merged1.nextPageParam!,
    repositories: [repoA, repoB],
    viewerId: viewer.id,
  })
  expect(merged2.items.map(entry => entry.pullRequest.title)).toEqual([
    'B-25',
    'A-24',
    'B-23',
    'A-22',
    'B-21',
    'A-20',
    'B-19',
    'A-18',
    'B-17',
    'A-16',
    'B-15',
    'A-14',
    'B-13',
    'A-12',
    'B-11',
  ])
  expect(github.request).toHaveBeenCalledTimes(1)

  const merged3 = await fetchClosedGithubPullRequestsPage({
    pageParam: merged2.nextPageParam!,
    repositories: [repoA, repoB],
    viewerId: viewer.id,
  })
  expect(merged3.items.map(entry => entry.pullRequest.title)).toEqual(['A-10'])
  expect(merged3.nextPageParam).toBeUndefined()
  expect(await db.githubWorkItems.count()).toBe(0)
})

test('manual sync fetches an empty cache on mount and preserves it on failure', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  const repository = makeRepo('repo', 1)
  github.getAuthenticated.mockResolvedValue({ data: viewer })
  github.listPulls.mockResolvedValue({
    data: [{ ...makeApiPr(7, { title: 'A PR' }), body: 'do not store the raw response' }],
    headers: {},
  })
  github.listIssues.mockResolvedValue({ data: [], headers: {} })
  const options = githubWorkItemSyncQueryOptions({
    enabled: true,
    interval: 'manual',
    repositories: [repository],
    repositorySignature: repository.fullName,
  })
  expect(options.refetchInterval).toBe(false)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const observer = new QueryObserver(client, options)
  const unsubscribe = observer.subscribe(() => {})
  try {
    await vi.waitFor(() => expect(observer.getCurrentResult().isSuccess).toBe(true))
    expect(github.listPulls).toHaveBeenCalledOnce()
    expect((await db.githubWorkItems.toArray()).map(row => row.title)).toEqual(['A PR'])
    expect((await db.githubWorkItems.toArray())[0].item).toEqual({ labels: [] })

    github.listIssues.mockRejectedValueOnce(new Error('partial fetch failed'))
    await observer.refetch()
    expect(observer.getCurrentResult().isError).toBe(true)
    expect((await db.githubWorkItems.toArray()).map(row => row.title)).toEqual(['A PR'])
  } finally {
    unsubscribe()
    client.clear()
  }
})

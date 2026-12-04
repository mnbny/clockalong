import type { GithubSelectedRepository } from '../../../src/services/storage/config'

import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'

import { db } from '../../../src/services/db'
import {
  clearSyncedGithubWorkItems,
  ensureGithubViewer,
  fetchClosedGithubPullRequestsPage,
  githubWorkItemSyncQueryOptions,
  syncGithubWorkItems,
  toClosedGithubWorkItem,
} from '../../../src/services/github/sync'
import { githubWorkItemCache } from '../../../src/services/github/work-item-cache'

const github = vi.hoisted(() => ({
  getAuthenticated: vi.fn(),
  getPull: vi.fn(),
  listIssues: vi.fn(),
  listPulls: vi.fn(),
  request: vi.fn(),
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
    draft: boolean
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

afterEach(async () => {
  githubWorkItemCache.resume()
  await clearSyncedGithubWorkItems()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

test('101-PR multi-page scan reconciles missing PRs, detects direct review requests and GET /issues mentions', async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {})
  const repo = makeRepo('repo', 1)
  const page2Url =
    'https://api.github.com/repos/owner/repo/pulls?state=open&sort=created&direction=asc&per_page=100&page=2'
  const issuesPage2Url =
    'https://api.github.com/issues?filter=mentioned&state=open&sort=created&direction=asc&per_page=100&page=2'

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
  const page1Prs = Array.from({ length: 100 }, (_, index) => {
    const number = index + 1
    if (number === 1) return makeApiPr(1, { draft: true, requested_reviewers: [{ id: 42, login: 'renamed' }] })
    if (number === 2) return makeApiPr(2, { requested_reviewers: [{ id: 99, login: 'VIEWER' }] })
    if (number === 3) return makeApiPr(3, { draft: false, requested_teams: [{ slug: 'core' }] })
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
          { number: 105, pull_request: {}, repository_url: 'https://api.github.com/repos/owner/repo' },
          { number: 5, repository: { full_name: 'owner/repo' } },
        ],
        headers: {},
      }
    }
    throw new Error(`Unexpected URL: ${url}`)
  })
  github.listIssues.mockResolvedValue({
    data: [
      { number: 1, pull_request: {}, repository: { full_name: 'owner/repo' } },
      { number: 1, pull_request: {}, repository: { full_name: 'other/repo' } },
    ],
    headers: { link: `<${issuesPage2Url}>; rel="next"` },
  })

  const result = await syncGithubWorkItems({ repositories: [repo] })
  expect(result.pullRequestsFetched).toBe(101)
  expect(result.itemsDeleted).toBe(3)
  expect((await db.githubWorkItems.get('owner/repo:pullRequest:1'))?.involvementReasons).toEqual([
    'reviewRequested',
    'mentioned',
  ])
  expect((await db.githubWorkItems.get('owner/repo:pullRequest:1'))?.draft).toBe(true)
  expect((await db.githubWorkItems.get('owner/repo:pullRequest:2'))?.involvementReasons).toEqual(['reviewRequested'])
  expect((await db.githubWorkItems.get('owner/repo:pullRequest:2'))?.draft).toBe(false)
  expect((await db.githubWorkItems.get('owner/repo:pullRequest:3'))?.involvementReasons).toEqual([])
  expect((await db.githubWorkItems.get('owner/repo:pullRequest:3'))?.draft).toBe(false)
  expect((await db.githubWorkItems.get('owner/repo:pullRequest:105'))?.involvementReasons).toEqual(['mentioned'])
  expect(await db.githubWorkItems.get('owner/repo:pullRequest:102')).toBeUndefined()
  expect(await db.githubWorkItems.get('owner/repo:pullRequest:103')).toBeUndefined()
  expect(await db.githubWorkItems.get('owner/repo:pullRequest:104')).toBeUndefined()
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
    await client.fetchQuery(optionsFor([repoA]))
    expect((await db.githubWorkItems.toArray()).map(row => row.id)).toEqual(['owner/alpha:pullRequest:1'])

    await client.fetchQuery(optionsFor([repoB]))
    expect((await db.githubWorkItems.toArray()).map(row => row.id)).toEqual(['owner/beta:pullRequest:2'])

    await client.fetchQuery(optionsFor([repoA]))
    expect((await db.githubWorkItems.toArray()).map(row => row.id)).toEqual(['owner/alpha:pullRequest:1'])

    const slowB = deferred<{ data: unknown[]; headers: Record<string, string> }>()
    let startedB = false
    github.listPulls.mockImplementationOnce(async () => {
      startedB = true
      return slowB.promise
    })
    githubWorkItemCache.setActiveScope([repoB.fullName])
    const pendingB = syncGithubWorkItems({ repositories: [repoB] })
    await vi.waitFor(() => expect(startedB).toBe(true))

    githubWorkItemCache.setActiveScope([repoA.fullName])
    slowB.resolve({ data: [makeApiPr(2, { title: 'Late beta PR' })], headers: {} })
    await expect(pendingB).rejects.toThrow('superseded')
    expect((await db.githubWorkItems.toArray()).map(row => row.id)).toEqual(['owner/alpha:pullRequest:1'])
  } finally {
    client.clear()
  }
})

test('closed PR pagination buffers and merges newest 15 across multiple repos with mid-page refill', async () => {
  const repoA = makeRepo('alpha', 1)
  const repoB = makeRepo('beta', 2)
  github.getAuthenticated.mockResolvedValue({ data: viewer })
  await ensureGithubViewer()

  const alphaPage2Url = 'https://api.github.com/repos/owner/alpha/pulls?state=closed&page=2'
  const alphaPage1 = Array.from({ length: 15 }, (_, i) => {
    const rank = 40 - i * 2 // 40, 38, ..., 12
    return makeApiPr(rank, {
      draft: rank === 40,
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
  expect(toClosedGithubWorkItem(merged1.items[0]).draft).toBe(true)
  expect(toClosedGithubWorkItem(merged1.items[1]).draft).toBe(false)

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

  const merged3 = await fetchClosedGithubPullRequestsPage({
    pageParam: merged2.nextPageParam!,
    repositories: [repoA, repoB],
    viewerId: viewer.id,
  })
  expect(merged3.items.map(entry => entry.pullRequest.title)).toEqual(['A-10'])
  expect(merged3.nextPageParam).toBeUndefined()
  expect(await db.githubWorkItems.count()).toBe(0)
})

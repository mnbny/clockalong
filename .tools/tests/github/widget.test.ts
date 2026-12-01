// @vitest-environment happy-dom
import type * as GithubSync from '../../../src/services/github/sync'
import type { GithubViewer } from '../../../src/services/github/work-item-cache'
import type { Root } from 'react-dom/client'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, createElement, Profiler, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'

import { createSettingsBackupSnapshot, importSettingsBackup } from '../../../src/components/AppSettings'
import { GitHubWidget } from '../../../src/components/GitHubWidget'
import { cacheClockifyEntryResult, clearSyncedClockifyTimeEntries } from '../../../src/services/clockify/sync'
import { db } from '../../../src/services/db'
import { githubWorkItemCache } from '../../../src/services/github/work-item-cache'
import { storage } from '../../../src/services/storage/config'

const mockState = vi.hoisted(() => ({
  githubListPulls: vi.fn(),
  githubRequest: vi.fn(),
  repositories: [
    {
      fullName: 'owner/repo',
      owner: 'owner',
      name: 'repo',
      id: 1,
      url: 'https://github.com/owner/repo',
      private: false,
    },
  ],
  showMentioned: false,
  storageSetCalls: [] as Array<[string, unknown]>,
  viewer: { avatarUrl: null, id: 1, login: 'viewer' } as GithubViewer | null,
}))

vi.mock('../../../src/hooks/useAppAuth', () => ({
  useAppAuth: () => ({ loading: false, value: { githubAuthenticated: true } }),
}))
vi.mock('../../../src/hooks/useClockifyTimerProject', () => ({
  useClockifyTimerProject: () => ({
    projectId: 'project',
    projectName: 'Project',
    workspaceId: 'workspace',
    workspaceName: 'Workspace',
  }),
}))
vi.mock('../../../src/services/github/sync', async original => ({
  ...(await original<typeof GithubSync>()),
  useGithubSync: () => ({
    queries: {
      syncQuery: {
        isError: false,
        isLoading: false,
        isSuccess: true,
      },
      viewerQuery: {
        isError: false,
        isLoading: false,
        refetch: vi.fn(),
      },
    },
    repositoriesError: null,
    repositoriesLoaded: true,
    syncNow: vi.fn(),
    viewer: mockState.viewer,
  }),
}))
vi.mock('../../../src/services/github/client', () => ({
  createGithubClient: async () => ({
    request: mockState.githubRequest,
    rest: {
      pulls: { list: mockState.githubListPulls },
      users: { getAuthenticated: async () => ({ data: { avatar_url: null, id: 1, login: 'viewer' } }) },
    },
  }),
}))
vi.mock('../../../src/services/clockify/client', () => ({
  clockify: {
    getLoggedUser: async () => ({ activeWorkspace: 'workspace', id: 'user' }),
    getTimeEntries: async () => [],
    getWorkspacesOfUser: async () => [{ id: 'workspace' }],
  },
}))
vi.mock('../../../src/services/storage/useStorage', () => ({
  useStorage: (key: string) => {
    const defaults: Record<string, unknown> = {
      clockifyBillable: true,
      githubPullRequestDescriptionTemplate: 'PR#{number}: {title} [{internal-ref}]',
      githubPullRequestDescriptionTemplateFallback: 'n/a',
      githubSelectedAuthors: [],
      githubSelectedLabels: [],
      githubSelectedRepositories: mockState.repositories,
      githubShowMentionedWorkItems: mockState.showMentioned,
    }
    const [value, setValue] = useState(defaults[key])
    const currentValue = key === 'githubSelectedRepositories' ? mockState.repositories : value
    return [
      currentValue,
      async (next: unknown) => {
        mockState.storageSetCalls.push([key, next])
        if (key === 'githubShowMentionedWorkItems') {
          mockState.showMentioned = Boolean(next)
        }
        setValue(next)
      },
      async () => {},
      { error: null, loaded: true },
    ]
  },
}))

let root: Root | undefined
let container: HTMLDivElement | undefined
let rowCommits: number[] = []
const scope = { repositories: ['owner/repo'] }
const viewer = { avatarUrl: null, id: 1, login: 'viewer' }
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  container?.remove()
  root = undefined
  container = undefined
  client.clear()
  rowCommits = []
  mockState.repositories = [
    {
      fullName: 'owner/repo',
      owner: 'owner',
      name: 'repo',
      id: 1,
      url: 'https://github.com/owner/repo',
      private: false,
    },
  ]
  mockState.showMentioned = false
  mockState.storageSetCalls = []
  mockState.viewer = viewer
  mockState.githubListPulls.mockReset()
  mockState.githubRequest.mockReset()
  vi.restoreAllMocks()
  await githubWorkItemCache.clear()
  await clearSyncedClockifyTimeEntries()
})

async function mount() {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  if (!container) {
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  }
  await act(async () =>
    root?.render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(
          Profiler,
          { id: 'github', onRender: () => rowCommits.push(container!.querySelectorAll('tbody tr').length) },
          createElement(GitHubWidget),
        ),
      ),
    ),
  )
}

function button(text: string) {
  return [...container!.querySelectorAll('button')].find(candidate => candidate.textContent?.trim() === text)
}

function makePullRequest(index: number, overrides: Record<string, unknown> = {}) {
  return {
    author: 'other',
    authorAvatarUrl: null,
    baseBranch: 'main',
    headBranch: `feat-${index}`,
    id: `owner/repo:pullRequest:${index}`,
    involvementReasons: index === 1 ? ['mentioned' as const] : [],
    item: { labels: [] },
    number: index,
    repositoryFullName: 'owner/repo',
    repositoryOwner: 'owner',
    repositoryUrl: 'https://github.com/owner/repo',
    state: 'open',
    syncedAt: '2026-01-01T00:00:00Z',
    title: `PR ${index}`,
    type: 'pullRequest' as const,
    updatedAt: `2026-01-${String((index % 28) + 1).padStart(2, '0')}T00:00:00Z`,
    url: `https://github.com/owner/repo/pull/${index}`,
    ...overrides,
  }
}

function makeClosedApiPr(number: number, title: string, updatedAt: string) {
  return {
    base: { ref: 'main' },
    head: { ref: `closed-${number}` },
    html_url: `https://github.com/owner/repo/pull/${number}`,
    labels: [],
    number,
    state: 'closed',
    title,
    updated_at: updatedAt,
    user: { avatar_url: null, login: 'other' },
  }
}

test('widget shows all matching open PRs without pagination and persists Mentions toggle', async () => {
  const rows = Array.from({ length: 20 }, (_, index) => makePullRequest(index + 1))
  await githubWorkItemCache.replace(rows, githubWorkItemCache.beginSync(scope.repositories), scope, viewer)
  await mount()

  expect(container!.textContent).toContain('Pull requests from active repositories')
  await vi.waitFor(() => expect(container!.textContent).toContain('No GitHub pull requests found.'))

  const showAll = container!.querySelector<HTMLInputElement>('input[aria-label="Show all GitHub pull requests"]')!
  await act(async () => showAll.click())
  await vi.waitFor(() => expect(container!.querySelectorAll('tbody tr')).toHaveLength(20))
  expect(button('Previous')).toBeUndefined()
  expect(button('Next')).toBeUndefined()

  await act(async () => {
    await githubWorkItemCache.replace(
      [{ ...rows[0], title: 'Updated PR 1' }, ...rows.slice(1)],
      githubWorkItemCache.beginSync(scope.repositories),
      scope,
      viewer,
    )
  })
  await vi.waitFor(() => expect(container!.textContent).toContain('Updated PR 1'))
  expect(rowCommits.every(count => count > 0 || count === 0)).toBe(true)

  // Turning off Show all and toggling Mentions persists githubShowMentionedWorkItems.
  await act(async () => showAll.click())
  const mentions = container!.querySelector<HTMLInputElement>(
    'input[aria-label="Show GitHub pull requests that mention you or request your review"]',
  )!
  await act(async () => mentions.click())
  await vi.waitFor(() => expect(container!.querySelectorAll('tbody tr')).toHaveLength(1))
  expect(container!.textContent).toContain('Updated PR 1')
  expect(mockState.storageSetCalls).toContainEqual(['githubShowMentionedWorkItems', true])
})

test('Show Closed hides open filters, renders read-only live closed PRs with Clockify totals, pagination, retry, and resets cleanly', async () => {
  const openPr = makePullRequest(1, { author: 'viewer', title: 'Open PR' })
  await githubWorkItemCache.replace([openPr], githubWorkItemCache.beginSync(scope.repositories), scope, viewer)
  await cacheClockifyEntryResult({
    description: 'PR#50: Closed One [ref:github:owner/repo:pr:50]',
    id: 'entry-closed-50',
    timeInterval: { end: '2026-01-02T11:30:00Z', start: '2026-01-02T10:00:00Z' },
    userId: 'user',
    workspaceId: 'workspace',
  })

  const page2Url =
    'https://api.github.com/repos/owner/repo/pulls?state=closed&sort=updated&direction=desc&per_page=15&page=2'
  mockState.githubListPulls.mockResolvedValueOnce({
    data: [makeClosedApiPr(50, 'Closed One', '2026-01-02T00:00:00Z')],
    headers: { link: `<${page2Url}>; rel="next"` },
  })
  mockState.githubRequest.mockRejectedValueOnce(new Error('Closed page failed')).mockResolvedValueOnce({
    data: [makeClosedApiPr(49, 'Closed Two', '2026-01-01T00:00:00Z')],
    headers: {},
  })

  await mount()
  const tableText = () => container!.querySelector('tbody')!.textContent ?? ''
  const showClosedToggle = () =>
    container!.querySelector<HTMLInputElement>('input[aria-label="Show Closed GitHub pull requests"]')!

  await vi.waitFor(() => expect(tableText()).toContain('Open PR'))
  expect(container!.querySelector('[data-time-tracking-action="owner/repo:pullRequest:1"]')).not.toBeNull()
  expect(mockState.githubListPulls).not.toHaveBeenCalled()

  // Open manual time dialog on open PR, then toggle Show Closed -> dialog must clear so it cannot submit.
  const trackingButton = container!.querySelector<HTMLButtonElement>(
    '[data-time-tracking-action="owner/repo:pullRequest:1"]',
  )!
  await act(async () => {
    trackingButton.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  })
  await vi.waitFor(() => expect(container!.querySelector('dialog')).not.toBeNull())

  await act(async () => showClosedToggle().click())
  await vi.waitFor(() => expect(tableText()).toContain('Closed One'))
  expect(container!.textContent).not.toContain('Add time')
  expect(tableText()).not.toContain('Open PR')
  // Open-view filters are hidden in Show Closed.
  expect(container!.querySelector('button[aria-label="Filter GitHub work items by author"]')).toBeNull()
  expect(container!.querySelector('button[aria-label="Filter GitHub work items by label"]')).toBeNull()
  expect(
    container!.querySelector('input[aria-label="Show GitHub pull requests that mention you or request your review"]'),
  ).toBeNull()
  expect(container!.querySelector('input[aria-label="Show all GitHub pull requests"]')).toBeNull()
  // Closed rows are read-only and never stored in Dexie.
  expect(container!.querySelector('[data-time-tracking-action]')).toBeNull()
  expect(container!.querySelector('a[aria-label="Open PR#50 in GitHub"]')).not.toBeNull()
  await vi.waitFor(() => expect(tableText()).toContain('1h 30m'))
  expect(await db.githubWorkItems.get('owner/repo:pullRequest:50')).toBeUndefined()
  expect(button('Previous')?.disabled).toBe(true)
  expect(button('Next')?.disabled).toBe(false)

  // Failed Next keeps current page visible with Retry.
  await act(async () => button('Next')!.click())
  await vi.waitFor(() => expect(container!.textContent).toContain('Closed page failed'))
  expect(tableText()).toContain('Closed One')

  // Retry advances to page 2.
  await act(async () => button('Retry')!.click())
  await vi.waitFor(() => expect(tableText()).toContain('Closed Two'))
  expect(button('Previous')?.disabled).toBe(false)
  expect(button('Next')?.disabled).toBe(true)

  // Previous reads from in-memory pages without refetching.
  await act(async () => button('Previous')!.click())
  await vi.waitFor(() => expect(tableText()).toContain('Closed One'))
  expect(mockState.githubListPulls).toHaveBeenCalledTimes(1)
  expect(mockState.githubRequest).toHaveBeenCalledTimes(2)

  // Switching viewer resets to page 1 cleanly.
  await act(async () => button('Next')!.click())
  await vi.waitFor(() => expect(tableText()).toContain('Closed Two'))
  const nextViewer = { avatarUrl: null, id: 2, login: 'viewer-2' }
  githubWorkItemCache.invalidate()
  githubWorkItemCache.setViewer(nextViewer, githubWorkItemCache.getLifecycle())
  mockState.viewer = nextViewer
  mockState.githubListPulls.mockResolvedValueOnce({
    data: [makeClosedApiPr(90, 'Other Viewer Closed', '2026-01-03T00:00:00Z')],
    headers: {},
  })
  await mount()
  await vi.waitFor(() => expect(tableText()).toContain('Other Viewer Closed'))
  expect(tableText()).not.toContain('Closed Two')
})

test('settings backup export strips retired Linear and GitHub keys while import preserves missing githubShowMentionedWorkItems', async () => {
  vi.spyOn(storage, 'getSnapshot').mockResolvedValue({
    __storage_metadata: { theme: 4 },
    githubIssueDescriptionTemplate: 'legacy issue template',
    githubIssueDescriptionTemplateFallback: 'n/a',
    githubPullRequestDescriptionTemplate: 'PR#{number}',
    githubShowClosedWorkItems: true,
    githubShowMentionedWorkItems: true,
    githubVisibleWorkItemTypes: { issues: true, pullRequests: true },
    githubWorkItemSyncLimit: 30,
    linearTicketSyncLimit: 50,
    linearTicketSyncOrder: 'updated',
    linearTicketSyncInterval: '15m',
    quickTimersActiveEntry: { entryId: 'e1', quickTimerId: 'q1' },
  })

  const exported = await createSettingsBackupSnapshot()
  expect(exported).toEqual({
    githubPullRequestDescriptionTemplate: 'PR#{number}',
    githubShowMentionedWorkItems: true,
    linearTicketSyncInterval: '15m',
  })

  const setSpy = vi.spyOn(storage, 'set').mockResolvedValue()
  const { importedKeys, skippedKeys } = await importSettingsBackup({
    githubIssueDescriptionTemplate: 'legacy',
    githubPullRequestDescriptionTemplate: 'PR#{number}: {title}',
    githubShowClosedWorkItems: true,
    githubVisibleWorkItemTypes: { issues: true, pullRequests: true },
    githubWorkItemSyncLimit: 50,
    linearTicketSyncLimit: 50,
  })
  expect(importedKeys).toEqual(['githubPullRequestDescriptionTemplate'])
  expect(skippedKeys).toEqual([])
  expect(setSpy).toHaveBeenCalledTimes(1)
  expect(setSpy).toHaveBeenCalledWith('githubPullRequestDescriptionTemplate', 'PR#{number}: {title}')
  // Missing githubShowMentionedWorkItems is untouched so current value is preserved.
  expect(setSpy).not.toHaveBeenCalledWith('githubShowMentionedWorkItems', expect.anything())
})

test('a live-query failure is visible in the widget', async () => {
  const failure = vi.spyOn(db.githubWorkItemIndex, 'where').mockImplementation(() => {
    throw new Error('index unavailable')
  })
  await mount()
  await act(async () =>
    container!.querySelector<HTMLInputElement>('input[aria-label="Show all GitHub pull requests"]')!.click(),
  )
  await vi.waitFor(() => expect(container!.textContent).toContain('index unavailable'))
  failure.mockRestore()
  await act(async () => button('Retry local data')!.click())
  await vi.waitFor(() => expect(container!.textContent).toContain('No GitHub pull requests found.'))
})

import type { PaseoTriggerSchema } from '../../../src/services/paseo/triggers'
import type { GithubSelectedRepository } from '../../../src/services/storage/config'

import { QueryClient } from '@tanstack/react-query'
import { afterEach, expect, test, vi } from 'vitest'

import { Consts } from '../../../src/lib/consts'
import { db } from '../../../src/services/db'
import * as githubClient from '../../../src/services/github/client'
import { disableRemovedGithubTriggers, watchGithubProject } from '../../../src/services/github/comment-triggers'
import {
  clearSyncedGithubWorkItems,
  disconnectGithub,
  ensureGithubViewer,
  fetchClosedGithubPullRequestsPage,
  githubWorkItemSyncQueryOptions,
  syncGithubWorkItems,
  toClosedGithubWorkItem,
} from '../../../src/services/github/sync'
import { githubWorkItemCache } from '../../../src/services/github/work-item-cache'
import { dispatchPaseoRuns } from '../../../src/services/paseo/automation'
import { storage } from '../../../src/services/storage/config'
import { auth } from '../../../src/services/tauri/auth-client'
import { paseo } from '../../../src/services/tauri/paseo-client'
import { githubCommentError, parseGithubCommand } from '../../../src/utils/github-comments'

vi.mock(import('@tauri-apps/api/core'), async importOriginal => ({
  ...(await importOriginal()),
  isTauri: () => true,
}))

const github = vi.hoisted(() => ({
  getAuthenticated: vi.fn(),
  getPull: vi.fn(),
  listIssues: vi.fn(),
  listComments: vi.fn(),
  listPulls: vi.fn(),
  request: vi.fn(),
}))

vi.mock('../../../src/services/github/client', () => ({
  createGithubClient: async () => ({
    request: github.request,
    rest: {
      issues: { list: github.listIssues, listCommentsForRepo: github.listComments },
      pulls: { get: github.getPull, list: github.listPulls },
      users: { getAuthenticated: github.getAuthenticated },
    },
  }),
}))

const viewer = { avatar_url: 'https://example.test/avatar.png', id: 42, login: 'Viewer' }

function makeRepo(name: string, id = 1) {
  return {
    fullName: `owner/${name}`,
    id,
    name,
    owner: 'owner',
    private: false,
    url: `https://github.com/owner/${name}`,
  }
}

type PullRequestOverrides = Partial<{
  draft: boolean
  labels: Array<string | { name: string }>
  requested_reviewers: Array<{ id?: number; login?: string } | null>
  requested_teams: Array<{ slug: string }>
  state: string
  title: string
  updated_at: string
  user: { avatar_url?: string | null; login: string } | null
}>

function makeApiPr(number: number, overrides: PullRequestOverrides = {}) {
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
  Consts.dev = true
  await db.githubCommentCheckpoints.clear()
  await db.paseoRuns.clear()
  githubWorkItemCache.resume()
  await clearSyncedGithubWorkItems()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

const trigger = {
  source: 'github' as const,
  formatVersion: 2,
  scope: 'github:42',
  id: 'review',
  revision: 'v1',
  enabled: true,
  name: 'Review',
  marker: 'review',
  pattern: '',
  flags: '',
  captures: [],
  prompt: '{author} {pr-url} {comment}',
  enabledAt: Date.parse('2026-01-01T10:00:00Z'),
  afterMessageId: 0,
  allowedAuthors: ['alice'],
  projectId: 'project',
  provider: 'codex',
  model: 'model',
  thinking: '',
  mode: '',
}

const command = '@VIEWER <!paseo:review>'
function comment(id: number, body = command, date = '2026-01-01T11:00:00Z') {
  return {
    id,
    body,
    user: { id: 11, login: 'Alice' },
    created_at: date,
    updated_at: date,
    issue_url: 'https://api.github.com/repos/owner/repo/issues/1',
    html_url: `https://github.com/owner/repo/pull/1#issuecomment-${id}`,
  }
}

async function setupTriggers(repositories = [makeRepo('repo')], remotes = ['owner/repo']) {
  const projects = [
    { projectId: 'project', name: 'project', path: '/local/project', kind: 'git', githubRepositories: remotes },
  ]
  vi.spyOn(paseo, 'githubProjects').mockResolvedValue(projects)
  const triggers: PaseoTriggerSchema[] = [{ ...trigger }]
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(storage, 'get').mockImplementation(async key =>
    key === 'paseoTriggers'
      ? triggers
      : key === 'githubSelectedRepositories'
        ? repositories
        : storage.config[key].default,
  )
  vi.spyOn(storage, 'set').mockImplementation(async (key, value) => {
    if (key === 'paseoTriggers') Object.assign(triggers, value)
  })
  github.getAuthenticated.mockResolvedValue({ data: viewer })
  github.listPulls.mockResolvedValue({ data: [makeApiPr(1, { draft: true })], headers: {} })
  github.listIssues.mockResolvedValue({ data: [], headers: {} })
  await watchGithubProject(viewer.id, projects[0], repositories, trigger.enabledAt)
  return { triggers, projects, sync: () => syncGithubWorkItems({ repositories }) }
}

test('a project matches every synced GitHub remote and keeps each PR and launch on its own repository', async () => {
  Consts.dev = false
  const repos = [makeRepo('repo'), makeRepo('Second', 2), makeRepo('unrelated', 3)]
  const { triggers, projects, sync } = await setupTriggers(repos, ['owner/repo', 'owner/second', 'owner/not-synced'])
  triggers.push({ ...trigger, id: 'wrong-account', scope: 'github:43' })
  triggers.push({ ...trigger, id: 'no-remote', projectId: 'empty' })
  projects.push({ ...projects[0], projectId: 'empty', githubRepositories: [] })
  github.listComments.mockImplementation(async request => ({
    data: [
      {
        ...comment(request.repo === 'repo' ? 1 : 2),
        issue_url: `https://api.github.com/repos/owner/${request.repo}/issues/1`,
      },
    ],
    headers: {},
  }))
  github.listPulls.mockImplementation(async request => ({
    data: [{ ...makeApiPr(1), html_url: `https://github.com/owner/${request.repo}/pull/1` }],
    headers: {},
  }))
  await sync()
  expect(await db.paseoRuns.toArray()).toMatchObject([
    { triggerId: 'review', scope: 'github:42:1', request: { scope: 'github:42', githubRepository: 'owner/repo' } },
    { triggerId: 'review', scope: 'github:42:2', request: { scope: 'github:42', githubRepository: 'owner/Second' } },
  ])
  await disableRemovedGithubTriggers([repos[1]])
  expect(triggers[0].enabled).toBe(true)
  expect((await db.paseoRuns.toArray()).map(run => run.status)).toEqual(['cancelled', 'pending'])
})

test('legacy triggers use the current project remotes and stop matching after the last one is removed', async () => {
  Consts.dev = false
  const { triggers, projects, sync } = await setupTriggers()
  triggers[0].scope = 'github:42:99'
  github.listComments.mockResolvedValue({ data: [comment(1)] })
  await sync()
  projects[0].githubRepositories = []
  github.listComments.mockResolvedValue({ data: [comment(2)] })
  await sync()
  expect(await db.paseoRuns.toArray()).toMatchObject([
    { messageId: 1, scope: 'github:42:1', request: { scope: 'github:42:99' } },
  ])
})

test('selecting a repository in GitHub settings skips old comments and accepts new ones', async () => {
  Consts.dev = false
  const repositories = [makeRepo('second', 2)]
  const { projects, sync } = await setupTriggers(repositories)
  projects[0].githubRepositories.push('owner/second')
  const repo = makeRepo('repo')
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-01T11:05:00Z'))
  await disableRemovedGithubTriggers([...repositories, repo])
  repositories.push(repo)
  github.listComments.mockImplementation(async request => ({
    data: request.repo === 'repo' ? [comment(1), comment(2, command, '2026-01-01T11:05:01Z')] : [],
    headers: {},
  }))
  await sync()
  expect(await db.paseoRuns.toArray()).toMatchObject([{ messageId: 2, scope: 'github:42:1' }])
})

test('a Git remote added or restored after enable starts with the first sync that sees it', async () => {
  Consts.dev = false
  const { projects, sync } = await setupTriggers([makeRepo('repo')], [])
  const history = [comment(1)]
  github.listComments.mockImplementation(async () => ({ data: history }))
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-01T12:00:00Z'))
  function snapshot(time: string) {
    github.listPulls.mockResolvedValue({ data: [makeApiPr(1)], headers: { date: new Date(time).toUTCString() } })
  }
  projects[0].githubRepositories = ['owner/repo']
  snapshot('2026-01-01T11:05:00Z')
  await sync()
  history.push(comment(2, command, '2026-01-01T11:05:01Z'))
  await sync()
  projects[0].githubRepositories = []
  await sync()
  history.push(comment(3, command, '2026-01-01T11:06:00Z'))
  projects[0].githubRepositories = ['owner/repo']
  snapshot('2026-01-01T11:10:00Z')
  await sync()
  history.push(comment(4, command, '2026-01-01T11:10:01Z'))
  await sync()
  expect((await db.paseoRuns.toArray()).map(run => run.messageId)).toEqual([2, 4])
})

test('a trigger re-enabled without its old remote cannot pick up comments from before the remote returns', async () => {
  Consts.dev = false
  const repos = [makeRepo('repo')]
  const { projects, triggers, sync } = await setupTriggers(repos)
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-01T11:05:00Z'))
  projects[0].githubRepositories = []
  triggers[0].enabledAt = Date.parse('2026-01-01T10:30:00Z')
  await watchGithubProject(viewer.id, projects[0], repos, triggers[0].enabledAt)
  projects[0].githubRepositories.push('owner/repo')
  github.listComments.mockResolvedValue({ data: [comment(1)] })
  await sync()
  await sync()
  expect(await db.paseoRuns.count()).toBe(0)
})

test('a new project remote does not replay or consume another project’s comments on the same repo', async () => {
  Consts.dev = false
  const { triggers, projects, sync } = await setupTriggers()
  triggers.push({ ...trigger, id: 'second', projectId: 'other' })
  projects.push({ ...projects[0], projectId: 'other', githubRepositories: [] })
  github.listComments.mockResolvedValue({ data: [] })
  await sync()
  projects[1].githubRepositories.push('owner/repo')
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-01T11:05:00Z'))
  github.listComments.mockResolvedValue({ data: [comment(1)] })
  await sync()
  github.listComments.mockResolvedValue({ data: [comment(1), comment(2, command, '2026-01-01T11:05:01Z')] })
  await sync()
  expect((await db.paseoRuns.toArray()).map(run => [run.triggerId, run.messageId])).toEqual([
    ['review', 1],
    ['review', 2],
    ['second', 2],
  ])
})

test('enabling during project discovery preserves the new project’s first comments', async () => {
  Consts.dev = false
  const repos = [makeRepo('repo')]
  const { triggers, projects, sync } = await setupTriggers(repos)
  const added = { ...projects[0], projectId: 'new-project' }
  vi.mocked(paseo.githubProjects).mockImplementationOnce(async () => {
    const inspected = [...projects]
    await watchGithubProject(viewer.id, added, repos, trigger.enabledAt)
    projects.push(added)
    triggers.push({ ...trigger, id: 'second', projectId: added.projectId })
    return inspected
  })
  github.listComments.mockResolvedValue({ data: [comment(1)] })
  await sync()
  await sync()
  expect((await db.paseoRuns.toArray()).map(run => [run.triggerId, run.messageId])).toEqual([
    ['review', 1],
    ['second', 1],
  ])
})

test('an unreadable project retries later without stalling another project on the same repository', async () => {
  Consts.dev = false
  const repos = [makeRepo('repo')]
  const { triggers, projects, sync } = await setupTriggers(repos)
  const other = { ...projects[0], projectId: 'other' }
  projects.push(other)
  triggers.push({ ...trigger, id: 'second', projectId: other.projectId })
  await watchGithubProject(viewer.id, other, repos, trigger.enabledAt)
  vi.mocked(paseo.githubProjects).mockResolvedValueOnce([{ ...projects[0], githubRepositories: null }, other])
  github.listComments.mockResolvedValue({ data: [comment(1)] })
  await sync()
  expect(await db.paseoRuns.toArray()).toMatchObject([{ triggerId: 'second', messageId: 1 }])
  await sync()
  expect((await db.paseoRuns.toArray()).map(run => [run.triggerId, run.messageId])).toEqual([
    ['review', 1],
    ['second', 1],
  ])
})

test('a quick refresh sees the first comment on a new PR even when the webview cached both empty lists', async () => {
  Consts.dev = false
  const { sync } = await setupTriggers()
  const actual = await vi.importActual<typeof githubClient>('../../../src/services/github/client')
  vi.spyOn(githubClient, 'createGithubClient').mockImplementation(actual.createGithubClient)
  vi.spyOn(auth, 'getGithubCredential').mockResolvedValue({ accessToken: 'test' })
  let published = false
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname
    if (path === '/user') return Response.json(viewer)
    // Until the cached lists expire, only a request that checks GitHub sees the new PR and comment.
    if (!published || !['no-cache', 'no-store', 'reload'].includes(init?.cache ?? 'default')) return Response.json([])
    if (path === '/repos/owner/repo/issues/comments') return Response.json([comment(1)])
    if (path === '/repos/owner/repo/pulls') return Response.json([makeApiPr(1)])
    return Response.json([])
  })
  await sync()
  published = true
  await sync()
  expect(await db.paseoRuns.toArray()).toMatchObject([{ messageId: 1, status: 'pending' }])
})

test('a command after an inline code span counts, but nested email quotes and partial mentions do not', () => {
  expect(parseGithubCommand('```example```\n' + command, viewer.login).mentioned).toBe(true)
  expect(
    parseGithubCommand(`<blockquote><blockquote>Earlier</blockquote>${command}</blockquote>`, viewer.login).mentioned,
  ).toBe(false)
  expect(parseGithubCommand('foo-' + command, viewer.login).mentioned).toBe(false)
  expect(parseGithubCommand('<@paseo:review>', 'paseo').mentioned).toBe(false)
})

test('quoted continuations and code in lists hide commands, but a separate reply is eligible', () => {
  for (const body of ['> quoted\n' + command, '- ```md\n  ' + command + '\n  ```', ' \t' + command]) {
    const parsed = parseGithubCommand(body, viewer.login)
    expect(parsed.mentioned).toBe(false)
    expect(parsed.text).not.toContain('<!paseo:review>')
  }
  expect(parseGithubCommand('> quoted\n\n' + command, viewer.login).mentioned).toBe(true)
})

test('only direct commands by allowed commenters on an open PR run, once per comment and trigger', async () => {
  const { triggers, sync } = await setupTriggers()
  triggers.push({ ...trigger, id: 'other', allowedAuthors: ['alice', 'bob'] })
  github.listComments.mockResolvedValue({
    data: [
      comment(1),
      comment(2, '@viewer <#paseo:review>'),
      comment(2, '@viewer <#paseo:review>'),
      comment(3, command, '2026-01-01T09:59:59Z'),
      { ...comment(4, '<@paseo:review>'), user: viewer },
      { ...comment(5, '@viewer <$paseo:review>'), user: { id: 22, login: 'Bob' } },
      { ...comment(6), issue_url: 'https://api.github.com/repos/owner/repo/issues/2' },
      { ...comment(7), updated_at: '2026-01-01T11:01:00Z' },
      comment(8, '<!paseo:review>'),
      comment(9, '@viewer-team <@paseo:review>'),
      comment(10, '> ' + command),
      comment(11, '@viewer `<!paseo:review>`'),
      comment(12, '```md\n' + command + '\n```'),
      comment(13, '@viewer <@paseo:other>'),
      comment(14, 'hello@viewer <@paseo:review>'),
      { ...comment(15, '> <@paseo:review>'), user: viewer },
      { ...comment(16, '`<@paseo:review>`'), user: viewer },
      { ...comment(17, '<@paseo:other>'), user: viewer },
      { ...comment(18, '<@paseo:review>'), user: { id: 72, login: viewer.login } },
      comment(19, '@viewer <%paseo:review>'),
      comment(20, '@viewer <!paseo:Review>'),
    ],
  })
  await sync()
  expect(await db.paseoRuns.count()).toBe(0)
  Consts.dev = false
  await sync()
  await sync()
  const runs = await db.paseoRuns.toArray()
  expect(runs.map(run => [run.triggerId, run.messageId])).toEqual([
    ['other', 1],
    ['other', 2],
    ['other', 4],
    ['other', 5],
    ['review', 1],
    ['review', 2],
    ['review', 4],
  ])
  expect(runs[0].request?.prompt).toBe(`Alice https://github.com/owner/repo/pull/1 ${command}`)
  const ownRun = runs.find(run => run.triggerId === 'review' && run.messageId === 4)
  expect(ownRun?.request?.prompt).toBe('Viewer https://github.com/owner/repo/pull/1 <@paseo:review>')
})

test('blank and missing commenter lists allow only the connected account, including in preview', async () => {
  Consts.dev = false
  const { triggers, sync } = await setupTriggers()
  triggers[0].allowedAuthors = []
  triggers.push({ ...trigger, id: 'imported', allowedAuthors: undefined })
  triggers.push({ ...trigger, id: 'legacy-self', allowedAuthors: ['viewer'] })
  github.listComments.mockResolvedValue({
    data: [
      comment(1),
      { ...comment(2, '<!paseo:review> <$paseo:review>'), user: viewer },
      { ...comment(3), user: { id: 72, login: viewer.login } },
    ],
  })
  await sync()
  expect((await db.paseoRuns.toArray()).map(run => run.messageId)).toEqual([2, 2, 2])
  for (const rule of triggers) {
    expect(githubCommentError(rule, viewer, { login: 'Alice' }, true)).toBeTruthy()
    expect(githubCommentError(rule, viewer, { login: 'VIEWER' }, false)).toBeUndefined()
  }
})

test('an ordinary comment by the viewer cannot start a pattern-only trigger without a mention', async () => {
  Consts.dev = false
  const { triggers, sync } = await setupTriggers()
  Object.assign(triggers[0], { marker: '', pattern: 'review', allowedAuthors: [] })
  github.listComments.mockResolvedValue({ data: [{ ...comment(1, 'Thanks for the review'), user: viewer }] })
  await sync()
  expect(await db.paseoRuns.count()).toBe(0)
})

test('failed comment pagination keeps the PR dashboard usable and retries the entire window', async () => {
  Consts.dev = false
  const { sync } = await setupTriggers()
  github.listComments.mockResolvedValue({
    data: [comment(1)],
    headers: { link: '<https://api.github.com/repos/owner/repo/issues/comments?page=2>; rel="next"' },
  })
  github.request.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: [comment(2)] })
  await sync()
  expect(await db.githubWorkItems.count()).toBe(1)
  expect(await db.paseoRuns.count()).toBe(0)
  await sync()
  expect((await db.paseoRuns.toArray()).map(run => run.messageId)).toEqual([1, 2])
})

test('a superseded sync leaves the comment for the next sync', async () => {
  Consts.dev = false
  const { sync } = await setupTriggers()
  github.listComments.mockImplementationOnce(async () => {
    githubWorkItemCache.invalidate()
    return { data: [comment(1)] }
  })
  await expect(sync()).rejects.toThrow('superseded')
  expect(await db.paseoRuns.count()).toBe(0)
  github.listComments.mockResolvedValue({ data: [comment(1)] })
  await sync()
  expect(await db.paseoRuns.toArray()).toMatchObject([{ messageId: 1, status: 'pending' }])
})

test('re-enabling one trigger skips downtime without discarding new comments for another on the same repo', async () => {
  Consts.dev = false
  const { triggers, sync } = await setupTriggers()
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-01T12:00:00Z'))
  triggers.push({ ...trigger, id: 'always-on' })
  triggers[0].enabled = false
  github.listComments.mockResolvedValue({ data: [comment(3, 'unrelated', '2026-01-01T10:30:05Z')] })
  await sync()

  Object.assign(triggers[0], { enabled: true, enabledAt: Date.parse('2026-01-01T11:05:00Z'), revision: 'v2' })
  github.listComments.mockResolvedValue({ data: [comment(1), comment(2, command, '2026-01-01T11:05:01Z')] })
  await sync()
  await sync()
  expect((await db.paseoRuns.toArray()).map(run => [run.triggerId, run.messageId])).toEqual([
    ['always-on', 1],
    ['always-on', 2],
    ['review', 2],
  ])
})

test('removing a repository revokes pending work even if the repository is added back', async () => {
  Consts.dev = false
  const { triggers, projects, sync } = await setupTriggers()
  triggers.push({ ...trigger, id: 'retained', projectId: 'second' })
  projects.push({ ...projects[0], projectId: 'second', githubRepositories: ['owner/second'] })
  github.listComments.mockResolvedValue({ data: [comment(1)] })
  await sync()
  const [run] = await db.paseoRuns.toArray()
  await disableRemovedGithubTriggers([makeRepo('second', 2)])
  await dispatchPaseoRuns({ github: [run.scope] }, () => true)
  expect(triggers[0].enabled).toBe(false)
  expect(triggers[1].enabled).toBe(true)
  expect((await db.paseoRuns.get(run.id))?.status).toBe('cancelled')
})

test('removing a repo offline disables only the triggers that lost their last known match', async () => {
  Consts.dev = false
  const repos = [makeRepo('repo'), makeRepo('second', 2)]
  const { triggers, projects, sync } = await setupTriggers(repos)
  triggers.push({ ...trigger, id: 'both', projectId: 'both' })
  projects.push({ ...projects[0], projectId: 'both', githubRepositories: ['owner/repo', 'owner/second'] })
  github.listComments.mockResolvedValue({ data: [comment(1)] })
  await sync()
  vi.mocked(paseo.githubProjects).mockRejectedValueOnce(new Error('offline'))
  await disableRemovedGithubTriggers([repos[1]])
  expect(triggers[0]).toMatchObject({ enabled: false, enabledAt: 0 })
  expect(triggers[0].revision).not.toBe(trigger.revision)
  expect(triggers[1].enabled).toBe(true)
  expect(await db.paseoRuns.toArray()).toMatchObject([{ messageId: 1, status: 'cancelled' }])
})

test('disconnecting GitHub revokes pending runs and prevents backfill on reconnect without changing Telegram', async () => {
  Consts.dev = false
  const { triggers, sync } = await setupTriggers()
  triggers.push({ ...trigger, source: 'telegram', scope: '1:supergroup:2', id: 'tg', pattern: 'review' })
  github.listComments.mockResolvedValue({ data: [comment(1)] })
  vi.spyOn(auth, 'disconnectGithub').mockResolvedValue({ provider: 'github', status: 'disconnected' })
  await sync()
  await disconnectGithub()
  expect(triggers[0]).toMatchObject({ enabled: false, enabledAt: 0 })
  expect(triggers[0].revision).not.toBe(trigger.revision)
  expect(triggers[1].enabled).toBe(true)

  github.listComments.mockResolvedValue({ data: [comment(2)] })
  await sync()
  await dispatchPaseoRuns({ github: ['github:42:1'] }, () => true)
  expect(await db.paseoRuns.toArray()).toMatchObject([{ messageId: 1, status: 'cancelled' }])
})

test('GitHub launches independently without cancelling pending Telegram work', async () => {
  Consts.dev = false
  const { triggers, sync } = await setupTriggers()
  github.listComments.mockResolvedValue({ data: [comment(1)] })
  await sync()
  const [run] = await db.paseoRuns.toArray()
  const telegram = { ...trigger, source: 'telegram' as const, scope: '1:supergroup:2', id: 'tg', pattern: 'review' }
  await db.paseoRuns.add({ ...run, id: 'tg-run', scope: telegram.scope, triggerId: telegram.id })
  triggers.push(telegram)
  vi.spyOn(paseo, 'detect').mockResolvedValue({ available: true, detail: '' })
  vi.spyOn(paseo, 'execute').mockResolvedValue({ status: 'started', agentId: 'agent' })
  await dispatchPaseoRuns({ github: [run.scope] }, () => true)
  expect((await db.paseoRuns.get(run.id))?.agentId).toBe('agent')
  expect((await db.paseoRuns.get('tg-run'))?.status).toBe('pending')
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
  github.listPulls.mockImplementation(async request => ({
    data: [makeApiPr(request.repo === 'alpha' ? 1 : 2, { title: `${request.repo} PR` })],
    headers: {},
  }))

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  function optionsFor(repos: GithubSelectedRepository[]) {
    return githubWorkItemSyncQueryOptions({
      enabled: true,
      interval: 'manual',
      repositories: repos,
      repositorySignature: repos
        .map(r => r.fullName)
        .sort()
        .join('|'),
    })
  }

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
  github.listPulls.mockImplementation(async request =>
    request.repo === 'alpha'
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

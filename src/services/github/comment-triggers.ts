import type { GithubCommentSchema } from '../../schemas/github-comment'
import type { PaseoRun, PaseoTriggerSchema } from '../paseo/triggers'
import type { GithubSelectedRepository } from '../storage/config'
import type { PaseoProject } from '../tauri/paseo-client'
import type { SyncedGithubWorkItem } from './sync'
import type { GithubViewer } from './work-item-cache'

import { isTauri } from '@tauri-apps/api/core'

import { Consts } from '../../lib/consts'
import { githubCommentError, githubCommentTokens, parseGithubCommand } from '../../utils/github-comments'
import { db, type GithubCommentWindow } from '../db'
import { preparePaseoRun } from '../paseo/automation'
import { githubTriggerScope, isGithubTriggerFor, readPaseoTriggers } from '../paseo/triggers'
import { storage } from '../storage/config'
import { paseo } from '../tauri/paseo-client'

type CommentBatch = {
  repository: GithubSelectedRepository
  scope: string
  comments: GithubCommentSchema[]
  windows: Map<string, { since: number; seen: Set<number> }>
  added: string[]
  removed: string[]
}

export function matchingGithubRepositories(
  project: PaseoProject | undefined,
  repositories: GithubSelectedRepository[],
) {
  return repositories.filter(repo => project?.githubRepositories?.includes(repo.fullName.toLowerCase()))
}

async function saveGithubWindows(scope: string, projects: Record<string, GithubCommentWindow>) {
  if (Object.keys(projects).length) await db.githubCommentCheckpoints.put({ scope, projects })
  else await db.githubCommentCheckpoints.delete(scope)
}

/** Start watching at activation so the first sync includes comments posted since then. */
export async function watchGithubProject(
  viewerId: number,
  project: PaseoProject,
  repositories: GithubSelectedRepository[],
  enabledAt: number,
) {
  if (!project.githubRepositories) throw new Error('Could not read the project’s Git remotes. Check Git and try again.')
  const matches = matchingGithubRepositories(project, repositories)
  await db.transaction('rw', db.githubCommentCheckpoints, async () => {
    for (const repo of repositories) {
      const scope = githubTriggerScope(viewerId, repo.id)
      const projects = (await db.githubCommentCheckpoints.get(scope))?.projects ?? {}
      const matched = matches.includes(repo)
      if (matched === !!projects[project.projectId]) continue
      if (matched) projects[project.projectId] = { since: enabledAt, seen: [] }
      else delete projects[project.projectId]
      await saveGithubWindows(scope, projects)
    }
  })
}

/** Reconcile triggers and pending runs before replacing the selected repositories. */
export async function disableRemovedGithubTriggers(repositories: GithubSelectedRepository[]) {
  const selected = new Set(repositories.map(repo => repo.id))
  function removed(scope: string) {
    return !selected.has(Number(scope.split(':')[2]))
  }
  const previous = await storage.get('githubSelectedRepositories', { throwOnError: true })
  const removedRepositories = previous.filter(repo => !selected.has(repo.id))
  const added = repositories.filter(repo => !previous.some(old => old.id === repo.id))
  const active = readPaseoTriggers(await storage.get('paseoTriggers', { throwOnError: true })).filter(
    t => t.source === 'github' && t.enabled,
  )
  const projects =
    repositories.length && active.length
      ? await paseo.githubProjects([...new Set(active.map(t => t.projectId))]).catch(() => [])
      : []
  // Fall back to last-known matches if Paseo or Git is offline during removal.
  const checkpoints = new Map((await db.githubCommentCheckpoints.toArray()).map(row => [row.scope, row.projects]))
  function matches(trigger: PaseoTriggerSchema, repo: GithubSelectedRepository) {
    const remotes = projects.find(p => p.projectId === trigger.projectId)?.githubRepositories
    const scope = githubTriggerScope(Number(trigger.scope.split(':')[1]), repo.id)
    return remotes?.includes(repo.fullName.toLowerCase()) ?? checkpoints.get(scope)?.[trigger.projectId] !== undefined
  }
  const saved = await storage.get('paseoTriggers', { throwOnError: true })
  const next = saved.map(trigger =>
    trigger?.source === 'github' &&
    trigger.enabled &&
    (!repositories.length ||
      (removedRepositories.some(repo => matches(trigger, repo)) && !repositories.some(repo => matches(trigger, repo))))
      ? { ...trigger, enabled: false, enabledAt: 0, revision: crypto.randomUUID() }
      : trigger,
  )
  if (next.some((trigger, i) => trigger !== saved[i])) {
    await storage.set('paseoTriggers', next, { throwOnError: true })
  }
  const retained = readPaseoTriggers(next).filter(t => t.source === 'github' && t.enabled)
  await db.transaction('rw', db.githubCommentCheckpoints, db.paseoRuns, async () => {
    await db.githubCommentCheckpoints.filter(row => removed(row.scope)).delete()
    await db.paseoRuns
      .where('status')
      .equals('pending')
      .filter(run => run.scope.startsWith('github:') && removed(run.scope))
      .modify({ status: 'cancelled', request: undefined, detail: 'Repository removed from GitHub sync.' })
    for (const trigger of retained) {
      const project = projects.find(p => p.projectId === trigger.projectId)
      if (added.length && project?.githubRepositories)
        await watchGithubProject(Number(trigger.scope.split(':')[1]), project, added, Date.now())
    }
  })
}

type FetchGithubCommentsOptions = {
  viewer: GithubViewer
  repositories: GithubSelectedRepository[]
  requireCurrent: () => void
  load: (repo: GithubSelectedRepository, since: string) => Promise<GithubCommentSchema[]>
}

export async function fetchGithubCommentBatches(options: FetchGithubCommentsOptions) {
  const { viewer, repositories, requireCurrent, load } = options
  const batches: CommentBatch[] = []
  if (Consts.dev || !isTauri()) return batches
  const saved = readPaseoTriggers(await storage.get('paseoTriggers')).filter(
    t => t.enabled && isGithubTriggerFor(t, viewer.id),
  )
  if (!saved.length) return batches
  const enabledAt = new Map<string, number>()
  for (const trigger of saved) {
    const first = enabledAt.get(trigger.projectId) ?? trigger.enabledAt
    enabledAt.set(trigger.projectId, Math.min(first, trigger.enabledAt))
  }
  let projects: PaseoProject[]
  try {
    projects = await paseo.githubProjects([...enabledAt.keys()])
  } catch {
    requireCurrent()
    console.warn('[paseo] Could not read project remotes. Retrying on the next sync.')
    return batches
  }
  if (projects.some(project => !project.githubRepositories))
    console.warn('[paseo] Could not read some Git remotes. Retrying those projects on the next sync.')
  for (const repository of repositories) {
    const scope = githubTriggerScope(viewer.id, repository.id)
    try {
      const previous = (await db.githubCommentCheckpoints.get(scope))?.projects ?? {}
      const windows: CommentBatch['windows'] = new Map()
      const added: string[] = []
      const removed: string[] = []
      for (const { projectId, githubRepositories } of projects) {
        const first = enabledAt.get(projectId)
        if (!githubRepositories || first === undefined) continue
        const prior = previous[projectId]
        if (!githubRepositories.includes(repository.fullName.toLowerCase())) {
          if (prior) removed.push(projectId)
          continue
        }
        if (!prior) {
          added.push(projectId)
          continue
        }
        windows.set(projectId, { since: Math.max(prior.since, first), seen: new Set(prior.seen) })
      }
      if (!windows.size && !added.length && !removed.length) continue
      requireCurrent()
      const since = Math.min(...Array.from(windows.values(), window => window.since))
      const comments = windows.size ? await load(repository, new Date(since - 1000).toISOString()) : []
      batches.push({ repository, scope, comments, windows, added, removed })
    } catch {
      requireCurrent()
      console.warn('[paseo] GitHub comment sync failed. Retrying on the next sync.')
    }
  }
  return batches
}

type CommitGithubCommentsOptions = {
  batch: CommentBatch
  viewer: GithubViewer
  observedAt: number
  findPr: (number: number) => SyncedGithubWorkItem | undefined
  requireCurrent: () => void
  signal?: AbortSignal
}

export async function commitGithubComments(options: CommitGithubCommentsOptions) {
  const { batch, viewer, observedAt, findPr, requireCurrent, signal } = options
  const { scope, windows, comments } = batch
  // An enable during a long sync must not consume that trigger's first comments.
  const triggers = readPaseoTriggers(await storage.get('paseoTriggers', { throwOnError: true })).filter(
    trigger => trigger.enabled && isGithubTriggerFor(trigger, viewer.id) && windows.has(trigger.projectId),
  )
  // Use GitHub’s clock for the overlap. A fast device clock could otherwise skip comments.
  const overlap = comments.reduce((time, comment) => Math.max(time, Date.parse(comment.updated_at) - 60_000), 0)
  const unique = [...new Map(comments.map(comment => [comment.id, comment])).values()]
  const next: Record<string, GithubCommentWindow> = {}
  for (const [projectId, window] of windows) {
    const since = Math.max(window.since, overlap)
    const seen = unique.filter(c => Date.parse(c.created_at) >= since).map(c => c.id)
    next[projectId] = { since, seen }
  }
  const runs: PaseoRun[] = []
  for (const comment of unique) {
    requireCurrent()
    if (comment.created_at !== comment.updated_at) continue
    const created = Date.parse(comment.created_at)
    if (
      !comment.issue_url
        .toLowerCase()
        .startsWith(`https://api.github.com/repos/${batch.repository.fullName.toLowerCase()}/issues/`)
    )
      continue
    const pr = findPr(Number(comment.issue_url.split('/').pop()))
    if (!pr || !comment.user || !comment.body) continue
    const { text, mentioned } = parseGithubCommand(comment.body, viewer.login)
    const values = githubCommentTokens(pr, comment.body, comment.html_url, comment.user.login)
    for (const trigger of triggers) {
      const window = windows.get(trigger.projectId)
      if (
        !window ||
        created < Math.max(trigger.enabledAt, window.since) ||
        window.seen.has(comment.id) ||
        githubCommentError(trigger, viewer, comment.user, mentioned)
      )
        continue
      const run = await preparePaseoRun({ trigger, messageId: comment.id, text, values, signal, scope })
      if (run) runs.push(run)
    }
  }

  await db.transaction('rw', db.githubCommentCheckpoints, db.paseoRuns, async () => {
    requireCurrent()
    // Only change projects inspected by this sync. Another project may have been enabled in the meantime.
    const projects = (await db.githubCommentCheckpoints.get(scope))?.projects ?? {}
    for (const id of batch.removed) delete projects[id]
    for (const id of batch.added) projects[id] ??= { since: observedAt, seen: [] }
    Object.assign(projects, next)
    for (const run of runs) {
      if (!(await db.paseoRuns.get(run.id))) await db.paseoRuns.add(run)
    }
    await saveGithubWindows(scope, projects)
    requireCurrent()
  })
}

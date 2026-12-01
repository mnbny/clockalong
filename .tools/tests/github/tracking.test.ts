import type { TimeEntryWithRatesDtoV1 } from '../../../src/services/clockify/generated/clockify'
import type { SyncedGithubWorkItem } from '../../../src/services/github/sync'

import { expect, test } from 'vitest'

import { queryClockifySummaries } from '../../../src/services/clockify/entry-queries'
import { DB } from '../../../src/services/db'
import { formatGithubWorkItemDescription } from '../../../src/services/github/timers'
import {
  getClockifyEntryGithubWorkItem,
  getGithubWorkItemInternalRef,
  resolveGithubClockifyEntryOwners,
} from '../../../src/services/github/work-item-summaries'
import { buildGithubWorkRows, buildMcpSnapshot } from '../../../src/services/mcp/snapshot'
import { parseInternalRefs } from '../../../src/utils/templates'

const pullRequest: SyncedGithubWorkItem = {
  author: null,
  authorAvatarUrl: null,
  baseBranch: 'main',
  headBranch: 'feature',
  id: 'owner/repo:pullRequest:7',
  item: { labels: [] },
  number: 7,
  repositoryFullName: 'owner/repo',
  repositoryOwner: 'owner',
  repositoryUrl: 'https://github.com/owner/repo',
  state: 'open',
  syncedAt: '2026-01-01T00:00:00Z',
  title: 'PR',
  type: 'pullRequest',
  updatedAt: '2026-01-01T00:00:00Z',
  url: 'https://github.com/owner/repo/pull/7',
}

test('PR templates, running matches, summaries, MCP rows, and legacy issue ref parsing work as expected', async () => {
  expect(parseInternalRefs('Legacy [ref:github:owner/repo:issue:7]')).toEqual([
    { itemType: 'issue', number: 7, provider: 'github', repository: 'owner/repo' },
  ])

  const prDescription = formatGithubWorkItemDescription({
    item: pullRequest,
    pullRequestTemplate: 'PR {number} ({headBranch} -> {baseBranch}) [{internal-ref}]',
    pullRequestTemplateFallback: 'unknown',
  })
  expect(prDescription).toBe('PR 7 (feature -> main) [ref:github:owner/repo:pr:7]')
  const running: TimeEntryWithRatesDtoV1 = {
    id: 'running',
    description: prDescription,
    timeInterval: { start: '2026-01-01T00:00:00Z' },
  }
  const now = new Date('2026-01-01T00:10:00Z')
  expect(getClockifyEntryGithubWorkItem(running, [pullRequest])?.id).toBe(pullRequest.id)
  const db = new DB(`github-tracking-${crypto.randomUUID()}`)
  let summaries
  try {
    summaries = await queryClockifySummaries(
      db,
      { userId: 'user', workspaceId: 'workspace' },
      [pullRequest],
      item => item.id,
      getGithubWorkItemInternalRef,
      [running, running],
      now,
      Infinity,
      undefined,
      async entries => resolveGithubClockifyEntryOwners(entries, { repositories: ['owner/repo'] }),
    )
  } finally {
    db.close()
    await db.delete()
  }
  expect(summaries).toMatchObject({ [pullRequest.id]: { totalTrackedSeconds: 600 } })
  const snapshot = buildMcpSnapshot({
    clockifyConnected: true,
    githubConnected: true,
    githubRepositories: ['owner/repo'],
    now,
    runningEntry: running,
  })
  expect(
    buildGithubWorkRows([pullRequest], summaries, snapshot.trackingStatus.running?.sourceId ?? null).map(row => ({
      id: row.id,
      identifier: row.identifier,
      isRunning: row.isRunning,
      seconds: row.totalTrackedSeconds,
    })),
  ).toEqual([{ id: pullRequest.id, identifier: 'PR#7', isRunning: true, seconds: 600 }])
  expect(snapshot.trackingStatus.running).toMatchObject({ source: 'github', sourceId: pullRequest.id })
})

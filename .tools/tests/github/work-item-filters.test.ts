import type { SyncedGithubWorkItem } from '../../../src/services/github/sync'

import { afterEach, expect, test } from 'vitest'

import { DB } from '../../../src/services/db'
import { createGithubWorkItemCache } from '../../../src/services/github/work-item-cache'
import {
  getGithubSelectedAuthorUsernames,
  getGithubSelectedLabelNames,
  mergeGithubAuthors,
} from '../../../src/services/github/work-item-filters'
import { queryGithubAuthors, queryGithubWorkItems } from '../../../src/services/github/work-item-queries'

const db = new DB(`filter-test-${crypto.randomUUID()}`)
const cache = createGithubWorkItemCache(db)
const scope = { repositories: ['owner/repo', 'other/repo'] }
const viewerInfo = { id: 1, login: 'Viewer', avatarUrl: 'https://example.test/viewer.png' }

afterEach(async () => {
  await cache.clear()
})

function pullRequest(id: string, overrides: Partial<SyncedGithubWorkItem> = {}): SyncedGithubWorkItem {
  return {
    id,
    number: 1,
    title: id,
    author: null,
    authorAvatarUrl: null,
    baseBranch: 'main',
    headBranch: 'feature',
    item: { labels: [] },
    repositoryFullName: 'owner/repo',
    repositoryOwner: 'owner',
    repositoryUrl: 'https://github.com/owner/repo',
    state: 'open',
    syncedAt: '2026-01-01',
    type: 'pullRequest',
    updatedAt: '2026-01-01',
    url: 'https://github.com/owner/repo/pull/1',
    ...overrides,
  }
}

test('author choices include the viewer and saved absent authors, deduplicate and fill missing avatars', async () => {
  const rows = [
    pullRequest('1', { author: 'Alice', authorAvatarUrl: null }),
    pullRequest('2', { author: ' alice ', authorAvatarUrl: 'https://example.test/alice.png' }),
    pullRequest('3', { author: null }),
    pullRequest('4', { author: 'bob' }),
  ]
  const saved = [
    { username: 'ABSENT', avatarUrl: null },
    { username: 'BOB', avatarUrl: null },
  ]
  const viewer = { username: 'Viewer', avatarUrl: 'https://example.test/viewer.png' }
  await cache.replace(rows, cache.beginSync(scope.repositories), scope, viewerInfo)
  const authors = mergeGithubAuthors(await queryGithubAuthors(db, scope), saved, [viewer])
  expect(authors.map(author => author.username.trim().toLowerCase()).sort()).toEqual([
    'absent',
    'alice',
    'bob',
    'viewer',
  ])
  expect(authors.find(author => author.username.trim().toLowerCase() === 'alice')?.avatarUrl).toBe(
    'https://example.test/alice.png',
  )
  expect([...getGithubSelectedAuthorUsernames(viewer.username, saved)]).toEqual(['viewer', 'absent', 'bob'])
})

test('author, label and involvement filters are additive; open-state filter excludes legacy closed rows', async () => {
  const rows: SyncedGithubWorkItem[] = [
    pullRequest('viewer', { author: ' VIEWER ', updatedAt: '2026-01-04' }),
    pullRequest('saved', { author: ' Alice ', updatedAt: '2026-01-05' }),
    pullRequest('label-string', { item: { labels: [' Urgent '] }, updatedAt: '2026-01-02' }),
    pullRequest('label-object', {
      item: { labels: [{ name: 'URGENT' }] },
      repositoryFullName: 'other/repo',
      updatedAt: '2026-01-03',
    }),
    pullRequest('mention', { involvementReasons: ['mentioned'], updatedAt: '2026-01-06' }),
    pullRequest('review', { involvementReasons: ['reviewRequested'], updatedAt: '2026-01-07' }),
    pullRequest('closed', { author: 'viewer', state: 'closed', updatedAt: '2026-01-08' }),
    pullRequest('unmatched', { updatedAt: '2026-01-09' }),
  ]
  const original = structuredClone(rows)
  await cache.replace(rows, cache.beginSync(scope.repositories), scope, viewerInfo)
  const options = {
    scope,
    limit: 50,
    authors: [...getGithubSelectedAuthorUsernames('viewer', [{ username: 'ALICE', avatarUrl: null }])],
    labels: [...getGithubSelectedLabelNames([{ name: ' urgent ', color: 'fff' }])],
    showAll: false,
    showMentioned: true,
  }
  expect((await queryGithubWorkItems(db, options)).rows.map(row => row.id)).toEqual([
    'review',
    'mention',
    'saved',
    'viewer',
    'label-object',
    'label-string',
  ])
  expect((await queryGithubWorkItems(db, { ...options, showMentioned: false })).rows.map(row => row.id)).toEqual([
    'saved',
    'viewer',
    'label-object',
    'label-string',
  ])
  expect((await queryGithubWorkItems(db, { ...options, showAll: true })).rows.map(row => row.id)).toEqual([
    'unmatched',
    'review',
    'mention',
    'saved',
    'viewer',
    'label-object',
    'label-string',
  ])
  expect(rows).toEqual(original)
})

import type { SyncedGithubWorkItem } from '../../../src/services/github/sync'

import Dexie from 'dexie'
import { afterEach, expect, test, vi } from 'vitest'

import { DB } from '../../../src/services/db'
import { createGithubWorkItemCache, type GithubCacheScope } from '../../../src/services/github/work-item-cache'

const caches: ReturnType<typeof createGithubWorkItemCache>[] = []
const viewer = { id: 1, login: 'viewer', avatarUrl: null }
const all: GithubCacheScope = {
  repositories: ['owner/repo', 'owner/kept', 'owner/removed'],
}

function makeCache(name = crypto.randomUUID()) {
  const cache = createGithubWorkItemCache(new DB(`test-github-${name}`))
  caches.push(cache)
  return cache
}

function pr(id: string, title = id, overrides: Partial<SyncedGithubWorkItem> = {}): SyncedGithubWorkItem {
  const [repositoryFullName, , numberValue] = id.split(':')
  return {
    id,
    title,
    author: null,
    authorAvatarUrl: null,
    baseBranch: 'main',
    headBranch: 'feature',
    item: { labels: [] },
    number: Number(numberValue) || 1,
    repositoryFullName,
    repositoryOwner: repositoryFullName.split('/')[0] ?? 'owner',
    repositoryUrl: `https://github.com/${repositoryFullName}`,
    state: 'open',
    syncedAt: '2026-01-01T00:00:00Z',
    type: 'pullRequest',
    updatedAt: '2026-01-01T00:00:00Z',
    url: `https://github.com/${repositoryFullName}/pull/${Number(numberValue) || 1}`,
    ...overrides,
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  const activeCaches = caches.splice(0)
  for (const cache of activeCaches) cache.database.close()
  for (const cache of activeCaches) await cache.database.delete()
})

test('reconciliation deletes missing, closed, out-of-scope, and legacy issue rows with their projections', async () => {
  const openKeyCursor = IDBIndex.prototype.openKeyCursor
  vi.spyOn(IDBIndex.prototype, 'openKeyCursor').mockImplementation(function (this: IDBIndex, range, direction) {
    if (direction === 'nextunique' || direction === 'prevunique')
      throw new DOMException('Unable to open cursor', 'UnknownError')
    return openKeyCursor.call(this, range, direction)
  })
  const cache = makeCache()
  const kept = pr('owner/repo:pullRequest:1', 'Kept PR', { author: 'alice' })
  await cache.replace(
    [
      kept,
      pr('owner/repo:pullRequest:2', 'Closed PR', { author: 'bob', state: 'closed' }),
      pr('owner/removed:pullRequest:3', 'Removed repo PR', { author: 'carol' }),
    ],
    cache.beginSync(all.repositories),
    all,
    viewer,
  )
  // Seed a legacy pre-upgrade issue row directly into Dexie.
  await cache.database.githubWorkItems.put({
    ...kept,
    id: 'owner/repo:issue:99',
    type: 'issue' as unknown as 'pullRequest',
  })

  const result = await cache.replace([kept], cache.beginSync(['owner/repo']), { repositories: ['owner/repo'] }, viewer)
  expect(result).toEqual({ changed: true, deleted: 3, stored: 1 })
  expect(await cache.database.githubWorkItems.toCollection().primaryKeys()).toEqual([kept.id])
  expect(await cache.database.githubAuthors.toCollection().primaryKeys()).toEqual([kept.id])
  expect((await cache.database.githubWorkItemIndex.toArray()).map(row => row.rowId)).toEqual([kept.id, kept.id])
})

test('unchanged background poll does not bump revision while real changes do', async () => {
  const cache = makeCache()
  const row = pr('owner/repo:pullRequest:1', 'Original', {
    author: 'alice',
    involvementReasons: ['mentioned'],
    item: { labels: [{ name: 'bug' }] },
  })
  await cache.replace([row], cache.beginSync(['owner/repo']), { repositories: ['owner/repo'] }, viewer)
  const firstRevision = (await cache.database.githubCacheMeta.get('revision'))?.revision
  expect(firstRevision).toBe(1)

  const unchanged = await cache.replace(
    [{ ...row, syncedAt: '2026-01-02T00:00:00Z' }],
    cache.beginSync(['owner/repo']),
    { repositories: ['owner/repo'] },
    viewer,
  )
  expect(unchanged).toEqual({ changed: false, deleted: 0, stored: 1 })
  expect((await cache.database.githubCacheMeta.get('revision'))?.revision).toBe(firstRevision)

  const updated = await cache.replace(
    [{ ...row, involvementReasons: [], syncedAt: '2026-01-03T00:00:00Z' }],
    cache.beginSync(['owner/repo']),
    { repositories: ['owner/repo'] },
    viewer,
  )
  expect(updated).toEqual({ changed: true, deleted: 0, stored: 1 })
  expect((await cache.database.githubCacheMeta.get('revision'))?.revision).toBe(2)
})

test('an older sync cannot overwrite a newer completed sync', async () => {
  const cache = makeCache()
  const older = cache.beginSync(all.repositories)
  const newer = cache.beginSync(all.repositories)
  await cache.replace([pr('owner/repo:pullRequest:1', 'newer')], newer, all, viewer)
  await expect(cache.replace([pr('owner/repo:pullRequest:1', 'older')], older, all, viewer)).rejects.toThrow(
    'superseded',
  )
  expect((await cache.database.githubWorkItems.get('owner/repo:pullRequest:1'))?.title).toBe('newer')
})

test('clear during a write rolls back that sync before clearing all GitHub projections', async () => {
  const cache = makeCache()
  await cache.replace([pr('owner/repo:pullRequest:1')], cache.beginSync(all.repositories), all, viewer)
  const original = cache.database.githubWorkItems.bulkPut.bind(cache.database.githubWorkItems)
  let cleared: Promise<number> | undefined
  vi.spyOn(cache.database.githubWorkItems, 'bulkPut').mockImplementationOnce(rows =>
    original(rows).then(key => {
      cleared = Dexie.ignoreTransaction(() => cache.clear())
      return key
    }),
  )
  try {
    await expect(
      cache.replace([pr('owner/repo:pullRequest:2')], cache.beginSync(all.repositories), all, viewer),
    ).rejects.toThrow('superseded')
  } finally {
    await cleared
  }
  expect(await cache.database.githubWorkItems.count()).toBe(0)
  expect(await cache.database.githubWorkItemIndex.count()).toBe(0)
  expect(await cache.database.githubAuthors.count()).toBe(0)
})

test('a failed write preserves saved rows and revision, and clear prevents a late sync from restoring them', async () => {
  const cache = makeCache()
  await cache.replace([pr('owner/repo:pullRequest:1')], cache.beginSync(all.repositories), all, viewer)
  const revisionBefore = (await cache.database.githubCacheMeta.get('revision'))?.revision
  vi.spyOn(cache.database.githubWorkItemIndex, 'bulkPut').mockRejectedValueOnce(new Error('disk full'))
  await expect(
    cache.replace([pr('owner/repo:pullRequest:2')], cache.beginSync(all.repositories), all, viewer),
  ).rejects.toThrow('disk full')
  expect((await cache.database.githubWorkItems.toArray()).map(row => row.id)).toEqual(['owner/repo:pullRequest:1'])
  expect((await cache.database.githubCacheMeta.get('revision'))?.revision).toBe(revisionBefore)

  vi.restoreAllMocks()
  const oldSync = cache.beginSync(all.repositories)
  expect(await cache.clear()).toBe(1)
  await expect(cache.replace([pr('owner/repo:pullRequest:2')], oldSync, all, viewer)).rejects.toThrow('superseded')
  expect(await cache.database.githubWorkItems.count()).toBe(0)
  expect(await cache.database.githubWorkItemIndex.count()).toBe(0)
})

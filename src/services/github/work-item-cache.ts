import type { DB } from '../db'
import type { SyncedGithubWorkItem } from './sync'
import type { StoredGithubWorkItem } from './work-item-index'

import Dexie, { type Transaction } from 'dexie'

import { db } from '../db'
import { getGithubAuthorEntry, getGithubIndexEntries, withGithubRefKey } from './work-item-index'

export type GithubViewer = {
  avatarUrl: string | null
  id: number
  login: string
}

export type GithubCacheScope = {
  repositories: string[]
}

const deleteBatchSize = 250

export function normalizeGithubScopeSignature(repositories: readonly string[]) {
  return [...new Set(repositories)].sort().join('|')
}

export function isGithubItemInScope(item: { repositoryFullName: string; type?: string }, scope: GithubCacheScope) {
  return item.type === 'pullRequest' && scope.repositories.includes(item.repositoryFullName)
}

export function createGithubWorkItemCache(database: DB) {
  const {
    githubWorkItems: workItems,
    githubWorkItemIndex: index,
    githubAuthors: authors,
    githubCacheMeta: meta,
  } = database
  let generation = 0
  let lifecycle = 0
  let suspended = false
  let viewer: GithubViewer | null = null
  let activeScope: string | null = null
  let inFlightScope: string | null = null
  let inFlightGeneration: number | null = null
  let committedScope: string | null = null
  let committedViewerId: number | null = null
  let activeTransaction: Transaction | null = null
  const listeners = new Set<() => void>()
  const notify = () => listeners.forEach(listener => listener())

  function invalidate() {
    generation++
    lifecycle++
    activeTransaction?.abort()
    viewer = null
    activeScope = null
    inFlightScope = null
    inFlightGeneration = null
    committedScope = null
    committedViewerId = null
    notify()
  }

  function suspend() {
    suspended = true
    invalidate()
  }

  function resume() {
    suspended = false
  }

  function setActiveScope(repositories: readonly string[] | null) {
    const nextScope = repositories === null ? null : normalizeGithubScopeSignature(repositories)
    activeScope = nextScope
    if (inFlightScope !== null && inFlightScope !== nextScope) {
      generation++
      inFlightScope = null
      inFlightGeneration = null
      activeTransaction?.abort()
    }
  }

  function beginSync(repositories?: readonly string[]) {
    if (suspended) throw new Error('GitHub account is changing')
    activeTransaction?.abort()
    const token = ++generation
    inFlightScope = repositories === undefined ? null : normalizeGithubScopeSignature(repositories)
    inFlightGeneration = token
    return token
  }

  function endSync(token: number) {
    if (inFlightGeneration === token) {
      inFlightScope = null
      inFlightGeneration = null
    }
  }

  function requireCurrent(token: number, repositories?: readonly string[]) {
    if (token !== generation) throw new Error('GitHub sync superseded')
    if (
      repositories !== undefined &&
      activeScope !== null &&
      activeScope !== normalizeGithubScopeSignature(repositories)
    ) {
      throw new Error('GitHub sync superseded')
    }
  }

  function setViewer(nextViewer: GithubViewer, expectedLifecycle: number) {
    if (suspended || expectedLifecycle !== lifecycle) {
      throw new Error('GitHub session changed')
    }
    if (viewer && viewer.id !== nextViewer.id) {
      invalidate()
      throw new Error('GitHub viewer changed; reconnect to verify the account')
    }
    const changed =
      !viewer ||
      viewer.id !== nextViewer.id ||
      viewer.login !== nextViewer.login ||
      viewer.avatarUrl !== nextViewer.avatarUrl
    viewer = nextViewer
    if (changed) notify()
    return viewer
  }

  function checkViewer(nextViewer: GithubViewer, token: number) {
    requireCurrent(token)
    if (viewer && viewer.id !== nextViewer.id) {
      invalidate()
      throw new Error('GitHub viewer changed; reconnect to verify the account')
    }
  }

  function matchesCommitted(scopeSignature: string, expectedViewerId?: number | null) {
    if (committedScope !== scopeSignature) return false
    if (scopeSignature === '') return true
    const targetViewerId = expectedViewerId ?? viewer?.id ?? null
    return targetViewerId !== null && committedViewerId === targetViewerId
  }

  async function replace(
    items: SyncedGithubWorkItem[],
    syncGeneration: number,
    scope: GithubCacheScope,
    nextViewer?: GithubViewer | null,
  ) {
    const scopeSignature = normalizeGithubScopeSignature(scope.repositories)
    requireCurrent(syncGeneration, scope.repositories)
    if (nextViewer) checkViewer(nextViewer, syncGeneration)
    await database.open()

    let transaction: Transaction | null = null
    let result: { changed: boolean; deleted: number; stored: number }
    try {
      result = await database.transaction('rw', workItems, index, authors, meta, async () => {
        transaction = activeTransaction = Dexie.currentTransaction
        requireCurrent(syncGeneration, scope.repositories)
        if (nextViewer) checkViewer(nextViewer, syncGeneration)

        const unique = [...new Map(items.map(item => [item.id, item])).values()]
        const nextRows = unique.map(withGithubRefKey)
        const nextIds = new Set(nextRows.map(row => row.id))

        const existingIds = await workItems.toCollection().primaryKeys()
        const missingIds = existingIds.filter(id => !nextIds.has(id))
        for (let offset = 0; offset < missingIds.length; offset += deleteBatchSize) {
          const chunk = missingIds.slice(offset, offset + deleteBatchSize)
          await index.where('rowId').anyOf(chunk).delete()
          await authors.bulkDelete(chunk)
          await workItems.bulkDelete(chunk)
        }

        const existingRows = nextRows.length ? await workItems.bulkGet(nextRows.map(row => row.id)) : []
        const changedRows = nextRows.filter(
          (row, rowIndex) => !areStoredGithubWorkItemsEqual(existingRows[rowIndex], row),
        )
        if (changedRows.length) {
          const changedIds = changedRows.map(row => row.id)
          for (let offset = 0; offset < changedIds.length; offset += deleteBatchSize) {
            const chunk = changedIds.slice(offset, offset + deleteBatchSize)
            await index.where('rowId').anyOf(chunk).delete()
            await authors.bulkDelete(chunk)
          }
          await workItems.bulkPut(changedRows)
          await index.bulkPut(changedRows.flatMap(getGithubIndexEntries))
          await authors.bulkPut(changedRows.flatMap(item => getGithubAuthorEntry(item) ?? []))
        }

        const changed = missingIds.length > 0 || changedRows.length > 0
        if (changed) {
          const previous = await meta.get('revision')
          await meta.put({ key: 'revision', revision: (previous?.revision ?? 0) + 1 })
        }

        requireCurrent(syncGeneration, scope.repositories)
        if (nextViewer) checkViewer(nextViewer, syncGeneration)

        return { changed, deleted: missingIds.length, stored: nextRows.length }
      })
    } catch (error) {
      requireCurrent(syncGeneration, scope.repositories)
      throw error
    } finally {
      if (activeTransaction === transaction) activeTransaction = null
    }

    requireCurrent(syncGeneration, scope.repositories)
    if (nextViewer) {
      checkViewer(nextViewer, syncGeneration)
      viewer = nextViewer
    }
    committedScope = scopeSignature
    committedViewerId = nextViewer?.id ?? viewer?.id ?? null
    endSync(syncGeneration)
    notify()
    return result
  }

  async function clear() {
    invalidate()
    await database.open()
    return database.transaction('rw', workItems, index, authors, meta, async () => {
      const count = await workItems.count()
      await workItems.clear()
      await index.clear()
      await authors.clear()
      const previous = await meta.get('revision')
      await meta.put({ key: 'revision', revision: (previous?.revision ?? 0) + 1 })
      return count
    })
  }

  return {
    beginSync,
    checkViewer,
    clear,
    database,
    endSync,
    getCommittedScope: () => committedScope,
    getCommittedViewerId: () => committedViewerId,
    getLifecycle: () => lifecycle,
    getViewer: () => viewer,
    invalidate,
    isSuspended: () => suspended,
    matchesCommitted,
    replace,
    requireCurrent,
    resume,
    setActiveScope,
    setViewer,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    suspend,
  }
}

function areStoredGithubWorkItemsEqual(existing: StoredGithubWorkItem | undefined, next: StoredGithubWorkItem) {
  if (!existing) return false
  const { syncedAt: _existingSyncedAt, ...existingData } = existing
  const { syncedAt: _nextSyncedAt, ...nextData } = next
  return JSON.stringify(existingData) === JSON.stringify(nextData)
}

export const githubWorkItemCache = createGithubWorkItemCache(db)

// The old cache is intentionally discarded; the next sync rebuilds it.
try {
  globalThis.localStorage?.removeItem('clockalong.github.workItems.v1')
} catch (error) {
  console.warn('[github sync] could not remove obsolete localStorage cache', error)
}

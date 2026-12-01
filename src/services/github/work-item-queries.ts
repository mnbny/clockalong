import type { DB } from '../db'
import type { GithubSelectedAuthor } from '../storage/config'
import type { GithubCacheScope } from './work-item-cache'
import type { GithubWorkItemIndex, StoredGithubWorkItem } from './work-item-index'

import Dexie from 'dexie'

import { isGithubItemInScope } from './work-item-cache'

export type GithubPageCursor = { updatedAt: string; id: string }
export type GithubPageOptions = {
  scope: GithubCacheScope
  authors?: string[]
  labels?: string[]
  showAll?: boolean
  showMentioned?: boolean
  search?: string
  cursor?: GithubPageCursor
  limit?: number
  deadlineAt?: number
  signal?: AbortSignal
}

export async function readGithubWorkItems(database: DB, options: GithubPageOptions) {
  const revision = (await database.githubCacheMeta.get('revision'))?.revision ?? 0
  const tokens = options.showAll
    ? ['all']
    : [
        ...new Set([
          ...(options.authors ?? []).map(author => `author:${author}`),
          ...(options.labels ?? []).map(label => `label:${label}`),
          ...(options.showMentioned ? ['involvement'] : []),
        ]),
      ]
  const search = options.search?.toLowerCase()
  const candidates = await Promise.all(
    tokens.map(token => {
      const lower = [token, Dexie.minKey]
      const upper = options.cursor ? [token, options.cursor.updatedAt, options.cursor.id] : [token, Dexie.maxKey]
      const filtered = database.githubWorkItemIndex
        .where('[token+updatedAt+rowId]')
        .between(lower, upper, true, !options.cursor)
        .reverse()
        .filter(entry => {
          if (options.signal?.aborted || (options.deadlineAt !== undefined && Date.now() >= options.deadlineAt))
            throw new Error('MCP request timed out or cancelled')
          return (
            isGithubItemInScope({ repositoryFullName: entry.repository, type: entry.type }, options.scope) &&
            entry.state.toLowerCase() === 'open' &&
            (!search ||
              [entry.title, entry.identifier, entry.repository.toLowerCase()].some(value => value.includes(search)))
          )
        })
      return (options.limit !== undefined ? filtered.limit(options.limit + 1) : filtered).toArray()
    }),
  )
  const unique = new Map<string, GithubWorkItemIndex>()
  for (const candidate of candidates.flat()) unique.set(candidate.rowId, candidate)
  const sorted = [...unique.values()].sort((left, right) =>
    left.updatedAt === right.updatedAt
      ? compareDescending(left.rowId, right.rowId)
      : compareDescending(left.updatedAt, right.updatedAt),
  )
  const page = options.limit !== undefined ? sorted.slice(0, options.limit) : sorted
  const rows = (await database.githubWorkItems.bulkGet(page.map(entry => entry.rowId))).filter(
    (item): item is StoredGithubWorkItem =>
      item !== undefined && isGithubItemInScope(item, options.scope) && item.state.toLowerCase() === 'open',
  )
  const last = page[page.length - 1]
  return {
    rows,
    hasMore: options.limit !== undefined && sorted.length > options.limit,
    cursor: last ? { updatedAt: last.updatedAt, id: last.rowId } : undefined,
    revision,
  }
}

export async function queryGithubWorkItems(database: DB, options: GithubPageOptions) {
  return database.transaction(
    'r',
    database.githubCacheMeta,
    database.githubWorkItemIndex,
    database.githubWorkItems,
    () => readGithubWorkItems(database, options),
  )
}

function compareDescending(left: string, right: string) {
  return left === right ? 0 : left > right ? -1 : 1
}

export async function queryGithubAuthors(database: DB, scope: GithubCacheScope) {
  const result = new Map<string, GithubSelectedAuthor>()
  await database.githubAuthors.orderBy('[usernameKey+id]').each(author => {
    if (!isGithubItemInScope({ repositoryFullName: author.repository, type: author.type }, scope)) return
    const existing = result.get(author.usernameKey)
    if (!existing || (!existing.avatarUrl && author.avatarUrl)) {
      result.set(author.usernameKey, { username: author.username, avatarUrl: author.avatarUrl })
    }
  })
  return [...result.values()]
}

import type { SyncedClockifyTimeEntry } from './sync'

import { onlineManager } from '@tanstack/react-query'

import { getErrorMessage } from '../../utils/errors'
import { db } from '../db'
import { storage } from '../storage/config'
import { removeClockifyTimerReferences } from '../tracking/store'
import { clockify } from './client'
import { clockifyEntryCache, type ClockifyScope } from './entry-cache'
import { activeClockifyScope, refreshClockifyEntriesAfterChanges } from './sync'

export async function deleteClockifyEntries(entries: SyncedClockifyTimeEntry[]) {
  if (!entries.length) throw new Error('Select at least one Clockify entry.')
  if (!onlineManager.isOnline()) throw new Error('Reconnect to Clockify before deleting entries.')
  const { userId, workspaceId } = entries[0]
  const scope = { userId, workspaceId }
  const lifecycle = clockifyEntryCache.getLifecycle()
  if (entries.some(row => row.userId !== userId || row.workspaceId !== workspaceId || !row.entry.timeInterval?.end)) {
    throw new Error('Only completed entries from one Clockify account and workspace can be deleted together.')
  }

  const confirmedIds = new Set<string>()
  // Clockify puts the IDs in the URL, so large selections need bounded requests.
  const batchSize = 25
  for (let offset = 0; offset < entries.length; offset += batchSize) {
    assertCurrentScope(scope, lifecycle)
    const ids = entries.slice(offset, offset + batchSize).map(row => row.id)
    try {
      if (entries.length === 1) {
        await clockify.deleteTimeEntry(undefined, { params: { id: ids[0], workspaceId } })
        confirmedIds.add(ids[0])
        break
      }
      const deleted = await clockify.deleteMany(undefined, { params: scope, queries: { 'time-entry-ids': ids } })
      const returned = new Set(Array.isArray(deleted) ? deleted.map(entry => entry?.id) : [])
      for (const id of ids) if (returned.has(id)) confirmedIds.add(id)
      if (ids.some(id => !returned.has(id))) throw new Error('Clockify did not confirm every deletion.')
    } catch (error) {
      const start = new Date(Math.min(...entries.map(row => Date.parse(row.startedAt))))
      return { scope, lifecycle, confirmedIds, failedBatch: { ids, start, message: getErrorMessage(error) } }
    }
  }
  return { scope, lifecycle, confirmedIds, failedBatch: null }
}

type ClockifyDeletion = Awaited<ReturnType<typeof deleteClockifyEntries>>

export async function applyClockifyDeletions(result: ClockifyDeletion) {
  const { scope, lifecycle, confirmedIds, failedBatch } = result
  assertCurrentScope(scope, lifecycle)
  const deletedIds = new Set(confirmedIds)
  let refreshFailed = false
  if (failedBatch) {
    refreshFailed = await reconcileDeletions(scope, failedBatch.start, failedBatch.ids, deletedIds)
    assertCurrentScope(scope, lifecycle)
  }
  if (deletedIds.size) {
    try {
      await clockifyEntryCache.remove([...deletedIds], scope, lifecycle)
    } catch (error) {
      console.warn('[clockify sync] Could not remove deleted entries from cache:', error)
      refreshFailed = true
    }
    assertCurrentScope(scope, lifecycle)
    await clearDeletedTimerReferences(scope, deletedIds)
  }
  return { deletedIds, refreshFailed }
}

function assertCurrentScope(scope: ClockifyScope, lifecycle: number) {
  const { userId, workspaceId } = scope
  const active = activeClockifyScope()
  if (
    lifecycle !== clockifyEntryCache.getLifecycle() ||
    (active && (active.userId !== userId || active.workspaceId !== workspaceId))
  ) {
    throw new Error('Clockify account or workspace changed during deletion.')
  }
}

async function reconcileDeletions(scope: ClockifyScope, start: Date, ids: string[], deletedIds: Set<string>) {
  if (!onlineManager.isOnline()) return true
  try {
    const refresh = await refreshClockifyEntriesAfterChanges(scope, start)
    // A lost response can hide successful deletes. Only an entry sync can confirm them.
    if (refresh.entriesRefreshed) {
      const remaining = await db.clockifyEntries.bulkGet(ids.map(id => [scope.userId, scope.workspaceId, id]))
      for (const [index, id] of ids.entries()) if (!remaining[index]) deletedIds.add(id)
    }
    return refresh.refreshFailed
  } catch (error) {
    console.warn('[clockify sync] Could not check unconfirmed deletions:', error)
    return true
  }
}

async function clearDeletedTimerReferences(scope: ClockifyScope, deletedIds: ReadonlySet<string>) {
  try {
    await removeClockifyTimerReferences(scope, deletedIds)
  } catch (error) {
    console.warn('[clockify sync] Could not retire deleted timer references:', error)
  }
  try {
    const active = await storage.get('quickTimersActiveEntry', { throwOnError: true })
    if (active && deletedIds.has(active.entryId)) {
      await storage.set(
        'quickTimersActiveEntry',
        current => (current && deletedIds.has(current.entryId) ? null : current),
        { throwOnError: true },
      )
    }
  } catch (error) {
    console.warn('[clockify sync] Could not clear deleted Quick Timer association:', error)
  }
}

import type { TimeEntryWithRatesDtoV1 } from '../clockify/generated/clockify'
import type { SyncedGithubWorkItem } from './sync'
import type { GithubCacheScope } from './work-item-cache'

import { formatInternalRef, parseInternalRefs } from '../../utils/templates'
import { type ClockifyWorkItemTimeSummaries, getClockifyEntryWorkItem } from '../clockify/work-item-summaries'

export type GithubWorkItemWithTracking = SyncedGithubWorkItem & {
  lastTrackedAt: string | null
  totalTrackedAmount: number | null
  totalTrackedAmountCurrency: string | null
  totalTrackedSeconds: number | null
}

export function getClockifyEntryGithubWorkItem(
  entry: TimeEntryWithRatesDtoV1 | null,
  workItems: SyncedGithubWorkItem[],
) {
  return getClockifyEntryWorkItem({
    entry,
    getWorkItemInternalRef: getGithubWorkItemInternalRef,
    workItems,
  })
}

export function getGithubWorkItemInternalRef(workItem: Pick<SyncedGithubWorkItem, 'number' | 'repositoryFullName'>) {
  return formatInternalRef({
    itemType: 'pr',
    number: workItem.number,
    provider: 'github',
    repository: workItem.repositoryFullName,
  })
}

export function resolveGithubWorkItemIdFromDescription(
  description: string | null | undefined,
  scope: GithubCacheScope,
) {
  if (!scope.repositories.length) return null
  const repositoriesByLowerName = new Map(scope.repositories.map(repository => [repository.toLowerCase(), repository]))

  for (const ref of parseInternalRefs(description)) {
    if (ref.provider !== 'github' || ref.itemType !== 'pr') continue
    if (!Number.isInteger(ref.number) || ref.number <= 0) continue
    const repository = repositoriesByLowerName.get(ref.repository.toLowerCase())
    if (!repository) continue
    return `${repository}:pullRequest:${ref.number}`
  }

  return null
}

export function resolveGithubClockifyEntryOwners(entries: TimeEntryWithRatesDtoV1[], scope: GithubCacheScope) {
  return new Map(
    entries.flatMap(entry => {
      const owner = entry.id ? resolveGithubWorkItemIdFromDescription(entry.description, scope) : null
      return entry.id && owner ? [[entry.id, owner] as const] : []
    }),
  )
}

export function mergeGithubWorkItemTimeSummaries(
  workItems: SyncedGithubWorkItem[],
  timeSummaries: ClockifyWorkItemTimeSummaries,
): GithubWorkItemWithTracking[] {
  return workItems.map(workItem => {
    const summary = timeSummaries[workItem.id]

    if (!summary) {
      return {
        ...workItem,
        lastTrackedAt: null,
        totalTrackedAmount: null,
        totalTrackedAmountCurrency: null,
        totalTrackedSeconds: null,
      }
    }

    return {
      ...workItem,
      lastTrackedAt: summary.lastTrackedAt,
      totalTrackedAmount: summary.totalTrackedAmount,
      totalTrackedAmountCurrency: summary.totalTrackedAmountCurrency,
      totalTrackedSeconds: summary.totalTrackedSeconds,
    }
  })
}

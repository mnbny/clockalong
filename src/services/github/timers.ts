import type { SyncedGithubWorkItem } from './sync'

import { internalRefTemplateToken } from '../../utils/templates'
import { type CreateTimeEntryRequest, type TimeEntryDtoImplV1 } from '../clockify/generated/clockify'
import { createClockifyTimeEntry, stopClockifyTimeEntry } from '../clockify/time-entries'
import { type ClockifyTimeEntryInterval, getClockifyTimeEntryTiming } from '../clockify/time-entry-interval'
import {
  formatGithubPullRequestDescriptionTemplate,
  type GithubPullRequestDescriptionTemplateValues,
} from './description-template'
import { getGithubWorkItemInternalRef } from './work-item-summaries'

export function formatGithubWorkItemDescription({
  item,
  pullRequestTemplate,
  pullRequestTemplateFallback,
}: {
  item: SyncedGithubWorkItem
  pullRequestTemplate: string
  pullRequestTemplateFallback: string
}) {
  const values = getGithubPullRequestDescriptionValues(item)

  return formatGithubPullRequestDescriptionTemplate(pullRequestTemplate, values, {
    fallback: pullRequestTemplateFallback,
  })
}

export function getGithubPullRequestDescriptionValues(item: SyncedGithubWorkItem) {
  return {
    author: item.author,
    baseBranch: item.baseBranch,
    headBranch: item.headBranch,
    [internalRefTemplateToken]: getGithubWorkItemInternalRef(item),
    number: item.number,
    owner: item.repositoryOwner,
    repository: item.repositoryFullName,
    state: item.state,
    title: item.title,
    url: item.url,
  } satisfies GithubPullRequestDescriptionTemplateValues
}

export function getGithubTimeEntryBody({
  interval,
  billable,
  description,
  item,
  projectId,
  workspaceId,
}: {
  interval?: ClockifyTimeEntryInterval
  billable: boolean
  description: string
  item: SyncedGithubWorkItem
  projectId: string
  workspaceId: string
}) {
  const body = {
    billable,
    description,
    projectId,
    ...getClockifyTimeEntryTiming(interval),
    type: 'REGULAR',
  } satisfies CreateTimeEntryRequest

  githubTimerLog('create time entry request', {
    billable,
    descriptionLength: body.description.length,
    itemId: item.id,
    projectId,
    urlPresent: Boolean(item.url),
    workspaceId,
  })

  return body
}

export async function stopClockifyTimerForEntry({
  entry,
  item,
}: {
  entry: TimeEntryDtoImplV1
  item: SyncedGithubWorkItem
}) {
  if (!entry.userId || !entry.workspaceId) {
    throw new Error('Running Clockify timer is missing user or workspace information.')
  }

  githubTimerLog('stop time entry request', {
    clockifyEntryId: entry.id,
    itemId: item.id,
    userId: entry.userId,
    workspaceId: entry.workspaceId,
  })

  return stopClockifyTimeEntry(entry)
}

function githubTimerLog(message: string, details?: unknown) {
  if (details === undefined) {
    console.info(`[github api] timer ${message}`)
    return
  }

  console.info(`[github api] timer ${message}`, details)
}

export function createClockifyTimeEntryForGithubWorkItem(input: Parameters<typeof getGithubTimeEntryBody>[0]) {
  return createClockifyTimeEntry(getGithubTimeEntryBody(input), input.workspaceId)
}

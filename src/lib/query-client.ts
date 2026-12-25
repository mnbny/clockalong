import { QueryClient } from '@tanstack/react-query'

export type QueryKeySegments<T> = {
  params?: Partial<T>
  other?: unknown[]
}

type LinearClosedTicketsQueryParams = {
  viewerId: string
}

type ClockifyProjectsQueryParams = {
  workspaceId?: string
}

type ClockifyRunningEntryQueryParams = {
  userId?: string
  workspaceId?: string
}

type ClockifySummaryReportQueryParams = {
  period?: string
  userId?: string
  workspaceId?: string
}

type ClockifyEntrySyncQueryParams = {
  userId?: string
  workspaceId?: string
}

type GithubRepositoryQueryParams = {
  owner?: string
  repo?: string
}

type GithubWorkItemSyncQueryParams = {
  repositories: string
}

export type GithubSyncPage = {
  generation: number
  resource: 'comments' | 'pulls' | 'mentions'
  repositoryId?: number
}

type GithubClosedPullRequestsQueryParams = {
  repositories: string
  viewerId: number
}

type GithubViewerQueryParams = {
  lifecycle: number
}

function spreadQueryKeySegments(keys?: QueryKeySegments<unknown>) {
  return [...(keys?.params ? [keys.params] : []), ...(keys?.other ?? [])]
}

export const queryKeys = {
  paseo: {
    status: ['paseo', 'status'] as const,
    projects: ['paseo', 'projects'] as const,
    providers: ['paseo', 'providers'] as const,
    models: (provider: string) => ['paseo', 'models', provider] as const,
  },
  telegram: {
    all: ['telegram'] as const,
    reply: (keys?: QueryKeySegments<{ messageId: number; outsideGroup: boolean }>) =>
      ['telegram', 'reply', ...spreadQueryKeySegments(keys)] as const,
    image: (keys?: QueryKeySegments<{ messageId: number; mediaId: string; full: boolean }>) =>
      ['telegram', 'image', ...spreadQueryKeySegments(keys)] as const,
    avatar: (keys?: QueryKeySegments<{ senderId: string; photoId: string }>) =>
      ['telegram', 'avatar', ...spreadQueryKeySegments(keys)] as const,
    summary: (keys?: QueryKeySegments<unknown>) => ['telegram', 'summary', ...spreadQueryKeySegments(keys)] as const,
    topics: (keys?: QueryKeySegments<unknown>) => ['telegram', 'topics', ...spreadQueryKeySegments(keys)] as const,
    topic: (keys?: QueryKeySegments<{ topicId: number }>) =>
      ['telegram', 'topic', ...spreadQueryKeySegments(keys)] as const,
    history: (keys?: QueryKeySegments<{ topicId: number | null }>) =>
      ['telegram', 'history', ...spreadQueryKeySegments(keys)] as const,
  },
  clockify: {
    all: ['clockify'] as const,
    entrySync: (keys?: QueryKeySegments<ClockifyEntrySyncQueryParams>) =>
      ['clockify', 'entry-sync', ...spreadQueryKeySegments(keys)] as const,
    loggedUser: ['clockify', 'logged-user'] as const,
    projects: (keys?: QueryKeySegments<ClockifyProjectsQueryParams>) =>
      ['clockify', 'projects', ...spreadQueryKeySegments(keys)] as const,
    runningEntry: (keys?: QueryKeySegments<ClockifyRunningEntryQueryParams>) =>
      ['clockify', 'running-entry', ...spreadQueryKeySegments(keys)] as const,
    stoppedTimers: (params: ClockifyRunningEntryQueryParams) => ['clockify', 'stopped-timers', params] as const,
    summaryReport: (keys?: QueryKeySegments<ClockifySummaryReportQueryParams>) =>
      ['clockify', 'summary-report', ...spreadQueryKeySegments(keys)] as const,
    workspaces: ['clockify', 'workspaces'] as const,
  },
  linear: {
    all: ['linear'] as const,
    closedTickets: (keys?: QueryKeySegments<LinearClosedTicketsQueryParams>) =>
      ['linear', 'closed-tickets', ...spreadQueryKeySegments(keys)] as const,
    ticketSync: ['linear', 'ticket-sync'] as const,
  },
  github: {
    all: ['github'] as const,
    closedPullRequests: (keys?: QueryKeySegments<GithubClosedPullRequestsQueryParams>) =>
      ['github', 'closed-pull-requests', ...spreadQueryKeySegments(keys)] as const,
    repositoryLabels: (keys?: QueryKeySegments<GithubRepositoryQueryParams>) =>
      ['github', 'repository-labels', ...spreadQueryKeySegments(keys)] as const,
    repositories: ['github', 'repositories'] as const,
    viewer: (keys?: QueryKeySegments<GithubViewerQueryParams>) =>
      ['github', 'viewer', ...spreadQueryKeySegments(keys)] as const,
    syncPage: (source: GithubSyncPage, page: number) => ['github', 'sync-page', source, page] as const,
    workItemSync: (keys?: QueryKeySegments<GithubWorkItemSyncQueryParams>) =>
      ['github', 'work-item-sync', ...spreadQueryKeySegments(keys)] as const,
  },
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
})

import {
  IconBrandGithub,
  IconCheck,
  IconExternalLink,
  IconPlayerPlay,
  IconPlayerStop,
  IconSearch,
  IconTagPlus,
  IconUserPlus,
  IconX,
} from '@tabler/icons-react'
import { useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ColumnDef, flexRender, getCoreRowModel, useReactTable } from '@tanstack/react-table'
import { type KeyboardEvent, type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { useAppAuth } from '../hooks/useAppAuth'
import { useClockifyTimerProject } from '../hooks/useClockifyTimerProject'
import { useDexieQuery } from '../hooks/useDexieQuery'
import { queryKeys } from '../lib/query-client'
import { clockify } from '../services/clockify/client'
import { clockifyEntryCache } from '../services/clockify/entry-cache'
import { queryClockifySummaries } from '../services/clockify/entry-queries'
import { cacheClockifyEntryResult } from '../services/clockify/sync'
import { getRunningClockifyTimeEntries, MissingClockifyProjectError } from '../services/clockify/time-entries'
import { selectClockifyWorkspace } from '../services/clockify/workspaces'
import { db } from '../services/db'
import { getGithubRepositoryLabels } from '../services/github/labels'
import {
  fetchClosedGithubPullRequestsPage,
  type GithubClosedPullRequestsPageParam,
  type SyncedGithubWorkItem,
  toClosedGithubWorkItem,
  useGithubSync,
} from '../services/github/sync'
import {
  createClockifyTimeEntryForGithubWorkItem,
  formatGithubWorkItemDescription,
  stopClockifyTimerForEntry,
} from '../services/github/timers'
import {
  compareGithubAuthors,
  getGithubSelectedAuthorUsernames,
  getGithubSelectedLabelNames,
  mergeGithubAuthors,
  normalizeGithubLabelName,
  normalizeGithubUsername,
} from '../services/github/work-item-filters'
import { queryGithubAuthors, queryGithubWorkItems } from '../services/github/work-item-queries'
import {
  getGithubWorkItemInternalRef,
  type GithubWorkItemWithTracking,
  mergeGithubWorkItemTimeSummaries,
  resolveGithubClockifyEntryOwners,
  resolveGithubWorkItemIdFromDescription,
} from '../services/github/work-item-summaries'
import {
  type GithubSelectedAuthor,
  type GithubSelectedLabel,
  type GithubSelectedRepository,
} from '../services/storage/config'
import { useStorage } from '../services/storage/useStorage'
import { cx } from '../utils/cx'
import { getErrorMessage } from '../utils/errors'
import { appToast } from './AppToaster'
import { ClockifyEntryTimeDialog } from './ClockifyEntryTimeDialog'
import { LastTrackedCell, TotalTrackedAmountCell, TotalTrackedCell } from './TrackingSummaryCells'

type GithubWorkItemTableMeta = {
  activeGithubWorkItemId: string | null
  onAddTime: (workItem: SyncedGithubWorkItem) => void
  onStartTracking: (workItem: SyncedGithubWorkItem) => void
  onStopTracking: (workItem: SyncedGithubWorkItem) => void
  pendingWorkItemId: string | null | undefined
  stoppingWorkItemId: string | null | undefined
}

const githubWorkItemColumns: Array<ColumnDef<GithubWorkItemWithTracking>> = [
  {
    id: 'trackingAction',
    header: () => <span className="sr-only">Time tracking</span>,
    cell: info => {
      const meta = info.table.options.meta as GithubWorkItemTableMeta
      const workItem = info.row.original

      return (
        <StartTrackingButton
          active={meta.activeGithubWorkItemId === workItem.id}
          pending={meta.pendingWorkItemId === workItem.id}
          stopping={meta.stoppingWorkItemId === workItem.id}
          workItem={workItem}
          onAddTime={meta.onAddTime}
          onStartTracking={meta.onStartTracking}
          onStopTracking={meta.onStopTracking}
        />
      )
    },
  },
  {
    id: 'identifier',
    header: 'ID',
    cell: info => <span className="font-mono text-sm font-bold">{getGithubWorkItemLabel(info.row.original)}</span>,
  },
  {
    accessorKey: 'repositoryFullName',
    header: 'Repository',
    cell: info => (
      <span className="relative -top-0.5 block min-w-0 truncate font-mono" title={info.getValue<string>()}>
        {getGithubRepositoryName(info.getValue<string>())}
      </span>
    ),
  },
  {
    id: 'author',
    header: () => <span className="sr-only">Author</span>,
    cell: info => <AuthorAvatar item={info.row.original} />,
  },
  {
    accessorKey: 'title',
    header: 'Pull request',
    cell: info => {
      const title = info.getValue<string>()
      const workItem = info.row.original

      return (
        <div className="flex min-w-0 items-center gap-2">
          {!!workItem.draft && (
            <span className="badge badge-ghost badge-sm bg-base-content/10 text-base-content/70 border-base-content/15 shrink-0 whitespace-nowrap">
              Draft
            </span>
          )}
          <span className="min-w-0 truncate font-medium" title={title}>
            {title}
          </span>
        </div>
      )
    },
  },
  {
    accessorKey: 'lastTrackedAt',
    header: 'Tracked',
    cell: info => <LastTrackedCell lastTrackedAt={info.getValue<string | null>()} />,
  },
  {
    accessorKey: 'totalTrackedSeconds',
    header: 'Total',
    cell: info => <TotalTrackedCell totalTrackedSeconds={info.getValue<number | null>()} />,
  },
  {
    accessorKey: 'totalTrackedAmount',
    header: 'Value',
    cell: info => {
      const workItem = info.row.original

      return (
        <TotalTrackedAmountCell
          totalTrackedAmount={info.getValue<number | null>()}
          totalTrackedAmountCurrency={workItem.totalTrackedAmountCurrency}
        />
      )
    },
  },
  {
    id: 'externalLink',
    header: () => <span className="sr-only">Open</span>,
    cell: info => {
      const workItem = info.row.original

      return (
        <a
          className="btn btn-square btn-ghost text-primary hover:bg-primary/10 btn-sm"
          href={workItem.url}
          rel="noreferrer"
          target="_blank"
          aria-label={`Open ${getGithubWorkItemLabel(workItem)} in GitHub`}>
          <IconExternalLink className="size-4" />
        </a>
      )
    },
  },
]

const closedGithubWorkItemColumns = githubWorkItemColumns.filter(column => column.id !== 'trackingAction')
const githubWorkItemTableCoreRowModel = getCoreRowModel<GithubWorkItemWithTracking>()
const emptyGithubWorkItems: SyncedGithubWorkItem[] = []
const emptyClockifySummaries = {}

export function GitHubWidget() {
  const authState = useAppAuth()
  const githubAuthenticated = authState.value.githubAuthenticated && !authState.loading

  if (!githubAuthenticated) {
    return null
  }

  return <GitHubWidgetContent />
}

function GitHubWidgetContent() {
  const queryClient = useQueryClient()
  const [manualWorkItem, setManualWorkItem] = useState<SyncedGithubWorkItem | null>(null)
  const [clockifyBillable] = useStorage('clockifyBillable')
  const clockifyTimerProject = useClockifyTimerProject()
  const [githubPullRequestDescriptionTemplate] = useStorage('githubPullRequestDescriptionTemplate')
  const [githubPullRequestDescriptionTemplateFallback] = useStorage('githubPullRequestDescriptionTemplateFallback')
  const [githubSelectedRepositories, , , widgetRepositoriesState] = useStorage('githubSelectedRepositories')
  const [githubSelectedAuthors, setGithubSelectedAuthors] = useStorage('githubSelectedAuthors')
  const [githubSelectedLabels, setGithubSelectedLabels] = useStorage('githubSelectedLabels')
  const [githubShowMentionedWorkItems, setGithubShowMentionedWorkItems] = useStorage('githubShowMentionedWorkItems')
  const [showAllGithubWorkItems, setShowAllGithubWorkItems] = useState(false)
  const [showClosedPullRequests, setShowClosedPullRequests] = useState(false)
  const githubSync = useGithubSync()
  const {
    queries: { syncQuery, viewerQuery },
    repositoriesError: syncRepositoriesError,
    repositoriesLoaded: syncRepositoriesLoaded = true,
    syncNow,
    viewer: githubViewer,
  } = githubSync
  const repositoriesLoaded = syncRepositoriesLoaded && (widgetRepositoriesState?.loaded ?? true)
  const repositoriesError = syncRepositoriesError ?? widgetRepositoriesState?.error ?? null
  const sortedRepositories = useMemo(
    () => [...githubSelectedRepositories].sort((left, right) => left.fullName.localeCompare(right.fullName)),
    [githubSelectedRepositories],
  )
  const sortedRepositorySignature = useMemo(
    () => sortedRepositories.map(repository => repository.fullName).join('|'),
    [sortedRepositories],
  )
  const githubViewerAuthor = useMemo(
    () =>
      githubViewer
        ? {
            avatarUrl: githubViewer.avatarUrl,
            username: githubViewer.login,
          }
        : null,
    [githubViewer],
  )
  const githubSelectedAuthorUsernames = useMemo(
    () => getGithubSelectedAuthorUsernames(githubViewerAuthor?.username, githubSelectedAuthors),
    [githubSelectedAuthors, githubViewerAuthor?.username],
  )
  const githubSelectedLabelNames = useMemo(
    () => getGithubSelectedLabelNames(githubSelectedLabels),
    [githubSelectedLabels],
  )
  const filterKey = JSON.stringify({
    scope: {
      repositories: sortedRepositories.map(repository => repository.fullName),
    },
    authors: [...githubSelectedAuthorUsernames].sort(),
    labels: [...githubSelectedLabelNames].sort(),
    showAll: showAllGithubWorkItems,
    showMentioned: githubShowMentionedWorkItems,
  })
  const queryOptions = useMemo(
    () => JSON.parse(filterKey) as Omit<Parameters<typeof queryGithubWorkItems>[1], 'limit' | 'cursor'>,
    [filterKey],
  )
  const pageQuery = useCallback(
    (signal: AbortSignal) => queryGithubWorkItems(db, { ...queryOptions, signal }),
    [queryOptions],
  )
  const authorsQuery = useCallback(() => queryGithubAuthors(db, queryOptions.scope), [queryOptions])
  const scopeKey = JSON.stringify([githubViewerAuthor?.username, queryOptions.scope])
  const page = useDexieQuery(pageQuery, scopeKey)
  const authors = useDexieQuery(authorsQuery, scopeKey)
  const githubAvailableAuthors = useMemo(
    () => mergeGithubAuthors(authors.data ?? [], githubSelectedAuthors, githubViewerAuthor ? [githubViewerAuthor] : []),
    [authors.data, githubSelectedAuthors, githubViewerAuthor],
  )
  const openWorkItems = page.data?.rows ?? emptyGithubWorkItems

  const closedPaginationKey = `${showClosedPullRequests}:${githubViewer?.id ?? ''}:${sortedRepositorySignature}`
  const [closedPagination, setClosedPagination] = useState({ key: closedPaginationKey, pageIndex: 0 })
  const closedPageIndex = closedPagination.key === closedPaginationKey ? closedPagination.pageIndex : 0
  useEffect(() => {
    if (closedPagination.key !== closedPaginationKey) {
      setClosedPagination({ key: closedPaginationKey, pageIndex: 0 })
    }
  }, [closedPagination.key, closedPaginationKey])
  const closedPullRequestsQuery = useInfiniteQuery({
    enabled:
      showClosedPullRequests &&
      repositoriesLoaded &&
      !repositoriesError &&
      Boolean(githubViewer) &&
      sortedRepositories.length > 0,
    initialPageParam: null as GithubClosedPullRequestsPageParam,
    queryKey: queryKeys.github.closedPullRequests({
      params: {
        repositories: sortedRepositorySignature,
        viewerId: githubViewer?.id ?? 0,
      },
    }),
    queryFn: ({ pageParam, signal }) =>
      fetchClosedGithubPullRequestsPage({
        pageParam,
        repositories: sortedRepositories,
        signal,
        viewerId: githubViewer!.id,
      }),
    getNextPageParam: lastPage => lastPage.nextPageParam,
    staleTime: 60_000,
  })
  const closedPages = closedPullRequestsQuery.data?.pages
  const loadedClosedPageCount = closedPages?.length ?? 0
  const safeClosedPageIndex = Math.min(closedPageIndex, Math.max(0, loadedClosedPageCount - 1))
  const currentClosedPage = closedPages?.[safeClosedPageIndex]
  const closedPageWorkItems = useMemo(
    () => currentClosedPage?.items.map(toClosedGithubWorkItem) ?? emptyGithubWorkItems,
    [currentClosedPage],
  )
  const hasPreviousClosedPage = safeClosedPageIndex > 0
  const hasNextClosedPage =
    safeClosedPageIndex + 1 < loadedClosedPageCount || Boolean(closedPullRequestsQuery.hasNextPage)

  const clockifyUserQuery = useQuery({
    queryKey: queryKeys.clockify.loggedUser,
    queryFn: () => clockify.getLoggedUser(),
    staleTime: 5 * 60_000,
  })
  const clockifyWorkspacesQuery = useQuery({
    queryKey: queryKeys.clockify.workspaces,
    queryFn: () => clockify.getWorkspacesOfUser(),
    staleTime: 5 * 60_000,
  })
  const selectedClockifyWorkspace = useMemo(() => {
    const user = clockifyUserQuery.data
    const workspaces = clockifyWorkspacesQuery.data

    if (!user || !workspaces?.length) {
      return null
    }

    return selectClockifyWorkspace(user, workspaces)
  }, [clockifyUserQuery.data, clockifyWorkspacesQuery.data])
  const runningEntryQuery = useQuery({
    enabled: Boolean(clockifyUserQuery.data?.id && selectedClockifyWorkspace?.id),
    queryKey: queryKeys.clockify.runningEntry({
      params: { userId: clockifyUserQuery.data?.id, workspaceId: selectedClockifyWorkspace?.id },
    }),
    queryFn: () => getRunningClockifyTimeEntries(clockifyUserQuery.data!.id!, selectedClockifyWorkspace!.id!),
    refetchInterval: 15 * 60_000,
    staleTime: 60_000,
  })
  const runningEntry = useMemo(() => {
    const runningEntries = runningEntryQuery.data ?? []
    return runningEntries.find(entry => entry.userId === clockifyUserQuery.data?.id) ?? runningEntries[0] ?? null
  }, [clockifyUserQuery.data?.id, runningEntryQuery.data])
  const visibleWorkItems = showClosedPullRequests ? closedPageWorkItems : openWorkItems
  const readTracking = useCallback(
    (signal: AbortSignal) => {
      const userId = clockifyUserQuery.data?.id
      const workspaceId = selectedClockifyWorkspace?.id
      if (!userId || !workspaceId || (showClosedPullRequests && !visibleWorkItems.length)) {
        return Promise.resolve(emptyClockifySummaries)
      }
      return queryClockifySummaries(
        db,
        { userId, workspaceId },
        visibleWorkItems,
        item => item.id,
        getGithubWorkItemInternalRef,
        runningEntryQuery.data ?? [],
        new Date(),
        Infinity,
        signal,
        async entries => resolveGithubClockifyEntryOwners(entries, queryOptions.scope),
      )
    },
    [
      clockifyUserQuery.data?.id,
      selectedClockifyWorkspace?.id,
      visibleWorkItems,
      runningEntryQuery.data,
      queryOptions.scope,
    ],
  )
  const trackingQuery = useDexieQuery(
    readTracking,
    JSON.stringify([
      scopeKey,
      clockifyUserQuery.data?.id,
      selectedClockifyWorkspace?.id,
      showClosedPullRequests,
      safeClosedPageIndex,
    ]),
  )
  const workItemsWithTracking = useMemo(
    () => mergeGithubWorkItemTimeSummaries(visibleWorkItems, trackingQuery.data ?? emptyClockifySummaries),
    [visibleWorkItems, trackingQuery.data],
  )
  const workItemDescriptions = useMemo(
    () =>
      new Map(
        (showClosedPullRequests ? emptyGithubWorkItems : workItemsWithTracking).map(item => [
          item.id,
          formatGithubWorkItemDescription({
            item,
            pullRequestTemplate: githubPullRequestDescriptionTemplate,
            pullRequestTemplateFallback: githubPullRequestDescriptionTemplateFallback,
          }),
        ]),
      ),
    [
      githubPullRequestDescriptionTemplate,
      githubPullRequestDescriptionTemplateFallback,
      showClosedPullRequests,
      workItemsWithTracking,
    ],
  )
  const activeGithubWorkItemId = useMemo(() => {
    if (showClosedPullRequests || !runningEntry) return null
    const ownerId = resolveGithubWorkItemIdFromDescription(runningEntry.description, queryOptions.scope)
    if (!ownerId) return null
    return workItemsWithTracking.some(item => item.id === ownerId) ? ownerId : null
  }, [workItemsWithTracking, queryOptions.scope, runningEntry, showClosedPullRequests])
  const fetchAndAdvanceClosedPage = async (nextIndex: number) => {
    if (closedPullRequestsQuery.isFetchingNextPage || !closedPullRequestsQuery.hasNextPage) return
    const requestKey = closedPaginationKey
    const nextResult = await closedPullRequestsQuery.fetchNextPage()
    if (!nextResult.isError && (nextResult.data?.pages.length ?? 0) > nextIndex) {
      setClosedPagination(current => (current.key === requestKey ? { key: requestKey, pageIndex: nextIndex } : current))
    }
  }
  const handleNextClosedPage = async () => {
    if (closedPullRequestsQuery.isFetchingNextPage) return
    const nextIndex = safeClosedPageIndex + 1
    if (nextIndex < loadedClosedPageCount) {
      setClosedPagination({ key: closedPaginationKey, pageIndex: nextIndex })
      return
    }
    await fetchAndAdvanceClosedPage(nextIndex)
  }
  const startTrackingMutation = useMutation({
    mutationFn: async (item: SyncedGithubWorkItem) => {
      if (!clockifyTimerProject) {
        throw new MissingClockifyProjectError()
      }

      return createClockifyTimeEntryForGithubWorkItem({
        billable: clockifyBillable,
        description: workItemDescriptions.get(item.id) ?? '',
        item,
        workspaceId: clockifyTimerProject.workspaceId,
        projectId: clockifyTimerProject.projectId,
      })
    },
    onError: error => {
      if (error instanceof MissingClockifyProjectError) {
        appToast.warning('Choose a Clockify project first', {
          description: 'Select an override in the Clockify widget or a default project in Settings.',
        })
        return
      }

      appToast.error('Could not start Clockify timer', {
        description: getErrorMessage(error),
      })
    },
    onSuccess: (_, item) => {
      appToast.success(`Started timer for ${getGithubWorkItemLabel(item)}`)
      void queryClient.invalidateQueries({ queryKey: queryKeys.clockify.runningEntry() })
      void queryClient.invalidateQueries({ queryKey: queryKeys.clockify.summaryReport() })
      void queryClient.invalidateQueries({ queryKey: queryKeys.clockify.entrySync() })
    },
  })
  const stopTrackingMutation = useMutation({
    onMutate: () => clockifyEntryCache.getLifecycle(),
    mutationFn: async (item: SyncedGithubWorkItem) => {
      if (!runningEntry) {
        throw new MissingRunningClockifyEntryError()
      }

      const entry = await stopClockifyTimerForEntry({ entry: runningEntry, item })
      return { entry, original: runningEntry }
    },
    onError: error => {
      if (error instanceof MissingRunningClockifyEntryError) {
        appToast.warning('No Clockify timer is running')
        return
      }

      appToast.error('Could not stop Clockify timer', {
        description: getErrorMessage(error),
      })
    },
    onSuccess: async ({ entry, original }, item, lifecycle) => {
      try {
        await cacheClockifyEntryResult(entry, original, lifecycle)
      } catch (error) {
        console.warn('[github widget] Could not cache stopped entry:', error)
        appToast.warning('Timer stopped, but the local cache could not be updated.')
      }
      appToast.success(`Stopped timer for ${getGithubWorkItemLabel(item)}`)
      void queryClient.invalidateQueries({ queryKey: queryKeys.clockify.runningEntry() })
      void queryClient.invalidateQueries({ queryKey: queryKeys.clockify.summaryReport() })
      void queryClient.invalidateQueries({ queryKey: queryKeys.clockify.entrySync() })
    },
  })
  const pendingWorkItemId = startTrackingMutation.isPending ? startTrackingMutation.variables?.id : null
  const stoppingWorkItemId = stopTrackingMutation.isPending ? stopTrackingMutation.variables?.id : null
  const handleStartTracking = useCallback(
    (item: SyncedGithubWorkItem) => {
      startTrackingMutation.mutate(item)
    },
    [startTrackingMutation],
  )
  const handleStopTracking = useCallback(
    (item: SyncedGithubWorkItem) => {
      stopTrackingMutation.mutate(item)
    },
    [stopTrackingMutation],
  )
  const table = useReactTable({
    data: workItemsWithTracking,
    columns: showClosedPullRequests ? closedGithubWorkItemColumns : githubWorkItemColumns,
    getCoreRowModel: githubWorkItemTableCoreRowModel,
    meta: {
      activeGithubWorkItemId,
      onAddTime: setManualWorkItem,
      onStartTracking: handleStartTracking,
      onStopTracking: handleStopTracking,
      pendingWorkItemId,
      stoppingWorkItemId,
    } satisfies GithubWorkItemTableMeta,
  })

  return (
    <section className="card card-border bg-base-200/10 dark:bg-base-200/40">
      <div className="card-body gap-0 p-0">
        <header className="border-base-content/5 flex min-w-0 flex-wrap items-center justify-between gap-4 border-b px-4 py-3">
          <div className="flex min-w-0 items-center gap-4">
            <IconBrandGithub className="text-primary size-6" />
            <div className="min-w-0">
              <h2 className="text-base leading-6 font-semibold">GitHub</h2>
              <p className="text-base-content/60 truncate text-sm">Pull requests from active repositories</p>
            </div>
          </div>

          <div className="flex min-w-0 flex-wrap items-center justify-end gap-4">
            {!showClosedPullRequests && (
              <>
                <GithubAuthorPicker
                  availableAuthors={githubAvailableAuthors}
                  currentAuthor={githubViewerAuthor}
                  selectedAuthors={githubSelectedAuthors}
                  onChange={authors => setGithubSelectedAuthors(authors)}
                />
                <GithubLabelPicker
                  repositories={sortedRepositories}
                  selectedLabels={githubSelectedLabels}
                  onChange={labels => setGithubSelectedLabels(labels)}
                />
                <label
                  className="flex h-8 cursor-pointer items-center gap-2 text-xs"
                  title="Add pull requests where you were mentioned or requested to review">
                  <input
                    aria-label="Show GitHub pull requests that mention you or request your review"
                    checked={githubShowMentionedWorkItems}
                    className="toggle toggle-primary toggle-xs"
                    type="checkbox"
                    onChange={event => void setGithubShowMentionedWorkItems(event.currentTarget.checked)}
                  />
                  <span className="whitespace-nowrap">Mentions</span>
                </label>
                <label className="flex h-8 cursor-pointer items-center gap-2 text-xs">
                  <input
                    aria-label="Show all GitHub pull requests"
                    checked={showAllGithubWorkItems}
                    className="toggle toggle-primary toggle-xs"
                    type="checkbox"
                    onChange={event => setShowAllGithubWorkItems(event.currentTarget.checked)}
                  />
                  <span className="whitespace-nowrap">Show all</span>
                </label>
              </>
            )}
            <label
              className="flex h-8 cursor-pointer items-center gap-2 text-xs"
              title="Show Closed GitHub pull requests">
              <input
                aria-label="Show Closed GitHub pull requests"
                checked={showClosedPullRequests}
                className="toggle toggle-primary toggle-xs"
                type="checkbox"
                onChange={event => {
                  const checked = event.currentTarget.checked
                  setShowClosedPullRequests(checked)
                  if (checked) setManualWorkItem(null)
                }}
              />
              <span className="whitespace-nowrap">Show Closed</span>
            </label>
          </div>
        </header>

        <div className="overflow-x-auto">
          <table className="table-zebra table-sm table w-full table-fixed">
            <colgroup>
              {!showClosedPullRequests && <col className="w-14" />}
              <col className="w-20" />
              <col className="w-32" />
              <col className="w-12" />
              <col className="w-full" />
              <col className="w-28" />
              <col className="w-20" />
              <col className="w-24" />
              <col className="w-12" />
            </colgroup>
            <thead>
              {table.getHeaderGroups().map(headerGroup => (
                <tr key={headerGroup.id}>
                  {headerGroup.headers.map(header => (
                    <th key={header.id} className={getGithubWorkItemTableCellClassName(header.column.id)}>
                      {!header.isPlaceholder && flexRender(header.column.columnDef.header, header.getContext())}
                    </th>
                  ))}
                </tr>
              ))}
            </thead>
            <tbody>
              {table.getRowModel().rows.map(row => (
                <tr
                  key={row.id}
                  className={row.original.id === activeGithubWorkItemId ? 'tracking-active-row' : undefined}>
                  {row.getVisibleCells().map(cell =>
                    cell.column.id === 'identifier' ? (
                      <th key={cell.id} className={getGithubWorkItemTableCellClassName(cell.column.id)} scope="row">
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </th>
                    ) : (
                      <td key={cell.id} className={getGithubWorkItemTableCellClassName(cell.column.id)}>
                        {flexRender(cell.column.columnDef.cell, cell.getContext())}
                      </td>
                    ),
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {!showClosedPullRequests &&
          ((!repositoriesLoaded && !repositoriesError) ||
            syncQuery.isLoading ||
            (!page.data && !page.error && !repositoriesError)) && (
            <div className="grid min-h-48 place-items-center">
              <span className="loading loading-spinner loading-md" />
            </div>
          )}

        {!!trackingQuery.error && (
          <div role="alert" className="text-error px-4 py-2 text-sm">
            Could not load Clockify totals. {getErrorMessage(trackingQuery.error)}{' '}
            <button className="btn btn-sm" type="button" onClick={trackingQuery.retry}>
              Retry
            </button>
          </div>
        )}

        {!showClosedPullRequests && !!(repositoriesError || syncQuery.isError || page.error || authors.error) && (
          <div className="text-error grid min-h-48 place-items-center px-4 text-center text-sm">
            <span>
              Could not load GitHub pull requests.{' '}
              {getErrorMessage(repositoriesError ?? syncQuery.error ?? page.error ?? authors.error)}
            </span>
            {!!(page.error || authors.error) && (
              <button
                className="btn btn-sm"
                type="button"
                onClick={() => {
                  page.retry()
                  authors.retry()
                }}>
                Retry local data
              </button>
            )}
          </div>
        )}

        {!showClosedPullRequests &&
          repositoriesLoaded &&
          !repositoriesError &&
          !!page.data &&
          !authors.error &&
          !syncQuery.isLoading &&
          !syncQuery.isError &&
          openWorkItems.length === 0 && (
            <div className="text-base-content/60 grid min-h-48 place-items-center px-4 text-center text-sm">
              No GitHub pull requests found.
            </div>
          )}

        {showClosedPullRequests &&
          ((!repositoriesLoaded && !repositoriesError) ||
            (sortedRepositories.length > 0 &&
              ((!githubViewer && (viewerQuery?.isLoading || syncQuery.isLoading)) ||
                (!!githubViewer &&
                  (closedPullRequestsQuery.isPending ||
                    (closedPullRequestsQuery.isFetching && !currentClosedPage)))))) && (
            <div className="grid min-h-48 place-items-center">
              <span className="loading loading-spinner loading-md" />
            </div>
          )}

        {showClosedPullRequests &&
          (!!repositoriesError ||
            (repositoriesLoaded &&
              sortedRepositories.length > 0 &&
              ((!githubViewer && !!(viewerQuery?.isError || syncQuery.isError)) ||
                (!!githubViewer && closedPullRequestsQuery.isError && !closedPullRequestsQuery.isFetching)))) && (
            <div
              role="alert"
              className={cx(
                'text-error text-sm',
                currentClosedPage ? 'px-4 py-2' : 'grid min-h-48 place-items-center gap-2 px-4 text-center',
              )}>
              <span>
                Could not load closed GitHub pull requests.{' '}
                {getErrorMessage(
                  repositoriesError ??
                    (!githubViewer ? (viewerQuery?.error ?? syncQuery.error) : closedPullRequestsQuery.error),
                )}
              </span>{' '}
              {!repositoriesError && (
                <button
                  className="btn btn-sm"
                  type="button"
                  onClick={() =>
                    void (!githubViewer
                      ? viewerQuery
                        ? viewerQuery.refetch()
                        : syncNow?.()
                      : closedPullRequestsQuery.isFetchNextPageError
                        ? fetchAndAdvanceClosedPage(loadedClosedPageCount)
                        : closedPullRequestsQuery.refetch())
                  }>
                  Retry
                </button>
              )}
            </div>
          )}

        {showClosedPullRequests &&
          repositoriesLoaded &&
          !repositoriesError &&
          (sortedRepositories.length === 0 ||
            (!!githubViewer &&
              !!currentClosedPage &&
              !closedPullRequestsQuery.isError &&
              closedPageWorkItems.length === 0)) && (
            <div className="text-base-content/60 grid min-h-48 place-items-center px-4 text-center text-sm">
              No closed pull requests found.
            </div>
          )}

        {showClosedPullRequests && !!currentClosedPage && (hasPreviousClosedPage || hasNextClosedPage) && (
          <div className="flex justify-end gap-2 p-3">
            <button
              className="btn btn-sm"
              type="button"
              disabled={closedPullRequestsQuery.isFetchingNextPage || !hasPreviousClosedPage}
              onClick={() =>
                setClosedPagination({ key: closedPaginationKey, pageIndex: Math.max(0, safeClosedPageIndex - 1) })
              }>
              Previous
            </button>
            <button
              className="btn btn-sm"
              type="button"
              disabled={closedPullRequestsQuery.isFetchingNextPage || !hasNextClosedPage}
              onClick={() => void handleNextClosedPage()}>
              Next
            </button>
          </div>
        )}
      </div>

      {!showClosedPullRequests && !!manualWorkItem && (
        <ClockifyEntryTimeDialog
          description={`${getGithubWorkItemLabel(manualWorkItem)}: ${manualWorkItem.title}`}
          workspaceId={clockifyTimerProject?.workspaceId}
          onCancel={() => setManualWorkItem(null)}
          onSave={interval => {
            if (!clockifyTimerProject) throw new MissingClockifyProjectError()
            return createClockifyTimeEntryForGithubWorkItem({
              billable: clockifyBillable,
              description: formatGithubWorkItemDescription({
                item: manualWorkItem,
                pullRequestTemplate: githubPullRequestDescriptionTemplate,
                pullRequestTemplateFallback: githubPullRequestDescriptionTemplateFallback,
              }),
              interval,
              item: manualWorkItem,
              workspaceId: clockifyTimerProject.workspaceId,
              projectId: clockifyTimerProject.projectId,
            })
          }}
        />
      )}
    </section>
  )
}

function StartTrackingButton({
  active,
  onAddTime,
  onStartTracking,
  onStopTracking,
  pending,
  stopping,
  workItem,
}: {
  active: boolean
  onAddTime: (workItem: SyncedGithubWorkItem) => void
  onStartTracking: (workItem: SyncedGithubWorkItem) => void
  onStopTracking: (workItem: SyncedGithubWorkItem) => void
  pending: boolean
  stopping: boolean
  workItem: SyncedGithubWorkItem
}) {
  const pressButton = active ? onStopTracking : onStartTracking
  const handleMouseDown = (event: MouseEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || event.ctrlKey) {
      return
    }

    event.preventDefault()
    event.stopPropagation()
    pressButton(workItem)
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!active && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      event.preventDefault()
      onAddTime(workItem)
      return
    }

    if (event.key !== 'Enter' && event.key !== ' ') {
      return
    }

    event.preventDefault()
    event.stopPropagation()
    pressButton(workItem)
  }

  if (active) {
    return (
      <button
        aria-label={`Stop tracking time for ${getGithubWorkItemLabel(workItem)}`}
        className="time-tracking-action-button btn btn-square btn-ghost text-error hover:bg-error/10 size-10 min-h-10"
        data-time-tracking-action={workItem.id}
        title={`Stop tracking time for ${getGithubWorkItemLabel(workItem)}`}
        type="button"
        onKeyDown={handleKeyDown}
        onMouseDown={handleMouseDown}>
        {stopping ? (
          <span className="loading loading-spinner loading-xs" />
        ) : (
          <IconPlayerStop className="pointer-events-none size-5" />
        )}
      </button>
    )
  }

  return (
    <button
      aria-label={`Start tracking time for ${getGithubWorkItemLabel(workItem)}`}
      className="time-tracking-action-button btn btn-square btn-ghost text-primary hover:bg-primary/10 size-10 min-h-10"
      data-time-tracking-action={workItem.id}
      title={`Start tracking time for ${getGithubWorkItemLabel(workItem)} · Right-click or Shift+F10 to add time`}
      type="button"
      onContextMenu={event => {
        event.preventDefault()
        onAddTime(workItem)
      }}
      onKeyDown={handleKeyDown}
      onMouseDown={handleMouseDown}>
      {pending ? (
        <span className="loading loading-spinner loading-xs" />
      ) : (
        <IconPlayerPlay className="pointer-events-none size-5" />
      )}
    </button>
  )
}

type GithubAuthorPickerProps = {
  availableAuthors: GithubSelectedAuthor[]
  currentAuthor: GithubSelectedAuthor | null
  selectedAuthors: GithubSelectedAuthor[]
  onChange: (authors: GithubSelectedAuthor[]) => Promise<void>
}

function GithubAuthorPicker({ availableAuthors, currentAuthor, onChange, selectedAuthors }: GithubAuthorPickerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [draftSelectedAuthors, setDraftSelectedAuthors] = useState(selectedAuthors)
  const [search, setSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const draftSelectedUsernames = useMemo(
    () => new Set(draftSelectedAuthors.map(author => normalizeGithubUsername(author.username))),
    [draftSelectedAuthors],
  )
  const pickerAuthors = useMemo(() => {
    const authors = mergeGithubAuthors(availableAuthors, selectedAuthors)

    return authors.sort(
      (left, right) =>
        Number(isGithubUsernameEqual(right.username, currentAuthor?.username)) -
          Number(isGithubUsernameEqual(left.username, currentAuthor?.username)) ||
        Number(draftSelectedUsernames.has(normalizeGithubUsername(right.username))) -
          Number(draftSelectedUsernames.has(normalizeGithubUsername(left.username))) ||
        compareGithubAuthors(left, right),
    )
  }, [availableAuthors, currentAuthor?.username, draftSelectedUsernames, selectedAuthors])
  const visibleAuthors = useMemo(() => {
    const normalizedSearch = search.trim().toLowerCase()

    return pickerAuthors.filter(author => !normalizedSearch || author.username.toLowerCase().includes(normalizedSearch))
  }, [pickerAuthors, search])
  const displayAuthors = useMemo(() => {
    const selectedUsernames = new Set(selectedAuthors.map(author => normalizeGithubUsername(author.username)))
    const additionalAuthors = mergeGithubAuthors(availableAuthors, selectedAuthors).filter(
      author =>
        selectedUsernames.has(normalizeGithubUsername(author.username)) &&
        !isGithubUsernameEqual(author.username, currentAuthor?.username),
    )

    return currentAuthor ? [currentAuthor, ...additionalAuthors] : additionalAuthors
  }, [availableAuthors, currentAuthor, selectedAuthors])
  const selectionChanged = !areGithubAuthorSelectionsEqual(draftSelectedAuthors, selectedAuthors)

  useEffect(() => {
    if (dialogOpen) {
      searchInputRef.current?.focus()
    }
  }, [dialogOpen])

  const openPicker = () => {
    setDraftSelectedAuthors(selectedAuthors)
    setSearch('')
    setDialogOpen(true)
    dialogRef.current?.showModal()
  }

  const closePicker = () => {
    dialogRef.current?.close()
  }

  const handleDialogClose = () => {
    setDraftSelectedAuthors(selectedAuthors)
    setSearch('')
    setDialogOpen(false)
  }

  const toggleAuthor = (author: GithubSelectedAuthor) => {
    if (isGithubUsernameEqual(author.username, currentAuthor?.username)) {
      return
    }

    setDraftSelectedAuthors(currentAuthors => {
      if (currentAuthors.some(currentAuthor => isGithubUsernameEqual(currentAuthor.username, author.username))) {
        return currentAuthors.filter(currentAuthor => !isGithubUsernameEqual(currentAuthor.username, author.username))
      }

      return [...currentAuthors, author].sort(compareGithubAuthors)
    })
  }

  const saveSelection = async () => {
    setSaving(true)

    try {
      await onChange(
        draftSelectedAuthors
          .filter(author => !isGithubUsernameEqual(author.username, currentAuthor?.username))
          .sort(compareGithubAuthors),
      )
      dialogRef.current?.close()
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="flex h-8 items-center gap-0">
        {!!displayAuthors.length && (
          <div
            aria-label={`Selected GitHub authors: ${displayAuthors.map(author => author.username).join(', ')}`}
            className="avatar-group -space-x-1">
            {displayAuthors.slice(0, 4).map(author => (
              <GithubAuthorAvatar key={author.username} author={author} className="size-6" />
            ))}
            {displayAuthors.length > 4 && (
              <div className="avatar avatar-placeholder" title={`${displayAuthors.length - 4} more selected authors`}>
                <div className="bg-base-300 text-base-content/70 size-6 text-[10px] font-semibold">
                  <span>+{displayAuthors.length - 4}</span>
                </div>
              </div>
            )}
          </div>
        )}
        <button
          aria-haspopup="dialog"
          aria-label="Filter GitHub work items by author"
          className="btn btn-square btn-ghost btn-sm"
          title="Filter by author"
          type="button"
          onClick={openPicker}>
          <IconUserPlus className="size-4" />
        </button>
      </div>

      <dialog ref={dialogRef} className="modal" onClose={handleDialogClose}>
        <div className="modal-box max-w-md rounded-lg">
          <form
            className="grid gap-5"
            onSubmit={event => {
              event.preventDefault()

              if (!selectionChanged || saving) {
                return
              }

              void saveSelection()
            }}>
            <div className="grid gap-1">
              <h3 className="text-lg leading-7 font-semibold">Filter by author</h3>
              <p className="text-base-content/60 text-sm">Choose which GitHub authors appear on the dashboard.</p>
            </div>

            <div className="input input-primary w-full">
              <IconSearch className="size-4 opacity-60" />
              <input
                ref={searchInputRef}
                aria-label="Search GitHub authors"
                placeholder="Search authors"
                type="search"
                value={search}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                  }
                }}
                onChange={event => setSearch(event.currentTarget.value)}
              />
              {!!search && (
                <button
                  aria-label="Clear author search"
                  className="btn btn-ghost btn-xs btn-circle"
                  type="button"
                  onClick={() => setSearch('')}>
                  <IconX className="size-3" />
                </button>
              )}
            </div>

            <fieldset
              className="border-base-content/10 max-h-72 overflow-y-auto border-y py-1"
              aria-label="GitHub authors">
              {visibleAuthors.length ? (
                visibleAuthors.map(author => {
                  const isCurrentAuthor = isGithubUsernameEqual(author.username, currentAuthor?.username)

                  return (
                    <label
                      key={normalizeGithubUsername(author.username)}
                      className={cx(
                        'hover:bg-base-200 rounded-box flex items-center gap-3 px-2 py-2',
                        isCurrentAuthor ? 'cursor-default' : 'cursor-pointer',
                      )}
                      title={author.username}>
                      <input
                        aria-label={`Show GitHub work items by ${author.username}`}
                        checked={
                          isCurrentAuthor || draftSelectedUsernames.has(normalizeGithubUsername(author.username))
                        }
                        className="checkbox checkbox-primary checkbox-sm"
                        disabled={isCurrentAuthor || saving}
                        type="checkbox"
                        onChange={() => toggleAuthor(author)}
                      />
                      <GithubAuthorAvatar author={author} className="size-8" />
                      <span className="min-w-0 flex-1 truncate text-sm">{author.username}</span>
                      {isCurrentAuthor && <span className="text-base-content/60 text-xs">You</span>}
                    </label>
                  )
                })
              ) : (
                <div className="text-base-content/60 px-2 py-4 text-center text-sm">
                  {availableAuthors.length ? 'No authors match your search.' : 'No authors available yet.'}
                </div>
              )}
            </fieldset>

            <div className="modal-action mt-0">
              <button className="btn btn-ghost" disabled={saving} type="button" onClick={closePicker}>
                Cancel
              </button>
              <button className="btn btn-primary" disabled={!selectionChanged || saving} type="submit">
                {saving ? <span className="loading loading-spinner loading-sm" /> : <IconCheck className="size-4" />}
                Apply
              </button>
            </div>
          </form>
        </div>

        <form className="modal-backdrop" method="dialog">
          <button type="submit">close</button>
        </form>
      </dialog>
    </>
  )
}

type GithubLabelPickerProps = {
  repositories: GithubSelectedRepository[]
  selectedLabels: GithubSelectedLabel[]
  onChange: (labels: GithubSelectedLabel[]) => Promise<void>
}

function GithubLabelPicker({ onChange, repositories, selectedLabels }: GithubLabelPickerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [draftSelectedLabels, setDraftSelectedLabels] = useState(selectedLabels)
  const [search, setSearch] = useState('')
  const [saving, setSaving] = useState(false)
  const repositoryLabelQueries = useQueries({
    queries: repositories.map(repository => ({
      enabled: dialogOpen,
      queryKey: queryKeys.github.repositoryLabels({
        params: { owner: repository.owner, repo: repository.name },
      }),
      queryFn: () => getGithubRepositoryLabels(repository),
      staleTime: 5 * 60_000,
    })),
  })
  const fetchedLabels = useMemo(
    () =>
      repositoryLabelQueries.flatMap(
        query => query.data?.map(label => ({ color: label.color, name: label.name })) ?? [],
      ),
    [repositoryLabelQueries],
  )
  const labelsLoading = repositoryLabelQueries.some(query => query.isLoading)
  const labelLoadError = repositoryLabelQueries.find(query => query.isError)?.error
  const draftSelectedLabelNames = useMemo(
    () => new Set(draftSelectedLabels.map(label => normalizeGithubLabelName(label.name))),
    [draftSelectedLabels],
  )
  const pickerLabels = useMemo(() => {
    const labels = mergeGithubLabels(fetchedLabels, selectedLabels)

    return labels.sort(
      (left, right) =>
        Number(draftSelectedLabelNames.has(normalizeGithubLabelName(right.name))) -
          Number(draftSelectedLabelNames.has(normalizeGithubLabelName(left.name))) || compareGithubLabels(left, right),
    )
  }, [draftSelectedLabelNames, fetchedLabels, selectedLabels])
  const visibleLabels = useMemo(() => {
    const normalizedSearch = normalizeGithubLabelName(search)

    return pickerLabels.filter(
      label => !normalizedSearch || normalizeGithubLabelName(label.name).includes(normalizedSearch),
    )
  }, [pickerLabels, search])
  const selectionChanged = !areGithubLabelSelectionsEqual(draftSelectedLabels, selectedLabels)

  useEffect(() => {
    if (dialogOpen) {
      searchInputRef.current?.focus()
    }
  }, [dialogOpen])

  const openPicker = () => {
    setDraftSelectedLabels(selectedLabels)
    setSearch('')
    setDialogOpen(true)
    dialogRef.current?.showModal()
  }

  const closePicker = () => {
    dialogRef.current?.close()
  }

  const handleDialogClose = () => {
    setDraftSelectedLabels(selectedLabels)
    setSearch('')
    setDialogOpen(false)
  }

  const toggleLabel = (label: GithubSelectedLabel) => {
    setDraftSelectedLabels(currentLabels => {
      if (
        currentLabels.some(
          currentLabel => normalizeGithubLabelName(currentLabel.name) === normalizeGithubLabelName(label.name),
        )
      ) {
        return currentLabels.filter(
          currentLabel => normalizeGithubLabelName(currentLabel.name) !== normalizeGithubLabelName(label.name),
        )
      }

      return [...currentLabels, label].sort(compareGithubLabels)
    })
  }

  const saveSelection = async () => {
    setSaving(true)

    try {
      await onChange([...draftSelectedLabels].sort(compareGithubLabels))
      dialogRef.current?.close()
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div className="flex h-8 items-center gap-1">
        {!!selectedLabels.length && (
          <span
            className="text-base-content/70 text-xs whitespace-nowrap"
            title={`Selected GitHub labels: ${selectedLabels.map(label => label.name).join(', ')}`}>
            {selectedLabels.length} {selectedLabels.length === 1 ? 'Label' : 'Labels'}
          </span>
        )}
        <button
          aria-haspopup="dialog"
          aria-label="Filter GitHub work items by label"
          className="btn btn-square btn-ghost btn-sm"
          title="Filter by label"
          type="button"
          onClick={openPicker}>
          <IconTagPlus className="size-4" />
        </button>
      </div>

      <dialog ref={dialogRef} className="modal" onClose={handleDialogClose}>
        <div className="modal-box max-w-md rounded-lg">
          <form
            className="grid gap-5"
            onSubmit={event => {
              event.preventDefault()

              if (!selectionChanged || saving) {
                return
              }

              void saveSelection()
            }}>
            <div className="grid gap-1">
              <h3 className="text-lg leading-7 font-semibold">Filter by label</h3>
              <p className="text-base-content/60 text-sm">Choose labels to add to the dashboard.</p>
            </div>

            <div className="input input-primary w-full">
              <IconSearch className="size-4 opacity-60" />
              <input
                ref={searchInputRef}
                aria-label="Search GitHub labels"
                placeholder="Search labels"
                type="search"
                value={search}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                  }
                }}
                onChange={event => setSearch(event.currentTarget.value)}
              />
              {!!search && (
                <button
                  aria-label="Clear label search"
                  className="btn btn-ghost btn-xs btn-circle"
                  type="button"
                  onClick={() => setSearch('')}>
                  <IconX className="size-3" />
                </button>
              )}
            </div>

            <fieldset
              className="border-base-content/10 max-h-72 overflow-y-auto border-y py-1"
              aria-label="GitHub labels">
              {!repositories.length && (
                <div className="text-base-content/60 px-2 py-4 text-center text-sm">
                  Select active GitHub repositories in Settings first.
                </div>
              )}
              {!!repositories.length && labelsLoading && (
                <div className="text-base-content/60 flex items-center justify-center gap-2 px-2 py-4 text-sm">
                  <span className="loading loading-spinner loading-sm" />
                  Loading labels…
                </div>
              )}
              {!!repositories.length && !!labelLoadError && (
                <div className="text-error px-2 py-4 text-center text-sm">
                  Could not load labels. {getErrorMessage(labelLoadError)}
                </div>
              )}
              {!!repositories.length &&
                !labelsLoading &&
                !labelLoadError &&
                (visibleLabels.length ? (
                  visibleLabels.map(label => (
                    <label
                      key={normalizeGithubLabelName(label.name)}
                      className="hover:bg-base-200 rounded-box flex cursor-pointer items-center gap-3 px-2 py-2"
                      title={label.name}>
                      <input
                        aria-label={`Show GitHub work items with label ${label.name}`}
                        checked={draftSelectedLabelNames.has(normalizeGithubLabelName(label.name))}
                        className="checkbox checkbox-primary checkbox-sm"
                        disabled={saving}
                        type="checkbox"
                        onChange={() => toggleLabel(label)}
                      />
                      <span
                        aria-hidden="true"
                        className="size-3 shrink-0 rounded-full"
                        style={{ backgroundColor: `#${label.color}` }}
                      />
                      <span className="min-w-0 flex-1 truncate text-sm">{label.name}</span>
                    </label>
                  ))
                ) : (
                  <div className="text-base-content/60 px-2 py-4 text-center text-sm">
                    {pickerLabels.length
                      ? 'No labels match your search.'
                      : 'No labels are available in the active repositories.'}
                  </div>
                ))}
            </fieldset>

            <div className="modal-action mt-0">
              <button className="btn btn-ghost" disabled={saving} type="button" onClick={closePicker}>
                Cancel
              </button>
              <button className="btn btn-primary" disabled={!selectionChanged || saving} type="submit">
                {saving ? <span className="loading loading-spinner loading-sm" /> : <IconCheck className="size-4" />}
                Apply
              </button>
            </div>
          </form>
        </div>

        <form className="modal-backdrop" method="dialog">
          <button type="submit">close</button>
        </form>
      </dialog>
    </>
  )
}

function GithubAuthorAvatar({ author, className }: { author: GithubSelectedAuthor; className: string }) {
  const initials = author.username.slice(0, 2).toUpperCase()

  return (
    <div className="avatar tooltip shrink-0" data-tip={author.username}>
      <div
        className={cx(
          'bg-base-300 text-base-content/70 grid place-items-center rounded-full text-xs font-semibold',
          className,
        )}>
        {author.avatarUrl ? <img alt={author.username} src={author.avatarUrl} /> : initials}
      </div>
    </div>
  )
}

function AuthorAvatar({ item }: { item: SyncedGithubWorkItem }) {
  const initials = item.author?.slice(0, 2).toUpperCase() ?? '?'

  return (
    <div className="avatar tooltip" data-tip={item.author ?? 'Unknown author'}>
      <div className="bg-base-300 text-base-content/70 grid size-7 place-items-center rounded-full text-xs font-semibold">
        {item.authorAvatarUrl ? <img alt={item.author ?? 'GitHub author'} src={item.authorAvatarUrl} /> : initials}
      </div>
    </div>
  )
}

function areGithubAuthorSelectionsEqual(left: GithubSelectedAuthor[], right: GithubSelectedAuthor[]) {
  const leftUsernames = left.map(author => normalizeGithubUsername(author.username)).sort()
  const rightUsernames = right.map(author => normalizeGithubUsername(author.username)).sort()

  return (
    leftUsernames.length === rightUsernames.length &&
    leftUsernames.every((username, index) => username === rightUsernames[index])
  )
}

function areGithubLabelSelectionsEqual(left: GithubSelectedLabel[], right: GithubSelectedLabel[]) {
  const leftLabelNames = left.map(label => normalizeGithubLabelName(label.name)).sort()
  const rightLabelNames = right.map(label => normalizeGithubLabelName(label.name)).sort()

  return (
    leftLabelNames.length === rightLabelNames.length &&
    leftLabelNames.every((labelName, index) => labelName === rightLabelNames[index])
  )
}

function mergeGithubLabels(...labelGroups: GithubSelectedLabel[][]) {
  const labels = new Map<string, GithubSelectedLabel>()

  for (const labelGroup of labelGroups) {
    for (const label of labelGroup) {
      const labelName = normalizeGithubLabelName(label.name)

      if (!labels.has(labelName)) {
        labels.set(labelName, label)
      }
    }
  }

  return [...labels.values()].sort(compareGithubLabels)
}

function compareGithubLabels(left: GithubSelectedLabel, right: GithubSelectedLabel) {
  return left.name.localeCompare(right.name, undefined, { sensitivity: 'base' })
}

function isGithubUsernameEqual(left: string | undefined, right: string | undefined) {
  return Boolean(left && right) && normalizeGithubUsername(left!) === normalizeGithubUsername(right!)
}

function getGithubWorkItemLabel(item: SyncedGithubWorkItem) {
  return `PR#${item.number}`
}

function getGithubRepositoryName(repositoryFullName: string) {
  const parts = repositoryFullName.split('/')

  return parts[parts.length - 1] ?? repositoryFullName
}

function getGithubWorkItemTableCellClassName(columnId: string) {
  switch (columnId) {
    case 'trackingAction':
      return 'w-14 min-w-14 text-center'
    case 'identifier':
      return 'whitespace-nowrap'
    case 'repositoryFullName':
      return 'min-w-0 whitespace-nowrap'
    case 'title':
      return 'w-full min-w-0'
    case 'author':
    case 'lastTrackedAt':
    case 'totalTrackedSeconds':
    case 'totalTrackedAmount':
      return 'whitespace-nowrap'
    case 'externalLink':
      return 'w-12 min-w-12 text-center'
    default:
      return undefined
  }
}

class MissingRunningClockifyEntryError extends Error {
  constructor() {
    super('Missing running Clockify timer.')
  }
}

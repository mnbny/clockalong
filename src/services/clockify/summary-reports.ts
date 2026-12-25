import type { ClockifyScope } from './entry-cache'
import type { UserDtoV1 } from './generated/clockify'
import type { TimeEntrySummaryReportDto } from './generated/reports'

import { queryClient, queryKeys } from '../../lib/query-client'
import { stopRevision } from '../tracking/stopped'
import { clockifyReports } from './client'
import { clockifyEntryCache } from './entry-cache'
import { getClockifyPeriodRange } from './ranges'

const periods = [
  { id: 'today', dateRangeType: 'TODAY' },
  { id: 'week', dateRangeType: 'THIS_WEEK' },
  { id: 'month', dateRangeType: 'THIS_MONTH' },
] as const

export type ClockifySummary = TimeEntrySummaryReportDto & { through: number; periodStart: number }

export async function refreshClockifySummaries(scope: ClockifyScope) {
  const { userId, workspaceId } = scope
  const lifecycle = clockifyEntryCache.getLifecycle()
  const settings = queryClient.getQueryData<UserDtoV1>(queryKeys.clockify.loggedUser)?.settings
  const now = new Date()
  const through = stopRevision()
  const results = await Promise.allSettled(
    periods.map(async period => {
      const range = getClockifyPeriodRange(period.id, now, settings?.timeZone, settings?.weekStart)
      const periodStart = range.start.getTime()
      const params = { userId, workspaceId, period: period.id }
      const report = await queryClient.fetchQuery({
        queryKey: queryKeys.clockify.summaryReport({ params, other: [periodStart, through] }),
        gcTime: 0,
        networkMode: 'always',
        queryFn: () =>
          clockifyReports.generateSummaryReport(
            {
              amountShown: 'EARNED',
              amounts: ['EARNED'],
              dateRangeEnd: new Date(range.end.getTime() - 1).toISOString().slice(0, -1),
              dateRangeStart: range.start.toISOString().slice(0, -1),
              dateRangeType: period.dateRangeType,
              exportType: 'JSON',
              rounding: false,
              summaryFilter: { groups: ['USER'], sortColumn: 'GROUP', summaryChartType: 'BILLABILITY' },
              ...(settings?.timeZone ? { timeZone: settings.timeZone } : {}),
              users: { contains: 'CONTAINS', ids: [userId], status: 'ACTIVE' },
              weekStart: settings?.weekStart ?? 'MONDAY',
            },
            { params: { workspaceId } },
          ),
      })
      if (lifecycle !== clockifyEntryCache.getLifecycle()) return
      // A slow pre-save report must never replace a newer total that includes the save.
      queryClient.setQueryData<ClockifySummary>(queryKeys.clockify.summaryReport({ params }), current =>
        current && (current.through > through || current.periodStart > periodStart)
          ? current
          : { ...report, periodStart, through },
      )
    }),
  )
  const failure = results.find(result => result.status === 'rejected')
  if (failure) throw failure.reason
}

import type { LiveTimer } from '../utils/live-timers'
import type { ColumnDef } from '@tanstack/react-table'

import { formatCurrency } from '@automattic/format-currency'
import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'

import { RunningAmount } from './RollingAmount'
import { formatShortDuration, RunningTimerElapsed } from './RunningTimerElapsed'

dayjs.extend(relativeTime)

type TrackedWorkItem = {
  id: string
  lastTrackedAt: string | null
  totalTrackedSeconds: number | null
  totalTrackedAmount: number | null
  totalTrackedAmountCurrency: string | null
}

export type TrackingTableMeta = { timers: Map<string, LiveTimer[]> }

export function trackingSummaryColumns<T extends TrackedWorkItem>(): ColumnDef<T>[] {
  return [
    {
      accessorKey: 'lastTrackedAt',
      header: 'Tracked',
      cell: context => {
        const { row, table } = context
        const { lastTrackedAt, id } = row.original
        const timers = (table.options.meta as TrackingTableMeta).timers.get(id)
        const latest = timers?.reduce(
          (time, timer) => Math.max(time, timer.end ?? timer.start),
          lastTrackedAt ? Date.parse(lastTrackedAt) : 0,
        )
        if (!latest && !lastTrackedAt) return <TrackingPlaceholder />
        return <span className="font-medium whitespace-nowrap">{dayjs(latest || lastTrackedAt).fromNow()}</span>
      },
    },
    {
      accessorKey: 'totalTrackedSeconds',
      header: 'Total',
      cell: context => {
        const { row, table } = context
        const { totalTrackedSeconds, id } = row.original
        const timers = (table.options.meta as TrackingTableMeta).timers.get(id)
        if (!timers && totalTrackedSeconds === null) return <TrackingPlaceholder />
        const completedMs = (totalTrackedSeconds ?? 0) * 1000
        return (
          <span className="font-medium whitespace-nowrap tabular-nums">
            {timers ? (
              <RunningTimerElapsed timers={timers} completedMs={completedMs} />
            ) : (
              formatShortDuration(completedMs)
            )}
          </span>
        )
      },
    },
    {
      accessorKey: 'totalTrackedAmount',
      header: 'Value',
      cell: context => {
        const { row, table } = context
        const { totalTrackedAmount, totalTrackedAmountCurrency, id } = row.original
        const timers = (table.options.meta as TrackingTableMeta).timers.get(id)
        const currency = totalTrackedAmountCurrency ?? timers?.find(timer => timer.rate)?.rate?.currency
        if (!currency) return <TrackingPlaceholder />
        return (
          <span className="font-medium whitespace-nowrap tabular-nums">
            {timers ? (
              <RunningAmount amount={totalTrackedAmount ?? 0} currency={currency} timers={timers} />
            ) : (
              formatCurrency(totalTrackedAmount ?? 0, currency)
            )}
          </span>
        )
      },
    },
  ]
}

function TrackingPlaceholder() {
  return <span className="text-base-content/40 font-medium">Not tracked</span>
}

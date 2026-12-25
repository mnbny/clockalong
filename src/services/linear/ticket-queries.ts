import type { ClockifyScope } from '../clockify/entry-cache'
import type { TimeEntryWithRatesDtoV1 } from '../clockify/generated/clockify'
import type { DB } from '../db'
import type { LinearTicketSortOrderOption } from './ticket-settings'
import type { LinearTicket } from './tickets'

import Dexie from 'dexie'

import { groupTimersBySource, type LiveTimer, timerEntry } from '../../utils/live-timers'
import { getInternalRefKeys, normalizeInternalRef } from '../../utils/templates'
import { queryClockifySummaries, readDisplayTimers, type RunningEntries } from '../clockify/entry-queries'
import { getLinearTicketInternalRef } from '../clockify/ticket-summaries'
import { resolveClockifyEntryOwners } from '../clockify/work-item-summaries'
import { toLinearTicket } from './tickets'
import { compareLinearTickets, isLinearTicketTerminal } from './tickets-sorting'

type TicketQueryOptions = {
  viewerId: string
  clockifyScope: ClockifyScope | null
  timers: LiveTimer[]
  sortOrder: LinearTicketSortOrderOption
  now: Date
  deadlineAt?: number
  signal?: AbortSignal
}
function checkDeadline(deadlineAt = Infinity, signal?: AbortSignal) {
  if (signal?.aborted || Date.now() >= deadlineAt) throw new Error('Linear query timed out or cancelled')
}

export function queryLinearSummaries(
  database: DB,
  viewerId: string,
  scope: ClockifyScope,
  tickets: LinearTicket[],
  running: RunningEntries,
  now: Date,
  deadlineAt = Infinity,
  signal?: AbortSignal,
) {
  return queryClockifySummaries(
    database,
    scope,
    tickets,
    item => item.id,
    getLinearTicketInternalRef,
    running,
    now,
    deadlineAt,
    signal,
    entries => {
      checkDeadline(deadlineAt, signal)
      return resolveLinearEntryOwners(database, viewerId, entries, tickets)
    },
  )
}

export async function resolveLinearEntryOwners(
  database: DB,
  viewerId: string,
  entries: TimeEntryWithRatesDtoV1[],
  additionalTickets: LinearTicket[] = [],
) {
  const refs = [...new Set(entries.flatMap(entry => getInternalRefKeys(entry.description, 'linear')))]
  const matches = refs.length
    ? await database.linearTickets
        .where('[viewerId+refKey]')
        .anyOf(refs.map(ref => [viewerId, ref]))
        .toArray()
    : []
  const byRef = new Map<string, string>()
  for (const ticket of additionalTickets) {
    const refKey = normalizeInternalRef(getLinearTicketInternalRef(ticket))
    if (!byRef.has(refKey)) {
      byRef.set(refKey, ticket.id)
    }
  }
  for (const row of matches) {
    byRef.set(row.refKey, row.id)
  }
  return resolveClockifyEntryOwners(entries, 'linear', byRef)
}

export async function queryLinearTickets(database: DB, options: TicketQueryOptions) {
  const { viewerId, sortOrder, now, deadlineAt, signal } = options
  const tickets = await database.transaction(
    'r',
    database.linearTickets,
    database.linearCacheMeta,
    database.clockifyCacheMeta,
    async () => {
      checkDeadline(deadlineAt, signal)
      // Track summary changes without holding a transaction open across async owner resolution.
      await database.linearCacheMeta.get('state')
      await database.clockifyCacheMeta.get('revision')
      const rows: LinearTicket[] = []
      let after: [number, string] | undefined
      while (true) {
        checkDeadline(deadlineAt, signal)
        const batch = await database.linearTickets
          .where('[viewerId+sequence+id]')
          .between(
            [viewerId, after?.[0] ?? Dexie.minKey, after?.[1] ?? Dexie.minKey],
            [viewerId, Dexie.maxKey],
            !after,
            true,
          )
          .limit(128)
          .toArray()
        if (!batch.length) break
        rows.push(...batch.map(row => toLinearTicket(row.ticket)))
        const last = batch[batch.length - 1]
        after = [last.sequence, last.id]
      }
      return rows
    },
  )
  const { activeId, summaries, entryId, timers } = await queryLinearDisplaySummaries(database, tickets, options)
  checkDeadline(deadlineAt, signal)
  const rows: LinearTicket[] = tickets.map(ticket => ({ ...ticket, ...summaries[ticket.id] }))
  rows.sort((a, b) => compareLinearTickets(a, b, { sortOrder, activeLinearIssueId: activeId }, now.getTime()))
  return { rows, activeId, entryId, timers }
}

export async function queryLinearDisplaySummaries(
  database: DB,
  tickets: LinearTicket[],
  options: Omit<TicketQueryOptions, 'sortOrder'>,
) {
  const { viewerId, clockifyScope, timers, now, deadlineAt, signal } = options
  if (!clockifyScope)
    return { activeId: undefined, entryId: undefined, summaries: {}, timers: new Map<string, LiveTimer[]>() }
  const display = await readDisplayTimers(database, clockifyScope, timers)
  const entryId = display.timers.find(timer => !timer.internal && timer.end === undefined)?.entry?.id
  const owners = await resolveLinearEntryOwners(database, viewerId, display.timers.map(timerEntry), tickets)
  const summaries = await queryLinearSummaries(
    database,
    viewerId,
    clockifyScope,
    tickets,
    display,
    now,
    deadlineAt,
    signal,
  )
  return {
    activeId: entryId ? owners.get(entryId) : undefined,
    summaries,
    entryId,
    timers: groupTimersBySource(display.timers, 'linear', owners),
  }
}

export async function queryLinearMcpRows(
  database: DB,
  viewerId: string,
  limit: number,
  search: string | null,
  deadlineAt: number,
  signal?: AbortSignal,
) {
  const text = search?.toLowerCase()
  checkDeadline(deadlineAt, signal)
  const rows = await database.linearTickets
    .where('[viewerId+sequence+id]')
    .between([viewerId, Dexie.minKey, Dexie.minKey], [viewerId, Dexie.maxKey])
    .filter(row => {
      checkDeadline(deadlineAt, signal)
      const ticket = toLinearTicket(row.ticket)
      return (
        !isLinearTicketTerminal(ticket) &&
        (!text || [ticket.title, ticket.identifier].some(value => value.toLowerCase().includes(text)))
      )
    })
    .limit(limit + 1)
    .toArray()
  checkDeadline(deadlineAt, signal)
  return rows.map(row => toLinearTicket(row.ticket))
}

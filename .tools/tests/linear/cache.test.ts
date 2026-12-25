import type { AssignedIssueNode } from '../../../src/services/linear/tickets'

import { afterEach, expect, test, vi } from 'vitest'

import { createClockifyEntryCache } from '../../../src/services/clockify/entry-cache'
import { DB } from '../../../src/services/db'
import { createLinearTicketCache } from '../../../src/services/linear/ticket-cache'
import {
  queryLinearDisplaySummaries,
  queryLinearMcpRows,
  queryLinearSummaries,
  queryLinearTickets,
} from '../../../src/services/linear/ticket-queries'
import { toLinearTicket } from '../../../src/services/linear/tickets'
import { getLiveTimers, liveSeconds } from '../../../src/utils/live-timers'

const caches: ReturnType<typeof createLinearTicketCache>[] = []
function cache(name = crypto.randomUUID()) {
  const result = createLinearTicketCache(new DB(`test-linear-${name}`))
  caches.push(result)
  return result
}
function issue(id: string, time = '2026-01-01T00:00:00Z', status = 'started'): AssignedIssueNode {
  return {
    id,
    identifier: `TASK-${id}`,
    title: `Title ${id}`,
    url: `https://linear.app/acme/issue/TASK-${id}`,
    createdAt: time,
    updatedAt: time,
    state: { id: status, name: status, type: status, color: '#fff', position: 1 },
    assignee: null,
  }
}
afterEach(async () => {
  vi.restoreAllMocks()
  const all = caches.splice(0)
  for (const c of all) c.database.close()
  for (const c of all) await c.database.delete()
})

test('MCP search applies viewer and open-only filters before its output limit', async () => {
  const c = cache()
  const rows = [
    ...Array.from({ length: 140 }, (_, index) => ({
      ...issue(`closed-${index}`, undefined, 'completed'),
      title: 'Needle',
    })),
    ...Array.from({ length: 140 }, (_, index) => issue(`unmatched-${index}`)),
    ...Array.from({ length: 3 }, (_, index) => ({ ...issue(`hit-${index}`), title: 'Needle' })),
  ]
  await c.replace('viewer', rows, c.beginSync(), 'now')
  const foreign = createLinearTicketCache(c.database)
  await foreign.replace('other', [{ ...issue('foreign'), title: 'Needle' }], foreign.beginSync(), 'now')
  expect((await queryLinearMcpRows(c.database, 'viewer', 1, 'nEeDlE', Infinity)).map(row => row.id)).toEqual([
    'hit-0',
    'hit-1',
  ])
})

test('paged ticket queries return every stored viewer ticket across batch boundaries without foreign rows', async () => {
  const c = cache()
  const states = ['started', 'unstarted', 'backlog', 'triage'] as const
  const rows = Array.from({ length: 320 }, (_, i) =>
    issue(
      String(i).padStart(3, '0'),
      i < 220 ? '2026-01-01T00:00:00Z' : '2026-01-02T00:00:00Z',
      states[i % states.length],
    ),
  )
  await c.replace('viewer', rows, c.beginSync(), 'now')
  const foreign = createLinearTicketCache(c.database)
  await foreign.replace('other', [issue('foreign')], foreign.beginSync(), 'now')
  const result = await queryLinearTickets(c.database, {
    viewerId: 'viewer',
    clockifyScope: null,
    timers: [],
    sortOrder: 'custom',
    now: new Date('2026-01-10'),
  })
  expect(result.rows).toHaveLength(320)
  expect(new Set(result.rows.map(row => row.id))).toEqual(new Set(rows.map(row => row.id)))
})

test('closed ticket summaries resolve unstored references while honoring first known reference ownership', async () => {
  const c = cache()
  await c.replace('viewer', [issue('open-1')], c.beginSync(), 'now')
  const clockify = createClockifyEntryCache(c.database)
  const scope = { userId: 'user', workspaceId: 'workspace' }
  const putEntry = (id: string, description: string, minutes: number) =>
    clockify.upsert(
      {
        id,
        ...scope,
        description,
        timeInterval: {
          start: '2026-01-01T10:00:00Z',
          end: new Date(Date.parse('2026-01-01T10:00:00Z') + minutes * 60_000).toISOString(),
        },
      },
      scope,
    )
  await putEntry('closed-only', 'ref:linear:acme:TASK-closed-1', 30)
  await putEntry('open-first', 'ref:linear:acme:TASK-open-1 ref:linear:acme:TASK-closed-1', 20)
  await putEntry('closed-pair', 'ref:linear:acme:TASK-closed-1 ref:linear:acme:TASK-closed-2', 15)
  await putEntry('unknown-first', 'ref:linear:acme:TASK-unknown ref:linear:acme:TASK-closed-2', 10)
  const closedTickets = [
    toLinearTicket(issue('closed-1', undefined, 'completed')),
    toLinearTicket(issue('closed-2', undefined, 'canceled')),
  ]
  const summaries = await queryLinearSummaries(c.database, 'viewer', scope, closedTickets, [], new Date('2026-01-02'))
  expect(summaries['closed-1']?.totalTrackedSeconds).toBe(2700)
  expect(summaries['closed-2']?.totalTrackedSeconds).toBe(600)
  expect((await c.database.linearTickets.toArray()).map(row => row.id)).toEqual(['open-1'])
})

test('an internal preset contributes to its referenced issue exactly once without taking over the Clockify stop button', async () => {
  const c = cache()
  const scope = { userId: 'user', workspaceId: 'workspace' }
  const now = new Date('2026-01-02T11:00:00Z')
  const start = '2026-01-02T10:00:00Z'
  const description = 'Research [ref:linear:acme:TASK-123]'
  const internal = {
    ...scope,
    timerId: 'timer',
    source: 'quick_timer',
    sourceId: 'preset',
    startedAt: start,
    mode: 'internal',
    state: 'active',
    body: { description },
    callerId: null,
    entryId: null,
    endedAt: null,
    error: null,
    uncertain: false,
    projectName: 'Project',
  } as const
  const entry = { ...scope, id: 'saved', description, timeInterval: { start, end: now.toISOString() } }
  async function read(saved: boolean) {
    const timers = getLiveTimers(
      { id: 'user' },
      { id: 'workspace' },
      [],
      null,
      [internal],
      saved ? [{ entry, internal, revision: 1 }] : [],
    )
    const result = await queryLinearDisplaySummaries(c.database, [toLinearTicket(issue('123'))], {
      viewerId: 'viewer',
      clockifyScope: scope,
      timers,
      now,
    })
    expect(result.activeId).toBeUndefined()
    return (
      (result.summaries['123']?.totalTrackedSeconds ?? 0) + liveSeconds(result.timers.get('123') ?? [], now.getTime())
    )
  }
  expect(await read(false)).toBe(3600)
  expect(await read(true)).toBe(3600)
  await createClockifyEntryCache(c.database).upsert(entry, scope)
  expect(await read(true)).toBe(3600)
})

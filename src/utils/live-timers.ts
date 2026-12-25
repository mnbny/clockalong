import type {
  ProjectDtoV1,
  RateDtoV1,
  TimeEntryWithRatesDtoV1,
  UserDtoV1,
  WorkspaceDtoV1,
} from '../services/clockify/generated/clockify'
import type { StoppedTimer } from '../services/tracking/stopped'
import type { TrackedTimer } from '../services/tracking/store'

type HourlyRate = Required<RateDtoV1>

export type TimerInterval = { start: number; end?: number }

export type LiveTimer = TimerInterval & {
  revision?: number
  rate?: HourlyRate
  billable: boolean
  entry?: TimeEntryWithRatesDtoV1
  internal?: TrackedTimer
}

function hasRate(rate: RateDtoV1 | undefined): rate is HourlyRate {
  return Number.isFinite(rate?.amount) && !!rate?.currency
}

export function getLiveTimers(
  user: UserDtoV1 | undefined,
  workspace: WorkspaceDtoV1 | null | undefined,
  projects: ProjectDtoV1[],
  running: TimeEntryWithRatesDtoV1 | null,
  records: TrackedTimer[],
  stops: StoppedTimer[] = [],
) {
  const timers: LiveTimer[] = []
  if (!user?.id || !workspace?.id) return timers

  function rateFor(projectId?: string, taskId?: string) {
    const project = projectId ? projects.find(item => item.id === projectId) : undefined
    return [
      projectId && projectId === running?.projectId && (taskId ?? null) === (running.taskId ?? null)
        ? running.hourlyRate
        : undefined,
      project?.memberships?.find(member => member.userId === user?.id)?.hourlyRate,
      project?.hourlyRate,
      user?.memberships?.find(member => member.targetId === workspace?.id)?.hourlyRate,
      workspace?.memberships?.find(member => member.userId === user?.id)?.hourlyRate,
      workspace?.hourlyRate,
    ].find(hasRate)
  }

  function addEntry(entry: TimeEntryWithRatesDtoV1, stop?: StoppedTimer) {
    const internal = stop?.internal
    const start = Date.parse(entry.timeInterval?.start ?? internal?.startedAt ?? '')
    const end = stop ? Date.parse(entry.timeInterval?.end ?? '') : undefined
    if (!Number.isFinite(start) || (stop && !Number.isFinite(end))) return
    timers.push({
      start,
      end,
      entry,
      internal,
      revision: stop?.revision,
      rate: hasRate(entry.hourlyRate)
        ? entry.hourlyRate
        : rateFor(entry.projectId ?? internal?.body.projectId, entry.taskId ?? internal?.body.taskId),
      billable: entry.billable ?? internal?.body.billable ?? true,
    })
  }
  if (running && !running.timeInterval?.end && !stops.some(stop => stop.entry.id === running.id)) addEntry(running)

  // A confirmed save may reach the UI before Dexie removes the internal record.
  const saved = new Set(stops.map(stop => stop.internal?.timerId))
  for (const timer of records) {
    if (
      timer.mode !== 'internal' ||
      timer.userId !== user.id ||
      timer.workspaceId !== workspace.id ||
      saved.has(timer.timerId) ||
      !((timer.state === 'active' && !timer.endedAt) || (timer.state === 'saving' && timer.endedAt))
    )
      continue
    const start = Date.parse(timer.startedAt)
    const end = timer.endedAt ? Date.parse(timer.endedAt) : undefined
    if (Number.isFinite(start) && (end === undefined || Number.isFinite(end))) {
      timers.push({
        start,
        end,
        rate: rateFor(timer.body.projectId, timer.body.taskId),
        billable: !!timer.body.billable,
        internal: timer,
      })
    }
  }
  for (const stop of stops) addEntry(stop.entry, stop)
  return timers
}

export function timerEntry(timer: LiveTimer) {
  return {
    id: timer.entry?.id ?? timer.internal?.timerId,
    description: timer.entry?.description ?? timer.internal?.body.description,
    projectId: timer.entry?.projectId ?? timer.internal?.body.projectId,
    taskId: timer.entry?.taskId ?? timer.internal?.body.taskId,
  }
}

export function groupTimersBySource(timers: LiveTimer[], source: TrackedTimer['source'], owners: Map<string, string>) {
  const groups = new Map<string, LiveTimer[]>()
  for (const timer of timers) {
    const record = timer.internal
    const id = record?.source === source ? record.sourceId : owners.get(timerEntry(timer).id ?? '')
    if (!id) continue
    const group = groups.get(id)
    if (group) group.push(timer)
    else groups.set(id, [timer])
  }
  return groups
}

export function hasActiveTimer(timers?: LiveTimer[]) {
  return timers?.some(timer => timer.end === undefined) ?? false
}

function elapsedSeconds(timer: TimerInterval, now: number) {
  const { start, end } = timer
  return Number.isFinite(start) ? Math.max(0, Math.floor(((end ?? now) - start) / 1000)) : 0
}

export function formatTimerClock(startedAt: string | undefined, now: number, endedAt?: string | null) {
  const start = Date.parse(startedAt ?? '')
  if (!Number.isFinite(start)) return ''
  const end = endedAt ? Date.parse(endedAt) : undefined
  const seconds = elapsedSeconds({ start, end }, now)
  const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, '0')
  return `${Math.floor(seconds / 3600)}:${minutes}:${String(seconds % 60).padStart(2, '0')}`
}

export function liveSeconds(timers: TimerInterval[], now: number) {
  return timers.reduce((sum, timer) => sum + elapsedSeconds(timer, now), 0)
}

export function liveAmount(timers: LiveTimer[], currency: string, now: number) {
  let amount = 0
  for (const timer of timers) {
    const { rate } = timer
    if (rate?.currency === currency) amount += rate.amount * elapsedSeconds(timer, now)
  }
  // Clockify quotes hourly rates in cents. Rounding per timer would lose fractional cents.
  return amount / 3600 / 100
}

export function timersInPeriod(timers: LiveTimer[], periodStart: number, through = 0) {
  // Clockify reports only billable earnings. Work items include the value of nonbillable time too.
  return timers
    .filter(
      timer => (timer.end === undefined || timer.end > periodStart) && (!timer.revision || timer.revision > through),
    )
    .map(timer => ({
      ...timer,
      start: Math.max(timer.start, periodStart),
      rate: timer.billable ? timer.rate : undefined,
    }))
}

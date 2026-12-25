import humanizeDuration from 'humanize-duration'

import { useTimerNow } from '../hooks/useTimerNow'
import { liveSeconds, type TimerInterval } from '../utils/live-timers'

export const formatShortDuration = humanizeDuration.humanizer({
  delimiter: ' ',
  language: 'shortEn',
  languages: {
    shortEn: {
      h: () => 'h',
      m: () => 'm',
      s: () => 's',
    },
  },
  largest: 3,
  round: true,
  spacer: '',
  units: ['h', 'm', 's'],
})

type RunningTimerElapsedProps = { completedMs?: number } & ({ timers: TimerInterval[] } | { start: string | undefined })

export function RunningTimerElapsed(props: RunningTimerElapsedProps) {
  const { completedMs = 0 } = props
  const timers = 'timers' in props ? props.timers : [{ start: Date.parse(props.start ?? '') }]
  const now = useTimerNow()
  const totalSeconds = liveSeconds(timers, now)
  return formatShortDuration(completedMs + totalSeconds * 1000)
}

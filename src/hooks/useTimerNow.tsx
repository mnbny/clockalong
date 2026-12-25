import type { PropsWithChildren } from 'react'

import { createContext, useContext, useEffect } from 'react'
import { useStopwatch } from 'react-timer-hook'

const TimerClock = createContext(0)

type TimerClockProps = PropsWithChildren<{ active: boolean }>

export function TimerClockProvider(props: TimerClockProps) {
  const { active, children } = props
  const { reset } = useStopwatch({ autoStart: active, interval: 1000 })
  useEffect(() => reset(undefined, active), [active, reset])
  return <TimerClock.Provider value={Date.now()}>{children}</TimerClock.Provider>
}

/** Subscribe only inside live displays so a tick never redraws an entire table. */
export function useTimerNow() {
  return useContext(TimerClock)
}

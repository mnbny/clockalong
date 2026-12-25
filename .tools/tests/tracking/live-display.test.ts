// @vitest-environment happy-dom

import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, onTestFinished, test, vi } from 'vitest'

import { RunningAmount } from '../../../src/components/RollingAmount'
import { RunningTimerElapsed } from '../../../src/components/RunningTimerElapsed'
import { TimerClockProvider } from '../../../src/hooks/useTimerNow'

test('one tick advances plain time and rolls the cents across a dollar boundary without animating time', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const root = createRoot(container)
  onTestFinished(async () => {
    await act(() => root.unmount())
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  const timers = [{ start: Date.now() - 3600000, billable: true, rate: { amount: 15000, currency: 'USD' } }]
  await act(() => {
    root.render(
      createElement(
        TimerClockProvider,
        { active: true },
        createElement('time', null, createElement(RunningTimerElapsed, { timers })),
        createElement(RunningAmount, { timers, amount: 849.98, currency: 'USD' }),
      ),
    )
  })
  expect(container.querySelector('time')?.textContent).toBe('1h')
  expect(container.querySelector('.sr-only')?.textContent).toBe('$999.98')
  expect(container.querySelector('[data-digits]')).toBeNull()

  await act(() => {
    vi.advanceTimersByTime(1000)
  })
  expect(container.querySelector('time')?.innerHTML).toBe('1h 1s')
  expect(container.querySelector('.sr-only')?.textContent).toBe('$1,000.02')
  expect(container.querySelector('[aria-hidden]')?.textContent).toBe('$1,000.02')
  const reels = container.querySelectorAll('[data-digits]')
  expect(reels[reels.length - 1]?.getAttribute('data-digits')).toBe('2\n1\n0\n9\n8')
})

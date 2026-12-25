import type { LiveTimer } from '../utils/live-timers'

import { formatCurrency } from '@automattic/format-currency'
import { useState } from 'react'

import { useTimerNow } from '../hooks/useTimerNow'
import { liveAmount } from '../utils/live-timers'

type RollingAmountProps = { amount: number; currency: string }
type RunningAmountProps = RollingAmountProps & { timers: LiveTimer[] }

export function RunningAmount(props: RunningAmountProps) {
  const { amount, currency, timers } = props
  const now = useTimerNow()
  return <RollingAmount key={currency} amount={amount + liveAmount(timers, currency, now)} currency={currency} />
}

function RollingAmount(props: RollingAmountProps) {
  const { amount, currency } = props
  const text = formatCurrency(amount, currency)
  const [roll, setRoll] = useState({ from: text, to: text, amount, increasing: true })
  if (text !== roll.to) {
    setRoll({ from: roll.to, to: text, amount, increasing: amount > roll.amount })
  }

  return (
    <span className="tabular-nums">
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className="inline-flex">
        {text.split('').map((digit, index) => {
          // Count places from the right so a new leading digit doesn't shift the cents.
          const place = text.length - index
          const before = roll.from[roll.from.length - place]
          if (before === digit || !/^[0-9]$/.test(digit) || !/^[0-9]$/.test(before)) return digit
          const first = Number(roll.increasing ? digit : before)
          const last = Number(roll.increasing ? before : digit)
          const length = ((first - last + 10) % 10) + 1
          const strip = Array.from({ length }, (_, step) => (first - step + 10) % 10).join('\n')
          return (
            <span
              key={place + digit}
              className={roll.increasing ? 'money-digit' : 'money-digit money-decrease'}
              data-digits={strip}>
              {digit}
            </span>
          )
        })}
      </span>
    </span>
  )
}

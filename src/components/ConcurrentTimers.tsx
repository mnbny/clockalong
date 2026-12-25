import type { TrackedTimer } from '../services/tracking/store'

import { IconPlayerStop, IconRefresh, IconX } from '@tabler/icons-react'
import { useMutation } from '@tanstack/react-query'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import { useDashboardTimers } from '../hooks/useDashboardTimers'
import { useTimerNow } from '../hooks/useTimerNow'
import { clockifyEntryCache } from '../services/clockify/entry-cache'
import { dismissTrackedTimer, refreshStoppedTimer, stopTrackedTimer } from '../services/tracking/coordinator'
import { getErrorMessage } from '../utils/errors'
import { formatTimerClock } from '../utils/live-timers'
import { appToast } from './AppToaster'

export function ConcurrentTimers() {
  const { trackedTimers: timers } = useDashboardTimers()
  const rows = useMemo(
    () =>
      timers.data?.filter(
        timer =>
          timer.mode === 'internal' && (timer.state === 'failed' || (timer.state === 'active' && !timer.endedAt)),
      ) ?? [],
    [timers.data],
  )
  if (timers.error)
    return (
      <div className="flex justify-end">
        <button
          type="button"
          className="btn btn-square btn-ghost btn-error btn-xs"
          aria-label="Retry loading concurrent timers"
          onClick={timers.retry}>
          <IconRefresh className="size-4" />
        </button>
      </div>
    )
  if (!rows.length) return null
  return (
    <ul aria-label="Concurrent timers" className="list border-base-content/10 mt-2 border-t">
      {rows.map(timer => (
        <ConcurrentTimerRow key={timer.timerId} timer={timer} />
      ))}
    </ul>
  )
}

type TimerProps = { timer: TrackedTimer }

function ConcurrentTimerRow(props: TimerProps) {
  const { timer } = props
  const [confirmDismiss, setConfirmDismiss] = useState(false)
  const dismissDialogRef = useRef<HTMLDialogElement>(null)
  const dismissTitleId = useId()
  useEffect(() => {
    if (confirmDismiss) dismissDialogRef.current?.showModal()
  }, [confirmDismiss])
  const save = useMutation({
    mutationFn: (retry: boolean) => stopTrackedTimer(timer.timerId, retry),
    onMutate: () => clockifyEntryCache.getLifecycle(),
    onSuccess: (entry, _retry, lifecycle) => refreshStoppedTimer(entry, lifecycle),
  })
  const dismiss = useMutation({
    mutationFn: () => dismissTrackedTimer(timer.timerId),
    onError: error => appToast.error('Could not dismiss timer', { description: getErrorMessage(error) }),
  })
  const failed = timer.state === 'failed' || save.isError
  const busy = dismiss.isPending
  const title = timer.body.description || 'Untitled timer'
  if (save.isPending) return null
  return (
    <li className="list-row items-center gap-2 px-0 py-2" data-timer-id={timer.timerId}>
      <div className="list-col-grow min-w-0">
        <div className="truncate" title={title}>
          {title}
        </div>
        {failed && <div className="text-warning text-xs">Unsaved</div>}
        {!!timer.callerId && <div className="text-base-content/60 truncate text-xs">{timer.callerId}</div>}
      </div>
      <span className={`font-mono tabular-nums ${failed ? 'text-warning' : ''}`}>
        <ConcurrentElapsed timer={timer} />
      </span>
      <button
        type="button"
        className={`btn btn-square btn-ghost btn-xs ${failed ? 'btn-warning' : 'btn-error'}`}
        aria-label={`${failed ? 'Retry saving' : 'Stop'} ${title}`}
        disabled={busy}
        onClick={() => save.mutate(failed)}>
        {failed ? <IconRefresh className="size-4" /> : <IconPlayerStop className="size-4" />}
      </button>
      {timer.state === 'failed' && (
        <button
          type="button"
          className="btn btn-square btn-ghost btn-error btn-xs"
          aria-label={`Dismiss ${title}`}
          aria-haspopup="dialog"
          title="Dismiss timer"
          disabled={busy}
          onClick={() => setConfirmDismiss(true)}>
          <IconX className="size-4" />
        </button>
      )}
      {timer.state === 'failed' && confirmDismiss && (
        <dialog
          ref={dismissDialogRef}
          className="modal"
          aria-labelledby={dismissTitleId}
          onClose={() => setConfirmDismiss(false)}
          onCancel={event => {
            if (busy) event.preventDefault()
          }}>
          <div className="modal-box grid max-w-lg gap-5 rounded-lg">
            <div className="grid gap-1">
              <h3 id={dismissTitleId} className="text-lg leading-7 font-semibold">
                Dismiss internal timer?
              </h3>
              <p className="text-base-content/60 text-sm">
                {timer.uncertain
                  ? 'This time may already be in Clockify. Dismiss only removes it from Clockalong.'
                  : 'This discards the unsaved time. Nothing will be added to Clockify.'}
              </p>
            </div>
            <div className="grid gap-1">
              <p className="text-sm wrap-anywhere">{title}</p>
              <p className="text-base-content/60 text-xs tabular-nums">
                <ConcurrentElapsed timer={timer} />
              </p>
            </div>
            <div className="modal-action mt-0">
              <button
                className="btn btn-ghost"
                type="button"
                autoFocus
                disabled={busy}
                onClick={() => setConfirmDismiss(false)}>
                Cancel
              </button>
              <button className="btn btn-error" type="button" disabled={busy} onClick={() => dismiss.mutate()}>
                {dismiss.isPending && <span className="loading loading-spinner loading-xs" />}
                {dismiss.isPending ? 'Dismissing…' : 'Dismiss timer'}
              </button>
            </div>
          </div>
          <button
            className="modal-backdrop"
            type="button"
            aria-label="Cancel dismissal"
            disabled={busy}
            onClick={() => setConfirmDismiss(false)}
          />
        </dialog>
      )}
    </li>
  )
}

function ConcurrentElapsed(props: TimerProps) {
  const { timer } = props
  const now = useTimerNow()
  return formatTimerClock(timer.startedAt, now, timer.endedAt)
}

// @vitest-environment happy-dom

import { QueryClientProvider } from '@tanstack/react-query'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, onTestFinished, test, vi } from 'vitest'

import { AppToaster } from '../../../src/components/AppToaster'
import { ClockifyEntries } from '../../../src/components/ClockifyWidget'
import { queryClient } from '../../../src/lib/query-client'

vi.mock('../../../src/hooks/useDashboardTimers', () => ({ useDashboardTimers: () => ({ timers: [] }) }))

const start = '2026-04-15T14:00:00.000Z'

function row(id: string) {
  return {
    id,
    startedAt: start,
    syncedAt: start,
    userId: 'user',
    workspaceId: 'workspace',
    entry: {
      id,
      description: id,
      timeInterval: { start, end: id === 'active' ? undefined : '2026-04-15T14:05:00.000Z' },
    },
  }
}

function setup(view: 'week' | 'grouped') {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  onTestFinished(async () => {
    await act(() => root.unmount())
    container.remove()
    queryClient.clear()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  async function render(entries: ReturnType<typeof row>[], activeEntryId = 'active') {
    await act(() =>
      root.render(
        createElement(
          QueryClientProvider,
          { client: queryClient },
          createElement(AppToaster),
          createElement(ClockifyEntries, {
            entries,
            view,
            monthStart: 0,
            pending: false,
            activeEntryId,
            resumingEntryId: null,
            stoppingEntryId: null,
            groupSort: { by: 'recency', direction: 'desc' },
            onGroupSortChange: vi.fn(),
            onViewChange: vi.fn(),
            onAddTime: vi.fn(),
            onEdit: vi.fn(),
            onResume: vi.fn(),
            onStop: vi.fn(),
          }),
        ),
      ),
    )
  }

  function button(label: string) {
    return [...container.querySelectorAll('button')].find(
      element => (element.getAttribute('aria-label') ?? element.textContent) === label,
    )
  }

  async function click(label: string) {
    await act(() => button(label)!.click())
    await act(() => vi.advanceTimersByTimeAsync(20))
  }

  return { render, container, button, click }
}

test('holding trash selects once, across pages, and a confirmation only includes completed entries still in the view', async () => {
  const { render, container, button, click } = setup('week')
  const rows = [row('active'), ...Array.from({ length: 16 }, (_, i) => row('job-' + i))]
  await render(rows)
  expect(button('Stop Clockify timer for active')).toBeTruthy()
  expect(button('Edit active')).toBeUndefined()
  expect(button('Delete active')).toBeUndefined()
  await click('Delete job-0')
  expect(container.querySelector('dialog[open]')?.textContent).toContain('job-0')
  await click('Cancel deletion')

  const trash = button('Delete job-0')!
  await act(() => {
    trash.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  })
  await act(() => vi.advanceTimersByTimeAsync(510))
  await act(() => {
    trash.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    trash.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }))
  })
  expect(container.querySelector('dialog')).toBeNull()
  expect(button('Deselect job-0')?.getAttribute('aria-pressed')).toBe('true')
  await click('Select job-1')
  await click('Next')
  await click('Select job-15')
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1)
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('3 entries selected')
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('15m total')

  const edited = row('job-0')
  edited.entry.timeInterval.end = '2026-04-15T14:08:23.000Z'
  await render(rows.map(entry => (entry.id === edited.id ? edited : entry)))
  await act(() => vi.advanceTimersByTimeAsync(20))
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('18m 23s total')
  await click('Delete')
  expect(container.querySelector('dialog[open]')?.textContent).toContain('18m 23s')
  await click('Cancel deletion')
  expect(button('Deselect job-15')?.getAttribute('aria-pressed')).toBe('true')

  await render(
    rows.filter(entry => entry.id !== 'job-0'),
    'job-1',
  )
  await act(() => vi.advanceTimersByTimeAsync(20))
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('5m total')
  await click('Delete')
  expect(container.querySelector('dialog[open]')?.textContent).toContain('job-15')
  await click('Cancel deletion')
  await act(() => {
    document.documentElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  })
  await act(() => vi.advanceTimersByTimeAsync(50))
  await act(() => vi.advanceTimersByTimeAsync(250))
  expect(container.querySelector('[role="alert"]')).toBeNull()
  expect(button('Delete job-15')).toBeTruthy()
})

test('Escape clears the selection when the Grouped sort dropdown has focus', async () => {
  const { render, container, button } = setup('grouped')
  await render([row('work')])
  const group = container.querySelector('details')!
  await act(() => {
    group.open = true
    group.dispatchEvent(new Event('toggle'))
  })
  await act(() => {
    button('Delete work')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true }))
  })
  expect(button('Deselect work')).toBeTruthy()
  const sort = container.querySelector('select')!
  sort.focus()
  await act(() => {
    sort.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
  })
  expect(button('Delete work')).toBeTruthy()
})

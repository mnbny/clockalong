import type { TimeEntryWithRatesDtoV1 } from '../services/clockify/generated/clockify'
import type { SyncedClockifyTimeEntry } from '../services/clockify/sync'
import type { MenuItemOptions, PredefinedMenuItemOptions } from '@tauri-apps/api/menu'

import { useMutation } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { isTauri } from '@tauri-apps/api/core'
import { Image } from '@tauri-apps/api/image'
import { Menu } from '@tauri-apps/api/menu'
import { TrayIcon } from '@tauri-apps/api/tray'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useLiveQuery } from 'dexie-react-hooks'
import { useCallback, useEffect, useRef, useState } from 'react'

import menuBarIconUrl from '../../src-tauri/icons/menu_icon_64x64.png?url'
import { appToast } from '../components/AppToaster'
import { clockifyEntryCache } from '../services/clockify/entry-cache'
import { recentClockifyEntries } from '../services/clockify/entry-queries'
import { cacheClockifyEntryResult, useClockifySync } from '../services/clockify/sync'
import {
  createClockifyTimeEntryFromEntry,
  getClockifyTimeEntryTitle,
  stopClockifyTimeEntry,
} from '../services/clockify/time-entries'
import { db } from '../services/db'
import { useStorage } from '../services/storage/useStorage'
import { invalidateTracking } from '../services/tracking/coordinator'
import { getErrorMessage } from '../utils/errors'
import { formatTimerClock } from '../utils/live-timers'
import { useAppAuth } from './useAppAuth'
import { useAppInit } from './useAppInit'
import { useClockifyTimerProject } from './useClockifyTimerProject'

const menuBarTrayId = 'clockalong-menu-bar'
const recentEntryLimit = 5
const emptyRecentEntries: SyncedClockifyTimeEntry[] = []
const menuBarTitleSeparator = ' · '

type MenuBarDestination = '/dashboard' | '/settings'
type NativeMenuItem = MenuItemOptions | PredefinedMenuItemOptions

export function useMenuBar() {
  const appInitializationState = useAppInit()
  const authState = useAppAuth()
  const navigate = useNavigate()
  const [, setQuickTimersActiveEntry] = useStorage('quickTimersActiveEntry')
  const [menuBarVisible] = useStorage('menuBarVisible')
  const clockifyTimerProject = useClockifyTimerProject()
  const [tray, setTray] = useState<TrayIcon | null>(null)
  const trayTitleUpdates = useRef(Promise.resolve())
  const clockifyEnabled =
    !appInitializationState.value.appInitializing && !authState.loading && authState.value.clockifyAuthenticated
  const {
    queries: { userQuery },
    selectedWorkspace,
    runningEntry,
  } = useClockifySync()
  const userId = userQuery.data?.id
  const workspaceId = selectedWorkspace?.id
  const recentScope = JSON.stringify([clockifyEnabled, userId, workspaceId])
  const recent = useLiveQuery(async () => {
    try {
      const rows =
        clockifyEnabled && userId && workspaceId
          ? await recentClockifyEntries(db, { userId, workspaceId }, runningEntry?.id, recentEntryLimit)
          : emptyRecentEntries
      return { scope: recentScope, rows }
    } catch (error) {
      console.warn('[menu bar] could not read recent entries', error)
      return { scope: recentScope, rows: emptyRecentEntries }
    }
  }, [recentScope, runningEntry?.id])
  const recentEntries = recent?.scope === recentScope ? recent.rows : emptyRecentEntries

  const openDestination = useCallback(
    async (destination: MenuBarDestination) => {
      await navigate({ to: destination })

      const window = getCurrentWindow()
      await window.show()
      await window.unminimize()
      await window.setFocus()
    },
    [navigate],
  )
  const setMenuBarTitle = useCallback((nextTray: TrayIcon, title: string) => {
    const update = trayTitleUpdates.current.then(
      () => nextTray.setTitle(title),
      () => nextTray.setTitle(title),
    )

    trayTitleUpdates.current = update.catch(error => {
      console.warn('[menu bar] Could not update timer title:', error)
    })
  }, [])
  const { mutate: stopRunningEntry } = useMutation({
    mutationFn: stopClockifyTimeEntry,
    onMutate: () => clockifyEntryCache.getLifecycle(),
    onError: error => {
      console.warn('[menu bar] Could not stop Clockify timer:', error)
      appToast.error('Could not stop Clockify timer', { description: getErrorMessage(error) })
    },
    onSuccess: async (response, original, lifecycle) => {
      try {
        await cacheClockifyEntryResult(response, original, lifecycle)
      } catch (error) {
        console.warn('[menu bar] Could not cache stopped entry:', error)
        appToast.warning('Timer stopped, but the local cache could not be updated.')
      }
      if (tray) {
        setMenuBarTitle(tray, '')
      }
      void setQuickTimersActiveEntry(current => (current?.entryId === original.id ? null : current))
      invalidateTracking()
    },
  })
  const { mutate: resumeEntry } = useMutation({
    mutationFn: (entry: TimeEntryWithRatesDtoV1) => createClockifyTimeEntryFromEntry(entry, clockifyTimerProject),
    onError: error => {
      console.warn('[menu bar] Could not start Clockify timer:', error)
      appToast.error('Could not start Clockify timer', { description: getErrorMessage(error) })
    },
    onSuccess: () => {
      invalidateTracking()
    },
  })
  const stopTimer = useCallback(() => {
    if (runningEntry) {
      stopRunningEntry(runningEntry)
    }
  }, [runningEntry, stopRunningEntry])

  useEffect(() => {
    if (!isTauri()) {
      return
    }

    let cancelled = false

    const initializeTray = async () => {
      const existingTray = await TrayIcon.getById(menuBarTrayId)
      const icon = await loadMenuBarIcon()

      const nextTray =
        existingTray ??
        (await TrayIcon.new({
          icon,
          iconAsTemplate: true,
          id: menuBarTrayId,
          showMenuOnLeftClick: true,
          tooltip: 'Clockalong',
        }))

      if (existingTray) {
        await existingTray.setIconWithAsTemplate(icon, true)
      }

      if (!cancelled) {
        setTray(nextTray)
      }
    }

    void initializeTray().catch(error => {
      console.warn('[menu bar] Could not initialize menu bar:', error)
    })

    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!tray) {
      return
    }

    const updateTimerTitle = () => {
      setMenuBarTitle(tray, formatTimerClock(runningEntry?.timeInterval?.start, Date.now()))
    }

    updateTimerTitle()

    if (!runningEntry?.timeInterval?.start) {
      return
    }

    const interval = window.setInterval(updateTimerTitle, 1_000)

    return () => window.clearInterval(interval)
  }, [runningEntry?.timeInterval?.start, setMenuBarTitle, tray])

  useEffect(() => {
    if (!tray) {
      return
    }

    void tray.setVisible(menuBarVisible).catch(error => {
      console.warn('[menu bar] Could not update menu bar visibility:', error)
    })
  }, [menuBarVisible, tray])

  useEffect(() => {
    if (!tray) {
      return
    }

    const tooltip = runningEntry
      ? `Clockalong${menuBarTitleSeparator}${getClockifyTimeEntryTitle(runningEntry)}`
      : 'Clockalong'

    void tray.setTooltip(tooltip).catch(error => {
      console.warn('[menu bar] Could not update tooltip:', error)
    })
  }, [runningEntry, tray])

  useEffect(() => {
    if (!tray) {
      return
    }

    void createMenu({
      onDashboard: () => {
        void openDestination('/dashboard')
      },
      onResume: resumeEntry,
      onSettings: () => {
        void openDestination('/settings')
      },
      onStop: stopTimer,
      recentEntries,
      runningEntry,
    })
      .then(menu => tray.setMenu(menu))
      .catch(error => {
        console.warn('[menu bar] Could not update menu:', error)
      })
  }, [openDestination, recentEntries, resumeEntry, runningEntry, stopTimer, tray])
}

async function loadMenuBarIcon() {
  const response = await fetch(menuBarIconUrl)

  if (!response.ok) {
    throw new Error('Could not load the Clockalong menu bar icon.')
  }

  return Image.fromBytes(await response.arrayBuffer())
}

type MenuOptions = {
  onDashboard: () => void
  onResume: (entry: TimeEntryWithRatesDtoV1) => void
  onSettings: () => void
  onStop: () => void
  recentEntries: SyncedClockifyTimeEntry[]
  runningEntry: TimeEntryWithRatesDtoV1 | null
}

function createMenu(props: MenuOptions) {
  const { onDashboard, onResume, onSettings, onStop, recentEntries, runningEntry } = props
  const recentEntryItems: NativeMenuItem[] = recentEntries.length
    ? recentEntries.map(syncedEntry => ({
        id: `recent-entry-${syncedEntry.id}`,
        text: truncateMenuText(getClockifyTimeEntryTitle(syncedEntry.entry)),
        action: () => {
          void onResume(syncedEntry.entry)
        },
      }))
    : [{ id: 'no-recent-entries', text: 'No recent entries', enabled: false }]
  const items: NativeMenuItem[] = [
    { id: 'recent-entries-header', text: 'Recent entries', enabled: false },
    ...(runningEntry
      ? [
          {
            id: 'stop-timer',
            text: 'Stop timer',
            action: () => {
              void onStop()
            },
          } satisfies MenuItemOptions,
        ]
      : []),
    { item: 'Separator' },
    ...recentEntryItems,
    { item: 'Separator' },
    {
      id: 'dashboard',
      text: 'Dashboard',
      action: () => {
        void onDashboard()
      },
    },
    {
      id: 'settings',
      text: 'Settings',
      action: () => {
        void onSettings()
      },
    },
    { item: 'Quit', text: 'Quit Clockalong' },
  ]

  return Menu.new({ items })
}

function truncateMenuText(value: string, maxLength = 72) {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value
}

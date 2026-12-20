import { useQuery } from '@tanstack/react-query'
import { isTauri } from '@tauri-apps/api/core'
import { liveQuery } from 'dexie'
import { useEffect } from 'react'

import { Consts } from '../lib/consts'
import { queryKeys } from '../lib/query-client'
import { db } from '../services/db'
import { useGithubSync } from '../services/github/sync'
import { dispatchPaseoRuns } from '../services/paseo/automation'
import { githubTriggerScope } from '../services/paseo/triggers'
import { storage } from '../services/storage/config'
import { paseo } from '../services/tauri/paseo-client'
import { useTelegram } from '../services/telegram/session-provider'

export function usePaseoStatus() {
  return useQuery({
    queryKey: queryKeys.paseo.status,
    queryFn: paseo.detect,
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
  })
}

export function usePaseoAutomation() {
  usePaseoStatus()
  const telegram = useTelegram()
  const telegramScope = telegram.chat?.isReady ? telegram.notifications.store?.scope : undefined
  const { viewer, repositories } = useGithubSync()
  useEffect(() => {
    // Development builds never launch automatic runs; their queue can hold messages the installed app already handled.
    if (Consts.dev || !isTauri()) return
    const scopes = {
      telegram: telegramScope,
      github: viewer ? repositories?.map(repo => githubTriggerScope(viewer.id, repo.id)) : undefined,
    }
    let active = true
    let unlisten: (() => void) | undefined
    function drain() {
      void dispatchPaseoRuns(scopes, () => active).catch(() => {
        console.warn('[paseo] Could not process saved trigger executions.')
      })
    }
    const subscription = liveQuery(() => db.paseoRuns.where('status').equals('pending').count()).subscribe({
      next: drain,
      error: () => {},
    })
    void storage.onKeyChange('paseoTriggers', drain).then(off => {
      if (active) unlisten = off
      else off?.()
    })
    const timer = setInterval(drain, 15_000)
    drain()
    return () => {
      active = false
      clearInterval(timer)
      subscription.unsubscribe()
      unlisten?.()
    }
  }, [telegramScope, viewer, repositories])
}

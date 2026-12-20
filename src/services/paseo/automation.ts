import type { NotificationMessage } from '../telegram/notification-store'
import type { PaseoRun, PaseoTriggerSchema } from './triggers'

import { db } from '../db'
import { storage } from '../storage/config'
import { paseo } from '../tauri/paseo-client'
import { matchPaseoTrigger } from './matcher'
import { readPaseoTriggers, renderPaseoPrompt } from './triggers'

export async function preparePaseoRuns(items: NotificationMessage[], scope: string, signal: AbortSignal) {
  const triggers = readPaseoTriggers(await storage.get('paseoTriggers')).filter(
    trigger => trigger.source === 'telegram' && trigger.enabled && trigger.scope === scope,
  )
  const runs: PaseoRun[] = []
  if (!triggers.length) return runs
  for (const { message, topicTitle } of items) {
    signal.throwIfAborted()
    if (await db.telegramNotifications.get([scope, message.id])) continue
    for (const trigger of triggers) {
      if (message.date * 1000 < trigger.enabledAt || message.id <= trigger.afterMessageId || message.editDate) continue
      const run = await preparePaseoRun({
        trigger,
        messageId: message.id,
        text: message.text,
        values: {
          message: message.text,
          sender: message.sender?.name,
          'sender-id': message.sender?.id,
          topic: topicTitle,
        },
        signal,
      })
      if (run) runs.push(run)
    }
  }
  return runs
}

type PreparePaseoRunOptions = {
  trigger: PaseoTriggerSchema
  messageId: number
  text: string
  values: Record<string, string | undefined>
  signal?: AbortSignal
  scope?: string
}

export async function preparePaseoRun(options: PreparePaseoRunOptions) {
  const { trigger, messageId, text, values, signal, scope = trigger.scope } = options
  const id = JSON.stringify([trigger.id, scope, messageId])
  const run: PaseoRun = {
    id,
    triggerId: trigger.id,
    revision: trigger.revision,
    triggerName: trigger.name,
    scope,
    messageId,
    createdAt: Date.now(),
    status: 'pending',
  }
  try {
    const matched = await matchPaseoTrigger(trigger, text, signal)
    if (!matched.matched) return
    const prompt = renderPaseoPrompt(trigger, { ...matched.values, ...values })
    run.request = {
      projectId: trigger.projectId,
      provider: trigger.provider,
      model: trigger.model,
      thinking: trigger.thinking,
      mode: trigger.mode,
      prompt,
      title: trigger.name,
      runId: id,
      triggerId: trigger.id,
      revision: trigger.revision,
      scope: trigger.scope,
      githubRepository: trigger.source === 'github' ? values.repo : undefined,
    }
  } catch (error) {
    signal?.throwIfAborted()
    console.warn(`[paseo] Trigger ${trigger.id}: preparation failed. Check the pattern and prompt mappings.`)
    run.status = 'failed'
    run.detail = error instanceof Error ? error.message : 'Could not prepare this trigger.'
  }
  return run
}

type ActiveScopes = {
  telegram?: string
  github?: string[]
}

let recovery: Promise<unknown> | undefined
let draining = false
let nextLaunchAt = 0

export async function dispatchPaseoRuns(scopes: ActiveScopes, active: () => boolean) {
  if (draining || !active()) return
  draining = true
  try {
    recovery ??= db.paseoRuns
      .where('status')
      .equals('dispatching')
      .modify(run => {
        run.status = 'unconfirmed'
        run.detail = 'Clockalong restarted before the command result was saved. Check Paseo before sending again.'
        delete run.request
      })
      .then(count => {
        if (count)
          console.warn(
            `[paseo] ${count} interrupted execution(s) marked unconfirmed. Check Paseo before sending again.`,
          )
      })
      .catch(error => {
        recovery = undefined
        throw error
      })
    await recovery
    const pending = await db.paseoRuns.where('status').equals('pending').sortBy('createdAt')
    if (!pending.length || !active()) return
    let status: Awaited<ReturnType<typeof paseo.detect>> | undefined
    for (const run of pending) {
      const delay = nextLaunchAt - Date.now()
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
      if (!active()) return
      const trigger = readPaseoTriggers(await storage.get('paseoTriggers', { throwOnError: true })).find(
        item => item.id === run.triggerId,
      )
      // A GitHub trigger belongs to the account. The queued event belongs to one of its repositories.
      const triggerScope = trigger?.source === 'github' ? run.request?.scope : run.scope
      const ready =
        trigger?.source === 'github'
          ? scopes.github?.includes(run.scope)
          : scopes.telegram === undefined
            ? undefined
            : scopes.telegram === run.scope
      if (!active()) return
      if (
        !trigger?.enabled ||
        trigger.revision !== run.revision ||
        trigger.scope !== triggerScope ||
        (trigger.source === 'github' && !run.request?.githubRepository) ||
        ready === false ||
        !run.request
      ) {
        await db.paseoRuns.update(run.id, {
          status: 'cancelled',
          request: undefined,
          detail: 'Trigger disabled, edited, or no longer in the selected source.',
        })
        console.info(`[paseo] Trigger ${run.triggerId}: cancelled; trigger or source changed.`)
        continue
      }
      if (!ready) continue
      status ??= await paseo.detect()
      if (!status.available) continue
      const claimed = await db.transaction('rw', db.paseoRuns, async () => {
        const saved = await db.paseoRuns.get(run.id)
        if (saved?.status !== 'pending' || !active()) return false
        await db.paseoRuns.update(run.id, { status: 'dispatching' })
        return true
      })
      if (!claimed) continue
      try {
        const current = readPaseoTriggers(await storage.get('paseoTriggers', { throwOnError: true })).find(
          item => item.id === run.triggerId,
        )
        if (!active()) {
          await db.paseoRuns.update(run.id, { status: 'pending' })
          return
        }
        if (!current?.enabled || current.revision !== run.revision || current.scope !== triggerScope) {
          await db.paseoRuns.update(run.id, { status: 'cancelled', request: undefined })
          console.info(`[paseo] Trigger ${run.triggerId}: cancelled before launch.`)
          continue
        }
        console.info(`[paseo] Trigger ${run.triggerId}: launching.`)
        const result = await paseo.execute(run.request!).finally(() => {
          nextLaunchAt = Date.now() + 3000
        })
        const summary = `[paseo] Trigger ${run.triggerId}: ${result.status}.${result.agentId ? ` Agent: ${result.agentId}.` : ''}${result.detail ? ` ${result.detail}` : ''}`
        if (result.status === 'failed' || result.status === 'unconfirmed') console.warn(summary)
        else console.info(summary)
        await db.paseoRuns.update(run.id, { ...result, request: undefined })
      } catch {
        console.warn(`[paseo] Trigger ${run.triggerId}: result unconfirmed. Check Paseo before sending again.`)
        await db.paseoRuns.update(run.id, {
          status: 'unconfirmed',
          request: undefined,
          detail: 'The command result could not be confirmed. Check Paseo before sending again.',
        })
      }
    }
  } finally {
    draining = false
  }
}

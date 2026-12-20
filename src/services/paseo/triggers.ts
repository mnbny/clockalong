import type { PaseoLaunch } from '../tauri/paseo-client'

import { kebabCase } from 'change-case'
import { z } from 'zod'

import { getUnknownTemplateTokens } from '../../utils/templates'
import { paseo } from '../tauri/paseo-client'
import { discoverPaseoCaptures, reconcilePaseoCaptures } from './captures'

export const paseoTokenGroups = {
  telegram: [
    { label: 'Message', tokens: ['message', 'topic'] },
    { label: 'Sender', tokens: ['sender', 'sender-id'] },
  ],
  github: [
    { label: 'Comment', tokens: ['comment', 'comment-url', 'author'] },
    { label: 'Pull request', tokens: ['pr-url', 'pr-number', 'pr-title', 'repo'] },
  ],
}
export const paseoFlagOptions = [
  { value: 'i', label: 'Ignore case' },
  { value: 'm', label: 'Multiline anchors' },
  { value: 's', label: 'Dot matches newlines' },
  { value: 'u', label: 'Unicode' },
] as const

// Keep account, project and agent settings out of shared files.
const PaseoTriggerContentSchema = z.object({
  name: z.string().max(100),
  source: z.enum(['telegram', 'github']),
  marker: z
    .string()
    .trim()
    .max(100)
    .refine(value => !/[<>\r\n]/.test(value), 'Enter only the marker text, without angle brackets.'),
  pattern: z.string().max(4000),
  flags: z.string().regex(/^(?!.*(.).*\1)[imsu]*$/, 'Use each supported flag at most once.'),
  captures: z.array(z.object({ group: z.string(), expression: z.string(), token: z.string() })).max(30),
  prompt: z.string().max(32000),
})

/** Accept incomplete legacy selections on read so the editor can repair them. */
export const PaseoTriggerSchema = PaseoTriggerContentSchema.extend({
  formatVersion: z.number(),
  id: z.string().min(1),
  revision: z.string().min(1),
  scope: z.string(),
  projectId: z.string(),
  provider: z.string(),
  model: z.string(),
  thinking: z.string(),
  mode: z.string(),
  enabled: z.boolean(),
  enabledAt: z.number().finite().nonnegative(),
  afterMessageId: z.number().int().nonnegative(),
  allowedAuthors: z
    .array(
      z
        .string()
        .trim()
        .toLowerCase()
        .regex(/^[\w-]+(?:\[bot\])?$/i),
    )
    .optional(),
})
export type PaseoTriggerSchema = z.infer<typeof PaseoTriggerSchema>

export function githubTriggerScope(viewerId: number, repositoryId?: number) {
  return repositoryId === undefined ? `github:${viewerId}` : `github:${viewerId}:${repositoryId}`
}

/** Check the connected account, including older scopes that also stored a repository ID. */
export function isGithubTriggerFor(trigger: PaseoTriggerSchema, viewerId: number) {
  return (
    trigger.source === 'github' && trigger.scope.replace(/^(github:\d+):\d+$/, '$1') === githubTriggerScope(viewerId)
  )
}

export class PaseoSelectionError extends Error {
  constructor(
    public field: 'projectId' | 'provider' | 'model' | 'thinking' | 'mode',
    message: string,
  ) {
    super(message)
    this.name = 'PaseoSelectionError'
  }
}

export async function validatePaseoSelection(trigger: PaseoTriggerSchema) {
  const [projects, providers] = await Promise.all([paseo.projects(), paseo.providers()])
  const project = projects.find(project => project.projectId === trigger.projectId)
  if (!project) {
    throw new PaseoSelectionError('projectId', 'Select a project registered in Paseo.')
  }
  const provider = providers.find(provider => provider.id === trigger.provider)
  if (!provider) {
    throw new PaseoSelectionError('provider', 'Select an enabled, available provider.')
  }
  if (trigger.mode && !provider.modes.some(mode => mode.id === trigger.mode)) {
    throw new PaseoSelectionError('mode', 'Select available permissions for this provider.')
  }
  const models = await paseo.models(trigger.provider)
  const model = models.find(model => model.id === trigger.model)
  if (!model) throw new PaseoSelectionError('model', 'Select an available model.')
  if (model.thinkingOptionIds.length ? !model.thinkingOptionIds.includes(trigger.thinking) : !!trigger.thinking) {
    throw new PaseoSelectionError('thinking', 'Select a supported thinking effort for this model.')
  }
  return project
}

function requiredTriggerText(label: string) {
  const message = `${label} is required.`
  return z.string({ required_error: message }).refine(value => !!value.trim(), message)
}

function isTriggerSlug(value: string) {
  return /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value) && kebabCase(value) === value
}

const slugHint = 'Use lowercase words separated by hyphens, starting with a letter.'
const CaptureMappingsSchema = z
  .array(
    PaseoTriggerContentSchema.shape.captures.element.extend({
      token: z.string().refine(isTriggerSlug, slugHint),
    }),
  )
  .max(30)
  .superRefine((captures, context) => {
    const reserved = new Set(['prompt', 'message-id', 'run-id'])
    captures.forEach((capture, index) => {
      const message = reserved.has(capture.token)
        ? 'This token name is reserved.'
        : capture.token && captures.some((other, otherIndex) => otherIndex !== index && other.token === capture.token)
          ? 'Token names must be unique.'
          : undefined
      if (message) context.addIssue({ code: z.ZodIssueCode.custom, path: [index, 'token'], message })
    })
  })

const ValidTriggerContentSchema = PaseoTriggerContentSchema.extend({
  marker: z
    .string()
    .max(100)
    .refine(value => value === '' || isTriggerSlug(value), slugHint),
  name: requiredTriggerText('Name').and(PaseoTriggerContentSchema.shape.name),
  prompt: requiredTriggerText('Prompt').and(PaseoTriggerContentSchema.shape.prompt),
  captures: CaptureMappingsSchema,
})
type ValidTriggerContentSchema = z.infer<typeof ValidTriggerContentSchema>

export function triggerCaptures(source: PaseoTriggerSchema['source'], pattern: string, flags: string) {
  if (source === 'github' && !pattern.trim()) return []
  return discoverPaseoCaptures(pattern, flags)
}

function validateTriggerTokens(trigger: ValidTriggerContentSchema, context: z.RefinementCtx) {
  function issue(path: (string | number)[], message: string) {
    context.addIssue({ code: z.ZodIssueCode.custom, path, message })
  }

  const tokens = paseoTokenGroups[trigger.source].flatMap(group => group.tokens)
  trigger.captures.forEach((capture, index) => {
    if (tokens.includes(capture.token)) issue(['captures', index, 'token'], 'This token name is reserved.')
  })
  if (trigger.source === 'github' && !trigger.marker && !trigger.pattern.trim()) {
    issue(['pattern'], 'Enter a marker or a comment pattern.')
  }
  try {
    const groups = triggerCaptures(trigger.source, trigger.pattern, trigger.flags)
    if (
      groups.length !== trigger.captures.length ||
      groups.some(
        (group, index) =>
          group.group !== trigger.captures[index]?.group || group.expression !== trigger.captures[index]?.expression,
      )
    ) {
      issue(['pattern'], 'Capture rows are updating. Check the mappings and save again.')
    }
  } catch (error) {
    issue(['pattern'], error instanceof Error ? error.message : 'Invalid pattern.')
  }
  const unknown = getUnknownTemplateTokens(trigger.prompt, [
    ...tokens,
    ...trigger.captures.map(capture => capture.token),
  ])
  if (unknown.length) issue(['prompt'], `Unknown tokens: ${unknown.join(', ')}.`)
}

const PaseoTriggerFileSchema = ValidTriggerContentSchema.extend({
  formatVersion: z.literal(2),
}).superRefine(validateTriggerTokens)

export const PaseoTriggerFormSchema = PaseoTriggerSchema.extend({
  ...ValidTriggerContentSchema.shape,
  projectId: requiredTriggerText('Project'),
  provider: requiredTriggerText('Provider'),
  model: requiredTriggerText('Model'),
}).superRefine((trigger, context) => {
  validateTriggerTokens(trigger, context)
  const github = trigger.source === 'github'
  if (
    github ? !/^github:\d+(?::\d+)?$/.test(trigger.scope) : !trigger.scope.trim() || trigger.scope.startsWith('github:')
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['scope'],
      message: github ? 'Connect GitHub to use this trigger.' : 'Connect Telegram to use this trigger.',
    })
  }
})

export type PaseoTriggerFormSchema = z.infer<typeof PaseoTriggerFormSchema>

export function newPaseoTriggerState(scope: string) {
  return {
    id: crypto.randomUUID(),
    revision: crypto.randomUUID(),
    scope,
    projectId: '',
    provider: '',
    model: '',
    thinking: '',
    mode: '',
    enabledAt: 0,
    afterMessageId: 0,
  }
}

export function exportPaseoTrigger(trigger: PaseoTriggerSchema) {
  const file = PaseoTriggerFileSchema.safeParse(trigger)
  if (!file.success) {
    throw new Error('Finish setting up this trigger before exporting it.')
  }
  return JSON.stringify(file.data, null, 2)
}

export function importPaseoTrigger(contents: string, scope: string) {
  let value: unknown
  try {
    value = JSON.parse(contents)
  } catch {
    throw new Error('Choose a valid JSON file.')
  }
  const file = PaseoTriggerFileSchema.safeParse(value)
  if (!file.success) throw new Error('Choose a single trigger exported from Paseo settings.')

  const telegram = file.data.source === 'telegram'
  if (telegram && !scope.trim()) throw new Error('Connect Telegram before importing a Telegram trigger.')
  return { ...file.data, ...newPaseoTriggerState(telegram ? scope : ''), enabled: false }
}

export type PaseoRun = {
  id: string
  triggerId: string
  revision: string
  triggerName: string
  scope: string
  messageId: number
  createdAt: number
  status: 'pending' | 'dispatching' | 'started' | 'completed' | 'failed' | 'unconfirmed' | 'cancelled'
  request?: PaseoLaunch
  agentId?: string
  detail?: string
}

export function parseStoredPaseoTrigger(value: unknown) {
  const item = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return PaseoTriggerSchema.safeParse({
    formatVersion: 1,
    source: 'telegram',
    marker: '',
    projectId: '',
    provider: '',
    model: '',
    thinking: '',
    mode: '',
    ...item,
    captures: Array.isArray(item.captures)
      ? item.captures.map(capture => ({ expression: '', ...capture }))
      : item.captures,
  })
}

export function readPaseoTriggers(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap(item => {
    const parsed = parseStoredPaseoTrigger(item)
    if (!parsed.success) return []
    const trigger = parsed.data
    if (trigger.formatVersion !== 2) {
      trigger.enabled = false
      trigger.enabledAt = 0
      try {
        trigger.captures = reconcilePaseoCaptures(
          discoverPaseoCaptures(trigger.pattern, trigger.flags),
          trigger.captures,
        )
      } catch {
        // Invalid saved patterns must remain editable.
      }
    }
    return [trigger]
  })
}

export function renderPaseoPrompt(trigger: PaseoTriggerSchema, values: Record<string, string | undefined>) {
  PaseoTriggerFormSchema.parse(trigger)
  for (const capture of trigger.captures) {
    if (!values[capture.token]?.trim()) throw new Error(`No value was captured for {${capture.token}}.`)
  }
  const prompt = trigger.prompt.replace(/\{([A-Za-z][A-Za-z0-9-]*)\}/g, (_, token: string) => {
    const value = values[token]
    if (value === undefined || !value.trim()) throw new Error(`No value is available for {${token}}.`)
    return value
  })
  if (new TextEncoder().encode(prompt).length > 64 * 1024) throw new Error('The rendered prompt is too large.')
  return prompt
}

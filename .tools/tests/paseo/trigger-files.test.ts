import { expect, test } from 'vitest'

import {
  exportPaseoTrigger,
  importPaseoTrigger,
  PaseoTriggerFormSchema,
  renderPaseoPrompt,
} from '../../../src/services/paseo/triggers'

const definition = {
  formatVersion: 2,
  name: 'Review PR',
  source: 'telegram' as const,
  marker: 'review',
  pattern: 'review #(?<number>\\d+)',
  flags: 'im',
  captures: [{ group: 'number', expression: '(?<number>\\d+)', token: 'pr' }],
  prompt: 'Review #{pr}.\nReport to {sender}.',
}

const localSelections = {
  projectId: '/Users/example/projects/review',
  provider: 'claude',
  model: 'claude-opus-4-6',
  thinking: 'high',
  mode: 'full-access',
}

const original = {
  ...definition,
  ...localSelections,
  id: 'original',
  revision: 'original-revision',
  scope: '1:supergroup:123',
  enabled: true,
  enabledAt: 5000,
  afterMessageId: 42,
}
const recipient = '2:supergroup:456'

test('a shared trigger keeps captures and prompt tokens but requires local project and agent choices', () => {
  const contents = exportPaseoTrigger(original)
  expect(JSON.parse(contents)).toEqual(definition)

  const copy = importPaseoTrigger(contents, recipient)
  expect(copy).toMatchObject(definition)
  const errors = PaseoTriggerFormSchema.safeParse(copy).error?.flatten().fieldErrors
  expect(errors).toEqual({
    projectId: expect.any(Array),
    provider: expect.any(Array),
    model: expect.any(Array),
  })

  const configured = { ...copy, ...localSelections, projectId: 'local-project' }
  expect(renderPaseoPrompt(configured, { pr: '123', sender: 'Alex' })).toBe('Review #123.\nReport to Alex.')
})

test('each import ignores the sender’s project, agent, permissions, identity and activation fields', () => {
  const contents = JSON.stringify(original)
  const first = importPaseoTrigger(contents, recipient)
  const second = importPaseoTrigger(contents, recipient)
  expect(first).toMatchObject({
    scope: recipient,
    enabled: false,
    enabledAt: 0,
    afterMessageId: 0,
    projectId: '',
    provider: '',
    model: '',
    thinking: '',
    mode: '',
  })
  expect(new Set([original.id, first.id, second.id]).size).toBe(3)
  expect(new Set([original.revision, first.revision, second.revision]).size).toBe(3)
})

test('import rejects backups, unsupported versions, mismatched captures and unknown prompt tokens', () => {
  expect(() => importPaseoTrigger(JSON.stringify({ paseoTriggers: [original] }), recipient)).toThrow()
  expect(() => importPaseoTrigger(JSON.stringify({ ...definition, formatVersion: 3 }), recipient)).toThrow()
  expect(() => importPaseoTrigger(JSON.stringify({ ...definition, pattern: 'review (.+)' }), recipient)).toThrow()
  expect(() => importPaseoTrigger(JSON.stringify({ ...definition, prompt: 'Review {unknown}' }), recipient)).toThrow()
})

test('GitHub files carry the command but leave repository and commenter trust to the recipient', () => {
  const local = {
    ...original,
    source: 'github' as const,
    scope: 'github:42:1',
    allowedAuthors: ['Alice'],
    captures: [],
    pattern: '',
    prompt: 'Review {pr-url} for {author}.',
  }
  expect(PaseoTriggerFormSchema.parse(local).allowedAuthors).toEqual(['alice'])
  const file = JSON.parse(exportPaseoTrigger(local))
  expect(file).not.toHaveProperty('allowedAuthors')
  expect(file).not.toHaveProperty('scope')
  const copy = importPaseoTrigger(JSON.stringify(local), recipient)
  expect(copy).toMatchObject({ source: 'github', scope: '', enabled: false })
  expect(copy).not.toHaveProperty('allowedAuthors')
  expect(PaseoTriggerFormSchema.safeParse({ ...copy, ...localSelections }).success).toBe(false)
  expect(() => exportPaseoTrigger({ ...local, marker: '' })).toThrow()
  expect(() => exportPaseoTrigger({ ...local, prompt: '{sender}' })).toThrow()
})

test('existing Telegram capture names stay usable when GitHub adds its own prompt tokens', () => {
  const captures = [{ ...definition.captures[0], token: 'pr-url' }]
  const trigger = { ...original, captures, prompt: 'Review {pr-url}' }
  expect(renderPaseoPrompt(trigger, { 'pr-url': 'pr/123' })).toBe('Review pr/123')
  expect(() => exportPaseoTrigger({ ...trigger, source: 'github' })).toThrow()
})

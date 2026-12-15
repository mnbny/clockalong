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

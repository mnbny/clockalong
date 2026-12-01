import type { McpTelegramCommand } from '../../../src/services/tauri/mcp-client'
import type { BaseTelegramClient, tl } from '@mtcute/web'
import type * as TelegramMethods from '@mtcute/web/methods.js'

import { Long } from '@mtcute/web'
import { sendMedia } from '@mtcute/web/methods.js'
import { afterEach, expect, test, vi } from 'vitest'

import { queryClient } from '../../../src/lib/query-client'
import { executeMcpTelegramCommand, type McpTelegramContext } from '../../../src/services/mcp/telegram'
import { mcp } from '../../../src/services/tauri/mcp-client'
import { TelegramChat } from '../../../src/services/telegram/chat'
import * as chatFiles from '../../../src/services/telegram/chat-files'
import { groupIdentity, type SavedTelegramGroup } from '../../../src/services/telegram/group'
import { deferred } from '../telegram/fixtures'

vi.mock('@mtcute/web/methods.js', async importOriginal => ({
  ...(await importOriginal<typeof TelegramMethods>()),
  sendMedia: vi.fn(),
}))

const saved: SavedTelegramGroup = {
  version: 1,
  accountId: '1',
  kind: 'supergroup',
  id: '123',
  title: 'Selected group',
  accessHash: '99',
  forum: true,
}
const topic = (id: number, hidden = false, closed = false) => ({
  _: 'forumTopic',
  id,
  title: id === 1 ? 'General' : `Topic ${id}`,
  date: 100,
  topMessage: id,
  readInboxMaxId: 0,
  readOutboxMaxId: 0,
  unreadCount: 0,
  unreadMentionsCount: 0,
  hidden,
  closed,
})

function fixture() {
  const sentMessages: tl.RpcMethod[] = []
  const call = vi.fn(async (request: tl.RpcMethod): Promise<unknown> => {
    switch (request._) {
      case 'messages.getPeerDialogs':
        if (request.peers.length !== 1) throw new Error('Requested more than the selected peer')
        return {
          dialogs: [{ _: 'dialog', peer: { _: 'peerChannel', channelId: 123 } }],
          chats: [
            { _: 'channel', id: 123, title: 'Selected group' },
            { _: 'channel', id: 999, title: 'UNRELATED PRIVATE GROUP', accessHash: Long.ONE },
          ],
          users: [{ id: 999, firstName: 'UNRELATED PERSON' }],
        }
      case 'messages.getForumTopics':
        if (request.peer._ !== 'inputPeerChannel' || request.peer.channelId !== 123) {
          throw new Error('Requested topics for unrelated group')
        }
        return {
          topics: request.offsetTopic === 0 ? [topic(1), topic(2, true)] : request.offsetTopic === 2 ? [topic(42)] : [],
          count: 3,
          messages: [],
          chats: [{ title: 'UNRELATED PRIVATE GROUP' }],
          users: [],
        }
      case 'messages.getForumTopicsByID':
        return { topics: [topic(request.topics[0])], messages: [], chats: [], users: [] }
      case 'messages.sendMessage':
        sentMessages.push(request)
        return { _: 'updateShortSentMessage', id: 913, date: 100, out: true, pts: 1, ptsCount: 1 }
      default:
        throw new Error('UNRELATED PRIVATE GROUP: unexpected request')
    }
  })
  const client = {
    call,
    timers: { cancel: async () => {} },
    storage: {
      self: { getCached: () => ({ userId: 1 }) },
      peers: {
        getCompleteById: async (id: number) =>
          id === 1
            ? { _: 'user', id: 1, firstName: 'Self' }
            : { _: 'channel', id: 123, title: 'Selected group', accessHash: Long.ONE },
      },
    },
    handleClientUpdate() {},
    stopUpdatesLoop: async () => {},
  } as unknown as BaseTelegramClient
  const chat = new TelegramChat(client, saved, queryClient)
  const context: McpTelegramContext = {
    chat,
    group: { group: groupIdentity(saved), status: 'connected' },
    busy: false,
  }
  const run = (command: McpTelegramCommand) => executeMcpTelegramCommand(command, () => context)
  const send = (
    args: Partial<Extract<McpTelegramCommand, { tool: 'send_telegram_message' }>['arguments']> = {},
  ): McpTelegramCommand => ({
    tool: 'send_telegram_message',
    requestId: 'send',
    deadlineAt: Date.now() + 120_000,
    arguments: { groupId: groupIdentity(saved).id, topicId: 1, text: 'hello', ...args },
  })
  return { chat, context, call, run, send, sentMessages }
}

afterEach(() => {
  vi.restoreAllMocks()
  queryClient.clear()
})

test('discovery projects only the selected group and visible topics without leaking unrelated peers or reading history', async () => {
  const f = fixture()
  const result = await f.run({
    tool: 'list_telegram_destinations',
    requestId: 'list',
    deadlineAt: Date.now() + 30_000,
    arguments: {},
  })
  expect(result).toStrictEqual({
    group: { id: '-1000000000123', title: 'Selected group', hasTopics: true },
    destinations: [
      { topicId: 1, title: 'General', closed: false },
      { topicId: 42, title: 'Topic 42', closed: false },
    ],
  })
  expect(JSON.stringify(result)).not.toContain('UNRELATED')
})

test('other group IDs are rejected before provider calls or file access, without revealing the selected group', async () => {
  const f = fixture()
  let accessedFile = false
  vi.spyOn(mcp, 'readTelegramAttachment').mockImplementation(async () => {
    accessedFile = true
    return new ArrayBuffer(0)
  })
  await expect(f.run(f.send({ groupId: '-1000000000999', fileName: 'test.txt' }))).rejects.toThrow(
    'That group is not selected.',
  )
  expect(accessedFile).toBe(false)
  expect(f.sentMessages).toEqual([])
})

test('a selection change during discovery cannot return the previous group', async () => {
  const f = fixture()
  const pending = deferred<Awaited<ReturnType<TelegramChat['fetchSummary']>>>()
  vi.spyOn(f.chat, 'fetchSummary').mockReturnValue(pending.promise)
  const result = f.run({
    tool: 'list_telegram_destinations',
    requestId: 'list',
    deadlineAt: Date.now() + 30_000,
    arguments: {},
  })
  const assertion = expect(result).rejects.toThrow('Telegram is unavailable')
  f.context.group = { group: { id: '-999', title: 'UNRELATED', hasTopics: false }, status: 'connected' }
  pending.resolve({ title: 'Previous group' } as Awaited<ReturnType<TelegramChat['fetchSummary']>>)
  await assertion
})

test('missing and hidden topics never fall back to General or read the attachment', async () => {
  const f = fixture()
  let accessedFile = false
  vi.spyOn(mcp, 'readTelegramAttachment').mockImplementation(async () => {
    accessedFile = true
    return new ArrayBuffer(0)
  })
  const lookup = vi.spyOn(f.chat, 'fetchTopic').mockResolvedValue(null)
  await expect(f.run(f.send({ topicId: 42, fileName: 'test.txt' }))).rejects.toThrow('topic is unavailable')
  lookup.mockResolvedValue({ id: 42, hidden: true } as Awaited<ReturnType<TelegramChat['fetchTopic']>>)
  await expect(f.run(f.send({ topicId: 42, fileName: 'test.txt' }))).rejects.toThrow('topic is unavailable')
  expect(accessedFile).toBe(false)
  expect(f.sentMessages).toEqual([])
})

test('raw provider errors never expose other groups or access hashes', async () => {
  const f = fixture()
  f.call.mockRejectedValue(new Error('UNRELATED PRIVATE GROUP accessHash=secret'))
  await expect(f.run(f.send())).rejects.toSatisfy(
    error =>
      error instanceof Error &&
      error.message.includes('Could not reach Telegram') &&
      !error.message.includes('UNRELATED') &&
      !error.message.includes('secret'),
  )
})

test('upload cancellation distinguishes pre-send abort from uncertain post-upload send', async () => {
  for (const uploaded of [false, true]) {
    const f = fixture()
    const started = deferred()
    vi.spyOn(chatFiles, 'prepareAttachment').mockResolvedValue({ type: 'document', file: new Blob(['file']) })
    vi.mocked(sendMedia).mockImplementationOnce(async (_client, _peer, _media, params) => {
      params?.progressCallback?.(uploaded ? 4 : 1, 4)
      started.resolve()
      return new Promise((_, reject) =>
        params?.abortSignal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), {
          once: true,
        }),
      )
    })
    const controller = new AbortController()
    const operation = f.chat.createSend(
      { topicId: 1, text: '' },
      { source: new Blob(['file']), name: 'file', mime: 'text/plain', mode: 'original' },
    )
    const pending = f.chat.send(operation, { signal: controller.signal })
    const assertion = expect(pending).rejects.toMatchObject({ category: uploaded ? 'unknown-send' : 'aborted' })
    await started.promise
    controller.abort()
    await assertion
    queryClient.clear()
  }
})

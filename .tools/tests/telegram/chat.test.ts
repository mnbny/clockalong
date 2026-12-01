import type { HistoryPage } from '../../../src/services/telegram/chat-data'
import type { SavedTelegramGroup } from '../../../src/services/telegram/group'

import {
  type BaseTelegramClient,
  type ConnectionState,
  Long,
  PeersIndex,
  type RawUpdateInfo,
  type RpcCallOptions,
  type tl,
} from '@mtcute/web'
import { type InfiniteData, QueryClient } from '@tanstack/react-query'
import { expect, onTestFinished, test } from 'vitest'

import { TelegramChat } from '../../../src/services/telegram/chat'
import { projectMessage, topicFor } from '../../../src/services/telegram/chat-data'
import { subscribeChatUpdates } from '../../../src/services/telegram/chat-updates'
import { deferred } from './fixtures'

const basic: SavedTelegramGroup = { version: 1, accountId: '1', kind: 'basic', id: '123', title: 'Group' }
const forum: SavedTelegramGroup = { ...basic, kind: 'supergroup', accessHash: '9', forum: true }
const chatRaw: tl.RawChat = {
  _: 'chat',
  id: 123,
  title: 'Group',
  photo: { _: 'chatPhotoEmpty' },
  participantsCount: 2,
  date: 0,
  version: 1,
}
const user: tl.RawUser = { _: 'user', id: 1, firstName: 'One', accessHash: Long.ONE }
const message = (id: number, extra: Partial<tl.RawMessage> = {}): tl.RawMessage => ({
  _: 'message',
  id,
  peerId: { _: 'peerChat', chatId: 123 },
  fromId: { _: 'peerUser', userId: 1 },
  date: 100,
  message: `m${id}`,
  ...extra,
})
const peers = () =>
  PeersIndex.from({
    users: [user, { _: 'user', id: 999, firstName: 'UNRELATED' }],
    chats: [chatRaw, { ...chatRaw, id: 999, title: 'UNRELATED' }],
  })
const record = (id: number, extra: Partial<tl.RawMessage> = {}) => projectMessage(basic, message(id, extra), peers())!
const page = (...ids: number[]) => ({
  items: ids.map(id => record(id)),
  nextBefore: { id: ids[ids.length - 1], date: 100 },
})
const tick = () => new Promise(resolve => setImmediate(resolve))
function emitter<T>() {
  const handlers = new Set<(value: T) => void>()
  return {
    add: (fn: (value: T) => void) => handlers.add(fn),
    remove: (fn: (value: T) => void) => handlers.delete(fn),
    emit: (value: T) => {
      for (const fn of handlers) fn(value)
    },
  }
}
function fixture(
  group: SavedTelegramGroup = basic,
  call: (request: tl.RpcMethod, options?: RpcCallOptions) => Promise<unknown> = async request => {
    throw new Error(`Unexpected ${request._}`)
  },
) {
  const query = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  })
  const calls: tl.RpcMethod[] = []
  const client = {
    call: async (request: tl.RpcMethod, options?: RpcCallOptions) => {
      calls.push(request)
      return call(request, options)
    },
    onRawUpdate: emitter<RawUpdateInfo>(),
    onConnectionState: emitter<ConnectionState>(),
    notifyChannelClosed: async () => true,
    startUpdatesLoop: async () => {},
    stopUpdatesLoop: async () => {},
    timers: { cancel: async () => {} },
    storage: {
      self: { getCached: () => ({ userId: 1 }) },
      peers: {
        getCompleteById: async (id: number) =>
          id === 1
            ? user
            : group.kind === 'basic'
              ? chatRaw
              : { _: 'channel', id: 123, title: 'Group', forum: group.forum, accessHash: Long.ONE },
      },
    },
    handleClientUpdate() {},
  }
  const sdk = client as unknown as BaseTelegramClient
  const chat = new TelegramChat(sdk, group, query)
  onTestFinished(async () => {
    await chat.dispose()
    query.clear()
  })
  return { query, client, sdk, calls, chat }
}

test('projection rejects another peer and retains no SDK peers or unrelated entries', () => {
  const projected = record(3)
  expect(projected.view.sender?.name).toBe('One')
  expect(JSON.stringify(projected).includes('UNRELATED')).toBe(false)
  expect(projectMessage(basic, message(3, { peerId: { _: 'peerChannel', channelId: 123 } }), peers())).toBe(null)
  expect('raw' in projected).toBe(false)
})

test('forum message projection routes topics, strips topic-membership headers from replies, and preserves real and external replies', () => {
  expect(topicFor(forum, message(8, { replyTo: { _: 'messageReplyHeader', replyToMsgId: 7 } }))).toBe(1)
  expect(
    topicFor(forum, {
      ...message(8),
      _: 'messageService',
      action: { _: 'messageActionTopicCreate', title: 'Topic', iconColor: 0 },
    }),
  ).toBe(8)

  const project = (replyTo: tl.RawMessageReplyHeader) =>
    projectMessage(forum, message(8, { peerId: { _: 'peerChannel', channelId: 123 }, replyTo }), peers())?.view

  for (const topId of [undefined, 4]) {
    expect(project({ _: 'messageReplyHeader', forumTopic: true, replyToMsgId: 4, replyToTopId: topId })).toMatchObject({
      topicId: 4,
      replyToId: undefined,
    })
  }
  expect(project({ _: 'messageReplyHeader', forumTopic: true, replyToMsgId: 7, replyToTopId: 4 })).toMatchObject({
    topicId: 4,
    replyToId: 7,
    replyOutsideGroup: false,
  })
  expect(project({ _: 'messageReplyHeader', replyToMsgId: 1 })).toMatchObject({ topicId: 1, replyToId: 1 })
  expect(
    project({
      _: 'messageReplyHeader',
      forumTopic: true,
      replyToMsgId: 4,
      replyToTopId: 4,
      replyToPeerId: { _: 'peerChat', chatId: 999 },
    }),
  ).toMatchObject({ topicId: 4, replyToId: 4, replyOutsideGroup: true })
})

test('group-level protection prevents attachment and thumbnail downloads', () => {
  const media: tl.RawMessageMediaPhoto = {
    _: 'messageMediaPhoto',
    photo: {
      _: 'photo',
      id: Long.ONE,
      accessHash: Long.ONE,
      dcId: 1,
      date: 0,
      fileReference: new Uint8Array(),
      sizes: [{ _: 'photoSize', type: 's', w: 10, h: 10, size: 100 }],
    },
  }
  const protectedPeers = PeersIndex.from({ users: [user], chats: [{ ...chatRaw, noforwards: true }] })
  const result = projectMessage(basic, message(4, { media }), protectedPeers)
  expect(result?.view.protected).toBe(true)
  expect(result?.view.attachment?.downloadable).toBe(false)
  expect(result?.preview).toBe(undefined)
  expect(result?.image).toBe(undefined)
})

test('upsert keeps pages/cursors, deduplicates echoes and preserves newer edits', async () => {
  const f = fixture()
  const key = f.chat.cache.keys.history(null)
  f.query.setQueryData(key, { pages: [page(9, 8), page(7, 6)], pageParams: [null, { id: 8, date: 100 }] })
  await f.chat.cache.upsert(record(10))
  await f.chat.cache.upsert(record(10))
  await f.chat.cache.upsert(record(8, { message: 'edited', editDate: 200 }))
  await f.chat.cache.upsert(record(8))
  const data = f.query.getQueryData<InfiniteData<HistoryPage>>(key)!
  expect(data.pages.map(page => page.items.map(item => item.view.id))).toStrictEqual([
    [10, 9, 8],
    [7, 6],
  ])
  expect(data.pages[0].items[2].view.text).toBe('edited')
  expect(data.pageParams).toStrictEqual([null, { id: 8, date: 100 }])
})

test('peerless delete never touches channel with equal message IDs; unrelated events are ignored', async () => {
  const f = fixture(forum)
  const key = f.chat.cache.keys.history(1)
  f.query.setQueryData(key, { pages: [page(9)], pageParams: [null] })
  const remove = subscribeChatUpdates(
    f.sdk,
    forum,
    f.chat.cache,
    new Map(),
    () => true,
    async () => {},
  )
  f.client.onRawUpdate.emit({
    update: { _: 'updateDeleteMessages', messages: [9], pts: 1, ptsCount: 1 },
    peers: peers(),
  })
  f.client.onRawUpdate.emit({
    update: {
      _: 'updateNewChannelMessage',
      pts: 1,
      ptsCount: 1,
      message: message(10, { peerId: { _: 'peerChannel', channelId: 999 } }),
    },
    peers: peers(),
  })
  await tick()
  expect(f.query.getQueryData<InfiniteData<HistoryPage>>(key)!.pages[0].items.length).toBe(1)
  remove()
})

test('simultaneous sends use distinct random IDs, reject operation reuse, and reconcile out of order', async () => {
  const waits = [deferred<tl.TypeUpdates>(), deferred<tl.TypeUpdates>()]
  let request = 0
  const f = fixture(basic, () => waits[request++].promise)
  const key = f.chat.cache.keys.history(null)
  const pages = [page(9), page(7, 6)]
  const pageParams = [null, { id: 9, date: 100 }]
  f.query.setQueryData(key, { pages, pageParams })
  const operations = [0, 1].map(() => f.chat.createSend({ topicId: null, text: 'same text' }))
  const results = operations.map(operation => f.chat.send(operation))
  await tick()
  await expect(f.chat.send(operations[0])).rejects.toMatchObject({ category: 'invalid-input' })
  expect(f.calls).toHaveLength(2)
  expect(f.calls[0]).toMatchObject({ _: 'messages.sendMessage', randomId: Long.fromString(operations[0].id) })
  expect(new Set(operations.map(operation => operation.id)).size).toBe(2)
  for (const index of [1, 0]) {
    waits[index].resolve({ _: 'updateShortSentMessage', id: 10 + index, date: 100, out: true, pts: 1, ptsCount: 1 })
    expect((await results[index]).view.id).toBe(10 + index)
  }
  const history = f.query.getQueryData<InfiniteData<HistoryPage>>(key)!
  expect(history.pages.map(page => page.items.map(item => item.view.id))).toEqual([
    [11, 10, 9],
    [7, 6],
  ])
  expect(history.pages.map(page => page.nextBefore)).toEqual(pages.map(page => page.nextBefore))
  expect(history.pageParams).toEqual(pageParams)
})

test('basic-group deletion between acknowledgement and send response cannot resurrect the message', async () => {
  const wait = deferred<tl.TypeUpdates>()
  const f = fixture(basic, () => wait.promise)
  await f.chat.start()
  const key = f.chat.cache.keys.history(null)
  f.query.setQueryData(key, { pages: [page(9)], pageParams: [null] })
  const operation = f.chat.createSend({ topicId: null, text: 'hello' })
  const sending = f.chat.send(operation)
  await tick()
  f.client.onRawUpdate.emit({
    update: { _: 'updateMessageID', randomId: Long.fromString(operation.id), id: 10 },
    peers: peers(),
  } as RawUpdateInfo)
  f.client.onRawUpdate.emit({
    update: { _: 'updateDeleteMessages', messages: [10], pts: 1, ptsCount: 1 },
    peers: peers(),
  } as RawUpdateInfo)
  wait.resolve({ _: 'updateShortSentMessage', id: 10, date: 100, out: true, pts: 1, ptsCount: 1 })
  expect((await sending).view.id).toBe(10)
  expect(f.chat.cache.isDeleted(10)).toBe(true)
  expect(f.chat.cache.findMessage(10)).toBeUndefined()
  expect(f.chat.cache.findMessage(9)).toBeDefined()
})

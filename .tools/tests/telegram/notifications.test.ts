import type {
  ChatMessage,
  MessageRecord,
  NotificationHistoryPage,
  TelegramMessageEvent,
} from '../../../src/services/telegram/chat-data'

import { afterEach, expect, test, vi } from 'vitest'

import { DB } from '../../../src/services/db'
import { TelegramNotificationCollector } from '../../../src/services/telegram/notification-collector'
import { TelegramNotificationStore } from '../../../src/services/telegram/notification-store'
import { deferred } from './fixtures'

const databases: DB[] = []
const collectors: TelegramNotificationCollector[] = []
afterEach(async () => {
  collectors.splice(0).forEach(collector => collector.stop())
  await Promise.all(databases.splice(0).map(database => database.delete()))
})
function fixture(scope = '1:supergroup:123') {
  const database = new DB(`notifications-${crypto.randomUUID()}`)
  databases.push(database)
  return { database, store: new TelegramNotificationStore(database, scope, '1') }
}
function message(id: number, extra: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id,
    date: 100 + id,
    topicId: 1,
    text: `Message ${id}`,
    entities: [],
    outgoing: false,
    mentioned: false,
    protected: false,
    replyOutsideGroup: false,
    attachment: null,
    sender: { id: '2', kind: 'user', name: 'Other account', deleted: false, minimal: false },
    ...extra,
  }
}
const record = (id: number, extra: Partial<ChatMessage> = {}): MessageRecord => ({ view: message(id, extra) })
const items = (...ids: number[]) => ids.map(id => ({ message: message(id) }))
const page = (records: MessageRecord[], nextId?: number): NotificationHistoryPage => ({
  items: records,
  newestId: Math.max(0, ...records.map(row => row.view.id)),
  nextBefore: nextId === undefined ? undefined : { id: nextId, date: 100 },
})
function sourceFixture(store: TelegramNotificationStore) {
  const listeners = new Set<(event: TelegramMessageEvent) => void>()
  const source = {
    accountId: '1',
    signal: new AbortController().signal,
    subscribeMessages: (listener: (event: TelegramMessageEvent) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    fetchNotificationHistory: vi
      .fn<(before: { id: number; date: number } | null) => Promise<NotificationHistoryPage>>()
      .mockResolvedValue(page([])),
    fetchNotificationMessages: vi.fn(async (ids: number[]) => ids.map(id => record(id))),
    fetchTopic: vi.fn(async (id: number) => ({
      id,
      title: `Topic ${id}`,
      date: 100,
      closed: false,
      hidden: false,
      pinned: false,
      topMessage: 0,
      readInboxMaxId: 0,
      readOutboxMaxId: 0,
      unreadCount: 0,
      unreadMentionsCount: 0,
    })),
  }
  const collector = new TelegramNotificationCollector(source, store)
  collectors.push(collector)
  return { source, collector, emit: (event: TelegramMessageEvent) => listeners.forEach(listener => listener(event)) }
}

test('cleared and deleted tombstones survive replay and edits without restoring visibility or deleted content', async () => {
  const { database, store } = fixture()
  await store.merge(items(8, 9), { checkpoint: 10 })
  await store.clear(9)
  await store.merge([{ message: message(9, { text: 'Edited', editDate: 500 }) }])
  expect((await store.visible()).map(row => row.id)).toEqual([8])
  expect(await store.checkpoint()).toEqual({ scope: store.scope, lastMessageId: 10 })
  expect(await database.telegramNotifications.get([store.scope, 9])).toMatchObject({ message: { text: 'Edited' } })

  await store.removeSources([8, 999])
  await store.merge([{ message: message(8, { text: 'Stale', editDate: 500 }) }])
  expect(await store.visible()).toMatchObject([{ id: 8, deleted: true, message: { text: '' } }])
  await store.clear(8)
  await store.merge(items(8))
  expect(await store.visible()).toEqual([])
})

test('Clear all is scoped and atomic; arrivals queued afterward remain visible', async () => {
  const { database, store } = fixture()
  const otherGroup = new TelegramNotificationStore(database, '1:supergroup:999', '1')
  const otherAccount = new TelegramNotificationStore(database, '9:supergroup:123', '9')
  await store.merge(items(1, 2))
  await otherGroup.merge(items(1))
  await otherAccount.merge(items(1))
  const clearing = store.clear()
  const arrival = store.merge(items(3))
  await Promise.all([clearing, arrival])
  expect((await store.visible()).map(row => row.id)).toEqual([3])
  expect(await otherGroup.visible()).toHaveLength(1)
  expect(await otherAccount.visible()).toHaveLength(1)
})

test('initial scan finds last three eligible messages across pages, skips own-account sends, and advances checkpoint past own messages', async () => {
  const { store } = fixture()
  const { source, collector } = sourceFixture(store)
  const own = { id: '1', kind: 'user' as const, name: 'Me', deleted: false, minimal: false }
  const topic8 = record(16, { topicId: 8 })
  const topic9 = record(15, { topicId: 9 })
  source.fetchNotificationHistory
    .mockResolvedValueOnce(
      page(
        [
          record(20, { outgoing: true }),
          record(19),
          record(18, { outgoing: false, sender: own }),
          record(17, { service: 'messageActionChatAddUser' }),
        ],
        17,
      ),
    )
    .mockResolvedValueOnce(page([topic8, topic9, record(14)], 14))
  source.fetchNotificationMessages.mockResolvedValueOnce([record(19), topic8, topic9])
  await collector.collect()
  const visible = await store.visible()
  expect(visible.map(row => row.id)).toEqual([19, 16, 15])
  expect(visible.find(row => row.id === 16)?.topicTitle).toBe('Topic 8')
  expect((await store.checkpoint())?.lastMessageId).toBe(20)
})

test('failed catch-up does not commit partial pages or advance checkpoint; retry collects the entire gap', async () => {
  const { store } = fixture()
  await store.merge(items(1), { checkpoint: 1 })
  const { source, collector } = sourceFixture(store)
  source.fetchNotificationHistory
    .mockResolvedValueOnce(page([record(5), record(4)], 4))
    .mockRejectedValueOnce(new Error('offline'))
  await expect(collector.collect()).rejects.toThrow('offline')
  expect((await store.checkpoint())?.lastMessageId).toBe(1)
  expect((await store.visible()).map(row => row.id)).toEqual([1])
  source.fetchNotificationHistory
    .mockResolvedValueOnce(page([record(5), record(4)], 4))
    .mockResolvedValueOnce(page([record(3), record(2), record(1)], 1))
  await collector.collect()
  expect((await store.visible()).map(row => row.id)).toEqual([5, 4, 3, 2, 1])
  expect((await store.checkpoint())?.lastMessageId).toBe(5)
})

test('live arrival during catch-up never advances past missed backlog; old edits cannot create notifications', async () => {
  const { store } = fixture()
  await store.merge(items(1), { checkpoint: 1 })
  const { source, collector, emit } = sourceFixture(store)
  const pending = deferred<NotificationHistoryPage>()
  let started = false
  source.fetchNotificationHistory
    .mockImplementationOnce(() => {
      started = true
      return pending.promise
    })
    .mockResolvedValueOnce(page([record(3), record(2), record(1)], 1))
  collector.start()
  await vi.waitFor(() => expect(started).toBe(true))
  emit({ type: 'message', record: record(6), edited: false })
  emit({ type: 'message', record: record(99, { editDate: 500 }), edited: true })
  pending.resolve(page([record(5), record(4)], 4))
  await vi.waitFor(async () => expect((await store.visible()).map(row => row.id)).toEqual([6, 5, 4, 3, 2, 1]))
  expect((await store.checkpoint())?.lastMessageId).toBe(5)
})

test('catch-up revalidates saved cards: edits update content, source deletion marks deleted without dismissing', async () => {
  const { store } = fixture()
  await store.merge(items(1, 2), { checkpoint: 2 })
  const { source, collector } = sourceFixture(store)
  source.fetchNotificationMessages.mockResolvedValue([record(2, { text: 'Updated', editDate: 500 })])
  await collector.collect()
  expect(await store.visible()).toMatchObject([
    { id: 2, deleted: false, message: { text: 'Updated' } },
    { id: 1, deleted: true },
  ])
})

test('scope disposal during a history read prevents any persistence', async () => {
  const { database, store } = fixture()
  const { source, collector } = sourceFixture(store)
  const pending = deferred<NotificationHistoryPage>()
  let started = false
  source.fetchNotificationHistory.mockImplementationOnce(() => {
    started = true
    return pending.promise
  })
  const collecting = collector.collect()
  await vi.waitFor(() => expect(started).toBe(true))
  collector.stop()
  pending.resolve(page([record(3), record(2), record(1)]))
  await expect(collecting).rejects.toThrow()
  expect(await database.telegramNotifications.count()).toBe(0)
  expect(await store.checkpoint()).toBeUndefined()
})

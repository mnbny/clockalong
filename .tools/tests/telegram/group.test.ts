import { type BaseTelegramClient, Long, type tl } from '@mtcute/web'
import { expect, test } from 'vitest'

import { groupIdentity, resolveGroup, verifyGroup } from '../../../src/services/telegram/group'

const basic: tl.RawChat = {
  _: 'chat',
  id: 123,
  title: 'Team',
  photo: { _: 'chatPhotoEmpty' },
  participantsCount: 2,
  date: 0,
  version: 1,
}
const channel: tl.RawChannel = {
  _: 'channel',
  id: 456,
  title: 'Team',
  photo: { _: 'chatPhotoEmpty' },
  date: 0,
  megagroup: true,
  accessHash: Long.fromString('-9223372036854775807'),
}
function clientFor(chat: tl.TypeChat) {
  const calls: tl.RpcMethod[] = []
  return {
    calls,
    async call(request: tl.RpcMethod) {
      calls.push(request)
      if (request._ === 'messages.checkChatInvite') return { _: 'chatInviteAlready', chat }
      if (request._ === 'messages.getChats' || request._ === 'channels.getChannels')
        return { _: 'messages.chats', chats: [chat] }
      throw new Error('Unexpected RPC')
    },
  } as unknown as BaseTelegramClient & { calls: tl.RpcMethod[] }
}

test('connect and restore preserve signed 64-bit accessHash and forum identity using targeted metadata only', async () => {
  for (const chat of [basic, { ...channel, forum: true }]) {
    const saved = await resolveGroup(clientFor(chat), 'https://t.me/+invite_hash', '1')
    expect(groupIdentity(saved).hasTopics).toBe('forum' in chat && !!chat.forum)
    expect(groupIdentity(saved).id).toBe(chat._ === 'chat' ? '-123' : '-1000000000456')

    const restarted = clientFor(chat)
    await verifyGroup(restarted, JSON.parse(JSON.stringify(saved)), '1')
    const request = restarted.calls[0]
    if (request._ === 'channels.getChannels') {
      expect(request.id).toStrictEqual([{ _: 'inputChannel', channelId: 456, accessHash: channel.accessHash }])
    } else {
      expect(request).toStrictEqual({ _: 'messages.getChats', id: [123] })
    }
  }
})

test('restart refreshes forum metadata and rejects another account without provider RPCs', async () => {
  const saved = await resolveGroup(clientFor(channel), 't.me/+invite', '1')
  const refreshed = await verifyGroup(clientFor({ ...channel, forum: true }), saved, '1')
  expect(groupIdentity(refreshed).hasTopics).toBe(true)
  const client = clientFor(channel)
  await expect(verifyGroup(client, saved, '2')).rejects.toThrow(/different login/)
  expect(client.calls).toHaveLength(0)
})

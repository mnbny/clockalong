import type { ClockalongTelegramCredentialSnapshot } from '../../../src/services/tauri/auth-client'
import type { TelegramChat } from '../../../src/services/telegram/chat'
import type { SavedTelegramGroup, TelegramGroupState } from '../../../src/services/telegram/group'

import { BaseTelegramClient, tl } from '@mtcute/web'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'

import { auth } from '../../../src/services/tauri/auth-client'
import { telegramGroup } from '../../../src/services/tauri/telegram-group-client'
import { TelegramSession } from '../../../src/services/telegram/session'
import { deferred } from './fixtures'

const user: tl.RawUser = { _: 'user', id: 1, firstName: 'Test', self: true }
const callbacks = { show() {}, password: async () => '', invalidPassword() {} }
let saved: boolean
let unavailable: boolean
let credentials: ClockalongTelegramCredentialSnapshot
let login: () => Promise<tl.auth.TypeLoginToken>
let save: () => Promise<void>
let remove: () => Promise<void>
let lookup: () => Promise<tl.TypeUser[]>
const sessions: TelegramSession[] = []
const rawChat: tl.RawChat = {
  _: 'chat',
  id: 123,
  title: 'Team',
  photo: { _: 'chatPhotoEmpty' },
  participantsCount: 2,
  date: 0,
  version: 1,
}
const basic: SavedTelegramGroup = { version: 1, accountId: '1', kind: 'basic', id: '123', title: 'Team' }
const authorized: tl.auth.RawLoginTokenSuccess = {
  _: 'auth.loginTokenSuccess',
  authorization: { _: 'auth.authorization', user },
}

function createSession(...args: ConstructorParameters<typeof TelegramSession>) {
  const session = new TelegramSession(...args)
  sessions.push(session)
  return session
}

afterEach(async () => {
  for (const session of sessions.splice(0)) session.dispose()
  await new Promise(resolve => setImmediate(resolve))
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

beforeEach(() => {
  vi.stubGlobal('isTauri', true)
  saved = false
  unavailable = false
  credentials = { apiId: 1, apiHash: 'test-app-hash', session: null }
  login = async () => authorized
  lookup = async () => [user]
  save = async () => {
    saved = true
  }
  remove = async () => {
    saved = false
  }
  vi.spyOn(telegramGroup, 'read').mockImplementation(async () => null)
  vi.spyOn(telegramGroup, 'save').mockImplementation(async () => {})
  vi.spyOn(telegramGroup, 'remove').mockImplementation(async () => {})
  vi.spyOn(auth, 'getTelegramCredential').mockImplementation(async () => credentials)
  vi.spyOn(auth, 'connectTelegram').mockImplementation(() => save())
  vi.spyOn(auth, 'disconnectTelegram').mockImplementation(() => remove())
  vi.spyOn(auth, 'setTelegramUnavailable').mockImplementation(async () => {
    unavailable = true
  })
  vi.spyOn(BaseTelegramClient.prototype, 'getApiCredentials').mockImplementation(async () => ({
    id: 1,
    hash: 'test-app-hash',
  }))
  vi.spyOn(BaseTelegramClient.prototype, 'importSession').mockImplementation(async () => {})
  vi.spyOn(BaseTelegramClient.prototype, 'exportSession').mockImplementation(async () => 'test-session')
  vi.spyOn(BaseTelegramClient.prototype, 'notifyLoggedIn').mockImplementation(async () => user)
  vi.spyOn(BaseTelegramClient.prototype, 'notifyLoggedOut').mockImplementation(async () => {})
  vi.spyOn(BaseTelegramClient.prototype, 'destroy').mockImplementation(async () => {})
  vi.spyOn(BaseTelegramClient.prototype, 'call').mockImplementation(async function (request) {
    if (request._ === 'auth.exportLoginToken') return login()
    if (request._ === 'users.getUsers') return lookup()
    if (request._ === 'auth.logOut') return { _: 'auth.loggedOut' }
    throw new Error('Unexpected request in login-only test')
  })
})

test('late QR completion after cancel never saves authorization', async () => {
  const pending = deferred<tl.auth.TypeLoginToken>()
  login = () => pending.promise
  const session = createSession(
    () => {},
    () => {},
  )
  const connected = session.connect(callbacks)
  await new Promise(resolve => setImmediate(resolve))
  session.cancel()
  pending.resolve(authorized)
  expect(await connected).toBe(false)
  expect(saved).toBe(false)
})

test('restore preserves the saved session on network failure but deletes a revoked session', async () => {
  saved = true
  credentials.session = 'saved-test-session'
  lookup = async () => {
    throw new Error('network unavailable')
  }
  const offlineSession = createSession(
    () => {},
    () => {},
  )
  await expect(offlineSession.restore()).rejects.toThrow(/saved session is kept/)
  expect(unavailable).toBe(true)
  expect(saved).toBe(true)

  lookup = async () => {
    throw new tl.RpcError(401, 'SESSION_REVOKED')
  }
  const revokedSession = createSession(
    () => {},
    () => {},
  )
  await expect(revokedSession.restore()).rejects.toThrow(/session expired/)
  expect(saved).toBe(false)
})

test('revocation blocks a new login during native cleanup and ignores later errors from the old client', async () => {
  credentials.session = 'saved-session'
  const query = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })
  const chats: (TelegramChat | null)[] = []
  const groups: TelegramGroupState[] = []
  const clients: BaseTelegramClient[] = []
  vi.spyOn(telegramGroup, 'read').mockImplementation(async () => basic)
  vi.spyOn(BaseTelegramClient.prototype, 'startUpdatesLoop').mockImplementation(async function (
    this: BaseTelegramClient,
  ) {
    clients.push(this)
  })
  vi.spyOn(BaseTelegramClient.prototype, 'stopUpdatesLoop').mockImplementation(async () => {})
  vi.spyOn(BaseTelegramClient.prototype, 'call').mockImplementation(async request => {
    if (request._ === 'auth.exportLoginToken') return login()
    if (request._ === 'users.getUsers') return [user]
    if (request._ === 'messages.getChats') return { _: 'messages.chats', chats: [rawChat] }
    if (request._ === 'messages.checkChatInvite') return { _: 'chatInviteAlready', chat: rawChat }
    throw new Error('Unexpected request in chat lifecycle test')
  })
  const session = createSession(
    () => {},
    () => {},
    state => groups.push(state),
    query,
    chat => chats.push(chat),
  )
  onTestFinished(() => query.clear())
  await session.restore()
  const old = chats.slice(-1)[0]!
  const oldClient = clients[0]
  const pending = deferred()
  let disconnects = 0
  remove = async () => {
    disconnects++
    await pending.promise
    saved = false
  }
  oldClient.onError.emit(new tl.RpcError(401, 'SESSION_REVOKED'))
  oldClient.onError.emit(new tl.RpcError(401, 'SESSION_REVOKED'))
  await new Promise(resolve => setImmediate(resolve))
  expect(old.signal.aborted).toBe(true)
  expect(disconnects).toBe(1)
  expect(await session.connect(callbacks)).toBe(false)
  pending.resolve()
  await new Promise(resolve => setImmediate(resolve))
  expect(await session.connect(callbacks)).toBe(true)
  const current = chats.slice(-1)[0]!
  expect(current.isReady).toBe(true)
  expect(current.scope).not.toBe(old.scope)
  oldClient.onError.emit(new tl.RpcError(401, 'SESSION_REVOKED'))
  await new Promise(resolve => setImmediate(resolve))
  expect(current.signal.aborted).toBe(false)
  expect(saved).toBe(true)
  expect(disconnects).toBe(1)
})

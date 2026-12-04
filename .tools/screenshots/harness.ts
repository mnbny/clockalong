import type { ThemeOption } from '../../src/services/storage/config'
import type { MockFixtures, ScreenshotFixtureOverrides } from './fixtures'
import type { Browser, Page } from 'playwright'

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import sharp from 'sharp'
import { createServer, type ViteDevServer } from 'vite'

import { createMockFixtures, MOCK_NOW_ISO } from './fixtures'

const DICEBEAR_BASE_URL = 'https://api.dicebear.com/11.x/disco/svg'
const avatarSvgCache = new Map<string, string>()

export type CaptureFrameOptions = {
  anchorSelector?: string
  baseUrl: string
  browser: Browser
  deviceScaleFactor?: number
  fixtureOverrides?: ScreenshotFixtureOverrides
  route: string
  setup?: (page: Page) => Promise<void>
  theme: ThemeOption
  viewport: { height: number; width: number }
}

export type CapturedFrame = Awaited<ReturnType<typeof captureFrame>>

export async function startEphemeralViteServer() {
  const repoRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))
  const server: ViteDevServer = await createServer({
    logLevel: 'silent',
    root: repoRoot,
    server: {
      host: '127.0.0.1',
      port: 0,
      strictPort: false,
    },
  })
  await server.listen()
  const baseUrl = server.resolvedUrls?.local[0]?.replace(/\/$/, '')
  if (!baseUrl) {
    await server.close()
    throw new Error('Could not resolve ephemeral Vite server URL.')
  }
  return { baseUrl, close: () => server.close() }
}

export async function launchScreenshotBrowser(browserPath?: string) {
  if (browserPath) {
    return chromium.launch({ executablePath: browserPath })
  }
  try {
    return await chromium.launch({ channel: 'chrome' })
  } catch {
    return chromium.launch()
  }
}

export async function captureFrame(options: CaptureFrameOptions) {
  const deviceScaleFactor = options.deviceScaleFactor ?? 2
  const fixtures = createMockFixtures(options.theme, options.fixtureOverrides)
  const avatarSvgs = await fetchDicebearAvatarSvgs(fixtures.avatarSeeds)
  const avatarPngBytes = await buildAvatarPngMap(avatarSvgs)
  const context = await options.browser.newContext({
    deviceScaleFactor,
    locale: 'en-US',
    timezoneId: 'America/Los_Angeles',
    viewport: options.viewport,
  })

  try {
    const page = await context.newPage()
    const consoleErrors: string[] = []
    const unhandledIpc: string[] = []
    const blockedUrls: string[] = []

    page.on('console', message => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })
    page.on('pageerror', error => {
      consoleErrors.push(error.message)
    })

    await page.clock.setFixedTime(new Date(MOCK_NOW_ISO))
    await installMockTauriBridge(page, fixtures, avatarPngBytes)
    await installNetworkMocks(page, options.baseUrl, fixtures, avatarSvgs, blockedUrls)

    await page.goto(`${options.baseUrl}${options.route}`, { waitUntil: 'networkidle' })
    await seedDexieNotifications(page, fixtures)
    await waitForReadyState(page, options.route, fixtures, blockedUrls, consoleErrors)

    if (options.setup) {
      await options.setup(page)
    }

    await page.evaluate(async () => {
      await document.fonts.ready
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    })

    const recordedUnhandled = await page.evaluate(
      () => (window as unknown as { __UNHANDLED_IPC__?: string[] }).__UNHANDLED_IPC__ ?? [],
    )
    unhandledIpc.push(...recordedUnhandled)

    if (unhandledIpc.length) {
      throw new Error(`Unhandled Tauri IPC commands during capture: ${[...new Set(unhandledIpc)].join(', ')}`)
    }
    if (blockedUrls.length) {
      throw new Error(`Blocked unexpected external URLs during capture: ${[...new Set(blockedUrls)].join(', ')}`)
    }
    if (consoleErrors.length) {
      throw new Error(`Console errors during capture:\n${consoleErrors.join('\n')}`)
    }

    let anchor: { x: number; y: number } | undefined
    if (options.anchorSelector) {
      const box = await page.locator(options.anchorSelector).first().boundingBox()
      if (!box) {
        throw new Error(`Could not locate split anchor element: ${options.anchorSelector}`)
      }
      anchor = {
        x: (box.x + box.width / 2) * deviceScaleFactor,
        y: (box.y + box.height / 2) * deviceScaleFactor,
      }
    }

    return {
      anchor,
      deviceScaleFactor,
      png: Buffer.from(await page.screenshot({ animations: 'disabled', type: 'png' })),
    }
  } finally {
    await context.close()
  }
}

async function fetchDicebearAvatarSvgs(avatarSeeds: Record<string, string>) {
  const entries = await Promise.all(
    Object.entries(avatarSeeds).map(async ([key, seed]) => {
      const cached = avatarSvgCache.get(seed)
      if (cached) return [key, cached] as const
      const url = `${DICEBEAR_BASE_URL}?seed=${encodeURIComponent(seed)}`
      const response = await fetch(url)
      if (!response.ok) {
        throw new Error(`Could not fetch DiceBear avatar (${response.status}): ${url}`)
      }
      const svg = await response.text()
      avatarSvgCache.set(seed, svg)
      return [key, svg] as const
    }),
  )
  return Object.fromEntries(entries)
}

const TELEGRAM_PREVIEW_SVGS: Record<string, string> = {
  'img-bench-1': `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160">
    <rect width="160" height="160" fill="#09131b"/>
    <g stroke="#1b3242" stroke-width="1">
      <line x1="16" y1="32" x2="144" y2="32"/>
      <line x1="16" y1="64" x2="144" y2="64"/>
      <line x1="16" y1="96" x2="144" y2="96"/>
      <line x1="16" y1="128" x2="144" y2="128"/>
    </g>
    <polyline fill="none" stroke="#38bdf8" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" points="16,120 42,102 68,88 94,68 120,54 144,44"/>
    <polyline fill="none" stroke="#bdfe01" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" points="16,116 42,92 68,72 94,52 120,38 144,30"/>
  </svg>`,
  'img-bench-2': `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160">
    <rect width="160" height="160" fill="#09131b"/>
    <g stroke="#1b3242" stroke-width="1">
      <line x1="16" y1="32" x2="144" y2="32"/>
      <line x1="16" y1="64" x2="144" y2="64"/>
      <line x1="16" y1="96" x2="144" y2="96"/>
      <line x1="16" y1="128" x2="144" y2="128"/>
    </g>
    <path d="M16,38 Q48,46 72,84 T144,122" fill="none" stroke="#f472b6" stroke-width="3.5" stroke-linecap="round"/>
    <path d="M16,44 Q48,54 72,92 T144,128" fill="none" stroke="#22d3ee" stroke-width="3" stroke-linecap="round" stroke-dasharray="6 4"/>
  </svg>`,
}

async function buildAvatarPngMap(avatars: Record<string, string>) {
  const avatarEntries = await Promise.all(
    Object.entries(avatars).map(async ([key, svg]) => {
      const buffer = await sharp(Buffer.from(svg)).resize(96, 96).png().toBuffer()
      return [key, [...buffer]] as const
    }),
  )
  const previewEntries = await Promise.all(
    Object.entries(TELEGRAM_PREVIEW_SVGS).map(async ([key, svg]) => {
      const buffer = await sharp(Buffer.from(svg)).resize(160, 160).png().toBuffer()
      return [`preview:${key}`, [...buffer]] as const
    }),
  )
  return Object.fromEntries([...avatarEntries, ...previewEntries])
}

async function installMockTauriBridge(
  page: Page,
  fixtures: MockFixtures,
  avatarPngBytes: Record<string, readonly number[]>,
) {
  await page.addInitScript(
    ({ avatarBytes, mock }) => {
      const storeData = new Map<string, unknown>(Object.entries(mock.store))
      const unhandled: string[] = []
      const callbacks = new Map<number, (payload: unknown) => void>()
      let nextCallbackId = 1

      ;(window as unknown as Record<string, unknown>).__UNHANDLED_IPC__ = unhandled
      ;(window as unknown as Record<string, unknown>).__CLOCKALONG_MOCK_TELEGRAM__ = true
      ;(window as unknown as Record<string, unknown>).isTauri = true
      ;(window as unknown as Record<string, unknown>).__TAURI_EVENT_PLUGIN_INTERNALS__ = {
        unregisterListener() {},
      }
      ;(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
        convertFileSrc(filePath: string) {
          return filePath
        },
        async invoke(cmd: string, args: Record<string, unknown> = {}) {
          switch (cmd) {
            case 'app_get_initialization_state':
              return { appInitializing: false }
            case 'app_read_log_file':
              return ''
            case 'app_clear_log_file':
              return null
            case 'clockalong_auth_get_state':
              return {
                clockifyAuthenticated: true,
                githubAuthenticated: true,
                linearAuthenticated: true,
                telegramAuthenticated: true,
              }
            case 'clockalong_auth_get_clockify_credential':
              return { apiKey: 'mock-clockify-key' }
            case 'clockalong_auth_get_linear_credential':
              return { accessToken: 'mock-linear-token' }
            case 'clockalong_auth_get_github_credential':
              return { accessToken: 'mock-github-token' }
            case 'clockalong_auth_get_telegram_credential':
              return { apiHash: null, apiId: null, session: 'mock-session' }
            case 'telegram_group_read':
              return mock.telegram.group
            case 'telegram_image_cache_scope':
              return 'mock-image-token'
            case 'telegram_image_cache_read': {
              const key = String(args.key ?? '')
              const avatarMatch = /^avatar:[^:]+:[^:]+:([^:]+):/.exec(key)
              const previewMatch = /^notification-preview:[^:]+:(.+)$/.exec(key)
              const lookup = avatarMatch ? avatarMatch[1] : previewMatch ? `preview:${previewMatch[1]}` : undefined
              const bytes = lookup ? avatarBytes[lookup] : undefined
              if (!bytes) throw new Error(`Missing mock cached image: ${key}`)
              return bytes
            }
            case 'clockalong_mcp_get_state':
              return mock.mcp
            case 'clockalong_mcp_publish_snapshot':
              return null
            case 'paseo_detect':
              return mock.paseo.status
            case 'paseo_projects':
              return mock.paseo.projects
            case 'paseo_providers':
              return mock.paseo.providers
            case 'paseo_models':
              return mock.paseo.modelsByProvider[String(args.provider ?? '')] ?? []
            case 'plugin:store|load':
            case 'plugin:store|get_store':
              return 1
            case 'plugin:store|get': {
              const key = String(args.key ?? '')
              return storeData.has(key) ? [storeData.get(key), true] : [null, false]
            }
            case 'plugin:store|set':
              storeData.set(String(args.key ?? ''), args.value)
              return null
            case 'plugin:store|delete':
              return storeData.delete(String(args.key ?? ''))
            case 'plugin:store|has':
              return storeData.has(String(args.key ?? ''))
            case 'plugin:store|entries':
              return [...storeData.entries()]
            case 'plugin:store|keys':
              return [...storeData.keys()]
            case 'plugin:store|values':
              return [...storeData.values()]
            case 'plugin:store|length':
              return storeData.size
            case 'plugin:store|clear':
              storeData.clear()
              return null
            case 'plugin:store|save':
              return null
            case 'plugin:event|listen':
              return 1
            case 'plugin:event|unlisten':
            case 'plugin:window|show':
            case 'plugin:window|set_theme':
            case 'plugin:log|log':
            case 'plugin:updater|check':
            case 'plugin:image|from_bytes':
            case 'plugin:tray|new':
            case 'plugin:tray|get_by_id':
            case 'plugin:tray|set_title':
            case 'plugin:tray|set_tooltip':
            case 'plugin:tray|set_menu':
            case 'plugin:tray|set_icon':
            case 'plugin:tray|set_visible':
            case 'plugin:menu|new':
            case 'plugin:resources|close':
              return null
            default:
              unhandled.push(cmd)
              return null
          }
        },
        metadata: {
          currentWebview: { label: 'main', windowLabel: 'main' },
          currentWindow: { label: 'main' },
        },
        transformCallback(callback: (payload: unknown) => void) {
          const id = nextCallbackId++
          callbacks.set(id, callback)
          return id
        },
        unregisterCallback(id: number) {
          callbacks.delete(id)
        },
      }
    },
    { avatarBytes: avatarPngBytes, mock: fixtures },
  )
}

async function installNetworkMocks(
  page: Page,
  baseUrl: string,
  fixtures: MockFixtures,
  avatarSvgs: Record<string, string>,
  blockedUrls: string[],
) {
  const localOrigin = new URL(baseUrl).origin
  const corsHeaders = {
    'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'access-control-allow-origin': '*',
  }

  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())

    if (url.origin === localOrigin || url.protocol === 'data:' || url.protocol === 'blob:') {
      await route.continue()
      return
    }

    if (request.method() === 'OPTIONS') {
      await route.fulfill({ headers: corsHeaders, status: 204 })
      return
    }

    if (url.hostname === 'avatars.mock.test') {
      const name = url.pathname.replace(/^\/|\.svg$/g, '')
      const svg = avatarSvgs[name]
      if (svg) {
        await route.fulfill({
          body: svg,
          contentType: 'image/svg+xml',
          headers: corsHeaders,
          status: 200,
        })
        return
      }
    }

    if (url.hostname === 'api.clockify.me') {
      if (url.pathname === '/api/v1/user') {
        await route.fulfill({ headers: corsHeaders, json: fixtures.clockify.user, status: 200 })
        return
      }
      if (url.pathname === '/api/v1/workspaces') {
        await route.fulfill({ headers: corsHeaders, json: fixtures.clockify.workspaces, status: 200 })
        return
      }
      if (url.pathname.endsWith('/projects')) {
        await route.fulfill({ headers: corsHeaders, json: fixtures.clockify.projects, status: 200 })
        return
      }
      if (url.pathname.includes('/time-entries')) {
        const body =
          url.searchParams.get('in-progress') === 'true'
            ? fixtures.clockify.runningEntry
              ? [fixtures.clockify.runningEntry]
              : []
            : fixtures.clockify.entries
        await route.fulfill({
          headers: { ...corsHeaders, 'last-page': 'true' },
          json: body,
          status: 200,
        })
        return
      }
      if (url.pathname.includes('/invoices')) {
        await route.fulfill({ headers: corsHeaders, json: [], status: 200 })
        return
      }
    }

    if (url.hostname === 'reports.api.clockify.me') {
      if (url.pathname.endsWith('/reports/detailed')) {
        await route.fulfill({ headers: corsHeaders, json: { timeentries: [] }, status: 200 })
        return
      }
      const payload = request.postDataJSON() as { dateRangeType?: string } | null
      const report = fixtures.clockify.reports[payload?.dateRangeType ?? 'TODAY'] ?? fixtures.clockify.reports.TODAY
      await route.fulfill({ headers: corsHeaders, json: report, status: 200 })
      return
    }

    if (url.hostname === 'api.linear.app') {
      await route.fulfill({
        headers: corsHeaders,
        json: {
          data: {
            viewer: {
              assignedIssues: {
                nodes: fixtures.linear.assignedIssues,
                pageInfo: { endCursor: null, hasNextPage: false },
              },
              id: fixtures.linear.viewerId,
            },
          },
        },
        status: 200,
      })
      return
    }

    if (url.hostname === 'api.github.com') {
      if (url.pathname === '/user') {
        await route.fulfill({ headers: corsHeaders, json: fixtures.github.viewer, status: 200 })
        return
      }
      if (url.pathname === '/user/repos') {
        await route.fulfill({ headers: corsHeaders, json: fixtures.github.repositories, status: 200 })
        return
      }
      const pullsMatch = /^\/repos\/([^/]+\/[^/]+)\/pulls$/.exec(url.pathname)
      if (pullsMatch) {
        await route.fulfill({
          headers: corsHeaders,
          json: fixtures.github.pullsByRepo[pullsMatch[1]] ?? [],
          status: 200,
        })
        return
      }
      if (url.pathname === '/issues') {
        await route.fulfill({ headers: corsHeaders, json: fixtures.github.mentionedIssues, status: 200 })
        return
      }
      if (url.pathname.endsWith('/labels')) {
        await route.fulfill({ headers: corsHeaders, json: fixtures.github.labels, status: 200 })
        return
      }
    }

    blockedUrls.push(`${request.method()} ${request.url()}`)
    await route.abort('blockedbyclient')
  })
}

async function seedDexieNotifications(page: Page, fixtures: MockFixtures) {
  if (!fixtures.telegram.notifications.length) return

  await page.evaluate(async rows => {
    const req = indexedDB.open('clockalong')
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const tx = database.transaction('telegramNotifications', 'readwrite')
    const store = tx.objectStore('telegramNotifications')
    for (const row of rows) store.put(row)
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    database.close()
  }, fixtures.telegram.notifications)

  await page.reload({ waitUntil: 'networkidle' })
}

async function waitForReadyState(
  page: Page,
  route: string,
  fixtures: MockFixtures,
  blockedUrls: string[],
  consoleErrors: string[],
) {
  if (route.includes('/dashboard')) {
    await page.getByRole('heading', { name: 'Clockify' }).waitFor({ state: 'visible' })
    await page.getByRole('heading', { name: 'GitHub' }).waitFor({ state: 'visible' })
    await page.getByRole('heading', { name: 'Linear' }).waitFor({ state: 'visible' })
    await page.getByText('PR#412', { exact: true }).waitFor({ state: 'visible' })
    await page.getByText('RDEV-204', { exact: true }).waitFor({ state: 'visible' })
    if (fixtures.telegram.notifications.length) {
      await page.locator('aside[aria-label="Telegram notifications"] article').first().waitFor({ state: 'visible' })
    }
  } else if (route.includes('/settings')) {
    await page.getByRole('heading', { name: 'Settings' }).waitFor({ state: 'visible' })
    await page.getByRole('heading', { exact: true, name: 'Linear' }).waitFor({ state: 'visible' })
  }

  try {
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('.loading-spinner')].every(
          el => !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
        ),
      null,
      { timeout: 10_000 },
    )
  } catch (error) {
    const details = await page.evaluate(() => {
      const spinners = [...document.querySelectorAll('.loading-spinner')]
        .filter(el => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }))
        .map(el => ({
          section: el.closest('section')?.querySelector('h2')?.textContent?.trim() ?? null,
          text: el.parentElement?.textContent?.trim()?.slice(0, 120) ?? null,
        }))
      const unhandled = (window as unknown as { __UNHANDLED_IPC__?: string[] }).__UNHANDLED_IPC__ ?? []
      return { spinners, unhandled }
    })
    const summary = [
      `Spinners: ${JSON.stringify(details.spinners)}`,
      `Unhandled IPC: ${JSON.stringify([...new Set(details.unhandled)])}`,
      `Blocked URLs: ${JSON.stringify([...new Set(blockedUrls)])}`,
      `Console errors: ${JSON.stringify(consoleErrors)}`,
    ].join('\n')
    if (error instanceof Error) {
      error.message = `${error.message}\n${summary}`
    }
    throw error
  }
}

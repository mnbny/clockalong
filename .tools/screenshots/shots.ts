import type { ThemeOption } from '../../src/services/storage/config'
import type { ScreenshotFixtureOverrides } from './fixtures'
import type { Page } from 'playwright'

export type DiagonalSplitSpec = {
  /** Element whose exact center the diagonal line passes through (defaults to frame center). */
  anchorSelector?: string
  left: ThemeOption
  right: ThemeOption
  seamColor?: string
  seamWidth?: number
  /** Total horizontal slant in logical pixels from top edge to bottom edge (positive tilts top-right to bottom-left). */
  slantPx?: number
}

export type ScreenshotSpec = {
  description: string
  deviceScaleFactor?: number
  fixtureOverrides?: ScreenshotFixtureOverrides
  id: string
  /** Relative path from repository root when --out-dir is not provided. */
  output: string
  outputWidth: number
  route: string
  setup?: (page: Page) => Promise<void>
  split?: DiagonalSplitSpec
  theme?: ThemeOption
  viewport: { height: number; width: number }
}

const lofiLight: ThemeOption = { appearance: 'light', theme: 'lofi' }
const abyssDark: ThemeOption = { appearance: 'dark', theme: 'abyss' }

const FEATURE_VIEWPORT = { height: 960, width: 1200 }
const GITHUB_VIEWPORT = { height: 1080, width: 1200 }
const QUICK_TIMERS_VIEWPORT = { height: 730, width: 1200 }
const CLOCKIFY_VIEWPORT = { height: 720, width: 1200 }
const TELEGRAM_VIEWPORT = { height: 780, width: 1200 }
const PASEO_VIEWPORT = { height: 896, width: 1200 }
const PASEO_DETAIL_VIEWPORT = { height: 1016, width: 1200 }
const FEATURE_OUTPUT_WIDTH = 1200

async function scrollSectionIntoView(page: Page, headingText: string, offsetPx = 14) {
  await page.evaluate(
    ({ heading, offset }) => {
      const scroller = document.querySelector('main > div.overflow-y-auto')
      const headingEl = [...document.querySelectorAll('h2')].find(el => el.textContent?.trim() === heading)
      const section = headingEl?.closest('section')
      if (!scroller || !section) {
        throw new Error(`Could not locate section "${heading}"`)
      }
      const scrollerRect = scroller.getBoundingClientRect()
      const sectionRect = section.getBoundingClientRect()
      scroller.scrollTop += sectionRect.top - scrollerRect.top - offset
    },
    { heading: headingText, offset: offsetPx },
  )
}

async function pinActiveSurface(page: Page) {
  await page.addStyleTag({
    content:
      '.tracking-active-surface { background-color: color-mix(in oklab, var(--color-accent) 35%, transparent); }',
  })
}

async function openReviewTriggerEditor(page: Page, firstField?: string) {
  await page.addStyleTag({ content: '.modal, .modal-box { transition: none !important; }' })
  await scrollSectionIntoView(page, 'Paseo')
  await page.getByRole('button', { name: 'Edit Review eval-harness PRs' }).click()
  await page.getByRole('heading', { name: 'Edit trigger' }).waitFor({ state: 'visible' })
  await page.getByLabel('Capture focus', { exact: true }).waitFor({ state: 'visible' })
  await page.getByLabel('Paseo model').locator('option[value="claude-opus-4-6"]').waitFor({ state: 'attached' })
  if (firstField) {
    await page
      .locator('dialog[open] legend')
      .filter({ hasText: firstField })
      .first()
      .evaluate(legend => {
        const modalBox = legend.closest('.modal-box')!
        modalBox.scrollTop += legend.getBoundingClientRect().top - modalBox.getBoundingClientRect().top - 16
      })
  }
}

export const screenshotSpecs: ScreenshotSpec[] = [
  {
    description: 'Main README hero dashboard split diagonally between Lofi (light) and Abyss (dark).',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      includeCollapsibleEntries: true,
      includeOverlappingEntries: true,
      runningEntry: true,
      showTelegramNotifications: true,
    },
    id: 'hero',
    output: '.github/assets/readme/hero.jpg',
    outputWidth: 1600,
    route: '/#/dashboard',
    split: {
      anchorSelector: 'h1 svg',
      left: lofiLight,
      right: abyssDark,
      seamColor: 'rgba(148, 163, 184, 0.7)',
      seamWidth: 3,
      slantPx: 220,
    },
    // Dashboard centers naturally inside max-w-6xl (1152px), giving symmetrical 364px left/right margins
    // and a clean ~36px overlay of the Telegram cards onto the right edge of the Clockify card.
    viewport: { height: 1210, width: 1880 },
  },
  {
    description: 'Linear widget scrolled into view with assigned issues and an active timer.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      expandedLinearIssues: true,
      runningEntry: true,
      showTelegramNotifications: false,
    },
    id: 'linear-issues',
    output: '.github/assets/readme/linear-issues.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/dashboard',
    setup: async page => {
      await scrollSectionIntoView(page, 'Linear')
    },
    theme: abyssDark,
    viewport: FEATURE_VIEWPORT,
  },
  {
    description: 'Linear right-click Add Time dialog for logging completed time.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      expandedLinearIssues: true,
      runningEntry: true,
      showTelegramNotifications: false,
    },
    id: 'linear-add-time',
    output: '.github/assets/readme/linear-add-time.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/dashboard',
    setup: async page => {
      await scrollSectionIntoView(page, 'Linear')
      await page.locator('[data-time-tracking-action="RDEV-198"]').click({ button: 'right' })
      const durationInput = page.getByLabel('Clockify entry duration in minutes')
      await durationInput.waitFor({ state: 'visible' })
      await durationInput.fill('45')
    },
    theme: abyssDark,
    viewport: FEATURE_VIEWPORT,
  },
  {
    description: 'Linear settings section showing sync interval, dashboard sort, and Clockify template.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      showTelegramNotifications: false,
    },
    id: 'linear-settings',
    output: '.github/assets/readme/linear-settings.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/settings',
    setup: async page => {
      await scrollSectionIntoView(page, 'Linear')
    },
    theme: abyssDark,
    viewport: FEATURE_VIEWPORT,
  },
  {
    description: 'GitHub widget scrolled into view with pull requests across active repositories and an active timer.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      expandedGithubPullRequests: true,
      runningEntry: true,
      runningTarget: 'github',
      showTelegramNotifications: false,
    },
    id: 'github-prs',
    output: '.github/assets/readme/github-prs.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/dashboard',
    setup: async page => {
      await scrollSectionIntoView(page, 'GitHub')
    },
    theme: abyssDark,
    viewport: GITHUB_VIEWPORT,
  },
  {
    description: 'GitHub Filter by author dialog opened over the pull request list.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      expandedGithubPullRequests: true,
      runningEntry: true,
      runningTarget: 'github',
      showTelegramNotifications: false,
    },
    id: 'github-authors',
    output: '.github/assets/readme/github-authors.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/dashboard',
    setup: async page => {
      await scrollSectionIntoView(page, 'GitHub')
      await page.getByRole('button', { name: 'Filter GitHub work items by author' }).click()
      await page.getByRole('heading', { name: 'Filter by author' }).waitFor({ state: 'visible' })
    },
    theme: abyssDark,
    viewport: GITHUB_VIEWPORT,
  },
  {
    description: 'GitHub Filter by label dialog opened over the pull request list.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      expandedGithubPullRequests: true,
      runningEntry: true,
      runningTarget: 'github',
      showTelegramNotifications: false,
    },
    id: 'github-labels',
    output: '.github/assets/readme/github-labels.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/dashboard',
    setup: async page => {
      await scrollSectionIntoView(page, 'GitHub')
      await page.getByRole('button', { name: 'Filter GitHub work items by label' }).click()
      await page.getByRole('heading', { name: 'Filter by label' }).waitFor({ state: 'visible' })
      await page.getByLabel('Show GitHub work items with label benchmarks').waitFor({ state: 'visible' })
    },
    theme: abyssDark,
    viewport: GITHUB_VIEWPORT,
  },
  {
    description: 'GitHub settings section showing active repositories, sync interval, and PR description template.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      expandedGithubPullRequests: true,
      showTelegramNotifications: false,
    },
    id: 'github-settings',
    output: '.github/assets/readme/github-settings.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/settings',
    setup: async page => {
      await scrollSectionIntoView(page, 'GitHub')
    },
    theme: abyssDark,
    viewport: GITHUB_VIEWPORT,
  },
  {
    description: 'Quick Timers grid with 15 reusable presets and an active Quick Timer running in Clockify.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      expandedQuickTimers: true,
      runningEntry: true,
      runningTarget: 'quick-timer',
      showTelegramNotifications: false,
    },
    id: 'quick-timers-grid',
    output: '.github/assets/readme/quick-timers-grid.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/dashboard',
    setup: pinActiveSurface,
    theme: abyssDark,
    viewport: QUICK_TIMERS_VIEWPORT,
  },
  {
    description: 'Quick Timer start dialog for a multi-variable preset pre-filled with remembered values.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      expandedQuickTimers: true,
      runningEntry: true,
      runningTarget: 'quick-timer',
      showTelegramNotifications: false,
    },
    id: 'quick-timers-start',
    output: '.github/assets/readme/quick-timers-start.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/dashboard',
    setup: async page => {
      await pinActiveSurface(page)
      await page.getByRole('button', { name: 'Start Eval Sweep Quick Timer' }).click()
      await page.getByRole('heading', { name: 'Eval Sweep' }).waitFor({ state: 'visible' })
    },
    theme: abyssDark,
    viewport: QUICK_TIMERS_VIEWPORT,
  },
  {
    description:
      'Edit Quick Timer dialog showing preset name, multi-variable description template, and SVG icon markup.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      expandedQuickTimers: true,
      runningEntry: true,
      runningTarget: 'quick-timer',
      showTelegramNotifications: false,
    },
    id: 'quick-timers-edit',
    output: '.github/assets/readme/quick-timers-edit.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/dashboard',
    setup: async page => {
      await pinActiveSurface(page)
      await page.getByRole('button', { name: 'Edit Quick Timers' }).click()
      await page.getByRole('button', { name: 'Edit Eval Sweep Quick Timer' }).click()
      await page.getByRole('heading', { name: 'Edit Quick Timer' }).waitFor({ state: 'visible' })
    },
    theme: abyssDark,
    viewport: QUICK_TIMERS_VIEWPORT,
  },
  {
    description: 'Clockify widget with expanded recent entries, project override, Collapse entries, and Fix overlaps.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      includeCollapsibleEntries: true,
      includeOverlappingEntries: true,
      runningEntry: true,
      showTelegramNotifications: false,
      storeOverrides: {
        clockifyOverrideProjectVisibility: true,
      },
    },
    id: 'clockify-entries',
    output: '.github/assets/readme/clockify-entries.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/dashboard',
    setup: async page => {
      await page.getByRole('button', { name: 'Show Clockify entries' }).click()
      await page.getByText('PR review: eval shard fixtures').waitFor({ state: 'visible' })
    },
    theme: abyssDark,
    viewport: CLOCKIFY_VIEWPORT,
  },
  {
    description: 'Clockify settings section showing sync interval, collapse controls, default project, and billable.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      showTelegramNotifications: false,
      storeOverrides: {
        clockifyOverrideProjectVisibility: true,
      },
    },
    id: 'clockify-settings',
    output: '.github/assets/readme/clockify-settings.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/settings',
    setup: async page => {
      await scrollSectionIntoView(page, 'Clockify')
    },
    theme: abyssDark,
    viewport: CLOCKIFY_VIEWPORT,
  },
  {
    description: 'Telegram notification feed showing edited messages, quoted replies, photo albums, and file chips.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      expandedTelegramFeed: true,
      includeCollapsibleEntries: true,
      includeOverlappingEntries: true,
      runningEntry: true,
      showTelegramNotifications: true,
    },
    id: 'telegram-feed',
    output: '.github/assets/readme/telegram-feed.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/dashboard',
    setup: async page => {
      await page.getByText('nccl-rank3-trace.log').waitFor({ state: 'visible' })
    },
    theme: abyssDark,
    viewport: TELEGRAM_VIEWPORT,
  },
  {
    description: 'Telegram settings section showing connected account and linked group.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      expandedTelegramFeed: true,
      showTelegramNotifications: false,
    },
    id: 'telegram-settings',
    output: '.github/assets/readme/telegram-settings.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/settings',
    setup: async page => {
      await scrollSectionIntoView(page, 'Telegram')
    },
    theme: abyssDark,
    viewport: TELEGRAM_VIEWPORT,
  },
  {
    description: 'Paseo settings section showing available daemon connection and configured triggers.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      expandedPaseoTriggers: true,
      expandedTelegramFeed: true,
      showTelegramNotifications: false,
    },
    id: 'paseo-triggers',
    output: '.github/assets/readme/paseo-triggers.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/settings',
    setup: async page => {
      await scrollSectionIntoView(page, 'Paseo')
    },
    theme: abyssDark,
    viewport: PASEO_VIEWPORT,
  },
  {
    description: 'GitHub trigger with allowed commenters, marker, and comment pattern.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      expandedPaseoTriggers: true,
      expandedTelegramFeed: true,
      showTelegramNotifications: false,
    },
    id: 'paseo-editor-matching',
    output: '.github/assets/readme/paseo-editor-matching.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/settings',
    setup: async page => {
      await openReviewTriggerEditor(page, 'Source')
    },
    theme: abyssDark,
    viewport: PASEO_VIEWPORT,
  },
  {
    description:
      'Paseo Edit trigger dialog middle section showing project, provider, model, thinking, permissions, and prompt.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      expandedPaseoTriggers: true,
      expandedTelegramFeed: true,
      showTelegramNotifications: false,
    },
    id: 'paseo-editor-agent',
    output: '.github/assets/readme/paseo-editor-agent.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/settings',
    setup: async page => {
      await openReviewTriggerEditor(page, 'Capture focus')
    },
    theme: abyssDark,
    viewport: PASEO_DETAIL_VIEWPORT,
  },
  {
    description: 'GitHub trigger with a sample PR comment and rendered prompt.',
    deviceScaleFactor: 2,
    fixtureOverrides: {
      expandedPaseoTriggers: true,
      expandedTelegramFeed: true,
      showTelegramNotifications: false,
    },
    id: 'paseo-editor-preview',
    output: '.github/assets/readme/paseo-editor-preview.jpg',
    outputWidth: FEATURE_OUTPUT_WIDTH,
    route: '/#/settings',
    setup: async page => {
      await openReviewTriggerEditor(page)
      await page.getByText('Preview with a sample comment').click()
      await page.getByLabel('Sample PR', { exact: true }).selectOption('helios-ai/eval-harness:pullRequest:412')
      await page.getByLabel('Sample commenter').fill('mpark')
      await page.getByLabel('Sample GitHub comment').fill('@mhenderson <!paseo:pr-review> Focus: tokenizer diffs')
      await page.getByRole('button', { name: 'Test match' }).click()
      await page.getByText('Matched.', { exact: true }).waitFor({ state: 'visible' })
      await page.evaluate(() => {
        const modalBox = document.querySelector('dialog[open] .modal-box')
        if (modalBox) modalBox.scrollTop = modalBox.scrollHeight
      })
    },
    theme: abyssDark,
    viewport: PASEO_DETAIL_VIEWPORT,
  },
]

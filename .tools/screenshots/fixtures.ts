import type {
  GithubSelectedAuthor,
  GithubSelectedLabel,
  GithubSelectedRepository,
  QuickTimerPreset,
  ThemeOption,
} from '../../src/services/storage/config'
import type { TelegramNotification } from '../../src/services/telegram/notification-store'

export const MOCK_NOW_ISO = '2026-04-15T17:16:36.000Z'
export const MOCK_NOW_MS = Date.parse(MOCK_NOW_ISO)

export const MOCK_HOURLY_RATE_CENTS = 17500

export const MOCK_TELEGRAM_ACCOUNT_ID = '1000'
export const MOCK_TELEGRAM_GROUP = {
  accessHash: '1',
  accountId: MOCK_TELEGRAM_ACCOUNT_ID,
  hasTopics: true,
  id: '-1001234567890',
  kind: 'supergroup' as const,
  title: 'Helios Research DevEx',
  username: 'helios_rdev',
}
export const MOCK_TELEGRAM_SCOPE = `${MOCK_TELEGRAM_ACCOUNT_ID}:${MOCK_TELEGRAM_GROUP.kind}:${MOCK_TELEGRAM_GROUP.id}`

export const DICEBEAR_AVATAR_SEEDS: Record<string, string> = {
  kchen: 'kchen',
  ktakahashi: 'ktakahashi',
  mhenderson: 'mhenderson',
  mpark: 'mpark',
  nreed: 'nreed',
  rcooper: 'rcooper',
  wzhang: 'wzhang',
}

export type ScreenshotFixtureOverrides = {
  expandedGithubPullRequests?: boolean
  expandedLinearIssues?: boolean
  expandedPaseoTriggers?: boolean
  expandedQuickTimers?: boolean
  expandedTelegramFeed?: boolean
  includeCollapsibleEntries?: boolean
  includeOverlappingEntries?: boolean
  runningEntry?: boolean
  runningTarget?: 'github' | 'linear' | 'quick-timer'
  showTelegramNotifications?: boolean
  storeOverrides?: Record<string, unknown>
}

export type MockFixtures = ReturnType<typeof createMockFixtures>

const quickTimerIcons = {
  activity:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12h4l3 8l4 -16l3 8h4"/></svg>',
  book: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 19a9 9 0 0 1 9 0a9 9 0 0 1 9 0"/><path d="M3 6a9 9 0 0 1 9 0a9 9 0 0 1 9 0"/><path d="M3 6l0 13"/><path d="M12 6l0 13"/><path d="M21 6l0 13"/></svg>',
  checklist:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9.615 20h-2.615a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2h8a2 2 0 0 1 2 2v8"/><path d="M14 19l2 2l4 -4"/><path d="M9 8h4"/><path d="M9 12h2"/></svg>',
  code: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 8l-4 4l4 4"/><path d="M17 8l4 4l-4 4"/><path d="M14 4l-4 16"/></svg>',
  cpu: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5m0 1a1 1 0 0 1 1 -1h12a1 1 0 0 1 1 1v12a1 1 0 0 1 -1 1h-12a1 1 0 0 1 -1 -1z"/><path d="M9 9h6v6h-6z"/><path d="M3 10h2"/><path d="M3 14h2"/><path d="M10 3v2"/><path d="M14 3v2"/><path d="M21 10h-2"/><path d="M21 14h-2"/><path d="M14 21v-2"/><path d="M10 21v-2"/></svg>',
  database:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 6m-8 0a8 3 0 1 0 16 0a8 3 0 1 0 -16 0"/><path d="M4 6v6a8 3 0 0 0 16 0v-6"/><path d="M4 12v6a8 3 0 0 0 16 0v-6"/></svg>',
  fileText:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21h-10a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2h7l5 5v11a2 2 0 0 1 -2 2z"/><path d="M9 9l1 0"/><path d="M9 13l6 0"/><path d="M9 17l6 0"/></svg>',
  flame:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 12c2 -2.96 0 -7 -1 -8c0 3.038 -1.773 4.741 -3 6c-1.226 1.26 -2 3.24 -2 5a6 6 0 1 0 12 0c0 -1.532 -1.056 -3.94 -2 -5c-1.786 3 -2.791 3 -4 2z"/></svg>',
  flask:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 3l6 0"/><path d="M10 9l4 0"/><path d="M10 3v6l-4 11a.7 .7 0 0 0 .5 1h11a.7 .7 0 0 0 .5 -1l-4 -11v-6"/></svg>',
  gitPull:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M6 6m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M18 18m-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0"/><path d="M6 8l0 8"/><path d="M11 6h5a2 2 0 0 1 2 2v8"/><path d="M14 9l-3 -3l3 -3"/></svg>',
  messages:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 14l-3 -3h-7a1 1 0 0 1 -1 -1v-6a1 1 0 0 1 1 -1h9a1 1 0 0 1 1 1v10"/><path d="M14 15v2a1 1 0 0 1 -1 1h-7l-3 3v-10a1 1 0 0 1 1 -1h2"/></svg>',
  phone:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h4l2 5l-2.5 1.5a11 11 0 0 0 5 5l1.5 -2.5l5 2v4a2 2 0 0 1 -2 2a16 16 0 0 1 -15 -15a2 2 0 0 1 2 -2"/></svg>',
  table:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14z"/><path d="M3 10h18"/><path d="M10 3v18"/></svg>',
  tool: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 10h3v-3l-3.5 -3.5a6 6 0 0 1 8 8l6 6a2 2 0 0 1 -3 3l-6 -6a6 6 0 0 1 -8 -8l3.5 3.5"/></svg>',
  users:
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 7m-4 0a4 4 0 1 0 8 0a4 4 0 1 0 -8 0"/><path d="M3 21v-2a4 4 0 0 1 4 -4h4a4 4 0 0 1 4 4v2"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/><path d="M21 21v-2a4 4 0 0 0 -3 -3.85"/></svg>',
}

function earnedCents(seconds: number) {
  return Math.round((seconds / 3600) * MOCK_HOURLY_RATE_CENTS)
}

export function createMockFixtures(theme: ThemeOption, overrides: ScreenshotFixtureOverrides = {}) {
  const running = overrides.runningEntry ?? true
  const showTelegram = overrides.showTelegramNotifications ?? true

  const repositories: GithubSelectedRepository[] = [
    {
      fullName: 'helios-ai/eval-harness',
      id: 101,
      name: 'eval-harness',
      owner: 'helios-ai',
      private: false,
      url: 'https://github.com/helios-ai/eval-harness',
    },
    {
      fullName: 'helios-ai/train-cli',
      id: 102,
      name: 'train-cli',
      owner: 'helios-ai',
      private: false,
      url: 'https://github.com/helios-ai/train-cli',
    },
    ...(overrides.expandedGithubPullRequests
      ? [
          {
            fullName: 'helios-ai/cluster-ops',
            id: 103,
            name: 'cluster-ops',
            owner: 'helios-ai',
            private: true,
            url: 'https://github.com/helios-ai/cluster-ops',
          },
          {
            fullName: 'helios-ai/token-bench',
            id: 104,
            name: 'token-bench',
            owner: 'helios-ai',
            private: false,
            url: 'https://github.com/helios-ai/token-bench',
          },
        ]
      : []),
  ]

  const selectedAuthors: GithubSelectedAuthor[] = overrides.expandedGithubPullRequests
    ? [
        { avatarUrl: 'https://avatars.mock.test/rcooper.svg', username: 'rcooper' },
        { avatarUrl: 'https://avatars.mock.test/wzhang.svg', username: 'wzhang' },
      ]
    : [{ avatarUrl: 'https://avatars.mock.test/wzhang.svg', username: 'wzhang' }]
  const selectedLabels: GithubSelectedLabel[] = overrides.expandedGithubPullRequests
    ? [
        { color: '0ea5e9', name: 'devex' },
        { color: '22c55e', name: 'evals' },
      ]
    : [{ color: '0ea5e9', name: 'devex' }]

  const quickTimers: QuickTimerPreset[] = overrides.expandedQuickTimers
    ? [
        {
          descriptionTemplate: 'Cluster triage: {issue} ({pool})',
          icon: quickTimerIcons.cpu,
          id: 'qt-1',
          name: 'Cluster Triage',
        },
        {
          descriptionTemplate: 'Eval sweep: {suite} on {model} ({cluster})',
          icon: quickTimerIcons.flask,
          id: 'qt-2',
          name: 'Eval Sweep',
        },
        {
          descriptionTemplate: 'Research sync: {topic}',
          icon: quickTimerIcons.messages,
          id: 'qt-3',
          name: 'Research Sync',
        },
        {
          descriptionTemplate: 'PR review: {repo}#{pr}',
          icon: quickTimerIcons.gitPull,
          id: 'qt-4',
          name: 'PR Review',
        },
        {
          descriptionTemplate: 'Benchmark run: {model} ({harness})',
          icon: quickTimerIcons.activity,
          id: 'qt-5',
          name: 'Benchmarks',
        },
        {
          descriptionTemplate: 'Checkpoint debug: {run} (step {step})',
          icon: quickTimerIcons.database,
          id: 'qt-6',
          name: 'Checkpoint Debug',
        },
        {
          descriptionTemplate: 'Tokenizer audit: {vocab}',
          icon: quickTimerIcons.code,
          id: 'qt-7',
          name: 'Tokenizer Audit',
        },
        {
          descriptionTemplate: 'GPU profiling: {kernel} on {hardware}',
          icon: quickTimerIcons.flame,
          id: 'qt-8',
          name: 'GPU Profiling',
        },
        {
          descriptionTemplate: 'Dataset curation: {dataset}',
          icon: quickTimerIcons.table,
          id: 'qt-9',
          name: 'Dataset Curation',
        },
        {
          descriptionTemplate: 'Prompt grading: {rubric} ({batch})',
          icon: quickTimerIcons.checklist,
          id: 'qt-10',
          name: 'Prompt Grading',
        },
        {
          descriptionTemplate: 'Incident call: {incident}',
          icon: quickTimerIcons.phone,
          id: 'qt-11',
          name: 'Incident Call',
        },
        {
          descriptionTemplate: 'Infra pairing with {teammate}: {topic}',
          icon: quickTimerIcons.users,
          id: 'qt-12',
          name: 'Infra Pairing',
        },
        {
          descriptionTemplate: 'Paper reading: {paper}',
          icon: quickTimerIcons.book,
          id: 'qt-13',
          name: 'Paper Reading',
        },
        {
          descriptionTemplate: 'CI maintenance: {pipeline}',
          icon: quickTimerIcons.tool,
          id: 'qt-14',
          name: 'CI Maintenance',
        },
        {
          descriptionTemplate: 'DevEx docs: {guide}',
          icon: quickTimerIcons.fileText,
          id: 'qt-15',
          name: 'DevEx Docs',
        },
      ]
    : [
        {
          descriptionTemplate: 'Cluster triage: {issue}',
          icon: quickTimerIcons.cpu,
          id: 'qt-1',
          name: 'Cluster Triage',
        },
        { descriptionTemplate: 'Eval review: {suite}', icon: quickTimerIcons.flask, id: 'qt-2', name: 'Eval Review' },
        {
          descriptionTemplate: 'Research sync: {topic}',
          icon: quickTimerIcons.messages,
          id: 'qt-3',
          name: 'Research Sync',
        },
        { descriptionTemplate: 'PR review: {pr}', icon: quickTimerIcons.gitPull, id: 'qt-4', name: 'PR Review' },
        {
          descriptionTemplate: 'Benchmark run: {model}',
          icon: quickTimerIcons.activity,
          id: 'qt-5',
          name: 'Benchmarks',
        },
      ]

  const rate = { amount: MOCK_HOURLY_RATE_CENTS, currency: 'USD' }

  const runningDescription =
    overrides.runningTarget === 'github'
      ? 'PR#412 - helios-ai/eval-harness: Stream shard-level tokenizer diffs in eval CLI - (feat/tokenizer-diffs -> main) [ref:github:helios-ai/eval-harness:pr:412]'
      : overrides.runningTarget === 'quick-timer'
        ? 'Eval sweep: reasoning-v4-nightly on helios-70b-rc2 (h100-dev-east)'
        : 'RDEV-204: Add hot-reload checkpoint inspector to training dev CLI [ref:linear:helios:RDEV-204]'

  const runningEntry = running
    ? {
        billable: true,
        description: runningDescription,
        hourlyRate: rate,
        id: 'te-running',
        project: { color: '#22c55e', id: 'proj-1', name: 'Research Stack' },
        projectId: 'proj-1',
        timeInterval: { duration: null, end: null, start: '2026-04-15T16:42:18.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      }
    : null

  const completedEntries: Array<Record<string, unknown>> = [
    {
      billable: true,
      description:
        'PR#412 - helios-ai/eval-harness: Stream shard-level tokenizer diffs in eval CLI - (feat/tokenizer-diffs -> main) [ref:github:helios-ai/eval-harness:pr:412]',
      hourlyRate: rate,
      id: 'te-1',
      project: { color: '#22c55e', id: 'proj-1', name: 'Research Stack' },
      projectId: 'proj-1',
      timeInterval: { duration: 'PT1H30M', end: '2026-04-15T16:10:00.000Z', start: '2026-04-15T14:40:00.000Z' },
      userId: 'user-1',
      workspaceId: 'ws-1',
    },
    {
      billable: true,
      description: 'RDEV-204: Add hot-reload checkpoint inspector to training dev CLI [ref:linear:helios:RDEV-204]',
      hourlyRate: rate,
      id: 'te-2',
      project: { color: '#22c55e', id: 'proj-1', name: 'Research Stack' },
      projectId: 'proj-1',
      timeInterval: { duration: 'PT1H15M', end: '2026-04-15T14:25:00.000Z', start: '2026-04-15T13:10:00.000Z' },
      userId: 'user-1',
      workspaceId: 'ws-1',
    },
    {
      billable: true,
      description: 'Research sync: Q2 eval harness latency budget',
      hourlyRate: rate,
      id: 'te-3',
      project: { color: '#22c55e', id: 'proj-1', name: 'Research Stack' },
      projectId: 'proj-1',
      timeInterval: { duration: 'PT45M', end: '2026-04-15T12:45:00.000Z', start: '2026-04-15T12:00:00.000Z' },
      userId: 'user-1',
      workspaceId: 'ws-1',
    },
    {
      billable: true,
      description: 'RDEV-198: Speed up local mock inference server startup for eval tests [ref:linear:helios:RDEV-198]',
      hourlyRate: rate,
      id: 'te-4',
      project: { color: '#22c55e', id: 'proj-1', name: 'Research Stack' },
      projectId: 'proj-1',
      timeInterval: { duration: 'PT2H10M', end: '2026-04-14T22:10:00.000Z', start: '2026-04-14T20:00:00.000Z' },
      userId: 'user-1',
      workspaceId: 'ws-1',
    },
    {
      billable: true,
      description:
        'PR#408 - helios-ai/train-cli: Surface GPU OOM stack traces in local run launcher - (fix/oom-traces -> main) [ref:github:helios-ai/train-cli:pr:408]',
      hourlyRate: rate,
      id: 'te-5',
      project: { color: '#3b82f6', id: 'proj-2', name: 'Cluster Tooling' },
      projectId: 'proj-2',
      timeInterval: { duration: 'PT55M', end: '2026-04-14T18:55:00.000Z', start: '2026-04-14T18:00:00.000Z' },
      userId: 'user-1',
      workspaceId: 'ws-1',
    },
  ]

  if (overrides.includeOverlappingEntries) {
    completedEntries.push({
      billable: true,
      description: 'PR review: eval shard fixtures',
      hourlyRate: rate,
      id: 'te-overlap',
      project: { color: '#22c55e', id: 'proj-1', name: 'Research Stack' },
      projectId: 'proj-1',
      timeInterval: { duration: 'PT20M', end: '2026-04-15T15:10:00.000Z', start: '2026-04-15T14:50:00.000Z' },
      userId: 'user-1',
      workspaceId: 'ws-1',
    })
  }

  if (overrides.includeCollapsibleEntries) {
    for (const [index, [start, end]] of [
      ['2026-04-14T16:00:00.000Z', '2026-04-14T16:03:00.000Z'],
      ['2026-04-14T16:12:00.000Z', '2026-04-14T16:15:00.000Z'],
      ['2026-04-14T16:28:00.000Z', '2026-04-14T16:31:00.000Z'],
    ].entries()) {
      completedEntries.push({
        billable: true,
        description:
          'RDEV-198: Speed up local mock inference server startup for eval tests [ref:linear:helios:RDEV-198]',
        hourlyRate: rate,
        id: `te-short-${index + 1}`,
        project: { color: '#22c55e', id: 'proj-1', name: 'Research Stack' },
        projectId: 'proj-1',
        timeInterval: { duration: 'PT3M', end, start },
        userId: 'user-1',
        workspaceId: 'ws-1',
      })
    }
  }

  if (overrides.expandedGithubPullRequests) {
    completedEntries.push(
      {
        billable: true,
        description:
          'PR#415 - helios-ai/eval-harness: Cache prompt-replay fixtures across distributed eval workers - (feat/replay-cache -> main) [ref:github:helios-ai/eval-harness:pr:415]',
        hourlyRate: rate,
        id: 'te-gh-415',
        project: { color: '#22c55e', id: 'proj-1', name: 'Research Stack' },
        projectId: 'proj-1',
        timeInterval: { duration: 'PT1H15M', end: '2026-04-15T14:00:00.000Z', start: '2026-04-15T12:45:00.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
      {
        billable: true,
        description:
          'PR#187 - helios-ai/cluster-ops: Add H100 preflight NCCL health probe to dev launcher - (feat/nccl-probe -> main) [ref:github:helios-ai/cluster-ops:pr:187]',
        hourlyRate: rate,
        id: 'te-gh-187',
        project: { color: '#3b82f6', id: 'proj-2', name: 'Cluster Tooling' },
        projectId: 'proj-2',
        timeInterval: { duration: 'PT2H20M', end: '2026-04-14T21:20:00.000Z', start: '2026-04-14T19:00:00.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
      {
        billable: true,
        description:
          'PR#94 - helios-ai/token-bench: Compare BPE merge tables across nightly vocab snapshots - (feat/vocab-diffs -> main) [ref:github:helios-ai/token-bench:pr:94]',
        hourlyRate: rate,
        id: 'te-gh-94',
        project: { color: '#a855f7', id: 'proj-3', name: 'Eval Harness' },
        projectId: 'proj-3',
        timeInterval: { duration: 'PT1H40M', end: '2026-04-13T19:40:00.000Z', start: '2026-04-13T18:00:00.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
      {
        billable: true,
        description:
          'PR#409 - helios-ai/eval-harness: Pin deterministic sampling seeds for regression sweeps - (fix/sampling-seeds -> main) [ref:github:helios-ai/eval-harness:pr:409]',
        hourlyRate: rate,
        id: 'te-gh-409',
        project: { color: '#22c55e', id: 'proj-1', name: 'Research Stack' },
        projectId: 'proj-1',
        timeInterval: { duration: 'PT45M', end: '2026-04-12T20:45:00.000Z', start: '2026-04-12T20:00:00.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
      {
        billable: true,
        description:
          'PR#403 - helios-ai/train-cli: Stream per-rank loss metrics to local terminal sparkline - (feat/rank-sparkline -> main) [ref:github:helios-ai/train-cli:pr:403]',
        hourlyRate: rate,
        id: 'te-gh-403',
        project: { color: '#3b82f6', id: 'proj-2', name: 'Cluster Tooling' },
        projectId: 'proj-2',
        timeInterval: { duration: 'PT3H10M', end: '2026-04-11T22:10:00.000Z', start: '2026-04-11T19:00:00.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
    )
  }

  if (overrides.expandedLinearIssues) {
    completedEntries.push(
      {
        billable: true,
        description:
          'RDEV-209: Stream tokenizer parity diffs during distributed eval runs [ref:linear:helios:RDEV-209]',
        hourlyRate: rate,
        id: 'te-lin-209',
        project: { color: '#22c55e', id: 'proj-1', name: 'Research Stack' },
        projectId: 'proj-1',
        timeInterval: { duration: 'PT1H45M', end: '2026-04-15T14:15:00.000Z', start: '2026-04-15T12:30:00.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
      {
        billable: true,
        description: 'RDEV-201: Cache KV-prefix warmup fixtures across CI GPU runners [ref:linear:helios:RDEV-201]',
        hourlyRate: rate,
        id: 'te-lin-201',
        project: { color: '#22c55e', id: 'proj-1', name: 'Research Stack' },
        projectId: 'proj-1',
        timeInterval: { duration: 'PT3H20M', end: '2026-04-14T19:20:00.000Z', start: '2026-04-14T16:00:00.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
      {
        billable: true,
        description: 'RDEV-194: Emit structured CUDA OOM snapshots from job launcher [ref:linear:helios:RDEV-194]',
        hourlyRate: rate,
        id: 'te-lin-194',
        project: { color: '#3b82f6', id: 'proj-2', name: 'Cluster Tooling' },
        projectId: 'proj-2',
        timeInterval: { duration: 'PT2H40M', end: '2026-04-13T21:40:00.000Z', start: '2026-04-13T19:00:00.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
      {
        billable: true,
        description:
          'RDEV-206: Migrate dataset manifest validator to streaming parquet reader [ref:linear:helios:RDEV-206]',
        hourlyRate: rate,
        id: 'te-lin-206',
        project: { color: '#22c55e', id: 'proj-1', name: 'Research Stack' },
        projectId: 'proj-1',
        timeInterval: { duration: 'PT1H15M', end: '2026-04-12T18:15:00.000Z', start: '2026-04-12T17:00:00.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
      {
        billable: true,
        description:
          'RDEV-189: Add deterministic seed lockfile check to nightly eval sweeps [ref:linear:helios:RDEV-189]',
        hourlyRate: rate,
        id: 'te-lin-189',
        project: { color: '#a855f7', id: 'proj-3', name: 'Eval Harness' },
        projectId: 'proj-3',
        timeInterval: { duration: 'PT4H5M', end: '2026-04-11T21:05:00.000Z', start: '2026-04-11T17:00:00.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
    )
  }

  const todaySeconds = 4 * 3600 + 14 * 60 + 18
  const weekSeconds = 32 * 3600 + 24 * 60 + 18
  const monthSeconds = 141 * 3600 + 18 * 60 + 18

  const telegramGroup = overrides.expandedTelegramFeed
    ? { ...MOCK_TELEGRAM_GROUP, id: '2481903412' }
    : MOCK_TELEGRAM_GROUP
  const telegramScope = `${MOCK_TELEGRAM_ACCOUNT_ID}:${telegramGroup.kind}:${telegramGroup.id}`

  const notifications: TelegramNotification[] = showTelegram
    ? [
        {
          clearedAt: 0,
          collectedAt: MOCK_NOW_MS - 3 * 60_000,
          deleted: false,
          id: 502,
          message: {
            attachment: null,
            date: Math.floor((MOCK_NOW_MS - 3 * 60_000) / 1000),
            ...(overrides.expandedTelegramFeed ? { editDate: Math.floor((MOCK_NOW_MS - 2 * 60_000) / 1000) } : {}),
            entities: [],
            id: 502,
            mentioned: false,
            outgoing: false,
            protected: false,
            replyOutsideGroup: false,
            sender: {
              avatarId: 'wzhang',
              deleted: false,
              id: '2002',
              kind: 'user',
              minimal: false,
              name: 'Wei Zhang',
              username: 'wzhang',
            },
            text: 'Can you glance at helios-ai/eval-harness#412 before the nightly sweep kicks off?',
            topicId: 12,
          },
          scope: telegramScope,
          topicTitle: 'Eval Tooling',
        },
        {
          clearedAt: 0,
          collectedAt: MOCK_NOW_MS - 19 * 60_000,
          deleted: false,
          id: 501,
          message: {
            attachment: null,
            date: Math.floor((MOCK_NOW_MS - 19 * 60_000) / 1000),
            entities: [],
            id: 501,
            mentioned: false,
            outgoing: false,
            protected: false,
            replyOutsideGroup: false,
            replyToId: 499,
            sender: {
              avatarId: 'rcooper',
              deleted: false,
              id: '2003',
              kind: 'user',
              minimal: false,
              name: 'Rachel Cooper',
              username: 'rcooper',
            },
            text: 'Verified on the H100 dev pool, startup latency dropped from 18s to 2.4s.',
            topicId: 18,
          },
          scope: telegramScope,
          topicTitle: 'Cluster Ops',
        },
        ...(overrides.expandedTelegramFeed
          ? ([
              {
                clearedAt: 0,
                collectedAt: MOCK_NOW_MS - 35 * 60_000,
                deleted: false,
                id: 500,
                message: {
                  attachment: {
                    downloadable: true,
                    height: 360,
                    id: 'img-bench-1',
                    kind: 'photo',
                    mime: 'image/png',
                    name: 'throughput-curve.png',
                    size: 248_400,
                    spoiler: false,
                    width: 640,
                  },
                  date: Math.floor((MOCK_NOW_MS - 35 * 60_000) / 1000),
                  entities: [],
                  groupedId: 'album-bench-1',
                  id: 500,
                  mentioned: false,
                  outgoing: false,
                  protected: false,
                  replyOutsideGroup: false,
                  sender: {
                    avatarId: 'mpark',
                    deleted: false,
                    id: '2004',
                    kind: 'user',
                    minimal: false,
                    name: 'Minji Park',
                    username: 'mpark',
                  },
                  text: 'Token throughput held steady after the BPE table refactor — sharing both curves.',
                  topicId: 24,
                },
                scope: telegramScope,
                topicTitle: 'Benchmarks',
              },
              {
                clearedAt: 0,
                collectedAt: MOCK_NOW_MS - 35 * 60_000,
                deleted: false,
                id: 498,
                message: {
                  attachment: {
                    downloadable: true,
                    height: 360,
                    id: 'img-bench-2',
                    kind: 'photo',
                    mime: 'image/png',
                    name: 'loss-delta.png',
                    size: 196_200,
                    spoiler: false,
                    width: 640,
                  },
                  date: Math.floor((MOCK_NOW_MS - 35 * 60_000) / 1000),
                  entities: [],
                  groupedId: 'album-bench-1',
                  id: 498,
                  mentioned: false,
                  outgoing: false,
                  protected: false,
                  replyOutsideGroup: false,
                  sender: {
                    avatarId: 'mpark',
                    deleted: false,
                    id: '2004',
                    kind: 'user',
                    minimal: false,
                    name: 'Minji Park',
                    username: 'mpark',
                  },
                  text: '',
                  topicId: 24,
                },
                scope: telegramScope,
                topicTitle: 'Benchmarks',
              },
              {
                clearedAt: 0,
                collectedAt: MOCK_NOW_MS - 58 * 60_000,
                deleted: false,
                id: 497,
                message: {
                  attachment: {
                    downloadable: true,
                    id: 'file-nccl-1',
                    kind: 'document',
                    mime: 'text/plain',
                    name: 'nccl-rank3-trace.log',
                    size: 188_416,
                    spoiler: false,
                  },
                  date: Math.floor((MOCK_NOW_MS - 58 * 60_000) / 1000),
                  entities: [],
                  id: 497,
                  mentioned: false,
                  outgoing: false,
                  protected: false,
                  replyOutsideGroup: false,
                  sender: {
                    avatarId: 'ktakahashi',
                    deleted: false,
                    id: '2005',
                    kind: 'user',
                    minimal: false,
                    name: 'Kenji Takahashi',
                    username: 'ktakahashi',
                  },
                  text: 'Attached the NCCL trace dump from rank 3 before preemption.',
                  topicId: 31,
                },
                scope: telegramScope,
                topicTitle: 'Training CLI',
              },
            ] satisfies TelegramNotification[])
          : []),
        {
          clearedAt: MOCK_NOW_MS - 3_600_000,
          collectedAt: MOCK_NOW_MS - 3_600_000,
          deleted: false,
          id: 499,
          message: {
            attachment: null,
            date: Math.floor((MOCK_NOW_MS - 3_600_000) / 1000),
            entities: [],
            id: 499,
            mentioned: false,
            outgoing: false,
            protected: false,
            replyOutsideGroup: false,
            sender: {
              avatarId: 'mhenderson',
              deleted: false,
              id: '2001',
              kind: 'user',
              minimal: false,
              name: 'Matt Henderson',
              username: 'mhenderson',
            },
            text: 'Pushed the hot-reload checkpoint inspector build to the staging cluster.',
            topicId: 18,
          },
          scope: telegramScope,
          topicTitle: 'Cluster Ops',
        },
      ]
    : []

  const store: Record<string, unknown> = {
    __storage_metadata: {
      clockifyBillable: 1,
      clockifyCollapseChunkMinutes: 1,
      clockifyCollapseExcludeInvoiced: 1,
      clockifyCollapseThresholdMinutes: 1,
      clockifyDefaultProject: 1,
      clockifyDescriptionTemplate: 1,
      clockifyDescriptionTemplateFallback: 1,
      clockifyEntrySyncInterval: 1,
      clockifyOverrideProject: 1,
      clockifyOverrideProjectVisibility: 1,
      githubPullRequestDescriptionTemplate: 1,
      githubPullRequestDescriptionTemplateFallback: 1,
      githubSelectedAuthors: 1,
      githubSelectedLabels: 1,
      githubSelectedRepositories: 1,
      githubShowMentionedWorkItems: 1,
      githubWorkItemSyncInterval: 1,
      linearTicketSortOrder: 2,
      linearTicketSyncInterval: 1,
      mcpServerEnabled: 1,
      menuBarVisible: 1,
      paseoTriggers: 1,
      quickTimers: 1,
      quickTimersActiveEntry: 1,
      quickTimersCache: 1,
      quickTimersColumns: 1,
      quickTimersEnabled: 1,
      telegramNotificationsSnoozedUntil: 1,
      theme: 4,
    },
    clockifyBillable: true,
    clockifyDefaultProject: {
      projectId: 'proj-1',
      projectName: 'Research Stack',
      workspaceId: 'ws-1',
      workspaceName: 'Helios AI',
    },
    githubSelectedAuthors: selectedAuthors,
    githubSelectedLabels: selectedLabels,
    githubSelectedRepositories: repositories,
    githubShowMentionedWorkItems: true,
    mcpServerEnabled: true,
    menuBarVisible: true,
    paseoTriggers: [
      {
        afterMessageId: 0,
        allowedAuthors: ['mpark', 'alexchen'],
        captures: [{ expression: '(?<focus>.+)', group: 'focus', token: 'focus' }],
        enabled: true,
        enabledAt: MOCK_NOW_MS - 86_400_000,
        flags: 'i',
        formatVersion: 2,
        id: 'trig-1',
        marker: 'pr-review',
        mode: 'full-access',
        model: 'claude-opus-4-6',
        name: 'Review eval-harness PRs',
        pattern: 'focus: (?<focus>.+)',
        projectId: 'paseo-proj-1',
        prompt: 'Review {pr-url} for @{author}. Focus on {focus}. Run the relevant tests and report any regressions.',
        provider: 'claude',
        revision: 'rev-1',
        scope: 'github:42',
        source: 'github',
        thinking: 'high',
      },
      {
        afterMessageId: 500,
        captures: [{ expression: '(?<cluster>[a-z0-9-]+)', group: 'cluster', token: 'cluster' }],
        enabled: true,
        enabledAt: MOCK_NOW_MS - 172_800_000,
        flags: 'i',
        formatVersion: 2,
        id: 'trig-2',
        marker: 'triage',
        mode: 'full-access',
        model: 'claude-opus-4-6',
        name: 'Triage GPU cluster alerts',
        pattern: 'OOM on (?<cluster>[a-z0-9-]+)',
        projectId: 'paseo-proj-2',
        prompt: 'Collect recent NCCL and CUDA OOM logs for {cluster} and summarize likely root causes.',
        provider: 'claude',
        revision: 'rev-1',
        scope: telegramScope,
        source: 'telegram',
        thinking: 'medium',
      },
      {
        afterMessageId: 500,
        captures: [{ expression: '(?<suite>[a-z0-9-]+)', group: 'suite', token: 'suite' }],
        enabled: false,
        enabledAt: MOCK_NOW_MS - 259_200_000,
        flags: 'i',
        formatVersion: 2,
        id: 'trig-3',
        marker: 'bench',
        mode: 'full-access',
        model: 'claude-opus-4-6',
        name: 'Benchmark regression check',
        pattern: 'regression in (?<suite>[a-z0-9-]+)',
        projectId: 'paseo-proj-3',
        prompt: 'Compare the latest {suite} benchmark run against baseline and flag throughput regressions.',
        provider: 'claude',
        revision: 'rev-1',
        scope: telegramScope,
        source: 'telegram',
        thinking: 'low',
      },
      ...(overrides.expandedPaseoTriggers
        ? [
            {
              afterMessageId: 500,
              captures: [{ expression: '(?<run>[a-z0-9-]+)', group: 'run', token: 'run' }],
              enabled: true,
              enabledAt: MOCK_NOW_MS - 345_600_000,
              flags: 'i',
              formatVersion: 2,
              id: 'trig-4',
              marker: 'bisect',
              mode: 'full-access',
              model: 'claude-opus-4-6',
              name: 'Bisect training loss spike',
              pattern: 'loss spike in (?<run>[a-z0-9-]+)',
              projectId: 'paseo-proj-3',
              prompt: 'Inspect checkpoints for {run}, locate the step where loss diverged, and report suspect commits.',
              provider: 'claude',
              revision: 'rev-1',
              scope: telegramScope,
              source: 'telegram',
              thinking: 'high',
            },
            {
              afterMessageId: 500,
              captures: [{ expression: '(?<suite>[a-z0-9-]+)', group: 'suite', token: 'suite' }],
              enabled: true,
              enabledAt: MOCK_NOW_MS - 432_000_000,
              flags: 'i',
              formatVersion: 2,
              id: 'trig-5',
              marker: 'nightly',
              mode: 'full-access',
              model: 'claude-sonnet-4-6',
              name: 'Summarize nightly eval sweep',
              pattern: 'nightly sweep (?<suite>[a-z0-9-]+) finished',
              projectId: 'paseo-proj-1',
              prompt: 'Read the {suite} summary artifacts and highlight score deltas larger than 0.5%.',
              provider: 'claude',
              revision: 'rev-1',
              scope: telegramScope,
              source: 'telegram',
              thinking: 'medium',
            },
            {
              afterMessageId: 500,
              captures: [{ expression: '(?<vocab>v[0-9.]+)', group: 'vocab', token: 'vocab' }],
              enabled: true,
              enabledAt: MOCK_NOW_MS - 518_400_000,
              flags: 'i',
              formatVersion: 2,
              id: 'trig-6',
              marker: 'vocab',
              mode: 'full-access',
              model: 'claude-sonnet-4-6',
              name: 'Audit tokenizer parity diff',
              pattern: 'tokenizer snapshot (?<vocab>v[0-9.]+)',
              projectId: 'paseo-proj-1',
              prompt: 'Run cross-runtime BPE parity checks against snapshot {vocab} and list mismatched sequences.',
              provider: 'claude',
              revision: 'rev-1',
              scope: telegramScope,
              source: 'telegram',
              thinking: 'medium',
            },
            {
              afterMessageId: 0,
              allowedAuthors: ['mpark'],
              captures: [],
              enabled: true,
              enabledAt: MOCK_NOW_MS - 86_400_000,
              flags: '',
              formatVersion: 2,
              id: 'trig-7',
              marker: 'pr-review',
              mode: 'full-access',
              model: 'claude-opus-4-6',
              name: 'Review train-cli PRs',
              pattern: '',
              projectId: 'paseo-proj-3',
              prompt: 'Review {pr-url} for changes to CLI defaults and report any compatibility issues.',
              provider: 'claude',
              revision: 'rev-1',
              scope: 'github:42',
              source: 'github',
              thinking: 'high',
            },
          ]
        : []),
    ],
    quickTimers,
    quickTimersActiveEntry:
      overrides.runningTarget === 'quick-timer' ? { entryId: 'te-running', quickTimerId: 'qt-2' } : null,
    quickTimersCache: overrides.expandedQuickTimers
      ? [
          {
            id: 'qt-2',
            values: {
              cluster: 'h100-dev-east',
              model: 'helios-70b-rc2',
              suite: 'reasoning-v4-nightly',
            },
          },
        ]
      : [],
    quickTimersColumns: 5,
    quickTimersEnabled: true,
    telegramNotificationsSnoozedUntil: 0,
    theme,
    ...overrides.storeOverrides,
  }

  const linearAssignee = {
    avatarBackgroundColor: '#0ea5e9',
    avatarUrl: null,
    displayName: 'Matt',
    id: 'lin-user-1',
    initials: 'MH',
    name: 'Matt Henderson',
  }

  const assignedLinearIssues: Array<Record<string, unknown>> = [
    {
      assignee: linearAssignee,
      createdAt: '2026-04-10T10:00:00.000Z',
      id: 'iss-1',
      identifier: 'RDEV-204',
      state: { color: '#f59e0b', id: 'st-1', name: 'In Progress', position: 1, type: 'started' },
      title: 'Add hot-reload checkpoint inspector to training dev CLI',
      updatedAt: '2026-04-15T16:00:00.000Z',
      url: 'https://linear.app/helios/issue/RDEV-204',
    },
    {
      assignee: linearAssignee,
      createdAt: '2026-04-08T14:00:00.000Z',
      id: 'iss-2',
      identifier: 'RDEV-198',
      state: { color: '#3b82f6', id: 'st-2', name: 'In Review', position: 2, type: 'started' },
      title: 'Speed up local mock inference server startup for eval tests',
      updatedAt: '2026-04-14T22:10:00.000Z',
      url: 'https://linear.app/helios/issue/RDEV-198',
    },
    {
      assignee: linearAssignee,
      createdAt: '2026-04-13T11:30:00.000Z',
      id: 'iss-3',
      identifier: 'RDEV-211',
      state: { color: '#64748b', id: 'st-3', name: 'Todo', position: 3, type: 'unstarted' },
      title: 'Expose structured trace replay flags in benchmark runner',
      updatedAt: '2026-04-15T11:00:00.000Z',
      url: 'https://linear.app/helios/issue/RDEV-211',
    },
  ]

  if (overrides.expandedGithubPullRequests) {
    completedEntries.push(
      {
        billable: true,
        description:
          'PR#415 - helios-ai/eval-harness: Cache prompt-replay fixtures across distributed eval workers - (feat/replay-cache -> main) [ref:github:helios-ai/eval-harness:pr:415]',
        hourlyRate: rate,
        id: 'te-gh-415',
        project: { color: '#22c55e', id: 'proj-1', name: 'Research Stack' },
        projectId: 'proj-1',
        timeInterval: { duration: 'PT1H15M', end: '2026-04-15T14:00:00.000Z', start: '2026-04-15T12:45:00.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
      {
        billable: true,
        description:
          'PR#187 - helios-ai/cluster-ops: Add H100 preflight NCCL health probe to dev launcher - (feat/nccl-probe -> main) [ref:github:helios-ai/cluster-ops:pr:187]',
        hourlyRate: rate,
        id: 'te-gh-187',
        project: { color: '#3b82f6', id: 'proj-2', name: 'Cluster Tooling' },
        projectId: 'proj-2',
        timeInterval: { duration: 'PT2H20M', end: '2026-04-14T21:20:00.000Z', start: '2026-04-14T19:00:00.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
      {
        billable: true,
        description:
          'PR#94 - helios-ai/token-bench: Compare BPE merge tables across nightly vocab snapshots - (feat/vocab-diffs -> main) [ref:github:helios-ai/token-bench:pr:94]',
        hourlyRate: rate,
        id: 'te-gh-94',
        project: { color: '#a855f7', id: 'proj-3', name: 'Eval Harness' },
        projectId: 'proj-3',
        timeInterval: { duration: 'PT1H40M', end: '2026-04-13T19:40:00.000Z', start: '2026-04-13T18:00:00.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
      {
        billable: true,
        description:
          'PR#409 - helios-ai/eval-harness: Pin deterministic sampling seeds for regression sweeps - (fix/sampling-seeds -> main) [ref:github:helios-ai/eval-harness:pr:409]',
        hourlyRate: rate,
        id: 'te-gh-409',
        project: { color: '#22c55e', id: 'proj-1', name: 'Research Stack' },
        projectId: 'proj-1',
        timeInterval: { duration: 'PT45M', end: '2026-04-12T20:45:00.000Z', start: '2026-04-12T20:00:00.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
      {
        billable: true,
        description:
          'PR#403 - helios-ai/train-cli: Stream per-rank loss metrics to local terminal sparkline - (feat/rank-sparkline -> main) [ref:github:helios-ai/train-cli:pr:403]',
        hourlyRate: rate,
        id: 'te-gh-403',
        project: { color: '#3b82f6', id: 'proj-2', name: 'Cluster Tooling' },
        projectId: 'proj-2',
        timeInterval: { duration: 'PT3H10M', end: '2026-04-11T22:10:00.000Z', start: '2026-04-11T19:00:00.000Z' },
        userId: 'user-1',
        workspaceId: 'ws-1',
      },
    )
  }

  if (overrides.expandedLinearIssues) {
    assignedLinearIssues.push(
      {
        assignee: linearAssignee,
        createdAt: '2026-04-12T09:00:00.000Z',
        id: 'iss-4',
        identifier: 'RDEV-209',
        state: { color: '#f59e0b', id: 'st-1', name: 'In Progress', position: 1, type: 'started' },
        title: 'Stream tokenizer parity diffs during distributed eval runs',
        updatedAt: '2026-04-15T14:15:00.000Z',
        url: 'https://linear.app/helios/issue/RDEV-209',
      },
      {
        assignee: linearAssignee,
        createdAt: '2026-04-09T15:00:00.000Z',
        id: 'iss-5',
        identifier: 'RDEV-201',
        state: { color: '#3b82f6', id: 'st-2', name: 'In Review', position: 2, type: 'started' },
        title: 'Cache KV-prefix warmup fixtures across CI GPU runners',
        updatedAt: '2026-04-14T19:20:00.000Z',
        url: 'https://linear.app/helios/issue/RDEV-201',
      },
      {
        assignee: linearAssignee,
        createdAt: '2026-04-07T11:00:00.000Z',
        id: 'iss-6',
        identifier: 'RDEV-194',
        state: { color: '#f59e0b', id: 'st-1', name: 'In Progress', position: 1, type: 'started' },
        title: 'Emit structured CUDA OOM snapshots from job launcher',
        updatedAt: '2026-04-13T21:40:00.000Z',
        url: 'https://linear.app/helios/issue/RDEV-194',
      },
      {
        assignee: linearAssignee,
        createdAt: '2026-04-11T16:30:00.000Z',
        id: 'iss-7',
        identifier: 'RDEV-206',
        state: { color: '#ef4444', id: 'st-4', name: 'Blocked', position: 4, type: 'started' },
        title: 'Migrate dataset manifest validator to streaming parquet reader',
        updatedAt: '2026-04-12T18:15:00.000Z',
        url: 'https://linear.app/helios/issue/RDEV-206',
      },
      {
        assignee: linearAssignee,
        createdAt: '2026-04-05T13:00:00.000Z',
        id: 'iss-8',
        identifier: 'RDEV-189',
        state: { color: '#3b82f6', id: 'st-2', name: 'In Review', position: 2, type: 'started' },
        title: 'Add deterministic seed lockfile check to nightly eval sweeps',
        updatedAt: '2026-04-11T21:05:00.000Z',
        url: 'https://linear.app/helios/issue/RDEV-189',
      },
      {
        assignee: linearAssignee,
        createdAt: '2026-04-14T10:00:00.000Z',
        id: 'iss-9',
        identifier: 'RDEV-214',
        state: { color: '#64748b', id: 'st-3', name: 'Todo', position: 3, type: 'unstarted' },
        title: 'Support multi-node rank filtering in live training log tailer',
        updatedAt: '2026-04-15T09:30:00.000Z',
        url: 'https://linear.app/helios/issue/RDEV-214',
      },
      {
        assignee: linearAssignee,
        createdAt: '2026-04-14T13:00:00.000Z',
        id: 'iss-10',
        identifier: 'RDEV-217',
        state: { color: '#64748b', id: 'st-3', name: 'Todo', position: 3, type: 'unstarted' },
        title: 'Auto-detect stale shard symlinks before launching fine-tunes',
        updatedAt: '2026-04-15T08:15:00.000Z',
        url: 'https://linear.app/helios/issue/RDEV-217',
      },
      {
        assignee: linearAssignee,
        createdAt: '2026-04-15T07:00:00.000Z',
        id: 'iss-11',
        identifier: 'RDEV-219',
        state: { color: '#94a3b8', id: 'st-5', name: 'Backlog', position: 5, type: 'backlog' },
        title: 'Add JSONL schema diff viewer for prompt evaluation datasets',
        updatedAt: '2026-04-15T07:45:00.000Z',
        url: 'https://linear.app/helios/issue/RDEV-219',
      },
      {
        assignee: linearAssignee,
        createdAt: '2026-04-15T06:00:00.000Z',
        id: 'iss-12',
        identifier: 'RDEV-222',
        state: { color: '#94a3b8', id: 'st-5', name: 'Backlog', position: 5, type: 'backlog' },
        title: 'Document local vLLM mock server flags in devex handbook',
        updatedAt: '2026-04-15T06:30:00.000Z',
        url: 'https://linear.app/helios/issue/RDEV-222',
      },
      {
        assignee: linearAssignee,
        createdAt: '2026-04-15T05:00:00.000Z',
        id: 'iss-13',
        identifier: 'RDEV-225',
        state: { color: '#94a3b8', id: 'st-5', name: 'Backlog', position: 5, type: 'backlog' },
        title: 'Profile checkpoint upload throughput on staging object store',
        updatedAt: '2026-04-15T05:30:00.000Z',
        url: 'https://linear.app/helios/issue/RDEV-225',
      },
      {
        assignee: linearAssignee,
        createdAt: '2026-04-15T04:00:00.000Z',
        id: 'iss-14',
        identifier: 'RDEV-228',
        state: { color: '#94a3b8', id: 'st-5', name: 'Backlog', position: 5, type: 'backlog' },
        title: 'Trim cold-start wheel cache size in research container image',
        updatedAt: '2026-04-15T04:30:00.000Z',
        url: 'https://linear.app/helios/issue/RDEV-228',
      },
    )
  }

  return {
    avatarSeeds: DICEBEAR_AVATAR_SEEDS,
    clockify: {
      entries: runningEntry ? [runningEntry, ...completedEntries] : completedEntries,
      projects: [
        {
          archived: false,
          billable: true,
          color: '#22c55e',
          id: 'proj-1',
          name: 'Research Stack',
          workspaceId: 'ws-1',
        },
        {
          archived: false,
          billable: true,
          color: '#3b82f6',
          id: 'proj-2',
          name: 'Cluster Tooling',
          workspaceId: 'ws-1',
        },
        { archived: false, billable: true, color: '#a855f7', id: 'proj-3', name: 'Eval Harness', workspaceId: 'ws-1' },
      ],
      reports: {
        THIS_MONTH: {
          groupOne: [],
          totals: [
            {
              amounts: [{ type: 'EARNED', value: earnedCents(monthSeconds) }],
              totalAmount: earnedCents(monthSeconds),
              totalBillableTime: monthSeconds,
              totalTime: monthSeconds,
            },
          ],
        },
        THIS_WEEK: {
          groupOne: [],
          totals: [
            {
              amounts: [{ type: 'EARNED', value: earnedCents(weekSeconds) }],
              totalAmount: earnedCents(weekSeconds),
              totalBillableTime: weekSeconds,
              totalTime: weekSeconds,
            },
          ],
        },
        TODAY: {
          groupOne: [],
          totals: [
            {
              amounts: [{ type: 'EARNED', value: earnedCents(todaySeconds) }],
              totalAmount: earnedCents(todaySeconds),
              totalBillableTime: todaySeconds,
              totalTime: todaySeconds,
            },
          ],
        },
      } as Record<string, Record<string, unknown>>,
      runningEntry,
      user: {
        activeWorkspace: 'ws-1',
        defaultWorkspace: 'ws-1',
        email: 'matt@helios-ai.dev',
        id: 'user-1',
        name: 'Matt Henderson',
        settings: { timeZone: 'America/Los_Angeles', weekStart: 'MONDAY' },
      },
      workspaces: [
        {
          currencies: [{ code: 'USD', id: 'cur-1', isDefault: true }],
          hourlyRate: rate,
          id: 'ws-1',
          name: 'Helios AI',
        },
      ],
    },
    github: {
      labels: overrides.expandedGithubPullRequests
        ? [
            { color: '0ea5e9', name: 'devex' },
            { color: '22c55e', name: 'evals' },
            { color: 'f59e0b', name: 'training-cli' },
            { color: 'ef4444', name: 'cuda-ops' },
            { color: 'a855f7', name: 'benchmarks' },
            { color: 'ec4899', name: 'needs-review' },
            { color: 'f97316', name: 'priority:high' },
          ]
        : [
            { color: '0ea5e9', name: 'devex' },
            { color: '22c55e', name: 'evals' },
            { color: 'f59e0b', name: 'training-cli' },
          ],
      mentionedIssues: [
        { number: 412, pull_request: {}, repository: { full_name: 'helios-ai/eval-harness' } },
        { number: 408, pull_request: {}, repository: { full_name: 'helios-ai/train-cli' } },
        ...(overrides.expandedGithubPullRequests
          ? [
              { number: 187, pull_request: {}, repository: { full_name: 'helios-ai/cluster-ops' } },
              { number: 94, pull_request: {}, repository: { full_name: 'helios-ai/token-bench' } },
            ]
          : []),
      ],
      pullsByRepo: {
        'helios-ai/eval-harness': [
          {
            base: { ref: 'main' },
            draft: false,
            head: { ref: 'feat/tokenizer-diffs' },
            html_url: 'https://github.com/helios-ai/eval-harness/pull/412',
            labels: [{ name: 'devex' }, { name: 'evals' }],
            number: 412,
            requested_reviewers: [],
            state: 'open',
            title: 'Stream shard-level tokenizer diffs in eval CLI',
            updated_at: '2026-04-15T16:10:00.000Z',
            user: { avatar_url: 'https://avatars.mock.test/mhenderson.svg', login: 'mhenderson' },
          },
          {
            base: { ref: 'main' },
            draft: true,
            head: { ref: 'feat/replay-cache' },
            html_url: 'https://github.com/helios-ai/eval-harness/pull/415',
            labels: [{ name: 'devex' }],
            number: 415,
            requested_reviewers: [],
            state: 'open',
            title: 'Cache prompt-replay fixtures across distributed eval workers',
            updated_at: '2026-04-15T15:20:00.000Z',
            user: { avatar_url: 'https://avatars.mock.test/mhenderson.svg', login: 'mhenderson' },
          },
          {
            base: { ref: 'main' },
            draft: false,
            head: { ref: 'fix/sampling-seeds' },
            html_url: 'https://github.com/helios-ai/eval-harness/pull/409',
            labels: [{ name: 'devex' }],
            number: 409,
            requested_reviewers: [{ id: 42, login: 'mhenderson' }],
            state: 'open',
            title: 'Pin deterministic sampling seeds for regression sweeps',
            updated_at: '2026-04-15T13:05:00.000Z',
            user: { avatar_url: 'https://avatars.mock.test/mpark.svg', login: 'mpark' },
          },
          ...(overrides.expandedGithubPullRequests
            ? [
                {
                  base: { ref: 'main' },
                  draft: false,
                  head: { ref: 'feat/eval-trace-json' },
                  html_url: 'https://github.com/helios-ai/eval-harness/pull/418',
                  labels: [{ name: 'evals' }, { name: 'benchmarks' }],
                  number: 418,
                  requested_reviewers: [{ id: 42, login: 'mhenderson' }],
                  state: 'open',
                  title: 'Export JSONL trace diffs from multi-turn grading suites',
                  updated_at: '2026-04-15T14:20:00.000Z',
                  user: { avatar_url: 'https://avatars.mock.test/rcooper.svg', login: 'rcooper' },
                },
                {
                  base: { ref: 'main' },
                  draft: true,
                  head: { ref: 'feat/judge-retry-budget' },
                  html_url: 'https://github.com/helios-ai/eval-harness/pull/405',
                  labels: [{ name: 'evals' }],
                  number: 405,
                  requested_reviewers: [],
                  state: 'open',
                  title: 'Bound retry budgets on rubric-judge batch workers',
                  updated_at: '2026-04-14T17:10:00.000Z',
                  user: { avatar_url: 'https://avatars.mock.test/ktakahashi.svg', login: 'ktakahashi' },
                },
                {
                  base: { ref: 'main' },
                  draft: false,
                  head: { ref: 'fix/kv-cache-warmup' },
                  html_url: 'https://github.com/helios-ai/eval-harness/pull/399',
                  labels: [{ name: 'devex' }],
                  number: 399,
                  requested_reviewers: [],
                  state: 'open',
                  title: 'Skip redundant KV-prefix warmup in offline dry runs',
                  updated_at: '2026-04-14T11:30:00.000Z',
                  user: { avatar_url: 'https://avatars.mock.test/kchen.svg', login: 'kchen' },
                },
              ]
            : []),
        ],
        'helios-ai/train-cli': [
          {
            base: { ref: 'main' },
            draft: false,
            head: { ref: 'fix/oom-traces' },
            html_url: 'https://github.com/helios-ai/train-cli/pull/408',
            labels: [{ name: 'training-cli' }, { name: 'devex' }],
            number: 408,
            requested_reviewers: [{ id: 42, login: 'mhenderson' }],
            state: 'open',
            title: 'Surface GPU OOM stack traces in local run launcher',
            updated_at: '2026-04-15T14:50:00.000Z',
            user: { avatar_url: 'https://avatars.mock.test/wzhang.svg', login: 'wzhang' },
          },
          ...(overrides.expandedGithubPullRequests
            ? [
                {
                  base: { ref: 'main' },
                  draft: false,
                  head: { ref: 'feat/rank-sparkline' },
                  html_url: 'https://github.com/helios-ai/train-cli/pull/403',
                  labels: [{ name: 'devex' }, { name: 'training-cli' }],
                  number: 403,
                  requested_reviewers: [],
                  state: 'open',
                  title: 'Stream per-rank loss metrics to local terminal sparkline',
                  updated_at: '2026-04-15T12:15:00.000Z',
                  user: { avatar_url: 'https://avatars.mock.test/mhenderson.svg', login: 'mhenderson' },
                },
                {
                  base: { ref: 'main' },
                  draft: true,
                  head: { ref: 'feat/checkpoint-bisect' },
                  html_url: 'https://github.com/helios-ai/train-cli/pull/414',
                  labels: [{ name: 'devex' }],
                  number: 414,
                  requested_reviewers: [],
                  state: 'open',
                  title: 'Add checkpoint bisect helper for loss-spike triage',
                  updated_at: '2026-04-14T20:05:00.000Z',
                  user: { avatar_url: 'https://avatars.mock.test/nreed.svg', login: 'nreed' },
                },
                {
                  base: { ref: 'main' },
                  draft: false,
                  head: { ref: 'fix/resume-flag-validation' },
                  html_url: 'https://github.com/helios-ai/train-cli/pull/396',
                  labels: [{ name: 'devex' }],
                  number: 396,
                  requested_reviewers: [],
                  state: 'open',
                  title: 'Validate optimizer shard layout before resuming mid-epoch',
                  updated_at: '2026-04-13T16:40:00.000Z',
                  user: { avatar_url: 'https://avatars.mock.test/wzhang.svg', login: 'wzhang' },
                },
              ]
            : []),
        ],
        ...(overrides.expandedGithubPullRequests
          ? {
              'helios-ai/cluster-ops': [
                {
                  base: { ref: 'main' },
                  draft: false,
                  head: { ref: 'feat/nccl-probe' },
                  html_url: 'https://github.com/helios-ai/cluster-ops/pull/187',
                  labels: [{ name: 'cuda-ops' }, { name: 'devex' }],
                  number: 187,
                  requested_reviewers: [{ id: 42, login: 'mhenderson' }],
                  state: 'open',
                  title: 'Add H100 preflight NCCL health probe to dev launcher',
                  updated_at: '2026-04-15T15:40:00.000Z',
                  user: { avatar_url: 'https://avatars.mock.test/rcooper.svg', login: 'rcooper' },
                },
                {
                  base: { ref: 'main' },
                  draft: false,
                  head: { ref: 'fix/slurm-log-tail' },
                  html_url: 'https://github.com/helios-ai/cluster-ops/pull/182',
                  labels: [{ name: 'devex' }, { name: 'cuda-ops' }],
                  number: 182,
                  requested_reviewers: [],
                  state: 'open',
                  title: 'Reconnect Slurm log streams cleanly after node preemption',
                  updated_at: '2026-04-14T14:25:00.000Z',
                  user: { avatar_url: 'https://avatars.mock.test/ktakahashi.svg', login: 'ktakahashi' },
                },
                {
                  base: { ref: 'main' },
                  draft: false,
                  head: { ref: 'feat/nvlink-topology-dump' },
                  html_url: 'https://github.com/helios-ai/cluster-ops/pull/179',
                  labels: [{ name: 'devex' }, { name: 'cuda-ops' }],
                  number: 179,
                  requested_reviewers: [],
                  state: 'open',
                  title: 'Attach NVLink topology summary to failed multi-node job logs',
                  updated_at: '2026-04-13T11:20:00.000Z',
                  user: { avatar_url: 'https://avatars.mock.test/nreed.svg', login: 'nreed' },
                },
              ],
              'helios-ai/token-bench': [
                {
                  base: { ref: 'main' },
                  draft: false,
                  head: { ref: 'feat/vocab-diffs' },
                  html_url: 'https://github.com/helios-ai/token-bench/pull/94',
                  labels: [{ name: 'evals' }, { name: 'benchmarks' }],
                  number: 94,
                  requested_reviewers: [{ id: 42, login: 'mhenderson' }],
                  state: 'open',
                  title: 'Compare BPE merge tables across nightly vocab snapshots',
                  updated_at: '2026-04-15T13:45:00.000Z',
                  user: { avatar_url: 'https://avatars.mock.test/mpark.svg', login: 'mpark' },
                },
                {
                  base: { ref: 'main' },
                  draft: false,
                  head: { ref: 'feat/throughput-table' },
                  html_url: 'https://github.com/helios-ai/token-bench/pull/91',
                  labels: [{ name: 'evals' }],
                  number: 91,
                  requested_reviewers: [],
                  state: 'open',
                  title: 'Print tokens-per-second regression table in CI summary',
                  updated_at: '2026-04-13T19:00:00.000Z',
                  user: { avatar_url: 'https://avatars.mock.test/kchen.svg', login: 'kchen' },
                },
                {
                  base: { ref: 'main' },
                  draft: false,
                  head: { ref: 'fix/unicode-norm-fixtures' },
                  html_url: 'https://github.com/helios-ai/token-bench/pull/88',
                  labels: [{ name: 'evals' }],
                  number: 88,
                  requested_reviewers: [],
                  state: 'open',
                  title: 'Add CJK and code-block edge cases to tokenizer parity suite',
                  updated_at: '2026-04-12T15:10:00.000Z',
                  user: { avatar_url: 'https://avatars.mock.test/rcooper.svg', login: 'rcooper' },
                },
              ],
            }
          : {}),
      } as Record<string, Array<Record<string, unknown>>>,
      repositories: [
        {
          full_name: 'helios-ai/eval-harness',
          html_url: 'https://github.com/helios-ai/eval-harness',
          id: 101,
          name: 'eval-harness',
          owner: { login: 'helios-ai' },
          private: false,
        },
        {
          full_name: 'helios-ai/train-cli',
          html_url: 'https://github.com/helios-ai/train-cli',
          id: 102,
          name: 'train-cli',
          owner: { login: 'helios-ai' },
          private: false,
        },
        {
          full_name: 'helios-ai/cluster-ops',
          html_url: 'https://github.com/helios-ai/cluster-ops',
          id: 103,
          name: 'cluster-ops',
          owner: { login: 'helios-ai' },
          private: true,
        },
        {
          full_name: 'helios-ai/token-bench',
          html_url: 'https://github.com/helios-ai/token-bench',
          id: 104,
          name: 'token-bench',
          owner: { login: 'helios-ai' },
          private: false,
        },
      ],
      viewer: { avatar_url: 'https://avatars.mock.test/mhenderson.svg', id: 42, login: 'mhenderson' },
    },
    linear: {
      assignedIssues: assignedLinearIssues,
      viewerId: 'lin-user-1',
    },
    mcp: {
      bridgeReady: true,
      lastError: null,
      port: 53700,
      running: true,
      snapshotCapturedAt: MOCK_NOW_ISO,
    },
    paseo: {
      modelsByProvider: {
        claude: [
          {
            defaultThinkingOptionId: 'high',
            id: 'claude-opus-4-6',
            label: 'Opus 4.6',
            thinkingOptionIds: ['low', 'medium', 'high'],
          },
          {
            defaultThinkingOptionId: 'medium',
            id: 'claude-sonnet-4-6',
            label: 'Sonnet 4.6',
            thinkingOptionIds: ['low', 'medium', 'high'],
          },
        ],
      } as Record<string, Array<Record<string, unknown>>>,
      projects: [
        {
          githubRepositories: ['helios-ai/eval-harness'],
          kind: 'git',
          name: 'eval-harness',
          path: '/Users/matt/Dev/eval-harness',
          projectId: 'paseo-proj-1',
        },
        {
          githubRepositories: ['helios-ai/cluster-ops'],
          kind: 'git',
          name: 'cluster-ops',
          path: '/Users/matt/Dev/cluster-ops',
          projectId: 'paseo-proj-2',
        },
        {
          githubRepositories: ['helios-ai/train-cli'],
          kind: 'git',
          name: 'train-cli',
          path: '/Users/matt/Dev/train-cli',
          projectId: 'paseo-proj-3',
        },
      ],
      providers: [
        {
          defaultModeId: 'full-access',
          id: 'claude',
          label: 'Claude',
          modes: [{ id: 'full-access', label: 'Full access' }],
        },
      ],
      status: { available: true, detail: 'Connected to local Paseo daemon', path: '/usr/local/bin/paseo' },
    },
    store,
    telegram: {
      group: telegramGroup,
      notifications,
      scope: telegramScope,
    },
  }
}

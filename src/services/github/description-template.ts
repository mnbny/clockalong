import { formatTemplate, getUnknownTemplateTokens, internalRefTemplateToken } from '../../utils/templates'

export const defaultGithubPullRequestDescriptionTemplate =
  'PR#{number} - {repository}: {title} - ({headBranch} -> {baseBranch}) [{internal-ref}]'
export const defaultGithubPullRequestDescriptionTemplateFallback = 'n/a'

export type GithubPullRequestDescriptionTemplateToken =
  | 'title'
  | 'number'
  | 'url'
  | 'repository'
  | 'owner'
  | 'author'
  | 'state'
  | 'headBranch'
  | 'baseBranch'
  | typeof internalRefTemplateToken

export type GithubPullRequestDescriptionTemplateValues = Partial<
  Record<GithubPullRequestDescriptionTemplateToken, string | number | null | undefined>
>

export type FormatGithubDescriptionTemplateOptions = {
  fallback?: string
}

export type GithubDescriptionTemplateTokenGroup<TToken extends string> = {
  label: string
  tokens: TToken[]
}

export const githubPullRequestDescriptionTemplateTokenGroups = [
  {
    label: 'Pull request',
    tokens: ['title', 'number', 'url'],
  },
  {
    label: 'Repository',
    tokens: ['repository', 'owner', 'author', 'state'],
  },
  {
    label: 'Branches',
    tokens: ['headBranch', 'baseBranch'],
  },
  {
    label: 'Tracking',
    tokens: [internalRefTemplateToken],
  },
] satisfies GithubDescriptionTemplateTokenGroup<GithubPullRequestDescriptionTemplateToken>[]

export const githubPullRequestDescriptionTemplateTokens = githubPullRequestDescriptionTemplateTokenGroups.flatMap(
  group => group.tokens,
)

export const sampleGithubPullRequestDescriptionTemplateValues = {
  author: 'alexchen',
  baseBranch: 'main',
  headBranch: 'fix/settings-repo-picker',
  [internalRefTemplateToken]: 'ref:github:moon-bunny/clockalong:pr:128',
  number: 128,
  owner: 'moon-bunny',
  repository: 'moon-bunny/clockalong',
  state: 'open',
  title: 'Fix GitHub settings repository picker',
  url: 'https://github.com/moon-bunny/clockalong/pull/128',
} satisfies GithubPullRequestDescriptionTemplateValues

export function formatGithubPullRequestDescriptionTemplate(
  template: string,
  values: GithubPullRequestDescriptionTemplateValues,
  { fallback = defaultGithubPullRequestDescriptionTemplateFallback }: FormatGithubDescriptionTemplateOptions = {},
) {
  return formatTemplate(template, values, { fallback, knownTokens: githubPullRequestDescriptionTemplateTokens })
}

export function getUnknownGithubPullRequestDescriptionTemplateTokens(template: string) {
  return getUnknownTemplateTokens(template, githubPullRequestDescriptionTemplateTokens)
}

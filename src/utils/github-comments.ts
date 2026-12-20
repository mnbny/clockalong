import type { SyncedGithubWorkItem } from '../services/github/sync'
import type { GithubViewer } from '../services/github/work-item-cache'
import type { PaseoTriggerSchema } from '../services/paseo/triggers'

import { parser as markdown } from '@lezer/markdown'

import { normalizeGithubUsername } from '../services/github/work-item-filters'

type CommentAuthor = { login: string; id?: number }
type CommentViewer = Pick<GithubViewer, 'id' | 'login'>
type CommentPullRequest = Pick<SyncedGithubWorkItem, 'url' | 'number' | 'title' | 'repositoryFullName'>

/** Match commands in the author’s prose while preserving the original Markdown for {comment}. */
export function parseGithubCommand(body: string, login: string) {
  let prose = ''
  let start = 0
  markdown.parse(body).iterate({
    enter(node) {
      const { name, from, to } = node
      if (!['Blockquote', 'CodeBlock', 'FencedCode', 'InlineCode'].includes(name)) return
      prose += body.slice(start, from) + ' '
      start = to
      return false
    },
  })
  let htmlDepth = 0
  const text = (prose + body.slice(start))
    .replace(/<!--[\s\S]*?(?:-->|$)/g, ' ')
    .split(/(<\/?(?:pre|code|blockquote)\b[^>]*>)/gi)
    .map((part, index) => {
      // Captured tags alternate with text. Email replies can nest blockquotes.
      if (index % 2 === 0) return htmlDepth ? '' : part
      htmlDepth = part.startsWith('</') ? Math.max(0, htmlDepth - 1) : htmlDepth + 1
      return ' '
    })
    .join('')
  const viewer = normalizeGithubUsername(login)
  const mention = /(?:^|[^\w@</\\-])@([\w-]+)(?![\w/-])/g
  const mentioned = Array.from(text.matchAll(mention)).some(match => normalizeGithubUsername(match[1]) === viewer)
  return { text, mentioned }
}

export function additionalGithubCommenters(authors: string[] | undefined, viewerLogin: string) {
  const viewer = normalizeGithubUsername(viewerLogin)
  return (authors ?? []).filter(login => normalizeGithubUsername(login) !== viewer)
}

export function githubCommentError(
  trigger: PaseoTriggerSchema,
  viewer: CommentViewer,
  author: CommentAuthor,
  mentioned: boolean,
) {
  // Only a sample comment lacks a GitHub user ID.
  const login = normalizeGithubUsername(author.login)
  const own = author.id === undefined ? login === normalizeGithubUsername(viewer.login) : author.id === viewer.id
  if (!mentioned && !(own && trigger.marker)) return `Mention @${viewer.login} outside quotes and code.`
  if (!own && !additionalGithubCommenters(trigger.allowedAuthors, viewer.login).includes(login))
    return 'This commenter cannot run the trigger.'
}

export function githubCommentTokens(pr: CommentPullRequest, comment: string, url: string, author: string) {
  return {
    comment,
    'comment-url': url,
    author,
    'pr-url': pr.url,
    'pr-number': String(pr.number),
    'pr-title': pr.title,
    repo: pr.repositoryFullName,
  }
}

import { z } from 'zod'

export const GithubCommentSchema = z.object({
  id: z.number().int().positive(),
  issue_url: z.string(),
  html_url: z.string(),
  body: z.string().nullish(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
  user: z.object({ id: z.number(), login: z.string().min(1) }).nullable(),
})

export type GithubCommentSchema = z.infer<typeof GithubCommentSchema>

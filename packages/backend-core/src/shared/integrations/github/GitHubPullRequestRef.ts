import { z } from 'zod';

export const githubDatabaseId = z.string().regex(/^[1-9]\d{0,19}$/);
export const githubCommitSha = z.string().regex(/^[a-f0-9]{40}$/);

export const githubPullRequestRef = z.strictObject({
  installationId: githubDatabaseId,
  repositoryId: githubDatabaseId,
  repository: z
    .string()
    .max(200)
    .regex(/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/),
  number: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  headSha: githubCommitSha,
});

export type GitHubPullRequestRef = z.infer<typeof githubPullRequestRef>;

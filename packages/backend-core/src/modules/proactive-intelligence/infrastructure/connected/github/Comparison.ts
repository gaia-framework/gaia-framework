import { z } from 'zod';
import type { Reader } from './ReleaseChecks.js';

const sha = z.string().regex(/^[a-f0-9]{40}$/i);
const commit = z.object({ sha, parents: z.array(z.object({ sha })) });
const results = z.object({
  total_count: z.number().int(),
  check_runs: z
    .array(
      z.object({
        head_sha: sha,
        name: z.string(),
        app: z.object({ id: z.number() }),
        conclusion: z.string().nullable(),
        status: z.string(),
        completed_at: z.iso.datetime().nullable(),
      }),
    )
    .max(100),
});
const diff = z.object({
  status: z.string(),
  base_commit: z.object({ sha }),
  files: z.array(z.object({ filename: z.string() })).max(300),
});
export const comparison = z.object({
  base: sha,
  files: z.number().int().min(0).max(300),
  dependencies: z.boolean(),
});
export type Comparison = z.infer<typeof comparison>;
export interface Failure {
  head: string;
  name: string;
  app: number;
  at: number;
  id: number;
}
export type Investigate = (
  failure: Failure,
  look: (signal: AbortSignal) => Promise<Comparison | undefined>,
) => Promise<string | undefined>;

// Follow only the first parent on the same repository and check producer.
// A green check in another workflow, on a sibling commit, or after this failure
// cannot be used as a passing baseline.
export async function comparePassing(
  root: string,
  failure: Failure,
  token: string,
  signal: AbortSignal,
  read: Reader,
) {
  let current = failure.head;
  for (let depth = 0; depth < 3; depth++) {
    signal.throwIfAborted();
    const info = await read(root + '/commits/' + current, token, commit, signal);
    if (info.sha !== current || !info.parents.length) return;
    current = info.parents[0].sha;
    const page = await read(
      root + '/commits/' + current + '/check-runs?filter=latest&per_page=100',
      token,
      results,
      signal,
    );
    if (page.total_count !== page.check_runs.length || page.check_runs.some((r) => r.head_sha !== current))
      return;
    const matches = page.check_runs.filter((r) => r.name === failure.name && r.app.id === failure.app);
    if (matches.length > 1) return;
    const check = matches[0];
    if (
      !check ||
      check.status !== 'completed' ||
      check.conclusion !== 'success' ||
      !check.completed_at ||
      Date.parse(check.completed_at) > failure.at
    )
      continue;
    const delta = await read(root + '/compare/' + current + '...' + failure.head, token, diff, signal);
    if (delta.status !== 'ahead' || delta.base_commit.sha !== current) return;
    return {
      base: current,
      files: delta.files.length,
      dependencies: delta.files.some((f) =>
        /(^|\/)(package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml)$/.test(f.filename),
      ),
    };
  }
}

export function explainComparison(value: Comparison) {
  const finding = value.dependencies
    ? 'A manifest or lockfile changed. Check dependency resolution first.'
    : 'No package file was identified in the sample.';
  return (
    'Compared with the most recent matching pass found in three parents (' +
    value.base.slice(0, 10) +
    '). ' +
    value.files +
    ' changed files sampled. ' +
    finding +
    ' The cause remains unverified.'
  );
}

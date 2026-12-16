import { z } from 'zod';
import {
  responseError,
  SourceError,
} from '../../../proactive-intelligence/infrastructure/connected/SourceChecks.js';

export type Result = { done: boolean; detail: string };
export type Read = <T>(path: string, shape: z.ZodType<T>) => Promise<T>;
export const sha = z.string().regex(/^[0-9a-f]{40}$/i);
export const unsupported = () => new SourceError('incomplete');
export const unverified = (detail: string): Result => ({ done: false, detail });
export const verified = (detail: string): Result => ({ done: true, detail });
const repository = /^[\w-]{1,100}\/[a-zA-Z0-9_][\w.-]{0,99}$/;
const maxFile = 1_048_576;

export function reader(repo: string, token: string, signal: AbortSignal): Read {
  if (!repository.test(repo) || !token) throw unsupported();
  const root = 'https://api.github.com/repos/' + repo;
  return async (path, shape) => {
    signal.throwIfAborted();
    const response = await fetch(root + path, {
      signal,
      redirect: 'error',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'GAIA-Activity',
      },
    });
    if (!response.ok) throw responseError(response);
    // Only the ancestry summary is used from Compare. Its changed files and commit pages are irrelevant.
    if (!path.startsWith('/compare/') && response.headers.get('link')?.includes('rel="next"'))
      throw unsupported();
    const parsed = shape.safeParse(await response.json());
    if (!parsed.success) throw unsupported();
    return parsed.data;
  };
}

export const tree = z.object({
  truncated: z.literal(false),
  tree: z.array(z.object({ path: z.string(), mode: z.string(), sha, size: z.number().optional() })),
});
const blob = z.object({ sha, encoding: z.literal('base64'), content: z.string().max(1_500_000) });
export const supported = new Set(['package-lock.json', 'yarn.lock', 'pnpm-lock.yaml']);
export type Entry = z.infer<typeof tree>['tree'][number];

export async function contents(read: Read, entry: Entry) {
  if (!['100644', '100755'].includes(entry.mode) || !entry.size || entry.size > maxFile) throw unsupported();
  const data = await read('/git/blobs/' + entry.sha, blob);
  const bytes = Buffer.from(data.content, 'base64');
  if (data.sha !== entry.sha || bytes.length !== entry.size) throw unsupported();
  return bytes.toString('utf8');
}

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as Record<string, unknown>;
}

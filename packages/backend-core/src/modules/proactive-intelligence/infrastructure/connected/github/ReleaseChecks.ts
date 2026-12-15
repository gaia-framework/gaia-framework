import { z } from 'zod';
import type { Proof, Tracker } from '../../../domain/continuity/Tracking.js';
import { SourceError, responseError } from '../SourceChecks.js';

export type Reader = <T>(
  path: string,
  token: string,
  schema: z.ZodType<T>,
  signal: AbortSignal,
) => Promise<T>;
type Package = Extract<Tracker, { kind: 'npm' | 'consumer' }>;
const publication = z.object({
  name: z.string(),
  version: z.string(),
  dist: z.object({
    integrity: z.string().regex(/^sha(?:256|384|512)-[a-z0-9+/]+=*$/i),
    tarball: z.string().url(),
  }),
});
export async function npmProof(t: Package, signal: AbortSignal): Promise<Proof> {
  const path =
    'https://registry.npmjs.org/' + encodeURIComponent(t.name) + '/' + encodeURIComponent(t.version);
  const res = await fetch(path, { redirect: 'error', signal, headers: { Accept: 'application/json' } });
  if (res.status === 404) return { done: false, detail: 'This version is not listed on public npm.' };
  if (!res.ok) throw responseError(res);
  const published = publication.parse(await res.json());
  const url = new URL(published.dist.tarball);
  if (
    published.name !== t.name ||
    published.version !== t.version ||
    url.origin !== 'https://registry.npmjs.org' ||
    url.username ||
    url.password
  )
    throw new SourceError('incomplete');
  return {
    done: true,
    detail: 'Published on public npm with integrity metadata.',
    url: 'https://www.npmjs.com/package/' + t.name + '/v/' + t.version,
  };
}
const release = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  published_at: z.string().datetime().nullable(),
  html_url: z.string(),
});
const file = z.object({
  type: z.literal('file'),
  path: z.string(),
  encoding: z.literal('base64'),
  content: z.string().max(1500000),
});
const dependencies = z.record(z.string(), z.string()).optional();
const manifest = z.object({
  dependencies,
  devDependencies: dependencies,
  peerDependencies: dependencies,
  optionalDependencies: dependencies,
  workspaces: z.unknown().optional(),
});
export async function readManifest(
  root: string,
  path: string,
  token: string,
  signal: AbortSignal,
  read: Reader,
  head?: string,
) {
  const data = await read(root + '/contents/' + path + (head ? '?ref=' + head : ''), token, file, signal);
  if (data.path !== path) throw new SourceError('incomplete');
  return manifest.parse(JSON.parse(Buffer.from(data.content, 'base64').toString('utf8')));
}
export function declarations(pkg: z.infer<typeof manifest>, name: string) {
  const groups = [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies, pkg.optionalDependencies];
  return groups.flatMap((group) => (group && Object.hasOwn(group, name) ? [group[name]] : []));
}

// Never echo registry URLs, file paths, auth fragments or arbitrary package metadata.
export function versionDeclaration(ranges: string[]) {
  return ranges.every((v) => v.length <= 64 && /^[~^]?\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(v))
    ? [...new Set(ranges)].join(', ')
    : undefined;
}

async function consumer(
  t: Extract<Tracker, { kind: 'consumer' }>,
  root: string,
  token: string,
  signal: AbortSignal,
  read: Reader,
): Promise<Proof> {
  const pkg = await readManifest(root, 'package.json', token, signal, read);
  const ranges = declarations(pkg, t.name);
  if (!ranges.length)
    return {
      done: false,
      detail: 'No direct declaration in the root package.json. Workspace packages have not been checked.',
    };
  const exact = ranges.every((v) => v === t.version);
  if (exact)
    return {
      done: true,
      detail: 'Root package.json pins the requested version. Build and installation are unverified.',
    };
  const simple = versionDeclaration(ranges);
  return {
    done: false,
    actionable: true,
    detail: simple
      ? 'Root package.json declares ' +
        simple +
        '. Review ' +
        t.name +
        '@' +
        t.version +
        ' and run compatibility tests before updating.'
      : 'A different declaration requires manual review. Check package.json and the lockfile.',
  };
}
export async function repositoryProof(
  t: Extract<Tracker, { kind: 'release' | 'consumer' }>,
  token: string,
  signal: AbortSignal,
  read: Reader,
): Promise<Proof> {
  const root = '/repos/' + t.repo;
  if (t.kind === 'consumer') return consumer(t, root, token, signal, read);
  const current = await read(root + '/releases/tags/' + encodeURIComponent(t.tag), token, release, signal);
  const url = 'https://github.com/' + t.repo + '/releases/tag/' + t.tag;
  if (current.tag_name !== t.tag || current.html_url.toLowerCase() !== url.toLowerCase())
    throw new SourceError('incomplete');
  return current.draft || !current.published_at || Date.parse(current.published_at) > Date.now()
    ? { done: false, detail: 'Release is not published.' }
    : { done: true, detail: 'GitHub release published ' + current.published_at + '.', url };
}

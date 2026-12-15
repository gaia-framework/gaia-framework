import { z } from 'zod';
import {
  compareDeclarations,
  type ConsumerEvidence,
  type Publication,
} from '../../../domain/continuity/Tracking.js';
import { SourceError } from '../SourceChecks.js';
import { declarations, readManifest, versionDeclaration, type Reader } from './ReleaseChecks.js';

interface SelectedRepository {
  id: number;
  full_name: string;
}
type Manifest = Awaited<ReturnType<typeof readManifest>>;
type Findings = Omit<ConsumerEvidence, 'source' | 'repository' | 'compatibilityFailure'>;
const headResponse = z
  .array(z.object({ sha: z.string().regex(/^[a-f0-9]{40}$/i), html_url: z.string() }))
  .length(1);
const identity = z.object({ id: z.number().int().positive(), full_name: z.string() });
const workspaceList = z.array(z.string().max(200)).max(100);
const workspaceConfig = z.union([workspaceList, z.object({ packages: workspaceList })]);
const directory = z.array(z.object({ type: z.string(), path: z.string() })).max(1000);
const checks = z.object({
  total_count: z.number().int().nonnegative(),
  check_runs: z
    .array(
      z.object({
        name: z.string().max(256),
        head_sha: z.string(),
        status: z.string(),
        conclusion: z.string().nullable(),
        completed_at: z.string().datetime().nullable(),
      }),
    )
    .max(100),
});
const maxWorkspaces = 8;
const safeSegment = (value: string) => /^[a-z0-9_@-][a-z0-9_.@-]{0,99}$/i.test(value);
const compatibility = /(?:^|[^a-z0-9])compat(?:ibility)?(?:$|[^a-z0-9])/i;

function matches(pkg: Manifest, manifest: string, targets: Publication[]): Findings[] {
  return targets.flatMap((target) => {
    const ranges = declarations(pkg, target.name);
    if (!ranges.length) return [];
    return [
      {
        target,
        manifest,
        declaration: versionDeclaration(ranges) ?? 'nonstandard declaration',
        relation: compareDeclarations(ranges, target.version),
      },
    ];
  });
}

/** Inspect declared workspace paths only. No recursive repository crawl or package installation. */
function workspacePaths(value: unknown) {
  const config = workspaceConfig.safeParse(value);
  if (!config.success) return [];
  const paths = Array.isArray(config.data) ? config.data : config.data.packages;
  if (paths.some((p) => p.startsWith('!'))) return [];
  return paths.filter((p) => {
    const parts = p.split('/');
    if (parts.at(-1) === '*') parts.pop();
    return parts.length > 0 && parts.length <= 4 && parts.every(safeSegment);
  });
}

export function compatibilityState(
  data: z.infer<typeof checks>,
  head: string,
): NonNullable<ConsumerEvidence['compatibility']> {
  if (data.total_count !== data.check_runs.length || data.check_runs.some((c) => c.head_sha !== head))
    return 'unknown';
  const relevant = data.check_runs.filter((c) => compatibility.test(c.name));
  const finished = (r: (typeof relevant)[number]) =>
    r.status === 'completed' && r.completed_at && Date.parse(r.completed_at) <= Date.now();
  if (relevant.some((r) => finished(r) && r.conclusion === 'failure')) return 'failed';
  if (relevant.some((r) => r.status !== 'completed')) return 'pending';
  return relevant.length && relevant.every((r) => finished(r) && r.conclusion === 'success')
    ? 'passed'
    : 'unknown';
}

const lockfile = z.object({
  type: z.literal('file'),
  path: z.literal('package-lock.json'),
  encoding: z.literal('base64'),
  content: z.string().max(1500000),
});
const lock = z.object({
  lockfileVersion: z.union([z.literal(2), z.literal(3)]),
  packages: z.record(
    z.string(),
    z.object({ version: z.string().max(100).optional(), link: z.boolean().optional() }),
  ),
});
async function resolvedPackages(
  root: string,
  head: string,
  token: string,
  signal: AbortSignal,
  read: Reader,
) {
  const data = await read(root + '/contents/package-lock.json?ref=' + head, token, lockfile, signal);
  return lock.parse(JSON.parse(Buffer.from(data.content, 'base64').toString('utf8'))).packages;
}
function resolvedVersion(
  packages: Awaited<ReturnType<typeof resolvedPackages>> | undefined,
  finding: Findings,
) {
  if (!packages) return;
  const suffix = 'node_modules/' + finding.target.name;
  const parts = finding.manifest.split('/').slice(0, -1);
  for (let i = parts.length; i >= 0; i--) {
    const row = packages[[...parts.slice(0, i), suffix].join('/')];
    if (row)
      return !row.link && row.version && /^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.-]+)?$/.test(row.version)
        ? row.version
        : undefined;
  }
}

/** Bind manifests and checks to the same default-branch commit and reject a changed repository. */
export class ConsumerDiscovery {
  private readonly root: string;
  constructor(
    private readonly repo: SelectedRepository,
    private readonly token: string,
    private readonly signal: AbortSignal,
    private readonly read: Reader,
  ) {
    const path = repo.full_name.split('/');
    if (path.length !== 2 || !path.every(safeSegment)) throw new SourceError('blocked');
    this.root = '/repos/' + repo.full_name;
  }

  async inspect(source: string, targets: Publication[]): Promise<ConsumerEvidence[]> {
    const head = await this.head();
    const root = await readManifest(this.root, 'package.json', this.token, this.signal, this.read, head);
    const findings = matches(root, 'package.json', targets);
    const paths = await this.workspaces(root.workspaces, head);
    for (const path of paths) {
      this.signal.throwIfAborted();
      const pkg = await readManifest(this.root, path, this.token, this.signal, this.read, head).catch(
        () => undefined,
      );
      if (pkg) findings.push(...matches(pkg, path, targets));
    }
    if (!findings.length) return [];
    const [state, packages] = await Promise.all([
      this.compatibilityStatus(head),
      resolvedPackages(this.root, head, this.token, this.signal, this.read).catch(() => undefined),
    ]);
    await this.revalidate(head);
    return findings.map((finding) => ({
      ...finding,
      repository: this.repo.full_name,
      source,
      compatibilityFailure: state === 'failed',
      compatibility: state,
      head,
      resolved: resolvedVersion(packages, finding),
    }));
  }

  private async head() {
    const [commit] = await this.read(
      this.root + '/commits?per_page=1',
      this.token,
      headResponse,
      this.signal,
    );
    const expected = 'https://github.com/' + this.repo.full_name + '/commit/' + commit.sha;
    if (commit.html_url.toLowerCase() !== expected.toLowerCase()) throw new SourceError('incomplete');
    return commit.sha;
  }

  private async revalidate(head: string) {
    const current = await this.read(this.root, this.token, identity, this.signal);
    if (
      current.id !== this.repo.id ||
      current.full_name !== this.repo.full_name ||
      (await this.head()) !== head
    )
      throw new SourceError('incomplete');
  }

  private async workspaces(value: unknown, head: string) {
    const paths = new Set<string>();
    for (const path of workspacePaths(value).slice(0, maxWorkspaces)) {
      this.signal.throwIfAborted();
      if (paths.size >= maxWorkspaces) break;
      if (!path.endsWith('/*')) paths.add(path + '/package.json');
      else {
        const parent = path.slice(0, -2);
        const children = await this.children(parent, head);
        for (const child of children.slice(0, maxWorkspaces - paths.size)) paths.add(child + '/package.json');
      }
    }
    return paths;
  }

  private async children(parent: string, head: string) {
    const endpoint = this.root + '/contents/' + parent + '?ref=' + head;
    const rows = await this.read(endpoint, this.token, directory, this.signal).catch(() => []);
    return rows
      .filter(
        (row) =>
          row.type === 'dir' &&
          row.path.startsWith(parent + '/') &&
          safeSegment(row.path.slice(parent.length + 1)),
      )
      .map((row) => row.path)
      .sort();
  }

  private async compatibilityStatus(head: string) {
    const endpoint = this.root + '/commits/' + head + '/check-runs?filter=latest&per_page=100';
    const current = await this.read(endpoint, this.token, checks, this.signal).catch(() => undefined);
    return current ? compatibilityState(current, head) : ('unknown' as const);
  }
}

import { verifyProvenance } from './release/Provenance.js';
import { assetDigest } from './AssetDigest.js';
import { load } from 'js-yaml';
import { z } from 'zod';
import { tracker } from '../../proactive-intelligence/domain/continuity/Tracking.js';
import { releaseGate, type ReleaseGate } from '../domain/ReleaseGate.js';
import { SourceError } from '../../proactive-intelligence/infrastructure/connected/SourceChecks.js';
import {
  type Result,
  contents,
  reader,
  record,
  sha,
  supported,
  tree,
  unsupported,
  unverified,
  verified,
} from './release/GitHub.js';
import { readiness } from './release/Readiness.js';
import { revision } from './release/Revision.js';
import { dependency } from './release/Dependency.js';

const pull = z.object({
  number: z.number().int().positive(),
  head: z.object({ sha }),
  base: z.object({ repo: z.object({ full_name: z.string() }) }),
});
const checkPage = z.object({
  total_count: z.number().int().nonnegative(),
  check_runs: z
    .array(
      z.object({
        name: z.string(),
        head_sha: sha,
        status: z.string(),
        conclusion: z.string().nullable(),
      }),
    )
    .max(100),
});

async function check(label: string, token: string, signal: AbortSignal): Promise<Result> {
  const [, target, head, ...rest] = label.split(' ');
  const pr = tracker('pr ' + target);
  const name = rest.join(' ');
  if (pr?.kind !== 'pr' || !sha.safeParse(head).success || !name) throw unsupported();
  const read = reader(pr.repo, token, signal);
  const currentHead = async () => {
    const current = await read('/pulls/' + pr.number, pull);
    if (current.number !== pr.number || current.base.repo.full_name.toLowerCase() !== pr.repo.toLowerCase()) {
      throw unsupported();
    }
    return current.head.sha.toLowerCase() === head.toLowerCase();
  };
  const stale = unverified('The pull request head changed. Review the new revision.');
  if (!(await currentHead())) return stale;
  const page = await read('/commits/' + head + '/check-runs?filter=latest&per_page=100', checkPage);
  if (page.total_count !== page.check_runs.length) throw unsupported();
  const matches = page.check_runs.filter(
    (run) => run.name === name && run.head_sha.toLowerCase() === head.toLowerCase(),
  );
  if (matches.length !== 1) return unverified('The named check is missing or ambiguous on this revision.');
  const [run] = matches;
  if (run.status !== 'completed' || run.conclusion !== 'success') {
    return unverified('The named check has not completed successfully on this revision.');
  }
  if (!(await currentHead())) return stale;
  return verified('The named check passed on the current pull request head ' + head + '.');
}

const release = z.object({
  tag_name: z.string(),
  draft: z.boolean(),
  published_at: z.iso.datetime().nullable(),
  html_url: z.string(),
  assets: z.array(
    z.object({
      id: z.number().int().positive(),
      name: z.string(),
      state: z.string(),
      size: z.number().int().nonnegative(),
      digest: z.string().nullable().optional(),
    }),
  ),
});

async function asset(label: string, token: string, signal: AbortSignal): Promise<Result> {
  const [, repo, tag, ...parts] = label.split(' ');
  const target = tracker('release ' + repo + ' ' + tag);
  const [name, pin, ...extra] = parts;
  if (extra.length || (pin && !/^sha256:[a-f0-9]{64}$/.test(pin))) throw unsupported();
  if (target?.kind !== 'release' || !name || /[/\\\r\n]/.test(name)) throw unsupported();
  const read = reader(repo, token, signal);
  const result = await read('/releases/tags/' + encodeURIComponent(tag), release);
  const expected = 'https://github.com/' + repo + '/releases/tag/' + tag;
  if (result.tag_name !== tag || result.html_url.toLowerCase() !== expected.toLowerCase())
    throw unsupported();
  if (result.draft || !result.published_at || Date.parse(result.published_at) > Date.now()) {
    return unverified('This release has not been published.');
  }
  const files = result.assets.filter((file) => file.name === name);
  if (files.length !== 1 || files[0].state !== 'uploaded' || files[0].size === 0) {
    return unverified('The exact asset has not finished uploading to this release.');
  }
  if (pin) {
    const selected = files[0];
    if (selected.digest && selected.digest !== pin) return unverified('The published digest changed.');
    const actual = await assetDigest(repo, selected, token, signal);
    if (actual !== pin)
      return unverified('The downloaded release asset does not match the approved SHA-256.');
    const current = await read('/releases/tags/' + encodeURIComponent(tag), release);
    const same = current.assets.filter((file) => file.name === name);
    if (
      current.draft ||
      current.published_at !== result.published_at ||
      current.tag_name !== tag ||
      same.length !== 1 ||
      same[0].id !== selected.id ||
      same[0].size !== selected.size ||
      same[0].digest !== selected.digest ||
      same[0].state !== 'uploaded'
    )
      return unverified('The release changed during verification.');
    return verified(
      'Verified ' + selected.size + ' bytes of release asset ' + selected.id + ' against ' + actual + '.',
    );
  }
  return verified(
    'Published release contains the requested asset (ID ' + files[0].id + ', ' + files[0].size + ' bytes).',
  );
}

function npmLock(root: Record<string, unknown>, name: string) {
  const key = 'node_modules/' + name;
  if (root.lockfileVersion === 1) return [record(record(root.dependencies)[name]).version];
  if (root.lockfileVersion !== 2 && root.lockfileVersion !== 3) return [];
  return Object.entries(record(root.packages))
    .filter(([path]) => path === key || path.endsWith('/' + key))
    .map(([, value]) => record(value).version);
}

function yarnLock(root: Record<string, unknown>, name: string) {
  if (!Object.hasOwn(root, '__metadata')) return [];
  return Object.entries(root)
    .filter(([descriptor]) => descriptor.split(', ').some((part) => part.startsWith(name + '@npm:')))
    .map(([, value]) => {
      const { version, resolution } = record(value);
      return resolution === name + '@npm:' + version ? version : undefined;
    });
}

function pnpmLock(root: Record<string, unknown>, name: string) {
  if (String(root.lockfileVersion) !== '9.0') return [];
  return Object.keys(record(root.packages))
    .filter((coordinate) => coordinate.startsWith(name + '@'))
    .map((coordinate) => coordinate.slice(name.length + 1));
}

function versions(path: string, text: string, name: string): unknown[] {
  try {
    if (path === 'package-lock.json') return npmLock(record(JSON.parse(text)), name);
    const parsed = record(load(text));
    return path === 'yarn.lock' ? yarnLock(parsed, name) : pnpmLock(parsed, name);
  } catch {
    throw unsupported();
  }
}

async function lock(label: string, token: string, signal: AbortSignal): Promise<Result> {
  const target = tracker('consumer ' + label.slice('lock '.length));
  if (target?.kind !== 'consumer') throw unsupported();
  const read = reader(target.repo, token, signal);
  const root = async () => read('/git/trees/HEAD', tree);
  const files = (await root()).tree.filter((entry) => supported.has(entry.path));
  if (files.length !== 1) return unverified('A single supported root lockfile is required.');
  const [entry] = files;
  const values = versions(entry.path, await contents(read, entry), target.name);
  if (!values.length || values.some((version) => version !== target.version)) {
    return unverified(
      'The requested version is missing, ambiguous or not pinned consistently in the root lockfile.',
    );
  }
  const current = (await root()).tree.filter((file) => supported.has(file.path));
  if (current.length !== 1 || current[0].sha !== entry.sha || current[0].path !== entry.path) {
    return unverified('The lockfile changed during verification.');
  }
  return verified(
    'The root ' +
      entry.path +
      ' at blob ' +
      entry.sha +
      ' resolves the requested version. Installation and builds are separate checks.',
  );
}

export async function releaseEvidence(label: string, token: string, signal: AbortSignal): Promise<Result> {
  if (label.length > 240 || /[\r\n]/.test(label)) throw unsupported();
  if (label.startsWith('checks ')) return check(label, token, signal);
  if (label.startsWith('asset ')) return asset(label, token, signal);
  if (label.startsWith('lock ')) return lock(label, token, signal);
  const gate = releaseGate(label);
  if (!gate) throw unsupported();
  try {
    return await readGate(gate, token, signal);
  } catch (error) {
    if (!(error instanceof SourceError)) throw error;
    if (error.status === 'blocked') return unverified(handoff[gate.kind]);
    if (error.status === 'incomplete')
      return unverified(
        'GitHub returned incomplete or inconsistent evidence. Inspect the pinned target and recheck.',
      );
    throw error;
  }
}

const handoff: Record<ReleaseGate['kind'], string> = {
  provenance: 'Check repository access and npm provenance before continuing.',
  ready:
    'Check that the PR exists and GitHub permits reading its reviews, statuses and checks. Then recheck readiness.',
  merged:
    'Check the PR and target branch on GitHub. Verify pull request and contents read access before retrying.',
  sync: 'Check the branch and commit in GitHub and confirm contents read access.',
  published: 'Check the release and its tag in GitHub and confirm contents read access.',
  build: 'Check the job for this commit in GitHub Actions and confirm checks read access.',
  dependency: 'Check this commit and package workspace in GitHub and confirm contents read access.',
};

async function readGate(gate: ReleaseGate, token: string, signal: AbortSignal) {
  const read = reader(gate.repo, token, signal);
  if (gate.kind === 'provenance') return verifyProvenance(gate, read, signal);
  if (gate.kind === 'ready') return readiness(gate, read, token, signal);
  if (gate.kind === 'dependency') return dependency(gate, read);
  return revision(gate, read);
}

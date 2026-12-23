import { createReadStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { GitExecFile } from './index.js';
import { managedGitArguments, managedGitEnvironment, redactManagedGitOutput } from './ManagedGitCommand.js';
import { assertBranch, parseAdvertisement } from './ManagedGitPush.js';
import { observeManagedGitRepository, revalidateManagedGitRepository, type ManagedGitRepositoryBinding } from './ManagedGitRepository.js';

interface Credential { token: string; expiresAt?: string }
interface Result { stdout: string; stderr: string; exitCode: number }
export interface ManagedFetchInput {
  localDocker?: boolean;
  /** Preserve the authenticated all-head bundle for an isolated Local Docker delivery. */
  stageBundle?: (bundle: string) => Promise<void>;
  root: string;
  cwd: string;
  repoUrl: string;
  remote: string;
  branch?: string;
  readCredential: () => Promise<Credential>;
  executeGit: GitExecFile;
}
const CONFIG = '[core]\nrepositoryformatversion = 0\nbare = true\n';
const OID = /^[a-f0-9]{40}$/;
const ZERO = '0'.repeat(40);
const LOCAL = ['--no-replace-objects', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
  '-c', 'commit.gpgSign=false', '-c', 'protocol.allow=never', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false'];

export interface ManagedFetchObservation { repositorySha256: string; tracking: Record<string, string> }

/** Local Docker retains deleted branches across fetches. The live advertisement still has its own 256-head limit. */
export function trackingRefLimit(localDocker = false): number {
  return localDocker ? 4096 : 256;
}

/** Credential-free observation for a later isolated bundle delivery. */
export async function observeManagedFetch(input: ManagedFetchInput): Promise<ManagedFetchObservation> {
  const binding = await observeManagedGitRepository(input.root, input.cwd, (args, cwd) => command(input, cwd, args));
  const layout = await revalidateSource(input, binding);
  const refs = await command(input, binding.cwd, [...binding.gitArguments, 'for-each-ref',
    '--format=%(refname)%00%(objectname)%00%(symref)', '--', `refs/remotes/${input.remote}/`]);
  const tracking: Record<string, string> = {};
  const limit = trackingRefLimit(input.localDocker);
  let count = 0;
  for (const line of refs.stdout.split('\n').filter(Boolean)) {
    const [ref, oid, symbolic] = line.split('\0');
    // A normal local clone has an origin/HEAD alias. Never select this alias as a writable tracking ref.
    if (input.localDocker && ref === `refs/remotes/${input.remote}/HEAD` && symbolic?.startsWith(`refs/remotes/${input.remote}/`)) continue;
    if (!ref?.startsWith(`refs/remotes/${input.remote}/`) || !oid || !OID.test(oid) || symbolic) throw refusal('aliased tracking ref');
    if (++count > limit) throw refusal('tracking ref limit');
    tracking[ref] = oid;
  }

  return { repositorySha256: createHash('sha256').update(JSON.stringify({ binding, layout })).digest('hex'), tracking };
}

/** Objects are imported without credentials; only one original tracking ref is published by CAS. */
export async function importManagedFetch(input: ManagedFetchInput, original: ManagedFetchObservation,
  branch: string, oid: string, bundle: string, beforeMutation: () => void, fetchedHeads = 1): Promise<Result> {
  assertBranch(branch);
  if (!OID.test(oid)) throw refusal('invalid selected commit');
  const current = await observeManagedFetch(input);
  if (current.repositorySha256 !== original.repositorySha256 || JSON.stringify(current.tracking) !== JSON.stringify(original.tracking)) {
    throw refusal('repository or tracking refs changed before delivery');
  }
  const binding = await observeManagedGitRepository(input.root, input.cwd, (args, cwd) => command(input, cwd, args));
  const target = `refs/remotes/${input.remote}/${branch}`, layout = await revalidateSource(input, binding, target);
  const previous = original.tracking[target] ?? ZERO;
  if (await trackingTip(input, binding, target) !== previous) throw refusal('original tracking ref changed');
  const identity = await fingerprint(bundle);
  beforeMutation();
  await importObjects(input, binding, bundle, identity, target, layout);
  await command(input, binding.cwd, [...binding.gitArguments, 'cat-file', '-e', `${oid}^{commit}`]);
  await revalidateManagedGitRepository(binding, (args, cwd) => command(input, cwd, args));
  if (await revalidateSource(input, binding, target) !== layout) throw refusal('source metadata identity changed');
  await command(input, binding.cwd, [...binding.gitArguments, '-c', 'core.logAllRefUpdates=false', 'update-ref', '--no-deref', target, oid, previous]);

  return success(fetchedHeads, target, oid);
}

/** Acquire in a fresh credential context, import without credentials, then CAS one tracking ref. */
export async function executeManagedFetch(input: ManagedFetchInput): Promise<Result> {
  assertBranch(input.remote);
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(input.remote)) throw refusal('unsupported remote name');
  if (input.branch !== undefined) assertBranch(input.branch);
  const readGit = (args: readonly string[], cwd: string) => command(input, cwd, args);
  const binding = await observeManagedGitRepository(input.root, input.cwd, readGit);
  await revalidateSource(input, binding);
  const temporary = await mkdtemp(path.join(tmpdir(), 'gaia-managed-fetch-'));
  try {
    return await fetchInto(input, binding, temporary);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function fetchInto(input: ManagedFetchInput, binding: ManagedGitRepositoryBinding, temporary: string): Promise<Result> {
  const git = path.join(temporary, 'repository.git');
  const templates = path.join(temporary, 'templates');
  await mkdir(templates, { mode: 0o700 });
  await command(input, temporary, ['init', '--bare', `--template=${templates}`, '--', git]);
  await writeFile(path.join(git, 'config'), CONFIG, { mode: 0o600 });
  const credential = await input.readCredential();
  const advertisement = parseAdvertisement((await transport(input, git,
    ['ls-remote', '--symref', '--', input.repoUrl, 'HEAD', 'refs/heads/*'], credential)).stdout);
  if (advertisement.heads.size > 256) throw refusal('remote branch limit');
  if (advertisement.heads.size === 0 && input.branch === undefined) return success(0);
  const selected = input.branch === undefined ? advertisement.defaultRef : `refs/heads/${input.branch}`;
  if (!selected || !advertisement.heads.has(selected)) throw refusal('requested or default branch is unavailable');
  const target = `refs/remotes/${input.remote}/${selected.slice('refs/heads/'.length)}`;
  const layout = await revalidateSource(input, binding, target);
  const previous = await trackingTip(input, binding, target);
  await acquire(input, git, advertisement.heads, credential);
  const bundle = path.join(temporary, 'objects.bundle');
  await command(input, git, [`--git-dir=${git}`, 'bundle', 'create', bundle, ...advertisement.heads.keys()]);
  const identity = await fingerprint(bundle);
  await importObjects(input, binding, bundle, identity, target, layout);
  const tip = advertisement.heads.get(selected)!;
  await command(input, binding.cwd, [...binding.gitArguments, 'cat-file', '-e', `${tip}^{commit}`]);
  await revalidateManagedGitRepository(binding, (args, cwd) => command(input, cwd, args));
  if (await revalidateSource(input, binding, target) !== layout) throw refusal('source metadata identity changed');
  await command(input, binding.cwd, [...binding.gitArguments, '-c', 'core.logAllRefUpdates=false',
    'update-ref', '--no-deref', target, tip, previous]);

  await input.stageBundle?.(bundle);
  return success(advertisement.heads.size, target, tip);
}

async function acquire(input: ManagedFetchInput, git: string, heads: Map<string, string>, credential: Credential): Promise<void> {
  await transport(input, git, ['-c', 'fetch.fsckObjects=true', '-c', 'transfer.fsckObjects=true',
    'fetch', '--atomic', '--no-tags', '--no-write-fetch-head', '--no-recurse-submodules',
    '--no-auto-maintenance', '--no-write-commit-graph', '--', input.repoUrl,
    ...[...heads].map(([ref, oid]) => `${oid}:${ref}`)], credential);
  for (const [ref, expected] of heads) {
    const actual = (await command(input, git, [`--git-dir=${git}`, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`])).stdout.trim();
    if (actual !== expected) throw refusal('acquired branch differs from advertisement');
  }
  await command(input, git, [`--git-dir=${git}`, 'fsck', '--strict', '--no-reflogs']);
}

async function importObjects(input: ManagedFetchInput, binding: ManagedGitRepositoryBinding,
  bundle: string, identity: string, target: string, layout: string): Promise<void> {
  await revalidateManagedGitRepository(binding, (args, cwd) => command(input, cwd, args));
  if (await revalidateSource(input, binding, target) !== layout) throw refusal('source metadata identity changed');
  if (await fingerprint(bundle) !== identity) throw refusal('private bundle changed');
  await command(input, binding.cwd, [...binding.gitArguments, 'bundle', 'verify', bundle]);
  await command(input, binding.cwd, [...binding.gitArguments, 'bundle', 'unbundle', bundle]);
  if (await fingerprint(bundle) !== identity) throw refusal('private bundle changed during import');
}

async function trackingTip(input: ManagedFetchInput, binding: ManagedGitRepositoryBinding, target: string): Promise<string> {
  const result = await command(input, binding.cwd, [...binding.gitArguments, 'for-each-ref',
    '--format=%(refname)%00%(objectname)%00%(symref)', '--', target]);
  const rows = result.stdout.trim().split(/\r?\n/).filter(Boolean).map(row => row.split('\0'));
  const matches = rows.filter(row => row[0] === target);
  if (matches.length === 0) return ZERO;
  if (matches.length !== 1 || !OID.test(matches[0]![1] ?? '') || matches[0]![2]) throw refusal('aliased tracking ref');

  return matches[0]![1]!;
}

async function revalidateSource(input: ManagedFetchInput, binding: ManagedGitRepositoryBinding, target?: string): Promise<string> {
  await revalidateManagedGitRepository(binding, (args, cwd) => command(input, cwd, args));
  const refStorage = await filesRefStorage(input, binding, target);
  const layout = await sourceLayout(binding, target);
  const format = await command(input, binding.cwd, [...binding.gitArguments, 'rev-parse', '--show-object-format']);
  if (format.stdout.trim() !== 'sha1') throw refusal('unsupported source object format');
  const replacements = await command(input, binding.cwd, [...binding.gitArguments, 'for-each-ref', '--format=%(refname)', 'refs/replace/']);
  if (replacements.stdout.trim()) throw refusal('replacement refs');

  return JSON.stringify({ refStorage, layout });
}

/** A successful full listing distinguishes absent default from command/read failure on older Git. */
async function filesRefStorage(input: ManagedFetchInput, binding: ManagedGitRepositoryBinding, target?: string): Promise<string> {
  const result = await command(input, binding.cwd, [...binding.gitArguments, 'config', '--null', '--list', '--includes']);
  const declaration = filesDeclaration(result.stdout);
  const names = ['refs', 'packed-refs', 'logs', ...(target ? [target, `logs/${target}`] : [])];
  const locations: string[] = [];
  for (const name of names) {
    const observed = (await command(input, binding.cwd, [...binding.gitArguments,
      'rev-parse', '--path-format=absolute', '--git-path', name])).stdout.replace(/\r?\n$/, '');
    if (!path.isAbsolute(observed) || /[\r\n\0]/.test(observed)
      || path.resolve(observed) !== path.join(binding.commonDirectory, name)) throw refusal('nondefault reference storage path');
    locations.push(path.resolve(observed));
  }

  return JSON.stringify({ declaration, locations });
}

function filesDeclaration(output: string): string {
  if (Buffer.byteLength(output) > 1024 * 1024 || (output && !output.endsWith('\0'))) {
    throw refusal('unrecognized effective reference storage configuration');
  }
  const declarations = output.split('\0').slice(0, -1).flatMap(row => {
    const separator = row.indexOf('\n');
    const key = separator < 0 ? row : row.slice(0, separator);
    return key.toLowerCase() === 'extensions.refstorage' ? [separator < 0 ? undefined : row.slice(separator + 1)] : [];
  });
  if (declarations.length === 0) return 'absent-default-files';
  if (declarations.length === 1 && declarations[0] === 'files') return 'explicit-files';
  throw refusal('unsupported or ambiguous reference storage declaration');
}

/** Deliberately supports ordinary self-contained SHA-1 .git directories only, like managed push. */
async function sourceLayout(binding: ManagedGitRepositoryBinding, target?: string): Promise<string> {
  const git = path.join(binding.worktree, '.git');
  if (git !== binding.gitDirectory || git !== binding.commonDirectory) throw refusal('linked or separate Git metadata');
  await directory(git);
  await rejectMarkers(git);
  for (const name of ['objects', 'objects/pack', 'objects/info', 'refs']) await directory(path.join(git, name));
  await optionalDirectory(path.join(git, 'refs/replace'));
  await optionalDirectory(path.join(git, 'logs'));
  for (let prefix = 0; prefix < 256; prefix++) await optionalDirectory(path.join(git, 'objects', prefix.toString(16).padStart(2, '0')));
  await optionalRegular(path.join(git, 'packed-refs'));
  const packNames = await readdir(path.join(git, 'objects/pack'));
  if (packNames.length > 4096) throw refusal('existing pack entry limit');
  for (const name of packNames) await optionalRegular(path.join(git, 'objects/pack', name));
  if (target) {
    await targetPath(git, target);
    await targetPath(git, `logs/${target}`);
  }

  return layoutIdentity(git, target);
}

async function rejectMarkers(git: string): Promise<void> {
  for (const marker of ['shallow', 'commondir', 'info/grafts', 'objects/info/alternates', 'objects/info/http-alternates']) {
    if (await metadata(path.join(git, marker))) throw refusal(`unsupported graph authority: ${marker}`);
  }
  const replacements = path.join(git, 'refs/replace');
  await optionalDirectory(replacements);
  if (await metadata(replacements) && (await readdir(replacements)).length) throw refusal('replacement refs');
  if ((await readdir(path.join(git, 'objects/pack'))).some(name => name.endsWith('.promisor'))) throw refusal('partial repository');
}

async function layoutIdentity(git: string, target?: string): Promise<string> {
  const paths = [git, ...['objects', 'objects/pack', 'objects/info', 'refs', 'packed-refs', 'logs'].map(part => path.join(git, part))];
  for (let prefix = 0; prefix < 256; prefix++) paths.push(path.join(git, 'objects', prefix.toString(16).padStart(2, '0')));
  if (target) for (const ref of [target, `logs/${target}`]) {
    const parts = ref.split('/');
    for (let count = 1; count <= parts.length; count++) paths.push(path.join(git, ...parts.slice(0, count)));
  }
  const observations = await Promise.all(paths.map(async value => {
    const stat = await metadata(value);
    return [value, stat ? `${stat.dev}:${stat.ino}:${stat.nlink}` : 'absent'];
  }));

  return JSON.stringify(observations);
}

async function targetPath(git: string, ref: string): Promise<void> {
  const parts = ref.split('/');
  for (let count = 1; count < parts.length; count++) await optionalDirectory(path.join(git, ...parts.slice(0, count)));
  const file = path.join(git, ...parts);
  await optionalRegular(file);
  if (await metadata(file) && (await readFile(file, 'utf8')).startsWith('ref:')) throw refusal('symbolic tracking ref');
}

async function metadata(value: string) {
  try { return await lstat(value, { bigint: true }); } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function directory(value: string): Promise<void> {
  const stat = await lstat(value);
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(value) !== value) throw refusal('aliased metadata directory');
}

async function optionalDirectory(value: string): Promise<void> {
  if (await metadata(value)) await directory(value);
}

async function optionalRegular(value: string): Promise<void> {
  const stat = await metadata(value);
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || await realpath(value) !== value)) {
    throw refusal('aliased metadata file');
  }
}

async function fingerprint(value: string): Promise<string> {
  const before = await lstat(value, { bigint: true });
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n) throw refusal('private bundle alias');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(value)) hash.update(chunk);
  const after = await lstat(value, { bigint: true });
  const identity = (stat: typeof before) => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  if (identity(before) !== identity(after)) throw refusal('private bundle changed while hashing');

  return `${identity(after)}:${hash.digest('hex')}`;
}

async function transport(input: ManagedFetchInput, git: string, args: string[], credential: Credential): Promise<Result> {
  if (!credential.token || (credential.expiresAt !== undefined
    && (!Number.isFinite(Date.parse(credential.expiresAt)) || Date.parse(credential.expiresAt) <= Date.now()))) throw refusal('invalid read credential');
  if (await readFile(path.join(git, 'config'), 'utf8') !== CONFIG) throw refusal('private transport config changed');
  return command(input, git, [`--git-dir=${git}`, ...managedGitArguments(input.repoUrl), ...args], credential);
}

function command(input: ManagedFetchInput, cwd: string, args: readonly string[], credential?: Credential): Promise<Result> {
  const env = { ...managedGitEnvironment(credential?.token), GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_GRAFT_FILE: '/dev/null' };
  return new Promise((resolve, reject) => input.executeGit('git', [...LOCAL, ...args], { cwd, env }, (error, stdout, stderr) => {
    const redact = (value: string) => credential ? redactManagedGitOutput(value, credential.token) : value;
    if (error) return reject(new Error(redact(error.message || 'Managed fetch command failed')));
    resolve({ stdout: redact(stdout || ''), stderr: redact(stderr || ''), exitCode: 0 });
  }));
}

function success(fetchedHeads: number, updatedRef?: string, objectId?: string): Result {
  return { stdout: JSON.stringify({ fetchedHeads, updatedRef, objectId }), stderr: '', exitCode: 0 };
}

function refusal(reason: string): Error { return new Error(`workspace_git_fetch_refused: ${reason}`); }

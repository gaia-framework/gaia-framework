import { lstat, mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { BigIntStats } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { GitExecFile } from './index.js';
import { managedGitArguments, managedGitEnvironment, redactManagedGitOutput } from './ManagedGitCommand.js';

interface Credential { token: string; expiresAt?: string }
interface Result { stdout: string; stderr: string; exitCode: number }
interface PushInput {
  cwd: string;
  repoUrl: string;
  branch?: string;
  executeGit: GitExecFile;
  readCredential: () => Promise<Credential>;
  writeCredential: () => Promise<Credential>;
  validateMetadata: (value: string) => void;
  /** Only Local Docker can request unreferenced, previously fetched commits from its workload. */
  supplyBaselines?: (missing: readonly string[]) => Promise<void>;
}
interface Advertisement { heads: Map<string, string>; defaultRef?: string }
interface Selection { source: string; destination: string }
const OBJECT_ID = /^[a-f0-9]{40}$/;
const CONFIG = '[core]\nrepositoryformatversion = 0\nbare = true\n';
const LOCAL_ARGUMENTS = ['--no-replace-objects', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

/** Workspace config and object readers never receive the minted transport credentials. */
export async function executeManagedPush(input: PushInput): Promise<Result> {
  const sourceGit = await sourceRepository(input);
  const selection = await selectSource(input, sourceGit);
  const temporary = await mkdtemp(path.join(tmpdir(), 'gaia-managed-push-'));
  try {
    const snapshot = await snapshotSource(input, sourceGit, selection, temporary);
    const credential = await input.readCredential();
    const advertised = parseAdvertisement((await command(input, snapshot,
      ['ls-remote', '--symref', '--', input.repoUrl, 'HEAD', 'refs/heads/*'], credential)).stdout);
    const baselines = baselinesFor(advertised, selection.destination);
    if (input.supplyBaselines && baselines.length) {
      const known = await command(input, sourceGit, ['rev-list', '--no-walk=unsorted', '--ignore-missing', ...baselines]);
      const present = new Set(known.stdout.trim().split(/\r?\n/));
      const missing = baselines.filter(oid => !present.has(oid));
      if (missing.length) await input.supplyBaselines(missing);
    }
    await materializeBaselines(input, sourceGit, snapshot, baselines);
    await validateHistory(input, snapshot, selection, baselines, advertised.heads.has(selection.destination));
    const writeCredential = await input.writeCredential();
    const previous = advertised.heads.get(selection.destination) ?? '';
    return await command(input, snapshot, ['push', '--porcelain', '--no-follow-tags',
      `--force-with-lease=${selection.destination}:${previous}`, '--', input.repoUrl,
      `${selection.source}:${selection.destination}`], writeCredential);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

async function sourceRepository(input: PushInput): Promise<string> {
  if (await realpath(input.cwd) !== path.resolve(input.cwd)) throw refusal('noncanonical repository');
  const git = path.join(input.cwd, '.git');
  const metadata = await lstat(git);
  if (!metadata.isDirectory() || metadata.isSymbolicLink() || await realpath(git) !== git) {
    throw refusal('external or linked git directory');
  }
  await rejectGraphOverrides(git);
  const shallow = await command(input, git, ['rev-parse', '--is-shallow-repository']);
  if (shallow.stdout.trim() !== 'false') throw refusal('shallow repository');
  const replacements = await command(input, git, ['for-each-ref', '--format=%(refname)', 'refs/replace/']);
  if (replacements.stdout.trim()) throw refusal('replacement refs');

  return git;
}

async function rejectGraphOverrides(git: string): Promise<void> {
  for (const marker of ['shallow', 'commondir', 'info/grafts', 'objects/info/alternates', 'objects/info/http-alternates']) {
    try {
      await lstat(path.join(git, marker));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    throw refusal(`unsupported graph authority: ${marker}`);
  }
}

async function selectSource(input: PushInput, git: string): Promise<Selection> {
  const branch = input.branch ?? (await command(input, git, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim();
  assertBranch(branch);
  const destination = `refs/heads/${branch}`;
  await command(input, git, ['check-ref-format', destination]);
  const source = (await command(input, git, ['rev-parse', '--verify', '--end-of-options', `${destination}^{commit}`])).stdout.trim();
  if (!OBJECT_ID.test(source)) throw refusal('unsupported commit identity');

  return { source, destination };
}

export function assertBranch(branch: string): void {
  if (!branch || branch.length > 255 || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch)
    || branch.includes('..') || branch.includes('//') || branch.endsWith('.') || branch.endsWith('/')
    || branch.split('/').some(part => part.startsWith('.') || part.endsWith('.lock'))) {
    throw refusal('one explicit branch name required; refspecs are unsupported');
  }
}

async function snapshotSource(input: PushInput, sourceGit: string, selection: Selection, temporary: string): Promise<string> {
  const templates = path.join(temporary, 'templates');
  const snapshot = path.join(temporary, 'repository.git');
  await mkdir(templates, { mode: 0o700 });
  await command(input, undefined, ['-c', 'protocol.allow=never', '-c', 'protocol.file.allow=always',
    'clone', '--mirror', '--no-local', '--no-hardlinks', `--template=${templates}`, '--', input.cwd, snapshot]);
  await rejectGraphOverrides(sourceGit);
  await sourceRepository(input);
  await rejectGraphOverrides(snapshot);
  await writeFile(path.join(snapshot, 'config'), CONFIG, { mode: 0o600 });
  const object = await command(input, snapshot, ['cat-file', '-t', selection.source]);
  if (object.stdout.trim() !== 'commit') throw refusal('selected immutable source is unavailable');

  return snapshot;
}

/** Copy authenticated advertised OID graphs locally, without source-side upload-pack or credentials. */
async function materializeBaselines(input: PushInput, sourceGit: string, snapshot: string, baselines: string[]): Promise<void> {
  if (baselines.length === 0) return;
  await sourceRepository(input);
  const sourceObjects = await observeSourceObjects(sourceGit);
  const namespace = `refs/gaia-advertised-baselines/${randomUUID()}`;
  for (const [index, oid] of baselines.entries()) {
    await command(input, snapshot, ['cat-file', '-e', `${oid}^{commit}`], undefined, sourceObjects.directory);
    await command(input, snapshot, ['update-ref', '--no-deref', `${namespace}/${index}`, oid, '0'.repeat(40)], undefined, sourceObjects.directory);
  }
  await command(input, snapshot, ['repack', '-a', '-n'], undefined, sourceObjects.directory);
  await sourceRepository(input);
  if ((await observeSourceObjects(sourceGit)).identity !== sourceObjects.identity) throw refusal('source object storage changed while copying');
  await rejectGraphOverrides(snapshot);
  // These commands have no borrowed-object environment: all objects must now be in the private snapshot.
  for (const oid of baselines) await command(input, snapshot, ['cat-file', '-e', `${oid}^{commit}`]);
  await command(input, snapshot, ['-c', 'protocol.allow=never', 'fsck', '--strict', '--no-reflogs', ...baselines]);
}

async function observeSourceObjects(sourceGit: string): Promise<{ directory: string; identity: string }> {
  await rejectGraphOverrides(sourceGit);
  const directory = path.join(sourceGit, 'objects');
  const identities = [await objectDirectoryIdentity(sourceGit, true)];
  for (const name of ['', 'pack', 'info', ...Array.from({ length: 256 }, (_, value) => value.toString(16).padStart(2, '0'))]) {
    identities.push(await objectDirectoryIdentity(path.join(directory, name), name.length !== 2));
  }
  const packs = (await readdir(path.join(directory, 'pack'))).sort();
  if (packs.length > 4096 || packs.some(name => name.endsWith('.promisor'))) throw refusal('unsupported source pack inventory');
  for (const name of packs) identities.push(await objectPackIdentity(path.join(directory, 'pack', name)));

  return { directory, identity: JSON.stringify(identities) };
}

async function objectDirectoryIdentity(value: string, required: boolean): Promise<string> {
  let metadata: BigIntStats;
  try { metadata = await lstat(value, { bigint: true }); } catch (error) {
    if (!required && (error as NodeJS.ErrnoException).code === 'ENOENT') return `${value}:absent`;
    throw error;
  }
  if (!metadata.isDirectory() || metadata.isSymbolicLink() || await realpath(value) !== value) throw refusal('aliased source object directory');
  return `${value}:${metadata.dev}:${metadata.ino}:${metadata.mtimeNs}:${metadata.ctimeNs}`;
}

async function objectPackIdentity(value: string): Promise<string> {
  const metadata = await lstat(value, { bigint: true });
  if (!metadata.isFile() || metadata.isSymbolicLink() || await realpath(value) !== value) throw refusal('aliased source pack file');
  return `${value}:${metadata.dev}:${metadata.ino}:${metadata.size}:${metadata.mtimeNs}:${metadata.ctimeNs}`;
}

function quotedObjectDirectory(value: string): string {
  if ([...value].some(character => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  })) throw refusal('unsupported source object path');
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
}

interface AdvertisementState extends Advertisement { head?: string }

export function parseAdvertisement(value: string): Advertisement {
  if (Buffer.byteLength(value) > 1024 * 1024) throw refusal('remote advertisement too large');
  const state: AdvertisementState = { heads: new Map<string, string>() };
  for (const row of value.trim().split(/\r?\n/).filter(Boolean)) recordAdvertisementRow(state, row);
  assertDefaultBinding(state);
  return { heads: state.heads, defaultRef: state.defaultRef };
}

function recordAdvertisementRow(state: AdvertisementState, row: string): void {
  const symbolic = /^ref: (refs\/heads\/[^\s]+)\tHEAD$/.exec(row);
  if (symbolic) {
    if (state.defaultRef) throw refusal('duplicate remote default');
    assertBranch(symbolic[1]!.slice('refs/heads/'.length));
    state.defaultRef = symbolic[1]!;
    return;
  }
  const entry = /^([a-f0-9]{40})\t(HEAD|refs\/heads\/[^\s]+)$/.exec(row);
  if (!entry) throw refusal('unrecognized remote advertisement');
  if (entry[2] === 'HEAD') {
    if (state.head) throw refusal('duplicate remote HEAD');
    state.head = entry[1]!;
  } else {
    addHead(state.heads, entry[2]!, entry[1]!);
  }
}

function assertDefaultBinding(state: AdvertisementState): void {
  if (state.head && (!state.defaultRef || state.heads.get(state.defaultRef) !== state.head)) {
    throw refusal('unknown remote default baseline');
  }
  if (state.defaultRef && (!state.head || !state.heads.has(state.defaultRef))) {
    throw refusal('missing remote default baseline');
  }
}

function addHead(heads: Map<string, string>, ref: string, object: string): void {
  assertBranch(ref.slice('refs/heads/'.length));
  if (heads.has(ref)) throw refusal('duplicate remote branch');
  heads.set(ref, object);
}

function baselinesFor(advertisement: Advertisement, destination: string): string[] {
  if (advertisement.heads.size === 0) return [];
  const destinationTip = advertisement.heads.get(destination);
  if ((!destinationTip && !advertisement.defaultRef) || advertisement.heads.size > 256) {
    throw refusal('unknown or excessive remote baseline');
  }
  const tips = [...advertisement.heads.values()];

  return [...new Set(destinationTip ? [destinationTip, ...tips] : tips)];
}

async function validateHistory(input: PushInput, git: string, selection: Selection,
  baselines: string[], existingDestination: boolean): Promise<void> {
  await validateBaselineGraph(input, git, selection, baselines, existingDestination);
  const result = await command(input, git, ['rev-list', '--reverse', '--max-count=101', selection.source,
    ...baselines.map(baseline => `^${baseline}`)]);
  const commits = result.stdout.trim().split(/\r?\n/).filter(Boolean);
  if (commits.length > 100 || commits.some(commit => !OBJECT_ID.test(commit))) throw refusal('history validation limit');
  for (const commit of commits) {
    const metadata = await command(input, git, ['show', '-s', '--format=%an%x00%ae%x00%cn%x00%ce%x00%B', commit]);
    input.validateMetadata(metadata.stdout);
  }
}

async function validateBaselineGraph(input: PushInput, git: string, selection: Selection,
  baselines: string[], existingDestination: boolean): Promise<void> {
  for (const baseline of baselines) await command(input, git, ['cat-file', '-e', `${baseline}^{commit}`]);
  if (existingDestination) {
    await command(input, git, ['merge-base', '--is-ancestor', baselines[0]!, selection.source]);
    return;
  }
  if (baselines.length === 0) return; // Successful authenticated empty advertisement is known empty authority.
  const common = await command(input, git, ['merge-base', selection.source, ...baselines]);
  if (!OBJECT_ID.test(common.stdout.trim())) throw refusal('unrelated or unknown remote baseline');
}

async function command(input: PushInput, git: string | undefined, args: string[], credential?: Credential, borrowedObjects?: string): Promise<Result> {
  await assertCommandContext(git, credential, borrowedObjects);
  const environment = commandEnvironment(credential, borrowedObjects);
  const parameters = [...LOCAL_ARGUMENTS, ...(borrowedObjects ? ['-c', 'protocol.allow=never', '-c', 'gc.auto=0', '-c', 'maintenance.auto=false'] : []), ...(git ? [`--git-dir=${git}`] : []),
    ...(credential ? managedGitArguments(input.repoUrl) : []), ...args];
  return await new Promise((resolve, reject) => {
    input.executeGit('git', parameters, { cwd: git ?? path.dirname(input.cwd), env: environment }, (error, stdout, stderr) => {
      const redact = (value: string) => credential ? redactManagedGitOutput(value, credential.token) : value;
      if (error) return reject(new Error(redact(error.message || 'Managed Git command failed')));
      resolve({ stdout: redact(stdout || ''), stderr: redact(stderr || ''), exitCode: 0 });
    });
  });
}

async function assertCommandContext(git: string | undefined, credential?: Credential, borrowedObjects?: string): Promise<void> {
  if (credential && borrowedObjects !== undefined) throw refusal('credential and borrowed object context cannot be combined');
  if (!credential) return;
  assertCredential(credential);
  if (await readFile(path.join(git!, 'config'), 'utf8') !== CONFIG) throw refusal('transport config changed');
  await rejectGraphOverrides(git!);
}

function commandEnvironment(credential?: Credential, borrowedObjects?: string): NodeJS.ProcessEnv {
  return { ...managedGitEnvironment(credential?.token), GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_GRAFT_FILE: '/dev/null',
    ...(borrowedObjects === undefined ? {} : { GIT_ALTERNATE_OBJECT_DIRECTORIES: quotedObjectDirectory(borrowedObjects) }) };
}

function assertCredential(credential: Credential): void {
  if (!credential.token || (credential.expiresAt !== undefined
    && (!Number.isFinite(Date.parse(credential.expiresAt)) || Date.parse(credential.expiresAt) <= Date.now()))) {
    throw refusal('invalid or expired credential');
  }
}

function refusal(reason: string): Error {
  return new Error(`workspace_git_push_refused: ${reason}`);
}

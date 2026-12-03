import { trimTrailingSlashes } from "../utils/index.js";
import { ActionContext } from "@gaia-framework/action-executor-core";
import path from 'node:path';
import fs, { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  executeGitFile,
  type GitExecFile,
  maskGitToken,
  mintGithubToken,
  resolveGithubCommitPolicy,
  type WorkspaceGitCommitPolicy,
} from "../utils/index.js";
import { managedGitArguments, managedGitEnvironment, redactManagedGitOutput } from '../utils/ManagedGitCommand.js';
import { resolveWorkspaceDirectory } from './WorkspaceDirectory.js';
import { executeManagedClone } from '../utils/ManagedGitClone.js';
import { observeManagedGitRepository, revalidateManagedGitRepository } from '../utils/ManagedGitRepository.js';
import { executeManagedPush } from '../utils/ManagedGitPush.js';
import { executeManagedFetch } from '../utils/ManagedGitFetch.js';
export { publishArtifacts } from './publishArtifacts.js';

export function createGitActions(executeGit: GitExecFile = executeGitFile,
  readCommitPolicy: typeof resolveGithubCommitPolicy = resolveGithubCommitPolicy) {
  return {
    gitConfig: async (payload: any, context: ActionContext) => {
      try {
        const { key, value, cwd } = payload;
        validateGitConfig(String(key), String(value));
        const configDir = await resolveWorkspaceDirectory(context.env.rootDir, cwd);
        const readGit = (args: readonly string[], cwd: string) => executeGitAwait(executeGit, args, cwd);
        const repository = await observeManagedGitRepository(context.env.rootDir, configDir, readGit);
        await revalidateManagedGitRepository(repository, readGit);
        await executeGitCommand(executeGit, [...repository.gitArguments, 'config', '--local', '--', String(key), String(value)], configDir, context, 'git_config');
      } catch (error) {
        sendFailure(context, 'git_config', error);
      }
    },

    gitCommit: async (payload: any, context: ActionContext) => {
      let temporaryDirectory: string | undefined;
      try {
        const { repoUrl, message, cwd } = payload;
        const commitDir = await resolveWorkspaceDirectory(context.env.rootDir, cwd ?? 'repo');
        const normalizedMessage = validateCommitMessage(message);
        const readGit = (args: readonly string[], cwd: string) => executeGitAwait(executeGit, args, cwd);
        const repository = await observeManagedGitRepository(context.env.rootDir, commitDir, readGit);
        await requireMatchingRemote(executeGit, commitDir, String(repoUrl), repository.gitArguments);
        const { backendHttpUrl, runToken, runId } = context.env;
        const policy = await readCommitPolicy(backendHttpUrl, runToken, runId, String(repoUrl), context.env.abortSignal);
        temporaryDirectory = await mkdtemp(path.join(tmpdir(), 'gaia-git-commit-'));
        const messageFile = path.join(temporaryDirectory, 'message');
        await writeFile(messageFile, composeCommitMessage(normalizedMessage, policy), { flag: 'wx', mode: 0o600 });
        await revalidateManagedGitRepository(repository, readGit);
        const result = await executeGitAwait(
          executeGit,
          [
            ...repository.gitArguments,
            '-c', `user.name=${policy.committer.name}`,
            '-c', `user.email=${policy.committer.email}`,
            'commit', '--cleanup=verbatim', '--file', messageFile,
          ],
          commitDir,
          {
            ...managedGitEnvironment(undefined),
            GIT_AUTHOR_NAME: policy.author.name,
            GIT_AUTHOR_EMAIL: policy.author.email,
            GIT_COMMITTER_NAME: policy.committer.name,
            GIT_COMMITTER_EMAIL: policy.committer.email,
          },
        );
        sendGitResult(context, 'git_commit', result);
      } catch (error) {
        sendFailure(context, 'git_commit', error);
      } finally {
        if (temporaryDirectory) await rm(temporaryDirectory, { recursive: true, force: true });
      }
    },

    gitClone: async (payload: any, context: ActionContext) => {
      let token: string | undefined;
      try {
        const { repoUrl, branch, directory, cwd } = payload;
        const { backendHttpUrl, runToken, runId } = context.env;
        const repository = normalizeGitHubRepository(String(repoUrl));
        const cloneDir = await resolveWorkspaceDirectory(context.env.rootDir, directory ?? cwd ?? 'repo', { allowMissing: true });
        await fs.mkdir(cloneDir, { recursive: true });
        await resolveWorkspaceDirectory(context.env.rootDir, directory ?? cwd ?? 'repo');
        const credential = await mintGithubToken(backendHttpUrl, runToken, runId, "clone", repository);
        token = credential.token;
        const result = await executeManagedClone({ destination: cloneDir, repoUrl: repository,
          branch: typeof branch === 'string' ? branch : undefined, executeGit, credential });
        sendGitResult(context, 'git_clone', result);
      } catch (error) {
        sendFailure(context, 'git_clone', error, token);
      }
    },

    gitFetch: async (payload: any, context: ActionContext) => {
      try {
        const { repoUrl, branch, cwd } = payload;
        if (branch !== undefined && typeof branch !== 'string') throw new Error('Branch must be a string');
        const repository = normalizeGitHubRepository(String(repoUrl));
        const fetchDir = await resolveWorkspaceDirectory(context.env.rootDir, cwd ?? 'repo');
        const readGit = (args: readonly string[], cwd: string) => executeGitAwait(executeGit, args, cwd);
        const binding = await observeManagedGitRepository(context.env.rootDir, fetchDir, readGit);
        const remote = await requireMatchingRemote(executeGit, fetchDir, repository, binding.gitArguments);
        const { backendHttpUrl, runToken, runId } = context.env;
        const result = await executeManagedFetch({ root: context.env.rootDir, cwd: fetchDir,
          repoUrl: repository, remote, branch, executeGit,
          readCredential: () => mintGithubToken(backendHttpUrl, runToken, runId, 'clone', repository),
        });
        sendGitResult(context, 'git_fetch', result);
      } catch (error) {
        sendFailure(context, 'git_fetch', error);
      }
    },

    gitPush: async (payload: any, context: ActionContext) => {
      try {
        const { repoUrl, branch, cwd } = payload;
        const repository = normalizeGitHubRepository(String(repoUrl));
        const { backendHttpUrl, runToken, runId } = context.env;
        const pushDir = await resolveWorkspaceDirectory(context.env.rootDir, cwd ?? 'repo');
        await requireMatchingRemote(executeGit, pushDir, String(repoUrl));
        const policy = await resolveGithubCommitPolicy(backendHttpUrl, runToken, runId, String(repoUrl));
        const result = await executeManagedPush({
          cwd: pushDir, repoUrl: repository,
          branch: typeof branch === 'string' ? branch : undefined,
          executeGit,
          readCredential: () => mintGithubToken(backendHttpUrl, runToken, runId, 'clone', repository),
          writeCredential: () => mintGithubToken(backendHttpUrl, runToken, runId, 'push', repository),
          validateMetadata: value => validateCommitMetadata(value, policy),
        });
        sendGitResult(context, 'git_push', result);
      } catch (error) {
        sendFailure(context, 'git_push', error);
      }
    },
  };
}

const ALLOWED_GIT_CONFIG: Readonly<Record<string, RegExp>> = Object.freeze({
  'core.autocrlf': /^(?:true|false|input)$/,
  'core.eol': /^(?:lf|crlf|native)$/,
  'pull.rebase': /^(?:true|false|merges)$/,
  'merge.ff': /^(?:true|false|only)$/,
  'init.defaultBranch': /^(?![.-])(?!.*(?:\.\.|@\{|[~^:?*[\\]))[A-Za-z0-9._/-]{1,128}$/,
});

function validateGitConfig(key: string, value: string): void {
  const policy = ALLOWED_GIT_CONFIG[key];
  if (!policy || !policy.test(value)) throw new Error('Git configuration is not permitted');
}

export function validateCommitMessage(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Commit message is required');
  const message = value.trim();
  if (!message || Buffer.byteLength(message, 'utf8') > 8192) throw new Error('Commit message is invalid');
  if ([...message].some(character => {
    const code = character.codePointAt(0)!;
    return (code < 32 && code !== 9 && code !== 10 && code !== 13) || code === 127;
  })) throw new Error('Commit message is invalid');
  if (/^(?:Co-authored-by|GAIA-Run-Id|GAIA-Run-URL):/im.test(message)) {
    throw new Error('Commit message contains reserved provenance trailers');
  }
  return message;
}

export function composeCommitMessage(message: string, policy: WorkspaceGitCommitPolicy): string {
  const trailers = [
    `Co-authored-by: ${policy.coAuthor.name} <${policy.coAuthor.email}>`,
    `GAIA-Run-Id: ${policy.provenance.runId}`,
    ...(policy.provenance.runUrl ? [`GAIA-Run-URL: ${policy.provenance.runUrl}`] : []),
  ];
  return `${message}\n\n${trailers.join('\n')}\n`;
}

export async function requireMatchingRemote(executeGit: GitExecFile, cwd: string, repoUrl: string, repositoryArguments: readonly string[] = []): Promise<string> {
  const expected = normalizeGitHubRepository(repoUrl);
  const remotes = (await executeGitAwait(executeGit, [...repositoryArguments, 'remote'], cwd, managedGitEnvironment(undefined))).stdout
    .split(/\r?\n/)
    .map(value => value.trim())
    .filter(value => /^[A-Za-z0-9._-]+$/.test(value));
  for (const remote of remotes) {
    const values = (await executeGitAwait(executeGit, [...repositoryArguments, 'remote', 'get-url', '--all', remote], cwd, managedGitEnvironment(undefined))).stdout
      .split(/\r?\n/)
      .filter(Boolean);
    if (values.some(value => normalizeGitHubRepository(value) === expected)) return remote;
  }
  throw new Error('Requested repository does not match a configured Git remote');
}

export function normalizeGitHubRepository(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com' || url.username || url.password
    || url.port || url.search || url.hash) throw new Error('Repository URL is invalid');
  const parts = trimTrailingSlashes(url.pathname).split('/').filter(Boolean);
  if (parts.length !== 2) throw new Error('Repository URL is invalid');
  const repository = parts[1]!.replace(/\.git$/i, '');
  return `https://github.com/${parts[0]!.toLowerCase()}/${repository.toLowerCase()}.git`;
}

export function validateCommitMetadata(value: string, policy: WorkspaceGitCommitPolicy): void {
  const [authorName, authorEmail, committerName, committerEmail, ...messageParts] = value.split('\0');
  if (authorName !== policy.author.name || authorEmail !== policy.author.email
    || committerName !== policy.committer.name || committerEmail !== policy.committer.email) {
    throw policyViolation();
  }
  const message = messageParts.join('\0');
  requireSingleTrailer(message, 'Co-authored-by', `${policy.coAuthor.name} <${policy.coAuthor.email}>`);
  requireSingleTrailer(message, 'GAIA-Run-Id', policy.provenance.runId);
  const runUrls = trailerValues(message, 'GAIA-Run-URL');
  if (policy.provenance.runUrl ? runUrls.length !== 1 || runUrls[0] !== policy.provenance.runUrl : runUrls.length !== 0) {
    throw policyViolation();
  }
}

function requireSingleTrailer(message: string, key: string, expected: string): void {
  const values = trailerValues(message, key);
  if (values.length !== 1 || values[0] !== expected) throw policyViolation();
}

function trailerValues(message: string, key: string): string[] {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const expression = new RegExp(`^${escaped}:\\s*(.+?)\\s*$`, 'gim');
  return [...message.matchAll(expression)].map(match => match[1]!);
}

function policyViolation(): Error {
  return new Error('workspace_git_commit_policy_violation');
}

interface GitCommandResult { stdout: string; stderr: string; exitCode: string | number }

function executeGitAwait(
  executeGit: GitExecFile,
  args: readonly string[],
  cwd: string,
  env?: NodeJS.ProcessEnv,
  token?: string,
): Promise<GitCommandResult> {
  const redact = (value: string) => maskGitToken(token ? redactManagedGitOutput(value, token) : value);
  return new Promise((resolve, reject) => {
    executeGit('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
      '-c', 'commit.gpgSign=false', ...args], { cwd, env: env ?? managedGitEnvironment(undefined) }, (error, stdout, stderr) => {
      if (error) {
        const failure = new Error(redact(error.message || 'Git command failed'));
        Object.assign(failure, { stdout: redact(stdout || ''), stderr: redact(stderr || '') });
        reject(failure);
        return;
      }
      resolve({ stdout: redact(stdout || ''), stderr: redact(stderr || ''), exitCode: 0 });
    });
  });
}

function sendGitResult(context: ActionContext, action: string, result: GitCommandResult): void {
  context.sendResp({
    id: context.messageId,
    action,
    success: true,
    payload: { ...result, success: true },
  });
}

export function buildGitCloneArgs(repoUrl: string, branch: string | undefined, _token: string): string[] {
  return [
    ...managedGitArguments(repoUrl),
    'clone',
    ...(branch ? ['--branch', branch] : []),
    '--',
    repoUrl,
    '.',
  ];
}

export function buildGitPushArgs(repoUrl: string, branch: string | undefined, _token: string): string[] {
  return [
    ...managedGitArguments(repoUrl),
    'push',
    '--',
    repoUrl,
    ...(branch ? [branch] : []),
  ];
}

function executeGitCommand(
  executeGit: GitExecFile,
  args: readonly string[],
  cwd: string,
  context: ActionContext,
  action: string,
  env?: NodeJS.ProcessEnv,
  token?: string,
): Promise<void> {
  const redact = (value: string) => maskGitToken(token ? redactManagedGitOutput(value, token) : value);
  return new Promise(resolve => {
    executeGit('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
      '-c', 'commit.gpgSign=false', ...args], { cwd, env: env ?? managedGitEnvironment(undefined) }, (error, stdout, stderr) => {
      context.sendResp({
        id: context.messageId,
        action,
        success: !error,
        payload: { stdout: redact(stdout || ''), stderr: redact(stderr || ''), exitCode: error?.code ?? 0, success: !error },
        error: error ? redact(error.message || 'Git command failed') : undefined,
      });
      resolve();
    });
  });
}

function sendFailure(context: ActionContext, action: string, error: unknown, token?: string): void {
  const message = error instanceof Error ? maskGitToken(error.message) : 'Git operation failed';
  context.sendResp({
    id: context.messageId,
    action,
    success: false,
    error: token ? redactManagedGitOutput(message, token) : message,
  });
}

const gitActions = createGitActions();
export const gitConfig = gitActions.gitConfig;
export const gitCommit = gitActions.gitCommit;
export const gitClone = gitActions.gitClone;
export const gitPush = gitActions.gitPush;
export const gitFetch = gitActions.gitFetch;

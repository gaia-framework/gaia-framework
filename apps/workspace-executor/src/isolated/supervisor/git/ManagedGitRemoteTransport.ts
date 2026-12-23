import { gitDeliveryCheck, LocalGitDelivery, receiveBundle } from '../../local/LocalGitFiles.js';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { managedGitAuthorityUrl } from './managedGitAuthorityUrl.js';
import type { ActionEnvironment, ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';
import type { WorkspaceActionTransport } from '../../../runtime/WorkspaceActionTransport.js';
import type { WorkloadActionClient } from '../../transport/WorkloadActionClient.js';
import { normalizeGitHubRepository, validateCommitMetadata } from '../../../actions/index.js';
import { managedGitEnvironment } from '../../../utils/ManagedGitCommand.js';
import { executeManagedFetch } from '../../../utils/ManagedGitFetch.js';
import { executeManagedPush } from '../../../utils/ManagedGitPush.js';
import { resolveGithubCommitPolicy, type GitExecFile } from '../../../utils/index.js';
import {
  bundleBytes, fetchDelivery, fields, gitBundle, GIT_FETCH_APPLY, GIT_REMOTE_PREPARE, GIT_REMOTE_UNKNOWN,
  MAX_GIT_BUNDLE_BYTES, remoteGitIntent, remotePreparation, type FetchDelivery, type RemoteGitAction,
  type RemoteGitIntent, type RemoteGitPreparation
} from '../../protocol/ManagedGitRemote.js';

interface Permit {
  runId: string; parentRunId: string; generation: number; commandId: string; requestHash: string; repoUrl: string;
  action: RemoteGitAction; phase: 'read' | 'write' | 'deliver'; expiresAt: string; token?: string
}
interface Result { stdout: string; stderr: string; exitCode: number; success?: boolean }
type Context = { env: ActionEnvironment; sendResp: (response: ActionResponse) => void };
interface GitAuthorization {
  base: string;
  bearer: string;
  runId: string;
  commandId: string;
  action: RemoteGitAction;
  intent: RemoteGitIntent;
  signal: AbortSignal;
}
type Authorize = (request: GitAuthorization, phase: Permit['phase'], previous?: Permit) => Promise<Permit>;
export interface IsolatedRemoteOperations {
  fetch(preparation: RemoteGitPreparation, read: () => Promise<{ token: string; expiresAt: string }>, signal: AbortSignal, files?: LocalGitDelivery): Promise<FetchDelivery>;
  push(preparation: RemoteGitPreparation, read: () => Promise<{ token: string; expiresAt: string }>, write: () => Promise<{ token: string; expiresAt: string }>,
    policy: Awaited<ReturnType<typeof resolveGithubCommitPolicy>>, signal: AbortSignal, beforePush: () => void, localDocker?: boolean): Promise<Result>;
}

const authorizeRemote: Authorize = async ({ base, bearer, runId, commandId, action, intent, signal }, phase, previous) => {
  const response = await fetch(managedGitAuthorityUrl(base, 'isolated-remote'), {
    method: 'POST', redirect: 'error', signal,
    headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' }, body: JSON.stringify({
      runId, commandId, action, intent, phase,
      ...(previous ? { parentRunId: previous.parentRunId, generation: previous.generation } : {})
    })
  });
  if (!response.ok) throw new Error('Remote Git authority refused');
  const value = fields(await response.json(), ['runId', 'parentRunId', 'generation', 'commandId', 'requestHash', 'repoUrl', 'action', 'phase', 'expiresAt', 'token']) as unknown as Permit;
  if (value.runId !== runId || value.commandId !== commandId || value.action !== action || value.phase !== phase || !value.parentRunId
    || !Number.isSafeInteger(value.generation) || value.generation < 1 || !value.requestHash || !/^[a-f0-9]{64}$/.test(value.requestHash)
    || typeof value.repoUrl !== 'string' || normalizeGitHubRepository(value.repoUrl) !== normalizeGitHubRepository(intent.repoUrl)
    || !Number.isFinite(Date.parse(value.expiresAt)) || Date.parse(value.expiresAt) <= Date.now()
    || (phase === 'deliver' ? 'token' in value : typeof value.token !== 'string' || !value.token)
    || previous && (value.parentRunId !== previous.parentRunId || value.generation !== previous.generation || value.requestHash !== previous.requestHash || value.repoUrl !== previous.repoUrl)) {
    throw new Error('Original remote Git binding differs');
  }
  return value;
};

/** Provider credentials and network Git exist only here, over fresh private repositories and original command authority. */
export class ManagedGitRemoteTransport implements WorkspaceActionTransport {
  constructor(private readonly other: WorkspaceActionTransport, private readonly workload: Pick<WorkloadActionClient, 'handleMessage'>,
    private readonly generation: number, private readonly connection: (request: ActionRequest) => () => void,
    private readonly operations: IsolatedRemoteOperations = remoteOperations, private readonly authorize: Authorize = authorizeRemote,
    private readonly policy: typeof resolveGithubCommitPolicy = resolveGithubCommitPolicy, private readonly localDocker = false) { }

  async handleMessage(request: ActionRequest, context: Context): Promise<void> {
    if ([GIT_REMOTE_PREPARE, GIT_FETCH_APPLY].includes(request.action)) {
      context.sendResp({ id: request.id, action: request.action, success: false, error: 'Internal remote Git action is reserved' });
      return;
    }
    if (request.action !== 'git_fetch' && request.action !== 'git_push') return this.other.handleMessage(request, context);
    const action = request.action;
    let effectEntered = false;
    const files = this.localDocker && action === 'git_fetch' ? new LocalGitDelivery() : undefined;
    try {
      const intent = remoteGitIntent(request.payload), checkConnection = this.connection(request), { runId, runToken, backendHttpUrl } = context.env;
      if (!runId || !runToken || !backendHttpUrl) throw new Error('Current remote Git authority unavailable');
      const signal = context.env.abortSignal ?? new AbortController().signal;
      const current = () => {
        signal.throwIfAborted();
        checkConnection();
        if (context.env.runToken !== runToken) throw new Error('Run credential replaced');
      };
      current();
      let preparation: RemoteGitPreparation | undefined;
      await this.workload.handleMessage({ id: request.id, action: GIT_REMOTE_PREPARE, payload: { action, intent } },
        {
          env: context.env, sendResp: response => {
            if (response.id !== request.id || response.action !== GIT_REMOTE_PREPARE || !response.success) throw new Error('Local Git preparation refused');
            preparation = remotePreparation(response.payload, this.localDocker);
          }
        });
      if (!preparation || preparation.action !== action || JSON.stringify(preparation.intent) !== JSON.stringify(intent)) throw new Error('Original Git preparation differs');
      current();
      const authorization: GitAuthorization = { base: backendHttpUrl, bearer: runToken, runId, commandId: request.id, action, intent, signal };
      const original = await this.authorize(authorization, 'read');
      if (original.generation !== this.generation) throw new Error('Workspace generation changed');
      let writeExpiresAt = 0;
      const grant = async (phase: Permit['phase']) => {
        current();
        const value = await this.authorize(authorization, phase, original);
        current();
        if (Date.now() >= Math.min(Date.parse(original.expiresAt), Date.parse(value.expiresAt))) throw new Error('Remote Git grant expired');
        if (phase === 'write') writeExpiresAt = Math.min(Date.parse(original.expiresAt), Date.parse(value.expiresAt));
        if (!value.token) {
          throw new Error('Transport credential absent');
        }
        return { token: value.token, expiresAt: value.expiresAt };
      };
      if (action === 'git_fetch') {
        const delivery = fetchDelivery(await this.operations.fetch(preparation, () => grant('read'), signal, files), this.localDocker);
        current();
        if (JSON.stringify(delivery.preparation) !== JSON.stringify(preparation)) throw new Error('Original fetch preparation changed');
        const beforeDelivery = await gitDeliveryCheck(files, async () => {
          current();
          const value = await this.authorize(authorization, 'deliver', original);
          current();
          const check = () => {
            current();
            if (Date.now() >= Math.min(Date.parse(original.expiresAt), Date.parse(value.expiresAt))) {
              throw new Error('Fetch delivery grant expired');
            }
            effectEntered = true;
          };
          await files?.publish(check);
          return check;
        });
        await this.workload.handleMessage({ id: request.id, action: GIT_FETCH_APPLY, payload: delivery }, {
          env: context.env, sendResp: response => {
            if (response.id !== request.id || response.action !== GIT_FETCH_APPLY || response.error === GIT_REMOTE_UNKNOWN) throw new Error('Fetch result unavailable');
            context.sendResp(copyResult(request, response));
          }
        }, beforeDelivery);
      } else {
        const policy = await this.policy(backendHttpUrl, runToken, runId, intent.repoUrl, signal);
        current();
        const result = await this.operations.push(preparation, () => grant('read'), () => grant('write'), policy, signal, () => {
          current();
          if (Date.now() >= writeExpiresAt) {
            throw new Error('Original push grant expired before dispatch');
          }
          effectEntered = true;
        }, this.localDocker);
        context.sendResp(copyResult(request, { id: request.id, action, success: true, payload: { ...result, success: true } }));
      }
    } catch {
      if (effectEntered) throw new Error('Isolated remote Git outcome is unknown');
      context.sendResp({ id: request.id, action, success: false, error: 'Isolated remote Git refused before effects' });
    } finally { await files?.dispose(); }
  }
}

function copyResult(request: ActionRequest, response: ActionResponse): ActionResponse {
  if (typeof response.success !== 'boolean') throw new Error('Remote Git response invalid');
  if (!response.success) {
    if (response.payload !== undefined || typeof response.error !== 'string' || response.error.length > 8192) throw new Error('Remote Git refusal invalid');
    return { id: request.id, action: request.action, success: false, error: response.error };
  }
  const result = fields(response.payload, ['stdout', 'stderr', 'exitCode', 'success']);
  if (result.exitCode !== 0 || result.success !== true || typeof result.stdout !== 'string' || typeof result.stderr !== 'string'
    || Buffer.byteLength(result.stdout) > 1048576 || Buffer.byteLength(result.stderr) > 1048576) throw new Error('Remote Git result invalid');

  return { id: request.id, action: request.action, success: true, payload: { stdout: result.stdout, stderr: result.stderr, exitCode: 0, success: true } };
}

/** No workload path, config, hooks, helpers or borrowed-object environment enters these repositories. */
export async function withIsolatedRemoteRepository<T>(preparation: RemoteGitPreparation, signal: AbortSignal,
  perform: (cwd: string, execute: GitExecFile) => Promise<T>, beforePush: () => void = () => { }, localDocker = false): Promise<T> {
  const temporary = await mkdtemp(path.join(tmpdir(), 'gaia-supervisor-git-'));
  try {
    const cwd = path.join(temporary, 'repository'), templates = path.join(temporary, 'templates');
    await mkdir(cwd, { mode: 0o700 });
    await mkdir(templates, { mode: 0o700 });
    const execute: GitExecFile = (_binary, args, options, callback) => {
      signal.throwIfAborted();
      if (args.includes('push')) beforePush();
      execFile('/usr/bin/git', [...args], { ...options, signal, encoding: 'utf8', maxBuffer: localDocker && args.includes('--batch-all-objects') ? 8 * 1024 * 1024 : 1048576 }, callback);
    };
    const local = (args: readonly string[]) => new Promise<string>((resolve, reject) => execute('git',
      ['--no-replace-objects', '-c', 'protocol.allow=never', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'gc.auto=0', ...args],
      { cwd, env: managedGitEnvironment(undefined) }, (error, stdout) => error ? reject(error) : resolve(stdout)));
    await local(['init', '--template=' + templates, '--initial-branch=' + (preparation.branch ?? 'main'), '.']);
    await local(['remote', 'add', preparation.remote, normalizeGitHubRepository(preparation.intent.repoUrl)]);
    if (preparation.action === 'git_push') {
      const file = path.join(temporary, 'source.bundle');
      if (localDocker) await receiveBundle(preparation.contents, file, 'workload');
      else await writeFile(file, bundleBytes(preparation.contents), { mode: 0o600, flag: 'wx' });
      await local(['bundle', 'verify', file]);
      await local(['bundle', 'unbundle', file]);
      await local(['fsck', '--strict', '--no-reflogs', preparation.oid!]);
      await local(['update-ref', `refs/heads/${preparation.branch}`, preparation.oid!, '0'.repeat(40)]);
    }
    await objectBudget(local, localDocker);
    return await perform(cwd, execute);
  } finally { await rm(temporary, { recursive: true, force: true }); }
}

async function objectBudget(local: (args: readonly string[]) => Promise<string>, localDocker: boolean) {
  const maxObjects = localDocker ? 500_000 : 20_000;
  const maxMiB = localDocker ? 2048 : 32;
  const sizes = (await local(['cat-file', '--batch-all-objects', '--batch-check=%(objectsize)'])).trim().split('\n').filter(Boolean);
  if (sizes.length > maxObjects || sizes.some(value => !/^\d{1,9}$/.test(value)) || sizes.reduce((sum, value) => sum + Number(value), 0) > maxMiB * 1024 * 1024) throw new Error('Git object transfer exceeds limit');
}
const remoteOperations: IsolatedRemoteOperations = {
  fetch: (preparation, read, signal, files) => withIsolatedRemoteRepository(preparation, signal, async (cwd, execute) => {
    const result = await executeManagedFetch({
      root: cwd, cwd, repoUrl: files ? normalizeGitHubRepository(preparation.intent.repoUrl) : preparation.intent.repoUrl, remote: preparation.remote,
      branch: preparation.intent.branch, executeGit: execute, readCredential: read
    });
    const selected = JSON.parse(result.stdout) as { updatedRef?: string; objectId?: string };
    const prefix = `refs/remotes/${preparation.remote}/`;
    if (!selected.updatedRef?.startsWith(prefix) || !selected.objectId || !/^[a-f0-9]{40}$/.test(selected.objectId)) throw new Error('Selected remote branch unavailable');
    const local = (args: readonly string[]) => new Promise<string>((resolve, reject) => execute('git', args, { cwd, env: managedGitEnvironment(undefined) },
      (error, stdout) => error ? reject(error) : resolve(stdout)));
    await objectBudget(local, Boolean(files));
    const file = path.join(cwd, 'remote.bundle');
    await local(['-c', 'protocol.allow=never', '-c', 'core.hooksPath=/dev/null', 'bundle', 'create', file, selected.updatedRef]);
    const metadata = await stat(file);
    if (!files && metadata.size > MAX_GIT_BUNDLE_BYTES) throw new Error('Fetch bundle exceeds transfer limit');
    return { preparation, branch: selected.updatedRef.slice(prefix.length), oid: selected.objectId, contents: files ? await files.stage(file) : gitBundle(await readFile(file)) };
  }, undefined, Boolean(files)),
  push: (preparation, read, write, policy, signal, beforePush, localDocker) => withIsolatedRemoteRepository(preparation, signal, (cwd, execute) => executeManagedPush({
    cwd, repoUrl: localDocker ? normalizeGitHubRepository(preparation.intent.repoUrl) : preparation.intent.repoUrl, branch: preparation.branch, executeGit: execute, readCredential: read, writeCredential: write,
    validateMetadata: value => validateCommitMetadata(value, policy)
  }), beforePush, localDocker),
};

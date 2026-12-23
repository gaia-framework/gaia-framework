import { gitDeliveryCheck, LocalGitDelivery } from '../../local/LocalGitFiles.js';
import { acquireLocalClone } from '../../local/LocalGitClone.js';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { managedGitAuthorityUrl } from './managedGitAuthorityUrl.js';
import type { ActionEnvironment, ActionRequest, ActionResponse } from '@gaia-framework/action-executor-core';
import type { WorkspaceActionTransport } from '../../../runtime/WorkspaceActionTransport.js';
import { normalizeGitHubRepository } from '../../../actions/index.js';
import { managedGitArguments, managedGitEnvironment } from '../../../utils/ManagedGitCommand.js';
import { assertBranch, parseAdvertisement } from '../../../utils/ManagedGitPush.js';
import { cloneIntent, ISOLATED_CLONE, MAX_CLONE_BYTES, type CloneIntent, type CloneContents } from '../../protocol/ManagedGitClone.js';
import type { WorkloadActionClient } from '../../transport/WorkloadActionClient.js';

interface Permit {
  runId: string; parentRunId: string; generation: number; commandId: string; repoUrl: string;
  requestHash: string; expiresAt: string; token?: string
}
type Context = { env: ActionEnvironment; sendResp: (response: ActionResponse) => void };
const run = promisify(execFile);

async function authorize(base: string, bearer: string, runId: string, commandId: string, intent: CloneIntent, signal: AbortSignal, previous?: Permit): Promise<Permit> {
  const res = await fetch(managedGitAuthorityUrl(base, 'isolated-clone'), {
    method: 'POST', redirect: 'error', signal,
    headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' }, body: JSON.stringify({
      phase: previous ? 'deliver' : 'acquire', runId, commandId, intent,
      ...(previous ? { parentRunId: previous.parentRunId, generation: previous.generation } : {})
    })
  });
  if (!res.ok) throw new Error('Clone authority refused');
  const permit = await res.json() as Permit;
  if (!permit?.parentRunId || permit.runId !== runId || permit.commandId !== commandId
    || !Number.isSafeInteger(permit.generation) || permit.generation < 1 || !/^[a-f\d]{64}$/.test(permit.requestHash)
    || normalizeGitHubRepository(permit.repoUrl) !== normalizeGitHubRepository(intent.repoUrl)
    || !Number.isFinite(Date.parse(permit.expiresAt)) || Date.parse(permit.expiresAt) <= Date.now()
    || (previous ? ('token' in permit || permit.parentRunId !== previous.parentRunId || permit.generation !== previous.generation
      || permit.requestHash !== previous.requestHash || permit.repoUrl !== previous.repoUrl) : typeof permit.token !== 'string' || !permit.token)) {
    throw new Error('Original clone binding differs');
  }

  return permit;
}

/** All Git subprocesses run in private scratch. No workload path, configuration or remote helper is imported. */
export async function acquireIsolatedClone(intent: CloneIntent, permit: Permit, signal: AbortSignal): Promise<CloneContents> {
  const dir = await mkdtemp(join(tmpdir(), 'gaia-private-clone-'));
  try {
    const template = join(dir, 'templates'), scratch = join(dir, 'repository.git'), bundleFile = join(dir, 'contents.bundle');
    await mkdir(template, { mode: 0o700 });
    const git = async (args: string[], remote = false) => {
      signal.throwIfAborted();
      if (Date.now() >= Date.parse(permit.expiresAt)) throw new Error('Clone credential expired');
      const prefix = ['-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0', '-c', 'fetch.fsckObjects=true', '-c', 'protocol.allow=never'];
      return (await run('/usr/bin/git', [...prefix, ...(remote ? managedGitArguments(permit.repoUrl) : []), ...args],
        { cwd: dir, env: managedGitEnvironment(remote ? permit.token : undefined), signal, timeout: 25000, maxBuffer: 1024 * 1024, encoding: 'utf8' })).stdout;
    };
    await git(['init', '--bare', '--template=' + template, scratch]);
    const heads = parseAdvertisement(await git(['ls-remote', '--symref', '--', permit.repoUrl, 'HEAD', 'refs/heads/*'], true));
    const ref = intent.branch ? 'refs/heads/' + intent.branch : heads.defaultRef, oid = ref && heads.heads.get(ref);
    if (!ref || !oid) throw new Error('Required original remote branch absent');
    const branch = ref.slice('refs/heads/'.length);
    assertBranch(branch);
    await git(['--git-dir=' + scratch, 'fetch', '--no-tags', '--no-recurse-submodules', '--no-auto-maintenance', '--', permit.repoUrl, ref + ':' + ref], true);
    if ((await git(['--git-dir=' + scratch, 'rev-parse', '--verify', ref + '^{commit}'])).trim() !== oid) throw new Error('Remote branch changed');
    // Count uncompressed history and the selected checkout independently: many paths may share one blob.
    const objects = await git(['--git-dir=' + scratch, 'cat-file', '--batch-all-objects', '--batch-check=%(objectsize)']);
    const sizes = objects.trimEnd().split('\n');
    if (sizes.length > 20000 || sizes.some(size => !/^\d{1,9}$/.test(size)) ||
      sizes.reduce((sum, size) => sum + Number(size), 0) > 32 * 1024 * 1024) throw new Error('Private clone exceeds history limit');
    const listing = await git(['--git-dir=' + scratch, 'ls-tree', '-r', '-l', '-z', oid]);
    const paths = listing.split('\0');
    if (paths.pop() !== '' || paths.length > 4096) throw new Error('Private clone exceeds checkout limit');
    let treeBytes = 0;
    for (const path of paths) {
      const member = /^(100644|100755) blob [0-9a-f]{40} +(\d+)\t([^\x00-\x1f\x7f]+)$/.exec(path);
      if (!member || member[3]!.length > 1024 || (treeBytes += Number(member[2])) > 32 * 1024 * 1024)
        throw new Error('Private clone requires a bounded regular-file checkout');
    }
    await git(['--git-dir=' + scratch, 'fsck', '--strict', '--no-reflogs']);
    await git(['--git-dir=' + scratch, 'bundle', 'create', bundleFile, ref]);
    const info = await stat(bundleFile);
    if (!info.isFile() || info.size <= 0 || info.size > MAX_CLONE_BYTES) throw new Error('Private clone bundle exceeds transfer limit');
    const data = await readFile(bundleFile);
    signal.throwIfAborted();
    return { intent, branch, oid, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex'), bundle: data.toString('base64') };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

export class ManagedGitCloneTransport implements WorkspaceActionTransport {
  constructor(private readonly other: WorkspaceActionTransport, private readonly workload: Pick<WorkloadActionClient, 'handleMessage'>,
    private readonly generation: number, private readonly connection: (request: ActionRequest) => () => void,
    private readonly acquire = acquireIsolatedClone, private readonly localDocker = false) { }

  async handleMessage(request: ActionRequest, context: Context): Promise<void> {
    if (request.action !== 'git_clone' && request.action !== ISOLATED_CLONE) return this.other.handleMessage(request, context);
    let disclosed = false;
    const files = this.localDocker ? new LocalGitDelivery() : undefined;
    try {
      if (request.action !== 'git_clone') throw new Error('Reserved clone action');
      const checkConnection = this.connection(request), intent = cloneIntent(request.payload, this.localDocker);
      const { runToken, backendHttpUrl, runId } = context.env;
      if (!runToken || !backendHttpUrl || !runId) throw new Error('Missing clone authority');
      const timeout = AbortSignal.timeout(50000), signal = context.env.abortSignal ? AbortSignal.any([timeout, context.env.abortSignal]) : timeout;
      const assertCurrent = () => {
        signal.throwIfAborted();
        checkConnection();
        if (context.env.runToken !== runToken) throw new Error('Credential replaced');
      };
      assertCurrent();
      const original = await authorize(backendHttpUrl, runToken, runId, request.id, intent, signal);
      if (original.generation !== this.generation) throw new Error('Clone generation differs');
      assertCurrent();
      const result = files ? await acquireLocalClone(intent, original, signal, files) : await this.acquire(intent, original, signal);
      assertCurrent();
      const beforeDelivery = await gitDeliveryCheck(files, async () => {
        assertCurrent();
        const grant = await authorize(backendHttpUrl, runToken, runId, request.id, intent, signal, original);
        const check = () => {
          assertCurrent();
          if (Date.now() >= Math.min(Date.parse(original.expiresAt), Date.parse(grant.expiresAt))) {
            throw new Error('Clone approval expired');
          }
          disclosed = true;
        };
        await files?.publish(check);
        return check;
      });
      await this.workload.handleMessage({ id: request.id, action: ISOLATED_CLONE, payload: result }, {
        env: context.env, sendResp: reply => {
          if (!disclosed || !reply.success || reply.action !== ISOLATED_CLONE || reply.id !== request.id) throw new Error('Clone completion unavailable');
          context.sendResp({ id: request.id, action: request.action, success: true, payload: { stdout: 'Cloned ' + original.repoUrl + ' at ' + result.oid, stderr: '', exitCode: 0, success: true } });
        }
      }, beforeDelivery);
    } catch {
      if (disclosed) throw new Error('Isolated private clone outcome is unknown');
      context.sendResp({ id: request.id, action: request.action, success: false, error: 'Isolated private clone was not delivered' });
    } finally { await files?.dispose(); }
  }
}

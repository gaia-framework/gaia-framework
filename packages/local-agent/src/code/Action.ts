import { createHmac, randomUUID as leaseId, timingSafeEqual } from 'node:crypto';
import { systemCommand } from './Sandbox.js';
import { readFile, appendFile, writeFile, rename } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { ActionExecutorCore, type ActionPermissions } from '@gaia-framework/action-executor-core';
import { DebugError } from '@gaia-framework/action-executor-core/debug';
import { guard, settings, within } from './Grant.js';
import type { FolderConnection } from './FolderConnection.js';
import { Checkout, CheckoutFileUnavailable, CheckoutFileNotText } from './Checkout.js';
import { InterruptedRange } from './GitStream.js';
import { GithubPacks } from './GithubPacks.js';
import { ReadChunks } from './ReadChunks.js';
import { withLease } from './Lease.js';

// A restarted helper must reject the same signed packet even after the in-memory cache is lost.
// The per-grant exclusive lease protects replacement of this small expiry journal.
async function consumeNonce(file: string, id: string, expires: number, packet: boolean) {
  const now = Date.now();
  guard(expires >= now);
  const raw = await readFile(file, 'utf8').catch((e) => {
    if (e.code !== 'ENOENT') throw e;
    return '[]';
  });
  const entries: [string, number][] = JSON.parse(raw);
  const active = entries.filter(([, expiry]) => expiry >= now);
  guard(active.length < 4096 && !active.some(([nonce]) => nonce === id));
  active.push([id, expires]);
  const tmp = file + '.' + id;
  await writeFile(tmp, JSON.stringify(active), { mode: 0o600, flag: 'wx' });
  await rename(tmp, file);
  // The server waits for each packet acknowledgment. Leave space for normal
  // requests and resume in batches without evicting a single live nonce.
  if (!packet || active.length < 4000) return 0;
  active.sort(([, left], [, right]) => left - right);
  return active[255][1] + 10;
}

const readOnly = new Set([
  'inspect',
  'branches',
  'location',
  'entries',
  'file',
  'readChunk',
  'tree',
  'review',
  'committed',
  'staged',
  'unstaged',
  'uncommitted',
  'verify',
  'preview',
  'last',
]);

// The signed task may be narrower than the computer's connection permissions.
// A read-only session still needs its own isolated checkout for inspection.
function requireAccess(
  task: { accessMode?: unknown; systemLease?: unknown },
  op: string,
  permissions: ActionPermissions,
  lease?: string,
) {
  const mode = task.accessMode;
  guard(mode === undefined || mode === 'read' || mode === 'workspace' || mode === 'full');
  guard(mode !== 'read' || op === 'clone' || readOnly.has(op));
  guard(readOnly.has(op) || permissions.write !== false);
  if (op === 'systemCommand' || mode === 'full') {
    guard(lease && mode === 'full' && (op === 'clone' || task.systemLease === lease));
  }
  if (op === 'check' || op === 'debug') guard(permissions.shell !== false);
}

class CheckRefused extends Error {}

async function dispatchOperation(checkout: Checkout, op: string, args: unknown[], signal?: AbortSignal) {
  try {
    return await checkout.dispatch(op, args, signal);
  } catch (error) {
    if (op === 'check' && !checkout.checkStarted) throw new CheckRefused();
    throw error;
  }
}

async function rejectionReply(op: string, error: unknown, ensure: () => Promise<void>) {
  if (op === 'syncGithubStream' && error instanceof InterruptedRange) {
    await ensure();
    return { accepted: false, transferInterrupted: true };
  }
  if (op === 'file' && error instanceof CheckoutFileUnavailable) {
    await ensure();
    return { accepted: false, fileUnavailable: true };
  }
  if (op === 'file' && error instanceof CheckoutFileNotText) {
    await ensure();
    return { accepted: false, fileNotText: true };
  }
  if (op === 'debug' && error instanceof DebugError && error.reason) {
    await ensure();
    return { accepted: false, browserFailure: error.reason };
  }
  return { accepted: false };
}

// A transient transport reconnect constructs a new action core in the same
// process. Only the bounded, expiring partial download store survives it.
const packs = new GithubPacks();

export function codeActions(path: string, permissions: ActionPermissions, folders?: FolderConnection, allowSystem = false, allowBranches = false, api?: string) {
  const lease = allowSystem && permissions.shell === true ? leaseId() : undefined;
  const reads = new ReadChunks();
  const used = new Map<string, number>();
  function acceptNonce(nonce: string, expires: number) {
    const now = Date.now();
    for (const [id, end] of used) if (end < now) used.delete(id);
    guard(
      Number.isSafeInteger(expires) &&
        expires >= now &&
        expires <= now + 90000 &&
        typeof nonce === 'string' &&
        /^[a-f0-9-]{36}$/.test(nonce) &&
        !used.has(nonce),
    );
    used.set(nonce, expires);
  }
  const core = new ActionExecutorCore();
  core.registerCapability({
    capability: 'code',
    capabilityLabel: 'Code',
    actions: [
      {
        action: 'local_agent_code_workspace',
        kind: 'actuator',
        label: 'Approved Git worktree',
        handler: async (payload, ctx) => {
          const answer = (data: unknown) =>
            ctx.sendResp({ id: ctx.messageId, action: ctx.action, success: true, payload: data });
          try {
            const { body, mac } = payload;
            guard(
              typeof body === 'string' &&
                body.length <= 600000 &&
                typeof mac === 'string' &&
                /^[0-9a-f]{64}$/.test(mac),
            );
            const { handle, revision, task, op, args, nonce, expires, registeredFolder, chunkedReply } = JSON.parse(body);
            guard(typeof handle === 'string' && /^[a-zA-Z0-9][\w-]{0,62}$/.test(handle));
            const grant = (await settings(path)).grants[handle];
            guard(grant && grant.revision === revision);
            const key = registeredFolder === true ? folders?.signingKey(handle, grant) : await readFile(grant.keyFile);
            guard(key);
            guard(
              key.length === 32 &&
                timingSafeEqual(createHmac('sha256', key).update(body).digest(), Buffer.from(mac, 'hex')),
            );
            acceptNonce(nonce, expires);
            guard(typeof op === 'string' && Array.isArray(args) && /^[0-9a-f-]{36}$/.test(task.id));
            const checkAccess = () => {
              const roots = ctx.env.allowedRoots ?? [ctx.env.rootDir];
              guard(permissions.read !== false &&
                [grant.repository, grant.worktrees].every(p => roots.some(r => r === '*' || within(r, p))));
              requireAccess(task, op, permissions, lease);
            };
            checkAccess();
            const ensure = async () => {
              ctx.env.abortSignal?.throwIfAborted();
              guard((await settings(path)).grants[handle]?.revision === revision);
              if (registeredFolder === true) guard(folders?.signingKey(handle, grant) === key);
            };
            const audit = (status: string) =>
              appendFile(
                path + '.audit',
                JSON.stringify({ time: new Date().toISOString(), handle, session: task.id, op, status }) +
                  '\n',
                { mode: 0o600 },
              );
            const lock = path + '.' + handle + '.lock';
            const signal = ctx.env.abortSignal;
            const binding = { handle, grant, task, registeredFolder, folderKey: registeredFolder === true ? key : undefined };
            const browsing = op === 'file' || op === 'readChunk' || op === 'location' || (op === 'entries' && !!args[0]);
            let reply: unknown;
            try {
              // Serialize nonce replacement separately. A path listing or direct read
              // uses a private index and must not wait behind an entire build.
              const packet = op === 'readChunk';
              const resumeAt = await withLease(lock + '.nonce', signal, () =>
                consumeNonce(path + '.' + handle + '.recent', nonce, expires, packet),
              );
              const dispatch = async () => {
                guard(expires >= Date.now());
                await ensure();
                await audit('started');
                if (op === 'readChunk') return reads.next(binding, args);
                const checkout = new Checkout(grant, task, ensure, allowBranches, packs, api ? { api, key, scope: [path, handle, registeredFolder === true] } : undefined);
                if (op === 'systemCommand') {
                  await checkout.attach(false);
                  await ensure();
                  return systemCommand(checkout.root, args[0], signal);
                }
                const result = await dispatchOperation(checkout, op, args, signal);
                if (op === 'clone' && task.accessMode === 'full') return { ...Object(result), systemLease: lease };
                return result;
              };
              const result = browsing ? await dispatch() : await withLease(lock, signal, dispatch);
              // Both leases are released. Keep the pause below the pack's
              // idle timeout, then recheck the connection before replying.
              const pauseMs = Math.min(60000, resumeAt - Date.now());
              if (pauseMs > 0) {
                await delay(pauseMs, undefined, { signal });
                checkAccess();
                if (registeredFolder === true) guard(folders?.signingKey(handle, grant) === key);
              }
              await ensure();
              const success = reads.reply(binding, op, nonce, result, chunkedReply === true);
              await audit('completed');
              reply = success;
            } catch (error) {
              await audit('rejected');
              reply = error instanceof CheckRefused
                ? { accepted: false, checkNotStarted: true }
                : await rejectionReply(op, error, ensure);
            }
            answer(reply);
          } catch {
            answer({ accepted: false });
          }
        },
      },
    ],
  });
  return core;
}

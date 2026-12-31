import { createHmac, randomUUID as leaseId, timingSafeEqual } from 'node:crypto';
import { systemCommand } from './Sandbox.js';
import { readFile, appendFile, writeFile, rename } from 'node:fs/promises';
import { ActionExecutorCore, type ActionPermissions } from '@gaia-framework/action-executor-core';
import { DebugError } from '@gaia-framework/action-executor-core/debug';
import { guard, settings, within } from './Grant.js';
import type { FolderConnection } from './FolderConnection.js';
import { Checkout } from './Checkout.js';
import { withLease } from './Lease.js';

// A restarted helper must reject the same signed packet even after the in-memory cache is lost.
// The per-grant exclusive lease protects replacement of this small expiry journal.
async function consumeNonce(file: string, id: string, expires: number) {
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
}

const readOnly = new Set([
  'inspect',
  'branches',
  'location',
  'entries',
  'file',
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

export function codeActions(path: string, permissions: ActionPermissions, folders?: FolderConnection, allowSystem = false, allowBranches = false) {
  const lease = allowSystem && permissions.shell === true ? leaseId() : undefined;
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
            const { handle, revision, task, op, args, nonce, expires, registeredFolder } = JSON.parse(body);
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
            guard(
              typeof op === 'string' &&
                Array.isArray(args) &&
                /^[0-9a-f-]{36}$/.test(task.id) &&
                permissions.read !== false,
            );
            const roots = ctx.env.allowedRoots ?? [ctx.env.rootDir];
            guard(
              [grant.repository, grant.worktrees].every((p) => roots.some((r) => r === '*' || within(r, p))),
            );
            requireAccess(task, op, permissions, lease);
            const ensure = async () => {
              ctx.env.abortSignal?.throwIfAborted();
              guard((await settings(path)).grants[handle]?.revision === revision);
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
            const browsing = op === 'file' || op === 'location' || (op === 'entries' && !!args[0]);
            let reply: unknown = { accepted: false };
            try {
              // Serialize nonce replacement separately. A path listing or direct read
              // uses a private index and must not wait behind an entire build.
              await withLease(lock + '.nonce', signal, () =>
                consumeNonce(path + '.' + handle + '.recent', nonce, expires),
              );
              const dispatch = async () => {
                guard(expires >= Date.now());
                await ensure();
                await audit('started');
                const checkout = new Checkout(grant, task, ensure, allowBranches);
                if (op === 'systemCommand') {
                  await checkout.attach(false);
                  await ensure();
                  return systemCommand(checkout.root, args[0], signal);
                }
                const result = await checkout.dispatch(op, args, signal);
                if (op === 'clone' && task.accessMode === 'full') return { ...Object(result), systemLease: lease };
                return result;
              };
              const result = browsing ? await dispatch() : await withLease(lock, signal, dispatch);
              await ensure();
              await audit('completed');
              reply = { accepted: true, result: result ?? null };
            } catch (error) {
              await audit('rejected');
              if (op === 'debug' && error instanceof DebugError && error.reason) {
                await ensure();
                reply = { accepted: false, browserFailure: error.reason };
              }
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

import { setTimeout as delay } from 'node:timers/promises';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFile, open, unlink, appendFile, writeFile, rename } from 'node:fs/promises';
import { ActionExecutorCore, type ActionPermissions } from '@gaia-framework/action-executor-core';
import { DebugError } from '@gaia-framework/action-executor-core/debug';
import { guard, settings, within } from './Grant.js';
import { Checkout } from './Checkout.js';

async function acquire(lock: string, signal?: AbortSignal) {
  const end = Date.now() + 12000;
  for (;;) {
    signal?.throwIfAborted();
    try {
      return await open(lock, 'wx', 0o600);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST' || Date.now() > end) throw e;
    }
    await delay(70, undefined, { signal });
  }
}

async function withLease<T>(file: string, signal: AbortSignal | undefined, work: () => Promise<T>) {
  const lease = await acquire(file, signal);
  try {
    return await work();
  } finally {
    await lease.close();
    await unlink(file);
  }
}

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

export function codeActions(path: string, permissions: ActionPermissions) {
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
            const { handle, revision, task, op, args, nonce, expires } = JSON.parse(body);
            guard(typeof handle === 'string' && /^[a-zA-Z0-9][\w-]{0,62}$/.test(handle));
            const grant = (await settings(path)).grants[handle];
            guard(grant && grant.revision === revision);
            const key = await readFile(grant.keyFile);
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
            guard(readOnly.has(op) || permissions.write !== false);
            if (op === 'check' || op === 'debug') guard(permissions.shell !== false);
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
                return new Checkout(grant, task, ensure).dispatch(op, args, signal);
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

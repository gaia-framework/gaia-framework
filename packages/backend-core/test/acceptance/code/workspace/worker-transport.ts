import { hostExecutable } from '@gaia-framework/action-executor-core/checkout';
// Isolated process only. Requires OpenSSL 3 and built backend-core.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:https';
import assert from 'node:assert/strict';
import { CodeError } from '../../../../build/src/modules/code/domain/Session.js';
import {
  codeWorkerTool,
  distributedChatTools,
  codeWorkerDebugTool,
  distributedDraftTool,
  serveCodeWorker,
  type WorkspaceCall,
} from '../../../../build/src/infrastructure/code/CodeWorker.js';

const dir = mkdtempSync(join(tmpdir(), 'gaia-code-channel-'));
let server: Awaited<ReturnType<typeof serveCodeWorker>> | undefined;
try {
  const ssl = (...args: string[]) => execFileSync(hostExecutable('openssl', dir), args, { cwd: dir, windowsHide: true, stdio: 'ignore' });
  ssl(
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-subj',
    '/CN=QA Local CA',
    '-days',
    '2',
    '-out',
    'ca.pem',
    '-keyout',
    'ca.key',
  );
  for (let name of ['owner', 'worker']) {
    writeFileSync(
      dir + '/' + name + '.cnf',
      'extendedKeyUsage=' + (name === 'owner' ? 'serverAuth\nsubjectAltName=IP:127.0.0.1' : 'clientAuth'),
    );
    ssl(
      'req',
      '-new',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      '/CN=code-' + name,
      '-keyout',
      name + '.key',
      '-out',
      name + '.csr',
    );
    ssl(
      'x509',
      '-req',
      '-in',
      name + '.csr',
      '-CA',
      'ca.pem',
      '-CAkey',
      'ca.key',
      '-CAcreateserial',
      '-days',
      '2',
      '-extfile',
      name + '.cnf',
      '-out',
      name + '.pem',
    );
  }

  const probe = createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  assert.ok(address && typeof address !== 'string');
  const port = address.port;
  await new Promise((resolve) => probe.close(resolve));
  process.env.GAIA_CODE_WORKER_PORT = String(port);
  process.env.GAIA_CODE_WORKER_TLS_DIR = dir;
  const args = { action: 'read', path: 'example', content: '', revision: '' };
  const messages: WorkspaceCall[] = [];
  server = await serveCodeWorker(
    (call) => {
      if (call.runId !== 'test') throw new Error('Unbound run');
      messages.push(call);
      return Promise.resolve({ content: 'test' });
    },
    (actor, conversation) => {
      if (actor !== 'actor' || conversation !== 'chat') throw new Error('Access revoked');
      return Promise.resolve();
    },
    undefined,
    call => {
      if (call.actor === 'unknown') return Promise.reject(new Error('No receipt'));
      if (call.args.cursor === 'expired') return Promise.reject(new CodeError(409, 'Stale cursor'));
      return Promise.resolve({ tasks: [] });
    },
  );

  process.env.GAIA_CODE_CHAT_TASKS = 'confirm';
  const list = distributedChatTools()[1].functions.find(fn => fn.schema.name === 'list_code_tasks')!;
  const invoke = (actor: string, cursor: string) => list.handler({ cursor }, actor, 'chat', {
    userId: actor, runId: 'test', invocation: { providerToolCallId: 'one',
      toolInvocationId: 'stable', functionName: list.schema.name },
  });
  assert.deepEqual(await invoke('actor', ''), { tasks: [] });
  assert.equal((await invoke('actor', 'expired')).status, 'rejected');
  await assert.rejects(invoke('unknown', ''), /declined/);

  process.env.GAIA_CODE_CHAT_DELEGATION = 'true';
  const draft = distributedDraftTool().functions[0].handler;
  const requestTask = { task: 'Review a test without editing the checkout.' };
  assert.equal((await draft(requestTask, 'actor', 'chat', { userId: 'actor' })).status, 'draft');
  await assert.rejects(draft(requestTask, 'other', 'chat', { userId: 'other' }), /declined/);
  await assert.rejects(draft(requestTask, 'actor', 'shared', { userId: 'actor' }), /declined/);
  await assert.rejects(
    draft(requestTask, 'actor', 'chat', { userId: 'actor', workflowOperationId: 'scheduled' }),
    /unavailable/,
  );
  process.env.GAIA_CODE_CHAT_DELEGATION = 'false';
  await assert.rejects(draft(requestTask, 'actor', 'chat', { userId: 'actor' }), /unavailable/);
  assert.equal(messages.length, 0);
  const fn = codeWorkerTool().functions[0].handler;
  const context = { userId: 'actor', execution: { durable: true, maxToolCallRounds: null }, runId: 'test' };
  assert.deepEqual(await fn(args, 'actor', 'conversation', context), { content: 'test' });
  await assert.rejects(fn(args, 'actor', 'conversation', { ...context, runId: 'other' }), /declined/);
  assert.throws(() => fn(args, 'actor', 'conversation', undefined), /unavailable/);
  await assert.rejects(
    new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: '127.0.0.1',
          port,
          agent: false,
          path: '/workspace',
          method: 'POST',
          ca: readFileSync(join(dir, 'ca.pem')),
        },
        resolve,
      );
      req.on('error', reject);
      req.end(JSON.stringify(messages[0]));
    }),
    (e) => e instanceof Error && 'code' in e && /CERTIFICATE_REQUIRED|RESET/.test(String(e.code)),
  );
  assert.deepEqual(messages, [{ actor: 'actor', conversation: 'conversation', runId: 'test', args }]);
  const stack = codeWorkerDebugTool().functions.find(
    (f) => f.schema.name === 'workspace_debug_stack',
  )?.handler;
  assert.ok(stack);
  assert.throws(() => stack({}, 'actor', 'conversation', undefined), /unavailable/);
  await assert.rejects(stack({}, 'actor', 'conversation', { ...context, runId: 'other' }), /declined/);
  assert.deepEqual(await stack({}, 'actor', 'conversation', context), { content: 'test' });
  assert.deepEqual(messages.at(-1)?.args, { action: 'debug', path: 'stack', content: '{}', revision: '' });
  const resize = codeWorkerDebugTool().functions.find(
    (f) => f.schema.name === 'workspace_debug_resize',
  )?.handler;
  assert.ok(resize);
  const portrait = { width: 390, height: 844 };
  await resize(portrait, 'actor', 'conversation', context);
  assert.deepEqual(messages.at(-1)?.args, {
    action: 'debug',
    path: 'resize',
    content: JSON.stringify(portrait),
    revision: '',
  });
  const running = server;
  await new Promise<void>((resolve) => running.close(() => resolve()));
  server = undefined;
  await assert.rejects(fn(args, 'actor', 'conversation', context), /unavailable/);
  console.log(
    'PASS restricted draft access, authenticated call, missing identity, unbound run, missing durable context and lost owner',
  );
} finally {
  server?.close();
  rmSync(dir, { recursive: true, force: true });
}

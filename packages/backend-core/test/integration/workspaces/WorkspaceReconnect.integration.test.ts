import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createConfigService } from '../../../src/config/config.js';
import { RedisClientManagerImpl } from '../../../src/infrastructure/cache/RedisClientManagerImpl.js';
import { RedisRoutedSocketInvocationRouter } from '../../../src/infrastructure/routing/RedisRoutedSocketInvocationRouter.js';
import { ToolInvocationCoordinator } from '../../../src/core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import type { LoggerService } from '../../../src/core/domain/ports/services/LoggerService.js';
import type { SocketWrapper } from '../../../src/shared/types/SocketWrapper.js';
import type { CommandJournal as CommandJournalInstance } from '../../../../../apps/workspace-executor/src/runtime/CommandJournal.js';
import type { RunnerConnection as RunnerConnectionInstance } from '../../../../../apps/workspace-executor/src/runtime/RunnerConnection.js';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import type { ActionRequest } from '@gaia-framework/action-executor-core';
import { SocketAuthorizationError } from '../../../src/shared/types/SocketAuthorizationError.js';
import sinon from 'sinon';
import type { RedisClientType } from 'redis';

const suite = process.env.RUN_REDIS_ROUTING_INTEGRATION === '1' ? describe : describe.skip;

suite('Workspace journal delivery across API reconnect', function () {
  this.timeout(10_000);
  const logger: LoggerService = { debug() {}, info() {}, warn() {}, error() {} };
  const config = createConfigService({ nodeEnv: 'test', cache: { redis: { enabled: true,
    mode: 'standalone', url: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:16379', password: '' } },
  runtime: { routing: { ownershipTtlMs: 5_000, heartbeatIntervalMs: 1_000, streamRetentionMs: 10_000 } } });
  let redis: RedisClientManagerImpl;
  let directory: string;
  let journal: CommandJournalInstance;
  let CommandJournal: typeof import('../../../../../apps/workspace-executor/src/runtime/CommandJournal.js').CommandJournal;
  let RunnerConnection: typeof import('../../../../../apps/workspace-executor/src/runtime/RunnerConnection.js').RunnerConnection;
  let WorkspaceCommandDispatcher: typeof import('../../../../../apps/workspace-executor/src/runtime/WorkspaceCommandDispatcher.js').WorkspaceCommandDispatcher;
  let ActionExecutorCore: typeof import('@gaia-framework/action-executor-core').ActionExecutorCore;
  let execCommand: typeof import('@gaia-framework/action-executor-core').execCommand;
  let effects: number;
  const routers: RedisRoutedSocketInvocationRouter[] = [];

  before(async () => {
    // Backend-only image builders omit executor source; load it only for this opt-in suite.
    ({ CommandJournal } = await import('../../../../../apps/workspace-executor/src/runtime/CommandJournal.js'));
    ({ RunnerConnection } = await import('../../../../../apps/workspace-executor/src/runtime/RunnerConnection.js'));
    ({ WorkspaceCommandDispatcher } = await import('../../../../../apps/workspace-executor/src/runtime/WorkspaceCommandDispatcher.js'));
    ({ ActionExecutorCore, execCommand } = await import('@gaia-framework/action-executor-core'));
  });

  beforeEach(async () => {
    redis = new RedisClientManagerImpl(logger, config);
    await redis.connect();
    await redis.getClient().flushDb();
    directory = await mkdtemp(path.join(tmpdir(), 'gaia-reconnect-'));
    journal = new CommandJournal(directory);
    effects = 0;
  });

  afterEach(async () => {
    await Promise.allSettled(routers.splice(0).map(router => router.stop()));
    await redis.disconnect();
    await rm(directory, { recursive: true, force: true });
  });

  function router(instanceId: string, coordinator = new ToolInvocationCoordinator(), scope: 'workspace-runner' | 'connected-device' = 'workspace-runner') {
    const value = new RedisRoutedSocketInvocationRouter(scope, coordinator, redis, {
      deploymentMode: 'distributed', processRole: 'api', instanceId, distributed: true, hostsApi: true, hostsWorkers: false,
    }, config, logger);
    routers.push(value);
    return value;
  }

  async function staleOwner(): Promise<void> {
    await redis.getClient().set('gaia:routing:workspace-runner:generation:workspace', '1');
    await redis.getClient().set('gaia:routing:workspace-runner:owner:workspace',
      JSON.stringify({ instanceId: 'dead-api', generation: 1 }), { PX: 5_000 });
  }

  function socket(coordinator: ToolInvocationCoordinator, dropReply = false): SocketWrapper {
    return { connectionId: 'fixture', route: 'runner', userId: 'owner', on() {}, close() {},
      send(raw) {
        const request = JSON.parse(raw) as ActionRequest;
        void journal.execute(request, async () => {
          effects++;
          return { id: request.id, action: request.action, success: true, payload: { effects } };
        }).then(response => {
          if (!dropReply) coordinator.settle(request.id, response.success, response.payload ?? response.error, 'workspace-runner');
        });
      } };
  }

  const request = { targetId: 'workspace', action: 'exec', payload: { command: 'append once' },
    timeoutMs: 1_500, idempotencyKey: 'stable-command', replayOnReconnect: true };

  it('recovers a same-owner authority-store outage before sending exactly one command', async () => {
    const coordinator = new ToolInvocationCoordinator();
    let checks = 0;
    await router('authority-api', coordinator).register('workspace', { ...socket(coordinator),
      assertAuthorized: async () => {
        if (++checks <= 3) throw new SocketAuthorizationError('unavailable', { cause: new Error('private dependency details') });
      } });
    assert.deepEqual(await router('authority-worker').invoke(request), { effects: 1 });
    assert.equal(checks, 4);
    assert.equal(effects, 1);
    assert.equal((await journal.inspect(request.idempotencyKey)).status, 'completed');
  });

  it('retains a rejected credential as a definite authorization failure without sending or hiding its category', async () => {
    const coordinator = new ToolInvocationCoordinator();
    let checks = 0;
    await router('revoked-api', coordinator).register('workspace', { ...socket(coordinator),
      assertAuthorized: async () => { checks++; throw new SocketAuthorizationError('rejected'); } });
    await assert.rejects(router('revoked-worker').invoke(request), error => error instanceof SocketAuthorizationError && error.reason === 'rejected');
    assert.equal(checks, 1);
    assert.equal(effects, 0);
    assert.equal((await journal.inspect(request.idempotencyKey)).status, 'not_found');
  });

  it('does not extend the original deadline when the authority store stays unavailable', async () => {
    const coordinator = new ToolInvocationCoordinator();
    await router('unavailable-api', coordinator).register('workspace', { ...socket(coordinator),
      assertAuthorized: async () => { throw new SocketAuthorizationError('unavailable'); } });
    const started = Date.now();
    await assert.rejects(router('unavailable-worker').invoke({ ...request, timeoutMs: 250 }));
    assert(Date.now() - started < 750);
    await delay(100);
    assert.equal(effects, 0);
    assert.equal((await journal.inspect(request.idempotencyKey)).status, 'not_found');
  });

  it('fences cancelled queued work after its authority dependency recovers', async () => {
    let authorize!: () => void;
    let entered!: () => void;
    const check = new Promise<void>(resolve => { authorize = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const coordinator = new ToolInvocationCoordinator();
    await router('cancel-authority-api', coordinator).register('workspace', { ...socket(coordinator),
      assertAuthorized: async () => { entered(); await check; } });
    const controller = new AbortController();
    const rejected = assert.rejects(router('cancel-authority-worker').invoke({ ...request, abortSignal: controller.signal }), /cancelled/);
    await started;
    controller.abort(new Error('cancelled'));
    await rejected;
    authorize();
    await delay(150);
    assert.equal(effects, 0);
    assert.equal((await journal.inspect(request.idempotencyKey)).status, 'not_found');
  });

  it('fences a same-process socket replacement while the cancellation-marker lookup awaits Redis', async () => {
    const coordinator = new ToolInvocationCoordinator();
    const owner = router('late-replacement-api', coordinator);
    let oldSends = 0;
    await owner.register('workspace', { ...socket(coordinator), send() { oldSends++; } });
    const client = redis.getClient() as RedisClientType;
    const sendCommand = client.sendCommand.bind(client);
    let replaced = false;
    const barrier = sinon.stub(client, 'sendCommand').callsFake(async (...args: Parameters<typeof client.sendCommand>) => {
      const command = args[0] as string[];
      if (!replaced && command[0] === 'GET' && command[1].includes(':cancelled:')) {
        replaced = true;
        await owner.register('workspace', socket(coordinator));
      }
      return sendCommand(command);
    });
    try {
      assert.deepEqual(await router('late-replacement-worker').invoke(request), { effects: 1 });
      assert.equal(oldSends, 0);
      assert.equal(effects, 1);
    } finally {
      barrier.restore();
    }
  });

  it('forwards a stranded command to a new API owner within its original deadline', async () => {
    await staleOwner();
    const caller = router('worker');
    const result = caller.invoke(request);
    await delay(100);
    const coordinator = new ToolInvocationCoordinator();
    const replacement = router('replacement-api', coordinator);
    await replacement.register('workspace', socket(coordinator));
    assert.deepEqual(await result, { effects: 1 });
    assert.equal(effects, 1);
    await delay(request.timeoutMs + 50);
    assert.deepEqual(await caller.invoke(request), { effects: 1 });
    assert.equal(effects, 1);
    assert.equal((await journal.inspect(request.idempotencyKey)).status, 'completed');
    // Processing the orphaned old stream after takeover must not repeat or poison the result.
    const old = router('dead-api');
    await old.register('unrelated-workspace', socket(new ToolInvocationCoordinator()));
    await delay(120);
    assert.deepEqual(await caller.invoke(request), { effects: 1 });
    assert.equal(effects, 1);
  });

  it('retrieves a completed journal result after reconnect without repeating its effect', async () => {
    const caller = router('worker');
    const firstCoordinator = new ToolInvocationCoordinator();
    await router('first-api', firstCoordinator).register('workspace', socket(firstCoordinator, true));
    const result = caller.invoke(request);
    while (effects === 0) await delay(10);
    const replacementCoordinator = new ToolInvocationCoordinator();
    await router('next-api', replacementCoordinator).register('workspace', socket(replacementCoordinator));
    assert.deepEqual(await result, { effects: 1 });
    await delay(request.timeoutMs + 50);
    assert.deepEqual(await caller.invoke(request), { effects: 1 });
    assert.equal(effects, 1);
  });

  it('recovers after an actual API-owner process is killed while the executor reconnects', async function () {
    this.timeout(20_000);
    const children: ChildProcess[] = [];
    let connection: RunnerConnectionInstance | undefined;
    async function api(instanceId: string, port = 0) {
      const messages: Array<{ kind: string; port?: number }> = [];
      const child = fork(new URL('./WorkspaceReconnectApi.fixture.ts', import.meta.url), [instanceId, String(port)], {
        execArgv: ['--import', 'tsx'], stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true,
      });
      children.push(child);
      let errors = '';
      child.stderr?.on('data', bytes => { errors += bytes.toString(); });
      child.on('message', message => messages.push(message as { kind: string; port?: number }));
      async function wait(kind: string) {
        const deadline = Date.now() + 8_000;
        while (!messages.some(message => message.kind === kind)) {
          assert.equal(child.exitCode, null, errors);
          assert(Date.now() < deadline, `Fixture ${kind} deadline: ${errors}`);
          await delay(10);
        }
        return messages.find(message => message.kind === kind)!;
      }
      const ready = await wait('ready');
      return { child, port: ready.port!, wait };
    }
    try {
      const first = await api('native-first-api');
      await writeFile(path.join(directory, 'append.cjs'), "require('node:fs').appendFileSync('effects.txt', 'once\\n'); console.log('done');");
      const core = new ActionExecutorCore();
      core.registerAction('exec', execCommand);
      const dispatcher = new WorkspaceCommandDispatcher(core, { rootDir: directory }, journal);
      connection = new RunnerConnection({ websocketUrl: `ws://127.0.0.1:${first.port}`,
        httpUrl: `http://127.0.0.1:${first.port}`, runId: 'workspace', token: 'fixture', environment: { rootDir: directory },
        generation: 1, execute: command => dispatcher.execute(command) });
      connection.start();
      await first.wait('connected');
      const exited = once(first.child, 'exit');
      first.child.kill('SIGKILL');
      await exited;
      const caller = router('native-worker');
      const nativeRequest = { ...request, timeoutMs: 8_000, payload: { command: `"${process.execPath}" append.cjs` } };
      const result = caller.invoke<{ exitCode: number }>(nativeRequest);
      const observed = result.catch(error => error);
      const replacement = await api('native-replacement-api', first.port);
      await replacement.wait('connected');
      const output = await observed;
      assert(!(output instanceof Error));
      assert.equal(output.exitCode, 0);
      assert.equal(await readFile(path.join(directory, 'effects.txt'), 'utf8'), 'once\n');
      assert.deepEqual(await caller.invoke(nativeRequest), output);
      assert.equal(await readFile(path.join(directory, 'effects.txt'), 'utf8'), 'once\n');
      assert.equal((await journal.inspect(request.idempotencyKey)).status, 'completed');
    } finally {
      connection?.stop();
      await Promise.all(children.filter(child => child.exitCode === null && child.signalCode === null).map(async child => {
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
      }));
    }
  });

  it('never turns an interrupted journal claim into a second action', async () => {
    await assert.rejects(journal.execute({ id: request.idempotencyKey, action: request.action, payload: request.payload },
      async () => { effects++; throw new Error('lost executor before commit'); }));
    journal = new CommandJournal(directory);
    await staleOwner();
    const result = router('worker').invoke(request);
    const caught = assert.rejects(result, /outcome_unknown/);
    await delay(100);
    const coordinator = new ToolInvocationCoordinator();
    await router('next-api', coordinator).register('workspace', socket(coordinator));
    await caught;
    assert.equal(effects, 1);
    assert.equal((await journal.inspect(request.idempotencyKey)).status, 'outcome_unknown');
  });

  it('rejects expired queued work without executing it after a late reconnect', async () => {
    await staleOwner();
    const caught = assert.rejects(router('worker').invoke({ ...request, timeoutMs: 150 }), /outcome_unknown/);
    await caught;
    const coordinator = new ToolInvocationCoordinator();
    await router('dead-api', coordinator).register('workspace', socket(coordinator));
    await delay(200);
    assert.equal(effects, 0);
    assert.equal((await journal.inspect(request.idempotencyKey)).status, 'not_found');
  });

  it('stops forwarding on cancellation and never enables replay for another socket scope', async () => {
    await staleOwner();
    const controller = new AbortController();
    const caught = assert.rejects(router('worker').invoke({ ...request, abortSignal: controller.signal }), /cancelled/);
    await delay(50);
    controller.abort(new Error('cancelled'));
    await caught;
    const coordinator = new ToolInvocationCoordinator();
    await router('dead-api', coordinator).register('workspace', socket(coordinator));
    await delay(200);
    await assert.rejects(router('device', undefined, 'connected-device').invoke(request), /journal-backed/);
    await assert.rejects(router('missing-id').invoke({ ...request, idempotencyKey: undefined }), /command ID/);
    assert.equal(effects, 0);
  });

  for (const change of ['deadline', 'owner'] as const) {
    it(`rechecks the ${change} after asynchronous authorization before sending`, async () => {
      let authorize!: () => void;
      let entered!: () => void;
      const authorizationEntered = new Promise<void>(resolve => { entered = resolve; });
      const authorization = new Promise<void>(resolve => { authorize = resolve; });
      const firstCoordinator = new ToolInvocationCoordinator();
      const first = router('first-api', firstCoordinator);
      await first.register('workspace', { ...socket(firstCoordinator), assertAuthorized: async () => {
        entered();
        await authorization;
      } });
      const caller = router('worker');
      const result = caller.invoke({ ...request, timeoutMs: change === 'deadline' ? 150 : 1_500 });
      const caught = result.catch(error => error);
      await authorizationEntered;
      if (change === 'deadline') {
        await delay(180);
      } else {
        const coordinator = new ToolInvocationCoordinator();
        await router('next-api', coordinator).register('workspace', socket(coordinator));
        assert.deepEqual(await result, { effects: 1 });
      }
      authorize();
      const outcome = await caught;
      if (change === 'deadline') assert(outcome instanceof Error);
      await delay(100);
      assert.equal(effects, change === 'deadline' ? 0 : 1);
    });
  }
});

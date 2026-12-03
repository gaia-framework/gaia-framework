import type { RedisClientType } from 'redis';
import type { MachineRouteAddress } from '../../shared/application/services/routing/MachineRoutedConnectionAuthority.js';
import { RedisRoutedSocketInvocationRouter } from './RedisRoutedSocketInvocationRouter.js';
import { freshWorkspaceCommandClaim, markWorkspaceGuiControlBeforeSend, WorkspaceGuiControlNotAdmittedError, GUI_CONTROL_NOT_ADMITTED } from '../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import { WorkspaceGuiControlError } from '../../modules/workspaces/domain/models/WorkspaceGuiControl.js';
import { workspaceCommandId } from '../../shared/utils/workspaceCommandIdentity.js';
import { expect } from "chai";
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import knex, { type Knex } from 'knex';
import type { RoutedSocketScope } from '../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import { createConfigService } from "../../config/config.js";
import { ToolInvocationCoordinator } from "../../core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js";
import { LoggerService } from "../../core/domain/ports/services/LoggerService.js";
import { RedisClientManagerImpl } from "../cache/RedisClientManagerImpl.js";
import { GaiaRuntimeProfile } from "../runtime/GaiaRuntimeProfile.js";
import { SocketWrapper } from "../../shared/types/SocketWrapper.js";
import type { RoutedSocketInvocationRouter } from '../../shared/application/services/routing/RoutedSocketInvocationRouter.js';
import type { WorkspaceGuiDeliveryAuthorization } from '../../shared/application/services/workspaces/desktop/WorkspaceGuiDeliveryAuthorization.js';
import { workspaceGuiInvocation } from '../../shared/runtime/workspaces/workspaceGuiDelivery.js';
import { workspaceSocketResponseScope } from '../../shared/runtime/workspaces/workspaceSocketProvenance.js';
import { SocketInvocationRouterRegistry } from './SocketInvocationRouterRegistry.js';
import { up as deviceRouting } from '../../modules/devices/infrastructure/persistence/db/knex/migrations/connected_devices/20260726000200_add_connected_device_routed_invocations.js';
import { up as runnerRouting } from '../../modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260726000100_add_workspace_routed_invocations.js';
import { up as botRouting } from '../../core/infrastructure/persistence/db/knex/migrations/scheduled_tasks/20260815001200_create_bot_delivery_routed_invocations.js';
import { up as machineRouting } from '../../modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000400_add_machine_workspace_operations.js';
import sinon from 'sinon';
import { WebsocketRunnerAgentCommand } from '../websockets/commands/runner/WebsocketRunnerAgentCommand.js';
import { WorkspaceRunAppServiceImpl } from '../../modules/workspaces/application/services/WorkspaceRunAppServiceImpl.js';
import type { WebSocketHandlerContext } from '../websockets/base/contexts/WebsocketHandlerContext.js';
import { isWorkspaceShellCommandResult, workspaceCommandOutput } from '../../shared/utils/workspaceCommandResult.js';

const enabled = process.env.RUN_REDIS_ROUTING_INTEGRATION === "1";
const describeRedis = enabled ? describe : describe.skip;

describeRedis("RedisRoutedSocketInvocationRouter integration", function () {
  this.timeout(10_000);
  const redisUrl = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:16379";
  const logger: LoggerService = {
    debug() {},
    error() {},
    info() {},
    warn() {},
  };
  const config = createConfigService({
    nodeEnv: "test",
    cache: {
      redis: {
        enabled: true,
        mode: "standalone",
        url: redisUrl,
        password: "",
      },
    },
    runtime: {
      routing: {
        provider: 'redis',
        ownershipTtlMs: 5_000,
        heartbeatIntervalMs: 1_000,
        streamRetentionMs: 10_000,
      },
    },
  });
  let redis: RedisClientManagerImpl;
  let database: Knex;
  let evidenceDirectory: string;
  const registries: SocketInvocationRouterRegistry[] = [];
  const tables = ['connected_device_routed_invocations', 'workspace_routed_invocations',
    'workspace_machine_routed_invocations', 'bot_delivery_routed_invocations'];

  beforeEach(async () => {
    evidenceDirectory = await mkdtemp(join(tmpdir(), 'gaia-socket-routing-sql-'));
    database = knex({ client: 'better-sqlite3', connection: { filename: join(evidenceDirectory, 'routing.sqlite') }, useNullAsDefault: true });
    for (const migrate of [deviceRouting, runnerRouting, botRouting, machineRouting]) await migrate(database);
    redis = new RedisClientManagerImpl(logger, config);
    await redis.connect();
    await redis.getClient().flushDb();
  });

  afterEach(async () => {
    try {
      await Promise.all(registries.splice(0).map(registry => registry.stop()));
      const rows = Object.fromEntries(await Promise.all(tables.map(async table => [table, await database(table).select('*')])));
      await writeFile(join(evidenceDirectory, 'metadata.json'), JSON.stringify(rows, null, 2));
      console.log(`Socket routing SQL evidence: ${evidenceDirectory}`);
    } finally { await database.destroy(); await redis.disconnect(); }
  });

  it('seals genuine new shell, file and Git refusals across API owners and preserves durable refusal without a Redis reply', async () => {
    const other = knex({ client: 'better-sqlite3', connection: { filename: join(evidenceDirectory, 'routing.sqlite') }, useNullAsDefault: true });
    const requester = createRouter('control-requester', new ToolInvocationCoordinator());
    const authority: WorkspaceGuiDeliveryAuthorization = { async authorize() {}, async beginActivity() {
      throw markWorkspaceGuiControlBeforeSend(new WorkspaceGuiControlError('control_conflict'));
    }, async settleActivity() {} };
    const owner = createRouter('control-owner', new ToolInvocationCoordinator(), 'workspace-runner', authority, other);
    const binding = { workspaceId: 'desktop', userId: 'user-1', parentRunId: 'run', generation: 3 };
    let sends = 0;
    const socket: SocketWrapper = { ...createSocket(() => { sends++; }), runId: binding.workspaceId,
      workspaceParentRunId: binding.parentRunId, workspaceGeneration: binding.generation, workspacePrivateGui: true, async assertAuthorized() {} };
    try {
      await owner.register(binding.workspaceId, socket);
      for (const item of [
        { name: 'workspace_exec', args: { runId: 'desktop', command: 'printf denied' }, action: 'exec', payload: { command: 'printf denied' } },
        { name: 'workspace_write_file', args: { runId: 'desktop', path: 'denied', content: 'no' }, action: 'write_file', payload: { filePath: 'denied', content: 'no' } },
        { name: 'workspace_git_fetch', args: { runId: 'desktop', repoUrl: 'https://github.com/example/repo' }, action: 'git_fetch', payload: { repoUrl: 'https://github.com/example/repo' } },
      ]) {
        const id = workspaceCommandId('run', item.name, item.action);
        const request = { targetId: binding.workspaceId, action: item.action, payload: item.payload, timeoutMs: 2000, replayOnReconnect: true,
          idempotencyKey: id, workspaceExpectation: binding, workspaceGuiFreshClaim: freshWorkspaceCommandClaim('checkpoint', 'run', 'user-1',
            { providerCallId: item.name, toolName: item.name, toolArguments: item.args, executionStatus: 'executing' }) };
        await assert.rejects(requester.invoke(request), WorkspaceGuiControlNotAdmittedError);
        const row = await database('workspace_routed_invocations').where({ invocationId: id }).first();
        assert.equal(row.status, 'failed'); assert.equal(row.sanitizedErrorCode, GUI_CONTROL_NOT_ADMITTED); assert.equal(row.resultHash, null);
        // The SQL receipt remains sufficient when the transient reply key has expired/disappeared.
        await redis.getClient().del('gaia:routing:workspace-runner:reply:' + id);
        const next = createRouter('recovered-' + item.name, new ToolInvocationCoordinator());
        await assert.rejects(next.invoke({ ...request, workspaceGuiFreshClaim: undefined }), WorkspaceGuiControlNotAdmittedError);
      }
      await assert.rejects(requester.invoke({ targetId: binding.workspaceId, action: 'exec', payload: { command: 'legacy' }, timeoutMs: 2000,
        replayOnReconnect: true, idempotencyKey: workspaceCommandId('run', 'old-local', 'exec'), workspaceExpectation: binding }),
        error => !(error instanceof WorkspaceGuiControlNotAdmittedError));
      assert.equal(sends, 0);
    } finally { await requester.stop(); await owner.stop(); await other.destroy(); }
  });

  it('marks a non-private first send before a private reconnect and never certifies the later refusal as no-effects', async () => {
    const requester = createRouter('reconnect-requester', new ToolInvocationCoordinator());
    const original = createRouter('reconnect-original', new ToolInvocationCoordinator());
    const replacement = createRouter('reconnect-private', new ToolInvocationCoordinator(), 'workspace-runner', {
      async authorize() {}, async beginActivity() { throw markWorkspaceGuiControlBeforeSend(new WorkspaceGuiControlError('control_conflict')); }, async settleActivity() {} });
    const binding = { workspaceId: 'desktop', userId: 'user-1', parentRunId: 'run', generation: 3 };
    let sent!: () => void, sends = 0;
    const entered = new Promise<void>(resolve => { sent = resolve; });
    const socket: SocketWrapper = { ...createSocket(() => { sends++; sent(); }), runId: binding.workspaceId,
      workspaceParentRunId: binding.parentRunId, workspaceGeneration: binding.generation, async assertAuthorized() {} };
    await original.register(binding.workspaceId, socket);
    const id = workspaceCommandId('run', 'original-sent', 'exec');
    const request = { targetId: binding.workspaceId, action: 'exec', payload: { command: 'original' }, timeoutMs: 1200,
      replayOnReconnect: true, idempotencyKey: id, workspaceExpectation: binding, workspaceGuiFreshClaim: freshWorkspaceCommandClaim('checkpoint', 'run', 'user-1',
        { providerCallId: 'original-sent', toolName: 'workspace_exec', toolArguments: { runId: 'desktop', command: 'original' }, executionStatus: 'executing' }) };
    const result = requester.invoke(request);
    const refused = assert.rejects(result, error => !(error instanceof WorkspaceGuiControlNotAdmittedError));
    await entered;
    assert.equal((await database('workspace_routed_invocations').where({ invocationId: id }).first()).status, 'dispatched');
    await replacement.register(binding.workspaceId, { ...socket, workspacePrivateGui: true });
    await refused;
    assert.equal(sends, 1);
    const row = await database('workspace_routed_invocations').where({ invocationId: id }).first();
    assert.notEqual(row.sanitizedErrorCode, GUI_CONTROL_NOT_ADMITTED);
    await assert.rejects(requester.invoke({ ...request, workspaceGuiFreshClaim: undefined }), error => !(error instanceof WorkspaceGuiControlNotAdmittedError));
  });

  it('checks a human GUI session at the remote socket owner and sends only the guest command', async () => {
    const owner = new ToolInvocationCoordinator();
    const apiA = createRouter('gui-requester', new ToolInvocationCoordinator());
    const binding = { workspaceId: 'desktop', userId: 'user-1', parentRunId: 'run', generation: 3 };
    const actor = { version: 1 as const, kind: 'human' as const, session: { userId: binding.userId,
      sessionId: 'owner-session', authSessionVersion: 1, accessExpiresAt: Date.now() + 60_000 },
      viewId: 'view', operationId: 'watch' };
    const authorize = sinon.stub().resolves();
    const apiB = createRouter('gui-owner', owner, 'workspace-runner', { authorize });
    const frames: unknown[] = [];
    const socket: SocketWrapper = { ...createSocket(message => {
      const frame = JSON.parse(message);
      frames.push(frame);
      owner.settle(frame.id, true, { delivered: true }, workspaceSocketResponseScope('workspace-runner', socket));
    }), runId: binding.workspaceId, workspaceParentRunId: binding.parentRunId, workspaceGeneration: binding.generation,
      workspacePrivateGui: true, assertAuthorized: async () => {} };
    await apiB.register(binding.workspaceId, socket);
    const proof = { actor, binding, action: 'gui_screenshot' as const, commandId: randomUUID(), payload: {} };
    await apiA.invoke(workspaceGuiInvocation(proof, { timeoutMs: 3_000 }));
    expect(frames).to.deep.equal([{ id: proof.commandId, action: proof.action, payload: {} }]);
    expect(authorize.firstCall.args).to.deep.equal([proof, 'private']);
    authorize.rejects(new Error('Session revoked'));
    const second = { ...proof, commandId: randomUUID(), actor: { ...actor, operationId: 'watch-again' } };
    await assert.rejects(apiA.invoke(workspaceGuiInvocation(second, { timeoutMs: 3_000 })));
    expect(authorize.callCount).to.equal(2);
    expect(frames).to.have.length(1);
  });

  it("routes across instances and recovers duplicate invocation IDs once", async () => {
    const coordinatorA = new ToolInvocationCoordinator();
    const coordinatorB = new ToolInvocationCoordinator();
    const routerA = createRouter("api-a", coordinatorA);
    const routerB = createRouter("api-b", coordinatorB);
    let sends = 0;
    const socket = createSocket(message => {
      sends += 1;
      const request = JSON.parse(message) as { id: string };
      coordinatorB.settle(request.id, true, { value: 42 }, "workspace-runner");
    });
    await routerB.register("runner-1", socket);

    const request = {
      targetId: "runner-1",
      action: "read_file",
      payload: { path: "README.md" },
      timeoutMs: 3_000,
      idempotencyKey: "invocation-1",
    };
    const [first, duplicate] = await Promise.all([
      routerA.invoke(request),
      routerA.invoke(request),
    ]);

    expect(first).to.deep.equal({ value: 42 });
    expect(duplicate).to.deep.equal({ value: 42 });
    expect(sends).to.equal(1);
  });

  it("does not let an old owner remove a newer connection generation", async () => {
    const oldRouter = createRouter("api-old", new ToolInvocationCoordinator());
    const newRouter = createRouter("api-new", new ToolInvocationCoordinator());
    const firstGeneration = await oldRouter.register("runner-1", createSocket(() => undefined));
    const secondGeneration = await newRouter.register("runner-1", createSocket(() => undefined));

    expect(secondGeneration).to.be.greaterThan(firstGeneration);
    await oldRouter.unregister("runner-1");

    expect(await newRouter.isConnected("runner-1")).to.equal(true);
  });

  it('preserves a definite failed shell result across instances and duplicate recovery', async () => {
    const coordinatorB = new ToolInvocationCoordinator();
    const routerA = createRouter('shell-caller', new ToolInvocationCoordinator());
    const routerB = createRouter('shell-owner', coordinatorB);
    const handler = new WebsocketRunnerAgentCommand(coordinatorB, sinon.createStubInstance(WorkspaceRunAppServiceImpl));
    const processResult = { stdout: '2 tests failed: expected 825, got 1150', stderr: 'assertion details',
      exitCode: 1, signal: null, timedOut: false, cancelled: false, stdoutTruncated: false, stderrTruncated: false };
    let sends = 0;
    await routerB.register('runner-1', createSocket(message => {
      sends += 1;
      const request = JSON.parse(message) as { id: string };
      void handler.execute({ message: { data: { id: request.id, action: 'exec', success: false,
        payload: processResult, error: 'Shell command exited with code 1' } } } as WebSocketHandlerContext);
    }));
    const request = { targetId: 'runner-1', action: 'exec', payload: { command: 'node --test test/*.test.ts' },
      timeoutMs: 3_000, idempotencyKey: 'red-tests' };
    const first = await routerA.invoke(request);
    expect(isWorkspaceShellCommandResult(first)).to.equal(true);
    if (!isWorkspaceShellCommandResult(first)) throw new Error('Expected a completed shell result');
    expect(first.response.success).to.equal(false);
    expect(workspaceCommandOutput(request.payload, first.response)).to.deep.equal(processResult);
    expect(await routerA.invoke(request)).to.deep.equal(first);
    expect(sends).to.equal(1);
  });

  it("does not let a stale socket on the same instance remove its replacement", async () => {
    const router = createRouter("api-a", new ToolInvocationCoordinator());
    const oldSocket = createSocket(() => undefined);
    const newSocket = createSocket(() => undefined);
    await router.register("runner-1", oldSocket);
    await router.register("runner-1", newSocket);

    expect(await router.unregister("runner-1", oldSocket)).to.equal(false);
    expect(await router.isConnected("runner-1")).to.equal(true);
    expect(await router.unregister("runner-1", newSocket)).to.equal(true);
  });

  it("closes a local socket after another instance replaces its ownership", async () => {
    const oldRouter = createRouter("api-old", new ToolInvocationCoordinator());
    const newRouter = createRouter("api-new", new ToolInvocationCoordinator());
    let closeCode: number | undefined;
    let closeReason: string | undefined;
    await oldRouter.register("runner-1", {
      ...createSocket(() => undefined),
      close(code, reason) {
        closeCode = code;
        closeReason = reason;
      },
    });
    await newRouter.register("runner-1", createSocket(() => undefined));

    await new Promise(resolve => setTimeout(resolve, 1_250));

    expect(closeCode).to.equal(1012);
    expect(closeReason).to.equal("ownership_lost");
    expect(await newRouter.isConnected("runner-1")).to.equal(true);
  });

  it("rejects an idempotency key reused for a different command", async () => {
    const coordinatorA = new ToolInvocationCoordinator();
    const coordinatorB = new ToolInvocationCoordinator();
    const routerA = createRouter("api-a", coordinatorA);
    const routerB = createRouter("api-b", coordinatorB);
    await routerB.register("runner-1", createSocket(message => {
      const request = JSON.parse(message) as { id: string };
      coordinatorB.settle(request.id, true, { value: 42 }, "workspace-runner");
    }));

    await routerA.invoke({
      targetId: "runner-1",
      action: "read_file",
      payload: { path: "README.md" },
      timeoutMs: 3_000,
      idempotencyKey: "shared-key",
    });

    let caught: Error | undefined;
    try {
      await routerA.invoke({
        targetId: "runner-1",
        action: "delete_file",
        payload: { path: "README.md" },
        timeoutMs: 3_000,
        idempotencyKey: "shared-key",
      });
    } catch (error) {
      caught = error as Error;
    }

    expect(caught?.message).to.contain("reused with a different request");
  });

  it("routes socket closure to the current owning instance", async () => {
    const routerA = createRouter(
      "api-a",
      new ToolInvocationCoordinator(),
    );
    const routerB = createRouter(
      "api-b",
      new ToolInvocationCoordinator(),
    );
    let closeCode: number | undefined;
    let closeReason: string | undefined;
    await routerB.register("session-1", {
      ...createSocket(() => undefined),
      close(code, reason) {
        closeCode = code;
        closeReason = reason;
      },
    });

    await routerA.close({
      targetId: "session-1",
      code: 1000,
      reason: "user_disconnect",
      timeoutMs: 3_000,
    });

    expect(closeCode).to.equal(1000);
    expect(closeReason).to.equal("user_disconnect");
    expect(await routerA.isConnected("session-1")).to.equal(false);
  });

  it("treats closure of an unowned socket as an idempotent success", async () => {
    const router = createRouter(
      "api-a",
      new ToolInvocationCoordinator(),
    );

    await router.close({
      targetId: "missing-session",
      timeoutMs: 3_000,
    });

    expect(await router.isConnected("missing-session")).to.equal(false);
  });

  it('replays accepted machine-operation IDs across owner replacement without forwarding private authority', async () => {
    const worker = createRouter('machine-worker', new ToolInvocationCoordinator(), 'workspace-machine');
    const api = createRouter('machine-api', new ToolInvocationCoordinator(), 'workspace-machine');
    const replacementCoordinator = new ToolInvocationCoordinator();
    const replacement = createRouter('machine-replacement', replacementCoordinator, 'workspace-machine');
    const deliveryId = randomUUID(), operationId = randomUUID(), machineId = randomUUID();
    const frames: Array<{ id: string; action: string; payload: { operationId: string } }> = [];
    let transfer = Promise.resolve();
    const next = createSocket(message => {
      const frame = JSON.parse(message); frames.push(frame);
      replacementCoordinator.settle(frame.id, true, { operationId, state: 'outcome_unknown' }, 'workspace-machine');
    });
    await api.register(machineId, createSocket(message => {
      frames.push(JSON.parse(message));
      transfer = (async () => { await api.unregister(machineId); await replacement.register(machineId, next); })();
      void transfer.catch(() => {});
    }));
    const request = { targetId: machineId, action: 'machine.operation', payload: { operationId },
      idempotencyKey: deliveryId, replayOnReconnect: true, timeoutMs: 4000 };
    expect(await worker.invoke(request)).to.deep.equal({ operationId, state: 'outcome_unknown' });
    await transfer;
    expect(await worker.invoke(request)).to.deep.equal({ operationId, state: 'outcome_unknown' });
    expect(frames).to.have.length(2);
    expect(frames.every(frame => frame.id === deliveryId && frame.action === 'machine.operation'
      && frame.payload.operationId === operationId && Object.keys(frame.payload).length === 1)).to.equal(true);
    const row = await database('workspace_machine_routed_invocations').where({ invocationId: deliveryId }).first();
    expect(row.status).to.equal('succeeded');
    expect(row).not.to.have.property('payload');
    expect(await database('bot_delivery_routed_invocations').select('*')).to.deep.equal([]);
  });

  it('isolates identical targets and invocation IDs across every production routing scope', async () => {
    const scopes: RoutedSocketScope[] = ['connected-device', 'workspace-runner', 'workspace-machine', 'bot-delivery'];
    for (const scope of scopes) {
      const coordinator = new ToolInvocationCoordinator();
      const caller = createRouter(`caller-${scope}`, new ToolInvocationCoordinator(), scope);
      const owner = createRouter(`owner-${scope}`, coordinator, scope);
      await owner.register('shared-target', createSocket(message => {
        const frame = JSON.parse(message) as { id: string };
        coordinator.settle(frame.id, true, { scope }, scope);
      }));
      expect(await caller.invoke({ targetId: 'shared-target', action: 'inspect', timeoutMs: 3000,
        idempotencyKey: 'shared-id' })).to.deep.equal({ scope });
    }
    for (const table of tables) {
      const rows = await database(table).select('*');
      expect(rows).to.have.length(1);
      expect(rows[0]).to.include({ invocationId: 'shared-id', status: 'succeeded' });
    }
  });


  it('coalesces two certified callers on a stable SQL-selected socket and persists a single successful invocation', async () => {
    const coordinator = new ToolInvocationCoordinator(), machineId = randomUUID(), connectionId = randomUUID();
    const owner = createRouter('owner', coordinator, 'workspace-machine');
    const first = createRouter('worker-a', new ToolInvocationCoordinator(), 'workspace-machine');
    const second = createRouter('worker-b', new ToolInvocationCoordinator(), 'workspace-machine');
    const operationId = randomUUID(), invocationId = randomUUID(), result = { operationId, writer: 'held' };
    let frames = 0;
    let finish!: () => void, started!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    let address: MachineRouteAddress;
    const current = () => ({ kind: 'current-v3' as const, address, dispatchState: 'active' as const,
      handoverId: null, commitId: null, credentialEpoch: 1, assignmentGeneration: 1, expiresAt: new Date(Date.now() + 5000) });
    for (const router of [owner, first, second]) {
      assert(router.machineSlots);
      router.machineSlots.bindMachineAuthority({ resolve: async () => current(), assertCurrent: async candidate => {
        assert.deepEqual(candidate, address);
        return current();
      } });
    }
    const socket = { ...createSocket(raw => {
      const frame = JSON.parse(raw);
      assert.equal(frame.id, invocationId);
      frames++;
      finish = () => coordinator.settle(frame.id, true, result, 'workspace-machine', connectionId);
      started();
    }), connectionId };
    address = await owner.machineSlots!.prepareMachineSlot({ machineId, connectionId, generation: 1 }, socket);
    const request = { targetId: machineId, action: 'machine.operation', payload: { operationId },
      idempotencyKey: invocationId, replayOnReconnect: true, timeoutMs: 5000 };
    const one = first.invoke(request);
    await entered;
    const two = second.invoke(request);
    const settled = Promise.all([one, two]);
    void settled.catch(() => undefined);
    try {
      const stream = 'gaia:routing:workspace-machine:requests:owner';
      const until = Date.now() + 2000;
      while (true) {
        const info = await (redis.getClient() as RedisClientType).xInfoStream(stream);
        if (info['entries-added'] >= 2 && info.length === 0) break;
        assert(Date.now() < until, 'Both original callers must reach the physical owner');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    } finally { finish(); }
    assert.deepEqual(await settled, [result, result]);
    assert.deepEqual(await first.invoke(request), result);
    assert.equal(frames, 1);
    const rows = await database('workspace_machine_routed_invocations').where({ invocationId });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'succeeded');
  });

  it('keeps unread machine requests through a saturated producer deadline, cancellation and concurrent admission', async () => {
    const router = createRouter('worker', new ToolInvocationCoordinator(), 'workspace-machine');
    assert(router instanceof RedisRoutedSocketInvocationRouter);
    const client = redis.getClient() as RedisClientType, stream = 'gaia:routing:workspace-machine:requests:' + randomUUID();
    await client.sendCommand(['EVAL', "for i=1,1000 do redis.call('XADD',KEYS[1],i..'-0','invocationId',i) end return 1",'1',stream]);
    const append = (id: string, deadline: number, signal?: AbortSignal) => router['appendStream'](stream, { invocationId: id }, deadline, signal);
    await assert.rejects(append('expired', Date.now()+100), /outcome_unknown|invocation_deadline_exceeded/);
    const abort = new AbortController(), cancelled = append('cancelled', Date.now()+2000, abort.signal);
    abort.abort();
    await assert.rejects(cancelled, { name: 'AbortError' });
    assert.equal(await client.sendCommand(['XLEN',stream]), 1000);
    assert.deepEqual(await client.sendCommand(['XRANGE',stream,'-','+','COUNT','1']), [['1-0',['invocationId','1']]]);
    const deadline = Date.now()+3000;
    const a = append('caller-a', deadline), b = append('caller-b', deadline);
    await client.sendCommand(['XDEL',stream,'1-0']);
    await Promise.race([a,b]);
    assert.equal(await client.sendCommand(['XLEN',stream]), 1000);
    await client.sendCommand(['XDEL',stream,'2-0']);
    await Promise.all([a,b]);
    assert.equal(await client.sendCommand(['XLEN',stream]), 1000);
    const tail = await client.sendCommand(['XREVRANGE',stream,'+','-','COUNT','2']) as Array<[string,string[]]>;
    assert.deepEqual(tail.map(entry => entry[1][1]).sort(), ['caller-a','caller-b']);
    assert.deepEqual(await client.sendCommand(['XRANGE',stream,'-','+','COUNT','1']), [['3-0',['invocationId','3']]]);
  });

  function createRouter(
    instanceId: string,
    coordinator: ToolInvocationCoordinator,
    scope: RoutedSocketScope = 'workspace-runner',
    guiDelivery?: WorkspaceGuiDeliveryAuthorization,
    metadataDatabase: Knex = database,
  ): RoutedSocketInvocationRouter {
    const profile: GaiaRuntimeProfile = {
      deploymentMode: "distributed",
      processRole: "api",
      instanceId,
      distributed: true,
      hostsApi: true,
      hostsWorkers: false,
    };
    const registry = new SocketInvocationRouterRegistry({ config, coordinator: () => coordinator, guiDelivery,
      redis: () => ({ redis, knex: metadataDatabase, profile, logger }) });
    registries.push(registry);
    return registry.get(scope);
  }

  function createSocket(onSend: (message: string) => void): SocketWrapper {
    return {
      connectionId: "connection-1",
      userId: "user-1",
      route: "runner",
      send: onSend,
      on() {},
      close() {},
    };
  }
});

import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import express from 'express';
import Docker from 'dockerode';
import createKnex, { type Knex } from 'knex';
import { WebSocketServer } from 'ws';
import type { ConfigService } from '@gaia-framework/config';
import { up as createWorkspaceTable } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260221025678_create_workspace_runs_table.js';
import { up as addDurableWorkspaces } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261019000100_add_durable_workspaces.js';
import { up as addPlacement } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000100_add_workspace_execution_placement.js';
import { KnexWorkspaceRunDao } from '../../../src/modules/workspaces/infrastructure/persistence/dao/knex/KnexWorkspaceRunDao.js';
import { KnexDurableWorkspaceRepository } from '../../../src/modules/workspaces/infrastructure/persistence/dao/knex/KnexDurableWorkspaceRepository.js';
import { WorkspaceRunRepositoryImpl } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/WorkspaceRunRepositoryImpl.js';
import { KnexMediaReferenceRecorder } from '../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js';
import { DurableWorkspaceService } from '../../../src/modules/workspaces/application/services/DurableWorkspaceService.js';
import { WorkspaceRunAppServiceImpl } from '../../../src/modules/workspaces/application/services/WorkspaceRunAppServiceImpl.js';
import { WorkspaceLifecycleController } from '../../../src/modules/workspaces/infrastructure/api/WorkspaceLifecycleController.js';
import { DockerWorkspaceRunnerProviderService } from '../../../src/modules/workspaces/infrastructure/providers/docker/DockerWorkspaceRunnerProviderService.js';
import { JwtServiceImpl } from '../../../src/modules/auth/infrastructure/services/JwtServiceImpl.js';
import { LocalSocketInvocationRouter } from '../../../src/infrastructure/routing/LocalSocketInvocationRouter.js';
import { ToolInvocationCoordinator } from '../../../src/core/infrastructure/ai/tools/coordinator/ToolInvocationCoordinator.js';
import { createWorkspaceExecutionProfiles } from '../../../src/modules/workspaces/infrastructure/providers/WorkspaceExecutionProfileConfig.js';
import { ProfiledWorkspaceRunnerProviderService } from '../../../src/modules/workspaces/infrastructure/providers/ProfiledWorkspaceRunnerProviderService.js';
import { WorkspaceProviderAdapterResolver } from '../../../src/modules/workspaces/infrastructure/providers/WorkspaceProviderAdapterResolver.js';
import { up as addComputers } from '../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20261023000200_add_computers.js';
import { ComputerAppServiceImpl } from '../../../src/modules/workspaces/application/services/computers/ComputerAppServiceImpl.js';
import { KnexComputerRepository } from '../../../src/modules/workspaces/infrastructure/persistence/repositories/KnexComputerRepository.js';
import { LocalComputerComputeProvider } from '../../../src/modules/workspaces/infrastructure/providers/docker/LocalComputerComputeProvider.js';
import { workspaceQualificationDocker } from './support/workspaceDockerLabels.js';
import { MinimumWorkloadClock } from './support/MinimumWorkloadClock.js';

const enabled = process.env.GAIA_RUN_DURABLE_WORKSPACE_DOCKER_ACCEPTANCE === 'true';
const suite = enabled ? describe : describe.skip;
const soakSeconds = Number(process.env.GAIA_WORKSPACE_SOAK_SECONDS ?? 0);
const tokenSeconds = Number(process.env.GAIA_WORKSPACE_TOKEN_SECONDS ?? 60);
const profileRouting = process.env.GAIA_WORKSPACE_EXECUTION_PROFILE_ACCEPTANCE === 'true';
const computerRouting = process.env.GAIA_WORKSPACE_COMPUTER_ACCEPTANCE === 'true';

suite('Durable workspace backend Docker acceptance', function () {
  this.timeout((soakSeconds + 240) * 1000);
  let knex: Knex;
  let runs: WorkspaceRunRepositoryImpl;
  let app: WorkspaceRunAppServiceImpl;
  let durable: DurableWorkspaceService;
  const attemptId = randomUUID();
  const provider = new DockerWorkspaceRunnerProviderService(workspaceQualificationDocker(attemptId));
  const coordinator = new ToolInvocationCoordinator();
  const router = new LocalSocketInvocationRouter(coordinator, 'workspace-runner');
  const server = createServer();
  const sockets = new WebSocketServer({ server });
  let ownedId: string | undefined;
  let renewals = 0;
  let connections = 0;
  let lastSocketGeneration = 0;
  let directory: string;
  let failed = true;
  let workloadClock: { startedAt: string; finishedAt?: string; elapsedMs?: number; monotonicMs?: number; commands?: number } | undefined;

  before(async () => {
    const image = process.env.WORKSPACE_EXECUTOR_TEST_IMAGE;
    assert(image, 'Set WORKSPACE_EXECUTOR_TEST_IMAGE to the built candidate image');
    assert(Number.isSafeInteger(soakSeconds) && soakSeconds >= 0);
    assert(Number.isSafeInteger(tokenSeconds) && tokenSeconds >= 60 && tokenSeconds <= 3600);
    directory = await mkdtemp(join(tmpdir(), 'gaia-workspace-profile-'));
    knex = createKnex({ client: 'better-sqlite3', connection: { filename: join(directory, 'workspace.sqlite') }, useNullAsDefault: true });
    await createWorkspaceTable(knex);
    await addDurableWorkspaces(knex);
    await addPlacement(knex);
    await addComputers(knex);
    runs = new WorkspaceRunRepositoryImpl(new KnexWorkspaceRunDao(knex, new KnexMediaReferenceRecorder()));
    const store = new KnexDurableWorkspaceRepository(knex, runs);
    const secret = randomUUID();
    await new Promise<void>(resolve => server.listen(0, '0.0.0.0', resolve));
    const port = (server.address() as AddressInfo).port;
    const values: Record<string, unknown> = {
      'workspace-executor.enabled': true,
      'workspace-executor.provider': 'docker',
      'workspace-executor.durable.enabled': true,
      'workspace-executor.durable.accessTokenSeconds': tokenSeconds,
      'workspace-executor.jwtSecret': secret,
      'workspace-executor.callbackHttpUrl': `http://host.docker.internal:${port}`,
      'workspace-executor.callbackWebSocketUrl': `ws://host.docker.internal:${port}/runner`,
      ...(profileRouting ? {
        'workspace-execution.defaultProfile': 'acceptance-docker',
        'workspace-execution.profiles': { 'acceptance-docker': { provider: 'docker' } },
      } : {}),
    };
    const config = {
      getOptionalBoolean: (key: string) => values[key],
      getOptionalNumber: (key: string) => values[key],
      getOptionalString: (key: string) => values[key],
      getString: (key: string) => values[key],
      getOptional: (key: string) => values[key],
    } as ConfigService;
    const jwt = new JwtServiceImpl();
    const profiles = profileRouting || computerRouting ? createWorkspaceExecutionProfiles(config) : undefined;
    const computers = profiles && computerRouting ? new ComputerAppServiceImpl(new KnexComputerRepository(knex), profiles,
      new LocalComputerComputeProvider(profiles), runs) : undefined;
    const adapters = new WorkspaceProviderAdapterResolver({ docker: () => provider });
    const adapter = profiles ? new ProfiledWorkspaceRunnerProviderService(profiles, 'docker',
      (engine, profile) => adapters.resolve(engine, profile)) : provider;
    durable = new DurableWorkspaceService(runs, store, adapter, config, jwt, {
      getRunState() { return Promise.resolve({ conversationId: 'acceptance-conversation', status: 'running' }); },
    });
    app = new WorkspaceRunAppServiceImpl(runs, jwt, config, {
      async set() {}, async get() { return undefined; }, async delete() {},
    }, adapter, durable, undefined, profiles, computers);
    const lifecycle = new WorkspaceLifecycleController(app);
    const http = express();
    http.use(express.json());
    http.post('/workspaces/runs/:runId/credentials/renew', (req, res) => {
      renewals += 1;
      void lifecycle.renew(req, res);
    });
    server.on('request', http);
    sockets.on('connection', (socket, request) => {
      void (async () => {
        const token = request.headers.authorization?.slice('Bearer '.length) ?? '';
        const run = await app.verifyRunTokenAndGetRun(token);
        assert.equal(request.headers['x-gaia-workspace-protocol'], '2');
        assert.equal(request.headers['x-gaia-workspace-generation'], String(run.generation));
        const wrapper = {
          connectionId: randomUUID(), userId: run.userId, route: 'runner', runId: run.id,
          send: (message: string) => socket.send(message),
          on: socket.on.bind(socket),
          close: (code?: number, reason?: string) => socket.close(code, reason),
          assertAuthorized: async () => { await app.verifyRunTokenAndGetRun(token); },
        };
        await router.register(run.id, wrapper);
        connections += 1;
        lastSocketGeneration = run.generation ?? 0;
        socket.on('message', bytes => {
          const response = JSON.parse(bytes.toString());
          coordinator.settle(response.id, response.success, response.success ? response.payload : response.error, 'workspace-runner');
        });
        socket.on('close', () => { void router.unregister(run.id, wrapper); });
      })().catch(() => socket.close(1008, 'Unauthorized'));
    });

    const result = await app.startRun({
      userId: 'acceptance-owner', parentRunId: 'acceptance-run-one', conversationId: 'acceptance-conversation',
      runnerImage: image, runnerProvider: 'docker', durable: true,
    });
    ownedId = result.run.id;
    assert.equal(result.run.placement?.profileId, profileRouting ? 'acceptance-docker' : computerRouting ? 'legacy-docker' : undefined);
    assert.equal(Boolean(result.run.computerId), computerRouting);
    if (computers && result.run.computerId) {
      assert.equal((await computers.inspect('acceptance-owner', result.run.computerId)).status, 'ready');
    }
    await waitFor(() => router.isConnected(result.run.id));
    process.send?.({ kind: 'workspace-fixture-ready', attemptId, workspaceId: ownedId, directory });
    failed = false;
  });

  beforeEach(function () { if (failed) this.skip(); });
  afterEach(function () { failed ||= this.currentTest?.state === 'failed'; });

  after(async () => {
    ownedId ??= (await knex?.('workspace_runs').first('id'))?.id;
    const ownedRows: Array<{ id: string }> = await knex?.('workspace_runs').select('id') ?? [];
    for (const { id } of ownedRows) {
      const run = await runs.findById(id);
      if (run && run.status !== 'deleted') {
        await durable.retain(run);
        if (!failed) await durable.delete(id, 'acceptance-owner');
      }
    }
    await router.stop();
    for (const socket of sockets.clients) socket.terminate();
    await new Promise<void>(resolve => sockets.close(() => resolve()));
    await new Promise<void>(resolve => server.close(() => resolve()));
    await knex?.destroy();
    let status = 'PASS';
    if (failed) status = directory
      ? 'FAILED: evidence directory retained; inspect captured SQL and owned storage'
      : 'FAILED_PREFLIGHT: no evidence directory or workspace admission';
    const receipt = { checkedAt: new Date().toISOString(), attemptId, profileRouting, computerRouting, image: process.env.WORKSPACE_EXECUTOR_TEST_IMAGE,
      workspaceId: ownedId, workspaceIds: ownedRows.map(row => row.id), directory, failed, renewals, connections, tokenSeconds, soakSeconds,
      workloadClock,
      status };
    if (directory) await writeFile(join(directory, 'receipt.json'), JSON.stringify(receipt, null, 2));
    console.log(JSON.stringify({ kind: 'workspace-profile-receipt', ...receipt }));
    if (process.connected) process.disconnect();
  });

  it('renews access through the backend and reconnects without losing command state', async () => {
    assert(ownedId);
    await router.invoke({ targetId: ownedId, action: 'write_file', payload: { filePath: 'retained.txt', content: 'retained bytes' }, timeoutMs: 10_000 });
    const initialConnections = connections;
    await waitFor(() => Promise.resolve(renewals > 0 && connections > initialConnections), (tokenSeconds + 15) * 1000);
    const response = await router.invoke({ targetId: ownedId, action: 'read_file', payload: { filePath: 'retained.txt' }, timeoutMs: 10_000 });
    assert(JSON.stringify(response).includes('retained bytes'));
    if (process.env.GAIA_WORKSPACE_INJECT_FAILURE_AFTER_RENEWAL === 'true') assert.fail('Intentional qualification failure to verify evidence retention');
  });

  it('sustains configured real-time credential renewal and command execution', async function () {
    if (soakSeconds === 0) this.skip();
    assert(ownedId);
    if (process.env.GAIA_WORKSPACE_SOAK_HOST_CLOCK === 'true') await synchronizeHostClock();
    const clock = new MinimumWorkloadClock(soakSeconds * 1000);
    workloadClock = { startedAt: clock.startedAtIso };
    console.log(JSON.stringify({ phase: 'workspace-soak-started', ...workloadClock }));
    const initialRenewals = renewals;
    let commands = 0;
    while (clock.remainingMs() > 0) {
      const response = await router.invoke({ targetId: ownedId, action: 'read_file', payload: { filePath: 'retained.txt' }, timeoutMs: 10_000 });
      assert(JSON.stringify(response).includes('retained bytes'));
      commands += 1;
      if (commands % 10 === 0) console.log(JSON.stringify({ phase: 'workspace-soak', commands, renewals, connections, elapsedSeconds: Math.floor(clock.snapshot().elapsedMs / 1000) }));
      await delay(Math.min(60_000, clock.remainingMs()));
    }
    assert(renewals > initialRenewals, 'The real-time soak must cross another credential renewal');
    workloadClock = { ...clock.snapshot(), commands };
    assert(workloadClock.elapsedMs! >= soakSeconds * 1000);
    assert(workloadClock.monotonicMs! >= soakSeconds * 1000);
    console.log(JSON.stringify({ phase: 'workspace-soak-completed', ...workloadClock, renewals, connections }));
  });

  it('keeps simultaneous workspaces on the same Computer with separate retained files', async function () {
    if (!computerRouting) this.skip();
    assert(ownedId);
    const original = await runs.findById(ownedId);
    const extra = await app.startRun({ userId: 'acceptance-owner', parentRunId: 'acceptance-run-two',
      conversationId: 'acceptance-conversation', runnerImage: process.env.WORKSPACE_EXECUTOR_TEST_IMAGE!, runnerProvider: 'docker', durable: true });
    assert.equal(extra.run.computerId, original?.computerId);
    assert.notEqual(extra.run.storageId, original?.storageId);
    await waitFor(() => router.isConnected(extra.run.id));
    await router.invoke({ targetId: extra.run.id, action: 'write_file', payload: { filePath: 'retained.txt', content: 'other workspace bytes' }, timeoutMs: 10_000 });
    const bytes = await router.invoke({ targetId: ownedId, action: 'read_file', payload: { filePath: 'retained.txt' }, timeoutMs: 10_000 });
    assert(JSON.stringify(bytes).includes('retained bytes'));
    assert(!JSON.stringify(bytes).includes('other workspace bytes'));
    await durable.retain(extra.run);
    await durable.delete(extra.run.id, 'acceptance-owner');
  });

  it('replaces compute, replays recorded results, and retains unknown in-flight outcomes', async () => {
    assert(ownedId);
    const original = await runs.findById(ownedId);
    assert(original?.runnerId);
    const commandId = randomUUID();
    const payload = { command: 'printf single >> counter.txt; cat counter.txt' };
    const result = await router.invoke({ targetId: ownedId, action: 'exec', payload, idempotencyKey: commandId, timeoutMs: 10_000 });
    const interrupted = randomUUID();
    await router.invoke({ targetId: ownedId, action: 'exec', payload: { command: 'sleep 180', async: true }, idempotencyKey: interrupted, timeoutMs: 10_000 });
    await new Docker().getContainer(original.runnerId).kill({ signal: 'SIGKILL' });
    await durable.reconcile();
    const replacement = await runs.findById(ownedId);
    assert.equal(replacement?.storageId, original.storageId);
    assert.equal(replacement?.generation, (original.generation ?? 0) + 1);
    await waitFor(async () => await router.isConnected(ownedId!) && lastSocketGeneration === replacement?.generation);

    const replay = await router.invoke({ targetId: ownedId, action: 'exec', payload, idempotencyKey: commandId, timeoutMs: 10_000 });
    assert.deepEqual(replay, result);
    const counter = await router.invoke({ targetId: ownedId, action: 'read_file', payload: { filePath: 'counter.txt' }, timeoutMs: 10_000 });
    assert(!JSON.stringify(counter).includes('singlesingle'));
    const state = await router.invoke<{ status: string }>({ targetId: ownedId, action: 'command_status', payload: { commandId: interrupted }, timeoutMs: 10_000 });
    assert.equal(state.status, 'outcome_unknown');
    await captureHostEvidence('replacement', { commandId: interrupted, status: state.status });
  });

  it('reattaches retained files to a later Run and deletes storage only explicitly', async () => {
    assert(ownedId);
    await app.onRunTerminal('acceptance-run-one', 'acceptance-owner');
    assert.equal((await runs.findById(ownedId))?.status, 'retained');
    await app.attachRunWorkspaces('acceptance-owner', 'acceptance-conversation', 'acceptance-run-two', [ownedId]);
    const attached = await runs.findById(ownedId);
    await waitFor(async () => await router.isConnected(ownedId!) && lastSocketGeneration === attached?.generation);
    const content = await router.invoke({ targetId: ownedId, action: 'read_file', payload: { filePath: 'retained.txt' }, timeoutMs: 10_000 });
    assert(JSON.stringify(content).includes('retained bytes'));
    await captureHostEvidence('pre-delete');
    await app.onRunTerminal('acceptance-run-two', 'acceptance-owner');
    await app.deleteRetainedRun(ownedId, 'acceptance-owner');
    assert.equal((await runs.findById(ownedId))?.status, 'deleted');
  });

  async function captureHostEvidence(checkpoint: string, uncertainCommand?: { commandId: string; status: string }): Promise<void> {
    if (process.env.GAIA_WORKSPACE_EVIDENCE_HOST_GATE !== 'true') return;
    assert(process.send, 'Independent evidence gate requires an IPC supervisor');
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => { cleanup(); reject(new Error('Independent evidence capture timed out; preserve storage')); }, 15_000);
      const ready = (message: unknown) => {
        if (!message || typeof message !== 'object' || !('kind' in message) || !('checkpoint' in message) || message.checkpoint !== checkpoint) return;
        if (message.kind !== 'workspace-evidence-ready' && message.kind !== 'workspace-evidence-failed') return;
        cleanup();
        if (message.kind === 'workspace-evidence-failed') reject(new Error('Independent evidence capture failed; preserve storage'));
        else resolve();
      };
      const cleanup = () => { clearTimeout(timeout); process.off('message', ready); };
      process.on('message', ready); process.send!({ kind: 'workspace-evidence-capture', checkpoint, workspaceId: ownedId, uncertainCommand });
    });
  }
});

async function synchronizeHostClock(): Promise<void> {
  assert(process.send, 'Host-clock qualification requires an IPC supervisor');
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => { cleanup(); reject(new Error('Host clock handshake timed out')); }, 10_000);
    const ready = (message: unknown) => {
      if (!message || typeof message !== 'object' || !('kind' in message) || message.kind !== 'workspace-host-clock-ready') return;
      cleanup();
      if (process.env.GAIA_WORKSPACE_EVIDENCE_HOST_GATE !== 'true') process.disconnect?.();
      else process.channel?.unref();
      resolve();
    };
    const cleanup = () => { clearTimeout(timeout); process.off('message', ready); };
    process.on('message', ready);
    process.send!({ kind: 'workspace-host-clock-request' });
  });
}

async function waitFor(check: () => Promise<boolean>, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(200);
  }
  throw new Error('Workspace acceptance condition timed out');
}
